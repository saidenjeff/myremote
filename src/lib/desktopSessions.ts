import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, isQuotaExceededError, OperationType } from './firebase';
import {
  getWriteUnitSnapshot,
  markQuotaLimitReached,
  recordFirestoreDelete,
  recordFirestoreWrite,
} from './writeUnitTracker';

export type DesktopSessionStatus = 'online' | 'connected' | 'offline';
export type DesktopQualityMode = 'hd' | 'balanced';

export interface DesktopSessionRecord {
  desktopId: string;
  password: string;
  deviceToken: string;
  deviceTokenProof: string;
  machineName: string;
  osInfo: string;
  screenWidth: number;
  screenHeight: number;
  status: DesktopSessionStatus;
  controlAllowed: boolean;
  viewerActive: boolean;
  activeAdminEmail: string;
  lastHeartbeatMs: number;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface DesktopChannelRecord {
  desktopId: string;
  deviceToken: string;
  viewerActive: boolean;
  activeAdminEmail: string;
  frameSeq: number;
  frameWidth: number;
  frameHeight: number;
  frameData: string;
  frameUpdatedMs: number;
  commandSeq: number;
  commandBatch: string;
  commandAckSeq: number;
  clipboardText: string;
  clipboardSeq: number;
  qualityMode: DesktopQualityMode;
  updatedMs: number;
}

export type DesktopRemoteCommand =
  | { t: 'mm'; x: number; y: number }
  | { t: 'md'; b: 'left' | 'right' | 'middle'; x: number; y: number }
  | { t: 'mu'; b: 'left' | 'right' | 'middle'; x: number; y: number }
  | { t: 'mw'; dy: number }
  | { t: 'txt'; s: string }
  | { t: 'kd'; c: string; k: string }
  | { t: 'ku'; c: string; k: string }
  | { t: 'sc'; n: 'win' | 'esc' | 'alt_tab' | 'show_desktop' | 'task_mgr' }
  | { t: 'clip_paste'; text: string }
  | { t: 'clip_copy' }
  | { t: 'clip_cut' };

export interface DesktopInputEntry {
  seq: number;
  cmds: DesktopRemoteCommand[];
}

export function normalizeDesktopId(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 9);
}

