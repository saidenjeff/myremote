import { AlertTriangle, Clock, Database, ExternalLink, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { FIRESTORE_UPGRADE_URL } from '../lib/firebase';
import {
  DAILY_WRITE_UNIT_LIMIT,
  calibrateDailyWriteUnits,
  getFirestoreUsageConsoleUrl,
  getTimeUntilPacificMidnight,
  getWriteUnitSnapshot,
  subscribeToWriteUnits,
  type WriteUnitSnapshot,
} from '../lib/writeUnitTracker';

export function LiveWriteUnitCard() {
  const [snapshot, setSnapshot] = useState<WriteUnitSnapshot>(() => getWriteUnitSnapshot());
  const [resetIn, setResetIn] = useState<string>(() => getTimeUntilPacificMidnight());
  const [showSyncForm, setShowSyncForm] = useState(false);
  const [syncInput, setSyncInput] = useState('');

  useEffect(() => {
    const unsubscribe = subscribeToWriteUnits((next) => {
      setSnapshot(next);
    });
    // Refresh rolling 60s units/min rate and Midnight PT countdown every 2 seconds
    const timer = window.setInterval(() => {
      setSnapshot(getWriteUnitSnapshot());
      setResetIn(getTimeUntilPacificMidnight());
    }, 2000);

    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, []);

  const usageConsoleUrl = getFirestoreUsageConsoleUrl();
  const isCritical = snapshot.quotaExhausted || snapshot.percentUsed >= 85;
  const isWarning = !isCritical && snapshot.percentUsed >= 60;

  const barColorClass = isCritical
    ? 'bg-[#DC2626]'
    : isWarning
      ? 'bg-[#D97706]'
      : 'bg-[#16A34A]';

  const valueColorClass = isCritical
    ? 'text-[#DC2626]'
    : isWarning
      ? 'text-[#B45309]'
      : 'text-[#0F172A]';

  const handleOpenSync = () => {
    setSyncInput(String(snapshot.usedUnits));
    setShowSyncForm((v) => !v);
  };

  const handleApplySync = (e: FormEvent) => {
    e.preventDefault();
    const parsed = Number(syncInput.replace(/,/g, '').trim());
    if (!Number.isFinite(parsed) || parsed < 0) return;
    calibrateDailyWriteUnits(parsed);
    setShowSyncForm(false);
  };

  const handleResetCounter = () => {
    calibrateDailyWriteUnits(0);
    setShowSyncForm(false);
  };

  return (
    <section
      aria-label="Live Firestore Daily Write Units"
      className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5"
    >
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
              isCritical
                ? 'bg-red-50 text-[#DC2626]'
                : isWarning
                  ? 'bg-amber-50 text-[#D97706]'
                  : 'bg-blue-50 text-[#1D4ED8]'
            }`}
          >
            {isCritical ? (
              <AlertTriangle className="w-4 h-4" />
            ) : (
              <Database className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[#0F172A]">
                Estimated Firestore Write Units Today
              </h2>
              <span className="text-[11px] font-mono font-medium text-slate-500">
                {snapshot.dateKey} (PT)
              </span>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mt-1">
              <p className={`text-2xl font-bold tracking-tight font-mono tabular-nums ${valueColorClass}`}>
                {snapshot.usedUnits.toLocaleString()}{' '}
                <span className="text-sm font-medium text-slate-400">
                  / {DAILY_WRITE_UNIT_LIMIT.toLocaleString()} units
                </span>
              </p>
              <span className="text-xs font-mono font-semibold text-slate-600 tabular-nums">
                {snapshot.percentUsed.toFixed(1)}% used
              </span>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {snapshot.remainingUnits.toLocaleString()} left
              </span>
              <span
                className={`text-xs font-mono font-medium tabular-nums ${
                  snapshot.unitsPerMinute > 0 ? 'text-[#1D4ED8]' : 'text-slate-400'
                }`}
              >
                {snapshot.unitsPerMinute.toLocaleString()} units/min
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleOpenSync}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
            title="Sync with your exact number from Firebase Console Usage"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
            Sync Count
          </button>
          <a
            href={usageConsoleUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] bg-blue-50/70 border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors whitespace-nowrap"
          >
            <span>Firebase Usage</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          {snapshot.quotaExhausted && (
            <a
              href={FIRESTORE_UPGRADE_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded-lg transition-colors whitespace-nowrap"
            >
              Upgrade DB
            </a>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div
        role="progressbar"
        aria-valuenow={snapshot.usedUnits}
        aria-valuemin={0}
        aria-valuemax={DAILY_WRITE_UNIT_LIMIT}
        aria-label="Daily Firestore write unit usage"
        className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden"
      >
        <div
          className={`h-full transition-all duration-300 ${barColorClass}`}
          style={{ width: `${Math.min(100, Math.max(snapshot.usedUnits > 0 ? 0.5 : 0, snapshot.percentUsed))}%` }}
        />
      </div>

      {snapshot.quotaExhausted && (
        <div
          role="status"
          className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            Daily 40,000 free-tier write limit reached. Automatic writes are paused until{' '}
            <strong>Midnight Pacific Time</strong> (in {resetIn}).
          </span>
          <a
            href={FIRESTORE_UPGRADE_URL}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-[#DC2626] hover:underline whitespace-nowrap"
          >
            Upgrade Database in Firebase Console
          </a>
        </div>
      )}

      {/* Breakdown & Reset Timer */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
          <span>
            Frames: <strong className="text-slate-700">{snapshot.breakdown.desktopFrames.toLocaleString()}</strong>
          </span>
          <span>
            Control &amp; Heartbeats:{' '}
            <strong className="text-slate-700">{snapshot.breakdown.desktopControl.toLocaleString()}</strong>
          </span>
          <span>
            Sessions &amp; Admin:{' '}
            <strong className="text-slate-700">{snapshot.breakdown.sessionsAndAdmin.toLocaleString()}</strong>
          </span>
          {snapshot.breakdown.manualOffset > 0 && (
            <span>
              Synced Baseline:{' '}
              <strong className="text-slate-700">{snapshot.breakdown.manualOffset.toLocaleString()}</strong>
            </span>
          )}
        </div>

        <div className="inline-flex items-center gap-1.5 text-slate-500 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 text-slate-400" />
          <span>Resets in {resetIn} (Midnight PT)</span>
        </div>
      </div>

      <p className="text-[11px] text-slate-400 leading-relaxed">
        Estimated live from today’s active channels and panel writes (Firebase does not expose the
        exact Google Cloud billing counter to browsers — click <strong>Firebase Usage</strong> to
        check the exact server count and <strong>Sync Count</strong> to match it).
      </p>

      {/* Optional Sync / Calibrate Bar */}
      {showSyncForm && (
        <form
          onSubmit={handleApplySync}
          className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2.5"
        >
          <label htmlFor="sync-write-units" className="text-xs text-slate-600">
            Exact units from Firebase Usage:
          </label>
          <input
            id="sync-write-units"
            type="number"
            min={0}
            max={1000000}
            value={syncInput}
            onChange={(e) => setSyncInput(e.target.value)}
            className="h-8 w-32 px-2.5 text-xs font-mono text-[#0F172A] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
          />
          <button
            type="submit"
            className="h-8 px-3 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors cursor-pointer"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => {
              calibrateDailyWriteUnits(DAILY_WRITE_UNIT_LIMIT);
              setShowSyncForm(false);
            }}
            className="h-8 px-2.5 text-xs font-medium text-[#DC2626] bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors cursor-pointer"
          >
            Mark 40,000 (Full)
          </button>
          <button
            type="button"
            onClick={handleResetCounter}
            className="h-8 inline-flex items-center gap-1 px-2.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Reset to 0
          </button>
          <button
            type="button"
            onClick={() => setShowSyncForm(false)}
            className="h-8 px-2 text-xs text-slate-500 hover:text-slate-700 cursor-pointer"
          >
            Cancel
          </button>
        </form>
      )}
    </section>
  );
}
