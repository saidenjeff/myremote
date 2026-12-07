import type { User } from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  OperationType,
  db,
  defaultSignalingTransport,
  handleFirestoreError,
  isQuotaExceededError,
} from './firebase';
import {
  getWriteUnitSnapshot,
  markQuotaLimitReached,
  recordFirestoreDelete,
  recordFirestoreWrite,
} from './writeUnitTracker';
import type {
  ConnectionStatus,
  SessionEventType,
  SessionStatus,
  SignalingTransport,
} from './types';
import {
  LIMITS,
  detectBrowserSummary,
  generateSafeId,
  generateSessionId,
  generateSessionToken,
  isValidIdentifier,
  sanitizeString,
} from './validation';

const SESSION_DURATION_MS = 90 * 60 * 1000; // 90 minutes (strictly <= 2h rule limit)

export interface CreatedCustomerSession {
  sessionId: string;
  sessionToken: string;
  signalingTransport: SignalingTransport;
  customerLabel: string;
  browserInfo: string;
  screenResolution: string;
  expiresAtDate: Date;
}

export async function createCustomerSession(params: {
  customerLabel?: string;
  screenResolution: string;
}): Promise<CreatedCustomerSession> {
  const sessionId = generateSessionId();
  const sessionToken = generateSessionToken();
  const detected = detectBrowserSummary();
  const customerLabel = sanitizeString(
    params.customerLabel || detected.customerLabel,
    LIMITS.CUSTOMER_LABEL_MAX,
    detected.customerLabel,
  );
  const browserInfo = detected.browserInfo;
  const screenResolution = sanitizeString(
    params.screenResolution,
    LIMITS.SCREEN_RESOLUTION_MAX,
    'Unknown',
  );
  const signalingTransport: SignalingTransport = defaultSignalingTransport;
  const expiresAtDate = new Date(Date.now() + SESSION_DURATION_MS);

  const sessionPath = `sessions/${sessionId}`;
  try {
    await setDoc(doc(db, 'sessions', sessionId), {
      sessionId,
      sessionToken,
      disconnectProof: '',
      status: 'waiting' as SessionStatus,
      connectionStatus: 'pending' as ConnectionStatus,
      signalingTransport,
      customerLabel,
      browserInfo,
      screenResolution,
      authorizedAdminUid: '',
      authorizedAdminEmail: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      expiresAt: Timestamp.fromDate(expiresAtDate),
    });
    recordFirestoreWrite('sessionsAndAdmin', 512);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, sessionPath);
  }

  // Record audit log entry (non-fatal if logging fails)
  try {
    await logSessionEvent({
      sessionId,
      event: 'session_started',
      actorRole: 'customer',
      actorId: 'customer',
      details: `Screen sharing approved (${screenResolution}) via ${signalingTransport.toUpperCase()}`,
      sessionTokenProof: sessionToken,
    });
  } catch (err) {
    console.warn('Could not write session_started log:', err);
  }

  return {
    sessionId,
    sessionToken,
    signalingTransport,
    customerLabel,
    browserInfo,
    screenResolution,
    expiresAtDate,
  };
}

export async function disconnectCustomerSession(
  sessionId: string,
  sessionToken: string,
  reason = 'Customer stopped screen sharing',
): Promise<void> {
  if (!isValidIdentifier(sessionId, LIMITS.SESSION_ID_MIN, LIMITS.SESSION_ID_MAX)) return;
  const sessionPath = `sessions/${sessionId}`;
  try {
    await updateDoc(doc(db, 'sessions', sessionId), {
      status: 'disconnected' as SessionStatus,
      connectionStatus: 'disconnected' as ConnectionStatus,
      disconnectProof: sessionToken,
      updatedAt: serverTimestamp(),
    });
    recordFirestoreWrite('sessionsAndAdmin', 512);
  } catch (error) {
    // Session may already be disconnected by admin; ignore permission errors on terminal state
    console.warn('Customer disconnect update skipped or already closed:', error);
  }

  try {
    await logSessionEvent({
      sessionId,
      event: 'customer_stopped',
      actorRole: 'customer',
      actorId: 'customer',
      details: reason,
      sessionTokenProof: sessionToken,
    });
  } catch {
    // Best-effort audit logging during teardown
  }
}

