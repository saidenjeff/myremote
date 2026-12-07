import { doc, getDoc } from 'firebase/firestore';
import { db, firebaseProjectId, firestoreDatabaseId } from './firebase';

export const DAILY_WRITE_UNIT_LIMIT = 40_000;

export type WriteUnitCategory = 'desktopFrames' | 'desktopControl' | 'sessionsAndAdmin';

export interface WriteUnitBreakdown {
  desktopFrames: number;
  desktopControl: number;
  sessionsAndAdmin: number;
  manualOffset: number;
}

export interface WriteUnitSnapshot {
  dateKey: string;
  usedUnits: number;
  limitUnits: number;
  remainingUnits: number;
  percentUsed: number;
  unitsPerMinute: number;
  quotaExhausted: boolean;
  breakdown: WriteUnitBreakdown;
  lastUpdatedMs: number;
}

interface StoredDailyState {
  dateKey: string;
  usedUnits: number;
  quotaExhausted: boolean;
  breakdown: WriteUnitBreakdown;
  lastUpdatedMs: number;
}

const STORAGE_KEY = 'myremote_firestore_write_units_v1';

const listeners = new Set<(snap: WriteUnitSnapshot) => void>();
const recentEvents: Array<{ ts: number; units: number }> = [];

/**
 * Returns the current date string (YYYY-MM-DD) in Pacific Time (America/Los_Angeles),
 * matching Firestore's exact midnight Pacific daily quota reset boundary.
 */
export function getPacificDateKey(now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * Returns a human-readable countdown until the next Midnight Pacific Time quota reset.
 */
export function getTimeUntilPacificMidnight(now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(now);

    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const minutesLeft = Math.max(1, 24 * 60 - (h * 60 + m));
    const hours = Math.floor(minutesLeft / 60);
    const mins = minutesLeft % 60;
    return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
  } catch {
    return 'Midnight PT';
  }
}

export function getFirestoreUsageConsoleUrl(): string {
  const project = firebaseProjectId || 'gen-lang-client-0160626284';
  const dbId = firestoreDatabaseId || '(default)';
  return `https://console.firebase.google.com/project/${encodeURIComponent(project)}/firestore/databases/${encodeURIComponent(dbId)}/usage`;
}

function createFreshState(dateKey: string): StoredDailyState {
  return {
    dateKey,
    usedUnits: 0,
    quotaExhausted: false,
    breakdown: {
      desktopFrames: 0,
      desktopControl: 0,
      sessionsAndAdmin: 0,
      manualOffset: 0,
    },
    lastUpdatedMs: Date.now(),
  };
}

function loadState(): StoredDailyState {
  const today = getPacificDateKey();
  if (typeof window === 'undefined') return createFreshState(today);

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createFreshState(today);
    const parsed = JSON.parse(raw) as Partial<StoredDailyState>;
    if (!parsed || parsed.dateKey !== today) {
      return createFreshState(today);
    }
    const breakdown: WriteUnitBreakdown = {
      desktopFrames: Math.max(0, Math.round(Number(parsed.breakdown?.desktopFrames || 0))),
      desktopControl: Math.max(0, Math.round(Number(parsed.breakdown?.desktopControl || 0))),
      sessionsAndAdmin: Math.max(0, Math.round(Number(parsed.breakdown?.sessionsAndAdmin || 0))),
      manualOffset: Math.max(0, Math.round(Number(parsed.breakdown?.manualOffset || 0))),
    };
    const usedUnits = Math.max(
      0,
      Math.round(
        Number(
          parsed.usedUnits ??
            breakdown.desktopFrames +
              breakdown.desktopControl +
              breakdown.sessionsAndAdmin +
              breakdown.manualOffset,
        ),
      ),
    );
    return {
      dateKey: today,
      usedUnits,
      quotaExhausted: Boolean(parsed.quotaExhausted),
      breakdown,
      lastUpdatedMs: Number(parsed.lastUpdatedMs || Date.now()),
    };
  } catch {
    return createFreshState(today);
  }
}

let state: StoredDailyState = loadState();