export function formatDesktopId(raw: string): string {
  const digits = normalizeDesktopId(raw);
  if (digits.length !== 9) return raw;
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6, 9)}`;
}

export function isDesktopHeartbeatFresh(session: DesktopSessionRecord): boolean {
  if (session.status === 'offline') return false;
  const now = Date.now();
  if (session.lastHeartbeatMs && Math.abs(now - session.lastHeartbeatMs) < 180_000) {
    return true;
  }
  if (session.updatedAt) {
    try {
      if (Math.abs(now - session.updatedAt.toMillis()) < 180_000) {
        return true;
      }
    } catch {
      // Ignore timestamp conversion error
    }
  }
  return !session.lastHeartbeatMs && !session.updatedAt;
}

export function subscribeToDesktopSessions(
  onUpdate: (sessions: DesktopSessionRecord[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'desktop_sessions'),
    limit(50),
  );
  let initialized = false;

  return onSnapshot(
    q,
    (snap) => {
      if (initialized && !snap.metadata.hasPendingWrites) {
        for (const change of snap.docChanges()) {
          if (change.type === 'added' || change.type === 'modified') {
            // Track live Windows desktop heartbeat / status update (~1 write unit per compact doc)
            recordFirestoreWrite('desktopControl', 450);
          }
        }
      }
      initialized = true;

      const records: DesktopSessionRecord[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            desktopId: String(d.desktopId || docSnap.id),
            password: String(d.password || ''),
            deviceToken: String(d.deviceToken || ''),
            deviceTokenProof: String(d.deviceTokenProof || ''),
            machineName: String(d.machineName || 'Windows PC'),
            osInfo: String(d.osInfo || 'Windows'),
            screenWidth: Number(d.screenWidth || 1920),
            screenHeight: Number(d.screenHeight || 1080),
            status: (d.status as DesktopSessionStatus) || 'offline',
            controlAllowed: Boolean(d.controlAllowed),
            viewerActive: Boolean(d.viewerActive),
            activeAdminEmail: String(d.activeAdminEmail || ''),
            lastHeartbeatMs: Number(d.lastHeartbeatMs || 0),
            createdAt: (d.createdAt as Timestamp) || null,
            updatedAt: (d.updatedAt as Timestamp) || null,
          };
        })
        .sort((a, b) => {
          const aTime = a.updatedAt ? a.updatedAt.toMillis() : a.lastHeartbeatMs;
          const bTime = b.updatedAt ? b.updatedAt.toMillis() : b.lastHeartbeatMs;
          return bTime - aTime;
        });
      onUpdate(records);
    },
    (err) => {
      onError?.(err);
      handleFirestoreError(err, OperationType.LIST, 'desktop_sessions');
    },
  );
}

export async function verifyDesktopCredentials(
  rawId: string,
  rawPassword: string,
): Promise<DesktopSessionRecord> {
  const desktopId = normalizeDesktopId(rawId);
  const password = rawPassword.trim().toUpperCase();

  if (desktopId.length !== 9) {
    throw new Error('Enter a valid 9-digit Partner ID (e.g., 482 910 374).');
  }
  if (!password) {
    throw new Error('Enter the Password displayed in the customer’s MyRemote Desktop window.');
  }

  const ref = doc(db, 'desktop_sessions', desktopId);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    throw new Error(`No desktop app found with ID ${formatDesktopId(desktopId)}.`);
  }

  const d = snap.data();
  const record: DesktopSessionRecord = {
    desktopId: String(d.desktopId || snap.id),
    password: String(d.password || ''),
    deviceToken: String(d.deviceToken || ''),
    deviceTokenProof: String(d.deviceTokenProof || ''),
    machineName: String(d.machineName || 'Windows PC'),
    osInfo: String(d.osInfo || 'Windows'),
    screenWidth: Number(d.screenWidth || 1920),
    screenHeight: Number(d.screenHeight || 1080),
    status: (d.status as DesktopSessionStatus) || 'offline',
    controlAllowed: Boolean(d.controlAllowed),
    viewerActive: Boolean(d.viewerActive),
    activeAdminEmail: String(d.activeAdminEmail || ''),
    lastHeartbeatMs: Number(d.lastHeartbeatMs || 0),
    createdAt: (d.createdAt as Timestamp) || null,
    updatedAt: (d.updatedAt as Timestamp) || null,
  };

  if (record.status === 'offline') {
    throw new Error('That computer is currently offline. Ask the customer to open MyRemote Desktop.');
  }
  if (record.password.toUpperCase() !== password) {
    throw new Error('Incorrect Password for that Partner ID.');
  }

  return record;
}

export async function connectToDesktopSession(
  session: DesktopSessionRecord,
  adminEmail: string,
  qualityMode: DesktopQualityMode = 'hd',
): Promise<number> {
  if (getWriteUnitSnapshot().quotaExhausted) {
    throw new Error(
      'Daily Firestore free-tier write limit (40,000 units) is reached. Resets at midnight Pacific Time, or upgrade your database in Firebase Console.',
    );
  }

  const safeEmail = adminEmail.trim().slice(0, 254);
  const nowMs = Date.now();
  let initialInputSeq = 0;

  try {
    const inputRef = doc(
      db,
      'desktop_sessions',
      session.desktopId,
      'channels',
      session.deviceToken,
      'control',
      'input',
    );
    const inputSnap = await getDoc(inputRef).catch(() => null);
    if (inputSnap && inputSnap.exists()) {
      initialInputSeq = Number(inputSnap.data().seq || 0);
    } else {
      await setDoc(inputRef, {
        desktopId: session.desktopId,
        deviceToken: session.deviceToken,
        seq: 0,
        entriesJson: '[]',
        updatedMs: nowMs,
      })
        .then(() => recordFirestoreWrite('desktopControl', 256))
        .catch((err) => {
          if (isQuotaExceededError(err)) markQuotaLimitReached();
        });
    }

    await Promise.all([
      updateDoc(doc(db, 'desktop_sessions', session.desktopId), {
        status: 'connected',
        viewerActive: true,
        activeAdminEmail: safeEmail,
        updatedAt: serverTimestamp(),
      }),
      updateDoc(
        doc(db, 'desktop_sessions', session.desktopId, 'channels', session.deviceToken),
        {
          viewerActive: true,
          activeAdminEmail: safeEmail,
          qualityMode,
          updatedMs: nowMs,
        },
      ),
    ]);
    recordFirestoreWrite('desktopControl', 450);
    recordFirestoreWrite('desktopControl', 512);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `desktop_sessions/${session.desktopId}`);
  }

  return initialInputSeq;
}

export async function setDesktopQualityMode(
  desktopId: string,
  deviceToken: string,
  qualityMode: DesktopQualityMode,
): Promise<void> {
  if (getWriteUnitSnapshot().quotaExhausted) return;
  try {
    await updateDoc(doc(db, 'desktop_sessions', desktopId, 'channels', deviceToken), {
      qualityMode,
      updatedMs: Date.now(),
    });
    recordFirestoreWrite('desktopControl', 512);
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markQuotaLimitReached();
    }
    throw err;
  }
}

export async function disconnectDesktopSession(
  session: DesktopSessionRecord,
): Promise<void> {
  if (getWriteUnitSnapshot().quotaExhausted) return;
  const nowMs = Date.now();
  try {
    const results = await Promise.allSettled([
      updateDoc(doc(db, 'desktop_sessions', session.desktopId), {
        status: session.status === 'offline' ? 'offline' : 'online',
        viewerActive: false,
        activeAdminEmail: '',
        updatedAt: serverTimestamp(),
      }),
      updateDoc(
        doc(db, 'desktop_sessions', session.desktopId, 'channels', session.deviceToken),
        {
          viewerActive: false,
          activeAdminEmail: '',
          updatedMs: nowMs,
        },
      ),
    ]);
    for (const r of results) {
      if (r.status === 'fulfilled') {
        recordFirestoreWrite('desktopControl', 450);
      } else if (isQuotaExceededError(r.reason)) {
        markQuotaLimitReached();
      }
    }
  } catch {
    // Ignore disconnect races if app already closed
  }
}

export async function removeDesktopSession(
  session: DesktopSessionRecord,
): Promise<void> {
  try {
    if (session.deviceToken) {
      await deleteDoc(
        doc(
          db,
          'desktop_sessions',
          session.desktopId,
          'channels',
          session.deviceToken,
          'control',
          'input',
        ),
      )
        .then(() => recordFirestoreDelete('desktopControl'))
        .catch(() => {});
      await deleteDoc(
        doc(db, 'desktop_sessions', session.desktopId, 'channels', session.deviceToken),
      )
        .then(() => recordFirestoreDelete('desktopControl'))
        .catch(() => {});
    }
    await deleteDoc(doc(db, 'desktop_sessions', session.desktopId));
    recordFirestoreDelete('desktopControl');
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `desktop_sessions/${session.desktopId}`);
  }
}

export function subscribeToDesktopChannel(
  desktopId: string,
  deviceToken: string,
  onUpdate: (channel: DesktopChannelRecord) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const ref = doc(db, 'desktop_sessions', desktopId, 'channels', deviceToken);
  let initialized = false;
  let lastFrameSeq = 0;
  let lastClipSeq = 0;
  let lastDocBytes = 512;

  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      const frameData = String(d.frameData || '');
      const clipboardText = String(d.clipboardText || '');
      const frameSeq = Number(d.frameSeq || 0);
      const clipboardSeq = Number(d.clipboardSeq || 0);
      const currentDocBytes = frameData.length + clipboardText.length + 512;

      if (!initialized) {
        initialized = true;
        lastFrameSeq = frameSeq;
        lastClipSeq = clipboardSeq;
        lastDocBytes = currentDocBytes;
      } else if (!snap.metadata.hasPendingWrites) {
        // Firestore Enterprise bills document updates on max(oldSize, newSize) per 1 KiB
        const billedBytes = Math.max(lastDocBytes, currentDocBytes);
        if (frameSeq > lastFrameSeq) {
          recordFirestoreWrite('desktopFrames', billedBytes);
          lastFrameSeq = frameSeq;
        } else if (clipboardSeq > lastClipSeq) {
          recordFirestoreWrite('desktopControl', billedBytes);
          lastClipSeq = clipboardSeq;
        }
        lastDocBytes = currentDocBytes;
      }

      onUpdate({
        desktopId: String(d.desktopId || desktopId),
        deviceToken: String(d.deviceToken || deviceToken),
        viewerActive: Boolean(d.viewerActive),
        activeAdminEmail: String(d.activeAdminEmail || ''),
        frameSeq,
        frameWidth: Number(d.frameWidth || 0),
        frameHeight: Number(d.frameHeight || 0),
        frameData,
        frameUpdatedMs: Number(d.frameUpdatedMs || 0),
        commandSeq: Number(d.commandSeq || 0),
        commandBatch: String(d.commandBatch || ''),
        commandAckSeq: Number(d.commandAckSeq || 0),
        clipboardText,
        clipboardSeq,
        qualityMode: d.qualityMode === 'balanced' ? 'balanced' : 'hd',
        updatedMs: Number(d.updatedMs || 0),
      });
    },
    (err) => {
      onError?.(err);
    },
  );
}

/**
 * Writes sequenced input batches to the dedicated zero-contention control/input doc
 * so typing and clicks never contend with live screen frame uploads.
 */
export async function sendDesktopInputWindow(
  desktopId: string,
  deviceToken: string,
  latestSeq: number,
  entries: DesktopInputEntry[],
): Promise<void> {
  if (entries.length === 0) return;

  // Trim oldest entries if serialized JSON approaches the 32KB rule limit
  const trimmed = [...entries];
  let serialized = JSON.stringify(trimmed);
  while (serialized.length > 31000 && trimmed.length > 1) {
    trimmed.shift();
    serialized = JSON.stringify(trimmed);
  }

  const ref = doc(
    db,
    'desktop_sessions',
    desktopId,
    'channels',
    deviceToken,
    'control',
    'input',
  );

  const entriesPayload = serialized.slice(0, 31900);
  await setDoc(ref, {
    desktopId,
    deviceToken,
    seq: latestSeq,
    entriesJson: entriesPayload,
    updatedMs: Date.now(),
  });
  recordFirestoreWrite('desktopControl', entriesPayload.length + 256);
}
