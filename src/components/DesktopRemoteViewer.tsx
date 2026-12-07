import {
  AlertCircle,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  PhoneOff,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  connectToDesktopSession,
  disconnectDesktopSession,
  formatDesktopId,
  sendDesktopInputWindow,
  setDesktopQualityMode,
  subscribeToDesktopChannel,
  type DesktopInputEntry,
  type DesktopQualityMode,
  type DesktopRemoteCommand,
  type DesktopSessionRecord,
} from '../lib/desktopSessions';
import { isQuotaExceededError } from '../lib/firebase';
import { markQuotaLimitReached } from '../lib/writeUnitTracker';

interface DesktopRemoteViewerProps {
  session: DesktopSessionRecord;
  adminEmail: string;
  onClose: () => void;
}

function getNormalizedImageCoords(
  img: HTMLImageElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = img.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  const naturalW = img.naturalWidth || rect.width;
  const naturalH = img.naturalHeight || rect.height;
  const elementRatio = rect.width / rect.height;
  const contentRatio = naturalW / naturalH;

  let renderW = rect.width;
  let renderH = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (contentRatio > elementRatio) {
    renderH = rect.width / contentRatio;
    offsetY = (rect.height - renderH) / 2;
  } else {
    renderW = rect.height * contentRatio;
    offsetX = (rect.width - renderW) / 2;
  }

  const localX = clientX - rect.left - offsetX;
  const localY = clientY - rect.top - offsetY;
  if (localX < 0 || localY < 0 || localX > renderW || localY > renderH) {
    return null;
  }

  return {
    x: Number(Math.min(1, Math.max(0, localX / renderW)).toFixed(4)),
    y: Number(Math.min(1, Math.max(0, localY / renderH)).toFixed(4)),
  };
}

function mapMouseButton(button: number): 'left' | 'right' | 'middle' | null {
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return null;
}