function persistState(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

function pruneRecentEvents(nowMs: number): number {
  const cutoff = nowMs - 60_000;
  while (recentEvents.length > 0 && recentEvents[0].ts < cutoff) {
    recentEvents.shift();
  }
  let sum = 0;
  for (let i = 0; i < recentEvents.length; i++) {
    sum += recentEvents[i].units;
  }
  return sum;
}

function ensureTodayState(): void {
  const today = getPacificDateKey();
  if (state.dateKey !== today) {
    state = createFreshState(today);
    recentEvents.length = 0;
    persistState();
  }
}

function buildSnapshot(): WriteUnitSnapshot {
  ensureTodayState();
  const nowMs = Date.now();
  const unitsPerMinute = pruneRecentEvents(nowMs);
  const displayedUsed = state.quotaExhausted
    ? Math.max(state.usedUnits, DAILY_WRITE_UNIT_LIMIT)
    : state.usedUnits;
  const remainingUnits = Math.max(0, DAILY_WRITE_UNIT_LIMIT - displayedUsed);
  const percentUsed = Math.min(100, Number(((displayedUsed / DAILY_WRITE_UNIT_LIMIT) * 100).toFixed(1)));

  return {
    dateKey: state.dateKey,
    usedUnits: displayedUsed,
    limitUnits: DAILY_WRITE_UNIT_LIMIT,
    remainingUnits,
    percentUsed,
    unitsPerMinute,
    quotaExhausted: state.quotaExhausted || displayedUsed >= DAILY_WRITE_UNIT_LIMIT,
    breakdown: { ...state.breakdown },
    lastUpdatedMs: state.lastUpdatedMs,
  };
}

function emit(): void {
  const snap = buildSnapshot();
  for (const listener of listeners) {
    try {
      listener(snap);
    } catch {
      // Ignore listener errors
    }
  }
}

/**
 * Estimates Firestore Enterprise write units billed for a document write.
 * Firestore Enterprise bills 1 write unit per 1 KiB (1,024 bytes) of document size
 * (minimum 1 write unit per write/delete).
 */
export function estimateFirestoreWriteUnits(payloadOrBytes?: unknown): number {
  if (typeof payloadOrBytes === 'number' && Number.isFinite(payloadOrBytes)) {
    return Math.max(1, Math.ceil((Math.max(0, payloadOrBytes) + 256) / 1024));
  }
  if (typeof payloadOrBytes === 'string') {
    return Math.max(1, Math.ceil((payloadOrBytes.length + 256) / 1024));
  }
  if (payloadOrBytes && typeof payloadOrBytes === 'object') {
    try {
      const byteLen = new Blob([JSON.stringify(payloadOrBytes)]).size;
      return Math.max(1, Math.ceil((byteLen + 256) / 1024));
    } catch {
      return 1;
    }
  }
  return 1;
}

/**
 * Records a Firestore write operation in the local real-time meter (consumes 0 Firestore writes!).
 */
export function recordFirestoreWrite(
  category: WriteUnitCategory,
  payloadOrBytes?: unknown,
): number {
  ensureTodayState();
  const units = estimateFirestoreWriteUnits(payloadOrBytes);
  const nowMs = Date.now();

  state.usedUnits += units;
  state.breakdown[category] += units;
  state.lastUpdatedMs = nowMs;
  recentEvents.push({ ts: nowMs, units });

  persistState();
  emit();
  return units;
}

/**
 * Records a Firestore delete operation (billed as 1 write unit per deleted document).
 */
export function recordFirestoreDelete(category: WriteUnitCategory = 'sessionsAndAdmin'): number {
  return recordFirestoreWrite(category, 1);
}

/**
 * Flags the daily meter as having hit the 40,000 unit free-tier cap when Firestore returns resource-exhausted.
 */
export function markQuotaLimitReached(): void {
  ensureTodayState();
  if (!state.quotaExhausted) {
    state.quotaExhausted = true;
    state.usedUnits = Math.max(state.usedUnits, DAILY_WRITE_UNIT_LIMIT);
    state.lastUpdatedMs = Date.now();
    persistState();
    emit();
  }
}

/**
 * Allows an admin to synchronize the live meter with the exact number shown in Firebase Console Usage
 * (or reset to 0). Subsequent live writes continue adding cleanly on top of this synced baseline.
 */
export function calibrateDailyWriteUnits(actualUsedToday: number): void {
  const today = getPacificDateKey();
  const cleanValue = Math.max(0, Math.min(1_000_000, Math.round(actualUsedToday)));
  state = {
    dateKey: today,
    usedUnits: cleanValue,
    quotaExhausted: cleanValue >= DAILY_WRITE_UNIT_LIMIT,
    breakdown: {
      desktopFrames: 0,
      desktopControl: 0,
      sessionsAndAdmin: 0,
      manualOffset: cleanValue,
    },
    lastUpdatedMs: Date.now(),
  };
  recentEvents.length = 0;
  persistState();
  emit();
}

export function getWriteUnitSnapshot(): WriteUnitSnapshot {
  return buildSnapshot();
}

export function subscribeToWriteUnits(listener: (snap: WriteUnitSnapshot) => void): () => void {
  listeners.add(listener);
  listener(buildSnapshot());
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Raises local daily counters to at least the activity observed directly inside
 * today's Firestore documents (strictly read-only, 0 write units consumed).
 */
function applyObservedFloor(observed: {
  desktopFrames: number;
  desktopControl: number;
  sessionsAndAdmin: number;
}): void {
  ensureTodayState();
  let changed = false;

  if (observed.desktopFrames > state.breakdown.desktopFrames) {
    state.breakdown.desktopFrames = observed.desktopFrames;
    changed = true;
  }
  if (observed.desktopControl > state.breakdown.desktopControl) {
    state.breakdown.desktopControl = observed.desktopControl;
    changed = true;
  }
  if (observed.sessionsAndAdmin > state.breakdown.sessionsAndAdmin) {
    state.breakdown.sessionsAndAdmin = observed.sessionsAndAdmin;
    changed = true;
  }

  const summed =
    state.breakdown.desktopFrames +
    state.breakdown.desktopControl +
    state.breakdown.sessionsAndAdmin +
    state.breakdown.manualOffset;

  if (summed > state.usedUnits) {
    state.usedUnits = summed;
    changed = true;
  }
  if (state.usedUnits >= DAILY_WRITE_UNIT_LIMIT && !state.quotaExhausted) {
    state.quotaExhausted = true;
    changed = true;
  }

  if (changed) {
    state.lastUpdatedMs = Date.now();
    persistState();
    emit();
  }
}

interface HydratableDesktopSession {
  desktopId: string;
  deviceToken: string;
  lastHeartbeatMs: number;
  createdAt: { toMillis: () => number } | null;
  updatedAt: { toMillis: () => number } | null;
}

interface HydratableBrowserSession {
  createdAt: { toMillis: () => number } | null;
  updatedAt: { toMillis: () => number } | null;
}

/**
 * Read-only scan of today's existing Firestore desktop channels & sessions to
 * backfill estimated write units that happened before this Admin tab was opened.
 * Performs 0 Firestore writes and bounds reads to at most 10 active PCs.
 */
export async function hydrateTodayUsageFromFirestore(
  desktopSessions: HydratableDesktopSession[],
  browserSessions: HydratableBrowserSession[],
): Promise<void> {
  const todayKey = getPacificDateKey();
  const isTodayMs = (ms: number): boolean => ms > 0 && getPacificDateKey(new Date(ms)) === todayKey;

  let observedFrames = 0;
  let observedControl = 0;
  let observedSessions = 0;

  // 1. Browser screen-sharing sessions created/updated today (already loaded — 0 extra reads)
  for (const s of browserSessions) {
    const createdMs = s.createdAt ? s.createdAt.toMillis() : 0;
    const updatedMs = s.updatedAt ? s.updatedAt.toMillis() : 0;
    if (isTodayMs(createdMs) || isTodayMs(updatedMs)) {
      observedSessions += 15; // session doc + SDP offer/answer + ICE candidates + logs
    }
  }

  // 2. Desktop apps active today (bounded to 10 devices to stay read-efficient)
  const todayDesktops = desktopSessions
    .filter((d) => {
      const hb = d.lastHeartbeatMs || 0;
      const upd = d.updatedAt ? d.updatedAt.toMillis() : 0;
      return isTodayMs(hb) || isTodayMs(upd);
    })
    .slice(0, 10);

  await Promise.allSettled(
    todayDesktops.map(async (d) => {
      const createdMs = d.createdAt ? d.createdAt.toMillis() : 0;
      const hbMs = d.lastHeartbeatMs || (d.updatedAt ? d.updatedAt.toMillis() : 0);
      if (hbMs > 0) {
        const startMs = isTodayMs(createdMs) ? createdMs : hbMs - 10 * 60_000;
        const activeMins = Math.max(2, Math.min(720, Math.round(Math.max(0, hbMs - startMs) / 60_000)));
        observedControl += activeMins;
      }

      if (!d.deviceToken) return;

      const [channelRes, inputRes] = await Promise.allSettled([
        getDoc(doc(db, 'desktop_sessions', d.desktopId, 'channels', d.deviceToken)),
        getDoc(doc(db, 'desktop_sessions', d.desktopId, 'channels', d.deviceToken, 'control', 'input')),
      ]);

      if (channelRes.status === 'fulfilled' && channelRes.value.exists()) {
        const ch = channelRes.value.data();
        const frameUpdatedMs = Number(ch.frameUpdatedMs || 0);
        const updatedMs = Number(ch.updatedMs || 0);
        if (isTodayMs(frameUpdatedMs) || isTodayMs(updatedMs)) {
          const frameSeq = Math.max(0, Number(ch.frameSeq || 0));
          const frameLen = typeof ch.frameData === 'string' ? ch.frameData.length : 0;
          if (frameSeq > 0) {
            // Firestore Enterprise bills ~1 write unit per 1 KiB of full document size
            const estimatedDocBytes = Math.max(frameLen, 75_000) + 512;
            const unitsPerFrame = Math.max(1, Math.ceil(estimatedDocBytes / 1024));
            observedFrames += frameSeq * unitsPerFrame;
          }
          observedControl += Math.max(0, Number(ch.clipboardSeq || 0));
          observedControl += Math.max(0, Number(ch.commandSeq || 0));
        }
      }

      if (inputRes.status === 'fulfilled' && inputRes.value.exists()) {
        const inp = inputRes.value.data();
        const inpUpdatedMs = Number(inp.updatedMs || 0);
        if (isTodayMs(inpUpdatedMs)) {
          observedControl += Math.max(0, Number(inp.seq || 0));
        }
      }
    }),
  );

  applyObservedFloor({
    desktopFrames: observedFrames,
    desktopControl: observedControl,
    sessionsAndAdmin: observedSessions,
  });
}

// Keep multiple open admin tabs synchronized in real time via localStorage storage events
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      state = loadState();
      emit();
    }
  });
  window.addEventListener('myremote:firestore-quota-exceeded', () => {
    markQuotaLimitReached();
  });
}