export async function updateSessionByAdmin(
  sessionId: string,
  updates: {
    status?: SessionStatus;
    connectionStatus?: ConnectionStatus;
    authorizedAdminUid?: string;
    authorizedAdminEmail?: string;
  },
): Promise<void> {
  const sessionPath = `sessions/${sessionId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (updates.status !== undefined) payload.status = updates.status;
  if (updates.connectionStatus !== undefined) payload.connectionStatus = updates.connectionStatus;
  if (updates.authorizedAdminUid !== undefined) {
    payload.authorizedAdminUid = sanitizeString(updates.authorizedAdminUid, 128, '');
  }
  if (updates.authorizedAdminEmail !== undefined) {
    payload.authorizedAdminEmail = sanitizeString(updates.authorizedAdminEmail, LIMITS.EMAIL_MAX, '');
  }

  try {
    await updateDoc(doc(db, 'sessions', sessionId), payload);
    recordFirestoreWrite('sessionsAndAdmin', 512);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, sessionPath);
  }
}

export async function deleteSessionByAdmin(sessionId: string): Promise<void> {
  const sessionPath = `sessions/${sessionId}`;
  try {
    await deleteDoc(doc(db, 'sessions', sessionId));
    recordFirestoreDelete('sessionsAndAdmin');
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, sessionPath);
  }
}

export async function logSessionEvent(params: {
  sessionId: string;
  event: SessionEventType;
  actorRole: 'customer' | 'admin';
  actorId: string;
  details: string;
  sessionTokenProof?: string;
}): Promise<void> {
  const logId = generateSafeId('log');
  const logPath = `session_logs/${logId}`;
  try {
    await setDoc(doc(collection(db, 'session_logs'), logId), {
      sessionId: sanitizeString(params.sessionId, LIMITS.SESSION_ID_MAX),
      event: params.event,
      actorRole: params.actorRole,
      actorId: sanitizeString(params.actorId, 128, 'system'),
      details: sanitizeString(params.details, LIMITS.DETAILS_MAX, ''),
      sessionTokenProof: sanitizeString(params.sessionTokenProof || '', LIMITS.TOKEN_MAX, ''),
      createdAt: serverTimestamp(),
    });
    recordFirestoreWrite('sessionsAndAdmin', 384);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, logPath);
  }
}

const syncingAdminUids = new Set<string>();

export function isBootstrappedAdminUser(user: User): boolean {
  return (
    user.emailVerified === true &&
    user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  );
}

async function syncAdminRecordsInBackground(
  user: User,
  isBootstrapped: boolean,
  knownHasAdminDoc: boolean,
): Promise<void> {
  if (syncingAdminUids.has(user.uid)) return;
  if (getWriteUnitSnapshot().quotaExhausted) return;

  // Throttle profile checks to once per 30 minutes per browser session
  const cacheKey = `myremote_admin_sync_${user.uid}`;
  try {
    const lastSynced = Number(sessionStorage.getItem(cacheKey) || '0');
    if (lastSynced && Date.now() - lastSynced < 30 * 60 * 1000) {
      return;
    }
  } catch {
    // Ignore storage access restrictions
  }

  syncingAdminUids.add(user.uid);

  try {
    const cleanEmail = sanitizeString(
      user.email || 'admin@myremote.app',
      LIMITS.EMAIL_MAX,
      'admin@myremote.app',
    );
    const cleanDisplayName = sanitizeString(
      user.displayName || cleanEmail.split('@')[0] || 'Administrator',
      LIMITS.DISPLAY_NAME_MAX,
      'Administrator',
    );

    let hasAdminDoc = knownHasAdminDoc;
    if (isBootstrapped && !hasAdminDoc) {
      const adminSnap = await getDoc(doc(db, 'admins', user.uid)).catch(() => null);
      hasAdminDoc = Boolean(adminSnap && adminSnap.exists() && adminSnap.data()?.role === 'admin');
    }

    if (isBootstrapped && !hasAdminDoc) {
      await setDoc(doc(db, 'admins', user.uid), {
        uid: user.uid,
        email: cleanEmail,
        role: 'admin',
        createdAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', 256);
    }

    const userDocRef = doc(db, 'users', user.uid);
    const userSnap = await getDoc(userDocRef);
    if (!userSnap.exists()) {
      await setDoc(userDocRef, {
        uid: user.uid,
        email: cleanEmail,
        displayName: cleanDisplayName,
        role: 'admin',
        createdAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', 320);
    } else {
      // Skip no-op writes when profile fields are already up to date (preserves daily write quota!)
      const existingData = userSnap.data();
      if (existingData.email !== cleanEmail || existingData.displayName !== cleanDisplayName) {
        await updateDoc(userDocRef, {
          email: cleanEmail,
          displayName: cleanDisplayName,
          lastLoginAt: serverTimestamp(),
        });
        recordFirestoreWrite('sessionsAndAdmin', 320);
      }
    }
    try {
      sessionStorage.setItem(cacheKey, String(Date.now()));
    } catch {
      // Ignore storage access restrictions
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markQuotaLimitReached();
      return;
    }
    console.warn('Background admin profile sync warning:', err);
  } finally {
    syncingAdminUids.delete(user.uid);
  }
}

export async function verifyAndSyncAdminAccount(user: User): Promise<boolean> {
  const isBootstrapped = isBootstrappedAdminUser(user);

  // Instant path for verified bootstrapped admin — never block login on 4 sequential Firestore writes
  if (isBootstrapped) {
    void syncAdminRecordsInBackground(user, true, false);
    return true;
  }

  let hasAdminDoc = false;
  try {
    const adminSnap = await getDoc(doc(db, 'admins', user.uid));
    hasAdminDoc = adminSnap.exists() && adminSnap.data()?.role === 'admin';
  } catch (err) {
    console.warn('Admin doc verification failed:', err);
    hasAdminDoc = false;
  }

  if (!hasAdminDoc) {
    return false;
  }

  void syncAdminRecordsInBackground(user, false, true);
  return true;
}

export async function addAuthorizedAdmin(uid: string, email: string): Promise<void> {
  const cleanUid = uid.trim();
  const cleanEmail = sanitizeString(email, LIMITS.EMAIL_MAX);
  if (!isValidIdentifier(cleanUid, 1, 128)) {
    throw new Error('Firebase Auth UID must contain only letters, numbers, underscores, or hyphens.');
  }
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please provide a valid email address.');
  }
  const path = `admins/${cleanUid}`;
  try {
    await setDoc(doc(db, 'admins', cleanUid), {
      uid: cleanUid,
      email: cleanEmail,
      role: 'admin',
      createdAt: serverTimestamp(),
    });
    recordFirestoreWrite('sessionsAndAdmin', 256);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeAuthorizedAdmin(uid: string): Promise<void> {
  const path = `admins/${uid}`;
  try {
    await deleteDoc(doc(db, 'admins', uid));
    recordFirestoreDelete('sessionsAndAdmin');
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