export function DesktopRemoteViewer({
  session,
  adminEmail,
  onClose,
}: DesktopRemoteViewerProps) {
  const [frameSrc, setFrameSrc] = useState<string>('');
  const [frameSeq, setFrameSeq] = useState(0);
  const [frameDims, setFrameDims] = useState<{ w: number; h: number } | null>(null);
  const [controlEnabled, setControlEnabled] = useState(true);
  const [qualityMode, setQualityMode] = useState<DesktopQualityMode>('hd');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [connecting, setConnecting] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  // Two-way clipboard state
  const [remoteClipboard, setRemoteClipboard] = useState<string>('');
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [showManualPaste, setShowManualPaste] = useState(false);
  const [manualPasteText, setManualPasteText] = useState('');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const pendingQueueRef = useRef<DesktopRemoteCommand[]>([]);
  const slidingWindowRef = useRef<DesktopInputEntry[]>([]);
  const inputSeqRef = useRef<number>(0);
  const flushTimerRef = useRef<number | null>(null);
  const flushingRef = useRef(false);
  const quotaPausedRef = useRef(false);
  const mouseDownRef = useRef(false);
  const lastMoveSentRef = useRef(0);
  const lastClipSeqRef = useRef(0);

  const showTempNotice = useCallback((msg: string) => {
    setClipboardNotice(msg);
    window.setTimeout(() => {
      setClipboardNotice((curr) => (curr === msg ? null : curr));
    }, 2600);
  }, []);

  const flushCommands = useCallback(async () => {
    if (quotaPausedRef.current || flushingRef.current || pendingQueueRef.current.length === 0) {
      return;
    }
    flushingRef.current = true;

    const batch = pendingQueueRef.current.splice(0, 50);
    inputSeqRef.current += 1;
    const nextSeq = inputSeqRef.current;

    // Keep sliding window compact (max 4 entries) so each write stays under 1 KiB (1 write unit)
    const windowEntries = slidingWindowRef.current;
    windowEntries.push({ seq: nextSeq, cmds: batch });
    while (windowEntries.length > 4) {
      windowEntries.shift();
    }

    try {
      await sendDesktopInputWindow(
        session.desktopId,
        session.deviceToken,
        nextSeq,
        windowEntries,
      );
    } catch (err) {
      if (isQuotaExceededError(err)) {
        markQuotaLimitReached();
        quotaPausedRef.current = true;
        pendingQueueRef.current = [];
        setErrorMsg(
          'Daily Firestore write quota exceeded. Quota resets at midnight Pacific Time, or upgrade the database in Firebase Console.',
        );
      }
    } finally {
      flushingRef.current = false;
      if (!quotaPausedRef.current && pendingQueueRef.current.length > 0) {
        flushTimerRef.current = window.setTimeout(() => {
          flushTimerRef.current = null;
          void flushCommands();
        }, 110);
      }
    }
  }, [session.desktopId, session.deviceToken]);

  const enqueueCommand = useCallback(
    (cmd: DesktopRemoteCommand, immediate = false) => {
      if (quotaPausedRef.current || !controlEnabled || !session.controlAllowed) return;

      const queue = pendingQueueRef.current;
      // Coalesce consecutive mouse moves
      if (cmd.t === 'mm' && queue.length > 0 && queue[queue.length - 1].t === 'mm') {
        queue[queue.length - 1] = cmd;
      } else if (cmd.t === 'txt' && queue.length > 0 && queue[queue.length - 1].t === 'txt') {
        // Coalesce consecutive typed characters into ONE ultra-fast Unicode SendInput call!
        const prev = queue[queue.length - 1] as { t: 'txt'; s: string };
        queue[queue.length - 1] = { t: 'txt', s: prev.s + cmd.s };
      } else {
        queue.push(cmd);
      }

      if (immediate) {
        if (flushTimerRef.current !== null) {
          window.clearTimeout(flushTimerRef.current);
          flushTimerRef.current = null;
        }
        void flushCommands();
        return;
      }

      if (flushTimerRef.current === null) {
        flushTimerRef.current = window.setTimeout(() => {
          flushTimerRef.current = null;
          void flushCommands();
        }, 110);
      }
    },
    [controlEnabled, session.controlAllowed, flushCommands],
  );

  useEffect(() => {
    let mounted = true;
    setConnecting(true);
    setErrorMsg(null);
    slidingWindowRef.current = [];
    lastClipSeqRef.current = 0;

    void connectToDesktopSession(session, adminEmail, 'hd')
      .then((initialSeq) => {
        if (!mounted) return;
        inputSeqRef.current = initialSeq;
      })
      .catch((err) => {
        if (!mounted) return;
        const msg = err instanceof Error ? err.message : 'Failed to connect to remote desktop.';
        if (isQuotaExceededError(err) || msg.toLowerCase().includes('quota') || msg.includes('40,000')) {
          markQuotaLimitReached();
          quotaPausedRef.current = true;
        }
        setErrorMsg(msg);
        setConnecting(false);
      });

    const unsub = subscribeToDesktopChannel(
      session.desktopId,
      session.deviceToken,
      (channel) => {
        if (!mounted) return;
        if (channel.frameData) {
          setFrameSrc(`data:image/jpeg;base64,${channel.frameData}`);
          setFrameSeq(channel.frameSeq);
          setFrameDims({ w: channel.frameWidth, h: channel.frameHeight });
          setConnecting(false);
        }

        if (channel.clipboardSeq > lastClipSeqRef.current) {
          const isInitialSync = lastClipSeqRef.current === 0;
          lastClipSeqRef.current = channel.clipboardSeq;
          if (channel.clipboardText) {
            setRemoteClipboard(channel.clipboardText);
            if (!isInitialSync) {
              navigator.clipboard
                ?.writeText(channel.clipboardText)
                .then(() => showTempNotice('Copied from remote PC to your clipboard!'))
                .catch(() => showTempNotice('Remote text ready — click "Copy Remote Text".'));
            }
          }
        }
      },
      (err) => {
        if (!mounted) return;
        setErrorMsg(err.message);
        setConnecting(false);
      },
    );

    return () => {
      mounted = false;
      unsub();
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
      }
      if (!quotaPausedRef.current) {
        void disconnectDesktopSession(session);
      }
    };
  }, [session.desktopId, session.deviceToken, adminEmail, showTempNotice]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleToggleQuality = async () => {
    const next: DesktopQualityMode = qualityMode === 'hd' ? 'balanced' : 'hd';
    setQualityMode(next);
    try {
      await setDesktopQualityMode(session.desktopId, session.deviceToken, next);
    } catch {
      // Ignore quality toggle race
    }
  };

  const handlePasteFromAdminClipboard = useCallback(async () => {
    if (!controlEnabled || !session.controlAllowed) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        setShowManualPaste(true);
        return;
      }
      enqueueCommand({ t: 'clip_paste', text: text.slice(0, 15000) }, true);
      showTempNotice('Pasted clipboard text into remote PC');
    } catch {
      setShowManualPaste(true);
    }
  }, [controlEnabled, session.controlAllowed, enqueueCommand, showTempNotice]);

  const handleCopyFromRemote = useCallback(() => {
    if (!controlEnabled || !session.controlAllowed) return;
    enqueueCommand({ t: 'clip_copy' }, true);
    showTempNotice('Copying selection from remote PC…');
  }, [controlEnabled, session.controlAllowed, enqueueCommand, showTempNotice]);

  const handleCopySyncedTextToLocal = async () => {
    if (!remoteClipboard) return;
    try {
      await navigator.clipboard.writeText(remoteClipboard);
      showTempNotice('Copied remote clipboard to your PC!');
    } catch {
      showTempNotice('Unable to access local clipboard.');
    }
  };

  const handleSendManualPaste = () => {
    if (!manualPasteText) return;
    enqueueCommand({ t: 'clip_paste', text: manualPasteText.slice(0, 15000) }, true);
    setManualPasteText('');
    setShowManualPaste(false);
    stageRef.current?.focus();
    showTempNotice('Pasted text into remote PC');
  };

  const handleToggleFullscreen = async () => {
    if (!containerRef.current) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await containerRef.current.requestFullscreen();
      }
    } catch {
      // Fullscreen may be blocked inside iframe
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    await disconnectDesktopSession(session);
    onClose();
  };

  const handleMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!imgRef.current || !controlEnabled || !session.controlAllowed) return;
    const now = performance.now();
    // Smooth drag moves (150ms), very light hover moves (450ms) since clicks include exact x/y
    const minInterval = mouseDownRef.current ? 150 : 450;
    if (now - lastMoveSentRef.current < minInterval) return;
    const coords = getNormalizedImageCoords(imgRef.current, e.clientX, e.clientY);
    if (!coords) return;
    lastMoveSentRef.current = now;
    enqueueCommand({ t: 'mm', x: coords.x, y: coords.y }, false);
  };

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    stageRef.current?.focus();
    mouseDownRef.current = true;
    if (!imgRef.current || !controlEnabled || !session.controlAllowed) return;
    const btn = mapMouseButton(e.button);
    if (!btn) return;
    const coords = getNormalizedImageCoords(imgRef.current, e.clientX, e.clientY);
    if (!coords) return;
    e.preventDefault();
    enqueueCommand({ t: 'md', b: btn, x: coords.x, y: coords.y }, true);
  };

  const handleMouseUp = (e: ReactMouseEvent<HTMLDivElement>) => {
    mouseDownRef.current = false;
    if (!imgRef.current || !controlEnabled || !session.controlAllowed) return;
    const btn = mapMouseButton(e.button);
    if (!btn) return;
    const coords = getNormalizedImageCoords(imgRef.current, e.clientX, e.clientY);
    if (!coords) return;
    e.preventDefault();
    enqueueCommand({ t: 'mu', b: btn, x: coords.x, y: coords.y }, true);
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (!controlEnabled || !session.controlAllowed) return;
    e.preventDefault();
    enqueueCommand({ t: 'mw', dy: Math.round(e.deltaY) }, false);
  };

  // Native paste event catches Ctrl+V even when navigator.clipboard.readText() isn't permitted
  const handleStagePaste = (e: ReactClipboardEvent<HTMLDivElement>) => {
    if (!controlEnabled || !session.controlAllowed) return;
    const text = e.clipboardData?.getData('text/plain');
    if (text) {
      e.preventDefault();
      enqueueCommand({ t: 'clip_paste', text: text.slice(0, 15000) }, true);
      showTempNotice('Pasted into remote PC');
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!controlEnabled || !session.controlAllowed) return;

    const isMod = e.ctrlKey || e.metaKey;
    const lowerKey = e.key.toLowerCase();

    // Two-way Copy (Ctrl+C) -> copies on remote PC AND pulls text back to Admin!
    if (isMod && !e.altKey && lowerKey === 'c') {
      e.preventDefault();
      enqueueCommand({ t: 'clip_copy' }, true);
      showTempNotice('Copying from remote PC…');
      return;
    }

    // Two-way Cut (Ctrl+X)
    if (isMod && !e.altKey && lowerKey === 'x') {
      e.preventDefault();
      enqueueCommand({ t: 'clip_cut' }, true);
      showTempNotice('Cutting from remote PC…');
      return;
    }

    // Two-way Paste (Ctrl+V) -> reads Admin clipboard and pastes on remote PC!
    if (isMod && !e.altKey && lowerKey === 'v') {
      e.preventDefault();
      void handlePasteFromAdminClipboard();
      return;
    }

    // Ultra-fast Unicode batch typing for normal printable characters (no Ctrl/Alt/Meta)
    if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
      e.preventDefault();
      enqueueCommand({ t: 'txt', s: e.key }, false);
      return;
    }

    // All non-printable / control / modifier / shortcut keys (Enter, Backspace, Arrows, Ctrl+A, etc.)
    e.preventDefault();
    enqueueCommand({ t: 'kd', c: e.code, k: e.key }, false);
  };

  const handleKeyUp = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!controlEnabled || !session.controlAllowed) return;

    const isMod = e.ctrlKey || e.metaKey;
    const lowerKey = e.key.toLowerCase();
    if (isMod && !e.altKey && (lowerKey === 'c' || lowerKey === 'v' || lowerKey === 'x')) {
      e.preventDefault();
      return;
    }

    // Printable characters were already sent as complete down+up via `txt`
    if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
      e.preventDefault();
      return;
    }

    e.preventDefault();
    enqueueCommand({ t: 'ku', c: e.code, k: e.key }, true);
  };

  const sendShortcut = (n: 'win' | 'esc' | 'alt_tab' | 'show_desktop' | 'task_mgr') => {
    stageRef.current?.focus();
    enqueueCommand({ t: 'sc', n }, true);
  };

  const canControl = controlEnabled && session.controlAllowed;

  return (
    <div
      ref={containerRef}
      className="bg-[#0F172A] border border-slate-800 rounded-2xl overflow-hidden shadow-lg"
    >
      {/* Top Toolbar */}
      <div className="px-4 py-3 bg-[#0B1120] border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                frameSrc ? 'bg-[#22C55E]' : 'bg-amber-400'
              }`}
            />
            <span className="text-sm font-semibold text-white">{session.machineName}</span>
          </div>
          <span className="text-xs font-mono text-slate-300 tabular-nums">
            ID: {formatDesktopId(session.desktopId)}
          </span>
          {frameDims && (
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {frameDims.w}×{frameDims.h} · #{frameSeq}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setControlEnabled((v) => !v)}
            disabled={!session.controlAllowed}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
              canControl
                ? 'bg-[#1D4ED8] text-white hover:bg-[#1E40AF]'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <MousePointer2 className="w-3.5 h-3.5" />
            {!session.controlAllowed
              ? 'Customer Disabled Control'
              : controlEnabled
                ? 'Control ON'
                : 'View-Only'}
          </button>

          <button
            type="button"
            onClick={() => void handleToggleQuality()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Switch between HD Sharp (up to 1080p native) and Balanced mode"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#38BDF8]" />
            {qualityMode === 'hd' ? 'HD Sharp' : 'Balanced'}
          </button>

          {canControl && (
            <div className="flex items-center gap-1.5 border-l border-slate-700 pl-2">
              <button
                type="button"
                onClick={() => void handlePasteFromAdminClipboard()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Paste text from your clipboard into the remote computer (Ctrl+V)"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Paste
              </button>

              <button
                type="button"
                onClick={handleCopyFromRemote}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Copy selected text from the remote computer (Ctrl+C)"
              >
                <ClipboardCopy className="w-3.5 h-3.5" />
                Copy
              </button>
            </div>
          )}

          {canControl && (
            <div className="hidden xl:flex items-center gap-1.5 border-l border-slate-700 pl-2">
              <button
                type="button"
                onClick={() => sendShortcut('win')}
                className="px-2 py-1 text-[11px] font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded cursor-pointer"
                title="Press Windows Start key"
              >
                Win
              </button>
              <button
                type="button"
                onClick={() => sendShortcut('alt_tab')}
                className="px-2 py-1 text-[11px] font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded cursor-pointer"
                title="Switch active window (Alt+Tab)"
              >
                Alt+Tab
              </button>
              <button
                type="button"
                onClick={() => sendShortcut('show_desktop')}
                className="px-2 py-1 text-[11px] font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded cursor-pointer"
                title="Show Desktop (Win+D)"
              >
                Desktop
              </button>
              <button
                type="button"
                onClick={() => sendShortcut('esc')}
                className="px-2 py-1 text-[11px] font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded cursor-pointer"
                title="Send Escape key"
              >
                Esc
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleToggleFullscreen}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={handleDisconnect}
            disabled={disconnecting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <PhoneOff className="w-3.5 h-3.5" />
            {disconnecting ? 'Disconnecting…' : 'Disconnect'}
          </button>
        </div>
      </div>

      {/* Optional Manual Paste Bar (shown when browser blocks automatic clipboard read) */}
      {showManualPaste && canControl && (
        <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={manualPasteText}
            onChange={(e) => setManualPasteText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSendManualPaste();
              }
            }}
            placeholder="Paste text here (Ctrl+V) and press Send to paste onto the remote PC…"
            className="flex-1 min-w-[220px] h-8 px-3 text-xs text-white bg-slate-800 border border-slate-700 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-[#3B82F6]"
          />
          <button
            type="button"
            onClick={handleSendManualPaste}
            disabled={!manualPasteText}
            className="px-3 py-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-50 cursor-pointer"
          >
            Paste on Remote
          </button>
          <button
            type="button"
            onClick={() => setShowManualPaste(false)}
            className="px-2.5 py-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Live Desktop Stage */}
      <div
        ref={stageRef}
        tabIndex={0}
        onMouseMove={handleMouseMove}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onWheel={handleWheel}
        onPaste={handleStagePaste}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onContextMenu={(e) => e.preventDefault()}
        className={`relative w-full bg-black flex items-center justify-center select-none outline-none ${
          isFullscreen ? 'h-[calc(100vh-92px)]' : 'aspect-video max-h-[76vh]'
        } ${canControl ? 'cursor-crosshair' : 'cursor-default'}`}
      >
        {frameSrc ? (
          <img
            ref={imgRef}
            src={frameSrc}
            alt={`Live desktop of ${session.machineName}`}
            draggable={false}
            className="w-full h-full object-contain pointer-events-none"
          />
        ) : (
          <div className="flex flex-col items-center justify-center text-center px-6 py-12 space-y-3">
            {errorMsg ? (
              <>
                <AlertCircle className="w-10 h-10 text-red-400" />
                <p className="text-sm font-semibold text-white">Connection Error</p>
                <p className="text-xs text-slate-400 max-w-md">{errorMsg}</p>
              </>
            ) : connecting ? (
              <>
                <Loader2 className="w-9 h-9 text-[#3B82F6] animate-spin" />
                <p className="text-sm font-semibold text-white">
                  Connecting to {session.machineName} ({formatDesktopId(session.desktopId)})…
                </p>
                <p className="text-xs text-slate-400 max-w-md">
                  Waiting for the first live HD desktop frame from MyRemote Desktop.
                </p>
              </>
            ) : (
              <>
                <Monitor className="w-10 h-10 text-slate-500" />
                <p className="text-sm text-slate-300">No desktop frame received yet.</p>
              </>
            )}
          </div>
        )}
      </div>

      {/* Bottom Status & Remote Clipboard Strip */}
      <div className="px-4 py-2.5 bg-[#0B1120] border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <Keyboard className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span>
            {clipboardNotice ? (
              <span className="text-[#4ADE80] font-medium">{clipboardNotice}</span>
            ) : canControl ? (
              'Click inside the screen to type fast. Ctrl+C / Ctrl+V sync clipboard both ways.'
            ) : (
              'View-only mode active. Toggle Control ON to send mouse and keyboard input.'
            )}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {remoteClipboard && (
            <button
              type="button"
              onClick={() => void handleCopySyncedTextToLocal()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
              title={`Remote clipboard: ${remoteClipboard.slice(0, 120)}`}
            >
              <Check className="w-3 h-3 text-[#4ADE80]" />
              Copy Remote Text ({remoteClipboard.length} chars)
            </button>
          )}
          <div className="flex items-center gap-1.5 text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-[#22C55E]" />
            <span>HD Remote Desktop</span>
          </div>
        </div>
      </div>
    </div>
  );
}
