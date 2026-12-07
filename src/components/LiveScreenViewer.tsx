import {
  AlertCircle,
  Keyboard,
  Maximize2,
  Minimize2,
  MonitorOff,
  MousePointer2,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  getNormalizedVideoCoords,
  mapMouseButton,
  type ControlGrantState,
} from '../lib/remoteControl';
import { logSessionEvent, updateSessionByAdmin } from '../lib/sessions';
import { AdminScreenViewer } from '../lib/signaling';
import type { ConnectionStatus, ScreenSession } from '../lib/types';

interface LiveScreenViewerProps {
  session: ScreenSession;
  adminUid: string;
  adminEmail: string;
  onCloseViewer: () => void;
  onTerminateSession: (session: ScreenSession) => Promise<void>;
}

const MOUSE_MOVE_THROTTLE_MS = 18;

export function LiveScreenViewer({
  session,
  adminUid,
  adminEmail,
  onCloseViewer,
  onTerminateSession,
}: LiveScreenViewerProps) {
  const [connectionState, setConnectionState] = useState<ConnectionStatus>('connecting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hasStream, setHasStream] = useState(false);
  const [streamResolution, setStreamResolution] = useState<string>(session.screenResolution);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [attemptCount, setAttemptCount] = useState(0);
  const [terminating, setTerminating] = useState(false);

  // Remote mouse & keyboard control state
  const [dataChannelOpen, setDataChannelOpen] = useState(false);
  const [controlState, setControlState] = useState<ControlGrantState>('idle');
  const [customerAgentConnected, setCustomerAgentConnected] = useState(false);
  const [controlNotice, setControlNotice] = useState<string | null>(null);
  const [surfaceFocused, setSurfaceFocused] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoSurfaceRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const viewerRef = useRef<AdminScreenViewer | null>(null);
  const lastMoveSentRef = useRef(0);

  const isControlActive = dataChannelOpen && controlState === 'granted';

  const connectToSession = useCallback(() => {
    setErrorMsg(null);
    setHasStream(false);
    setConnectionState('connecting');
    setDataChannelOpen(false);
    setControlState('idle');
    setCustomerAgentConnected(false);
    setControlNotice(null);

    if (viewerRef.current) {
      void viewerRef.current.disconnect(false);
      viewerRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    const viewer = new AdminScreenViewer({
      sessionId: session.sessionId,
      sessionToken: session.sessionToken,
      transport: session.signalingTransport,
      callbacks: {
        onRemoteStream: (stream) => {
          setHasStream(true);
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            void videoRef.current.play().catch((err) => {
              console.warn('Autoplay note:', err);
            });
          }
        },
        onConnectionStateChange: (nextState) => {
          setConnectionState(nextState);
          if (nextState === 'connected') {
            void updateSessionByAdmin(session.sessionId, {
              status: 'active',
              connectionStatus: 'connected',
              authorizedAdminUid: adminUid,
              authorizedAdminEmail: adminEmail,
            });
            void logSessionEvent({
              sessionId: session.sessionId,
              event: 'admin_connected',
              actorRole: 'admin',
              actorId: adminUid,
              details: `Administrator ${adminEmail} connected to live screen stream`,
            }).catch(() => undefined);
          } else if (nextState === 'connecting') {
            void updateSessionByAdmin(session.sessionId, {
              connectionStatus: 'connecting',
              authorizedAdminUid: adminUid,
              authorizedAdminEmail: adminEmail,
            }).catch(() => undefined);
          } else if (nextState === 'failed') {
            void updateSessionByAdmin(session.sessionId, {
              connectionStatus: 'failed',
            }).catch(() => undefined);
            void logSessionEvent({
              sessionId: session.sessionId,
              event: 'connection_failed',
              actorRole: 'admin',
              actorId: adminUid,
              details: 'WebRTC peer connection failed or timed out',
            }).catch(() => undefined);
          }
        },
        onControlChannelStateChange: (open) => {
          setDataChannelOpen(open);
          if (!open) {
            setControlState('idle');
            setCustomerAgentConnected(false);
          }
        },
        onControlMessage: (msg) => {
          if (msg.type === 'agent_status') {
            setCustomerAgentConnected(msg.agentConnected);
            return;
          }
          if (msg.type === 'control_status') {
            setCustomerAgentConnected(msg.agentConnected);
            if (msg.granted) {
              setControlState('granted');
              setControlNotice(
                msg.agentConnected
                  ? 'Mouse and keyboard control active. Click the screen to send keyboard input.'
                  : 'Customer approved control, but their Windows Desktop Control Agent is not paired yet.',
              );
              setTimeout(() => videoSurfaceRef.current?.focus(), 50);
            } else {
              setControlState(msg.reason === 'denied' ? 'denied' : 'idle');
              setControlNotice(
                msg.reason === 'denied'
                  ? 'Customer declined the remote control request.'
                  : msg.reason === 'revoked'
                    ? 'Customer revoked remote control.'
                    : null,
              );
            }
          }
        },
        onCustomerDisconnected: () => {
          setConnectionState('disconnected');
          setHasStream(false);
          setDataChannelOpen(false);
          setControlState('idle');
          if (videoRef.current) {
            videoRef.current.srcObject = null;
          }
          setErrorMsg('The customer stopped sharing their screen.');
        },
        onError: (message) => {
          setErrorMsg(message);
        },
      },
    });

    viewerRef.current = viewer;
    void viewer.connect().catch((err) => {
      setConnectionState('failed');
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start WebRTC viewer.');
    });
  }, [session.sessionId, session.sessionToken, session.signalingTransport, adminUid, adminEmail]);

  useEffect(() => {
    connectToSession();

    return () => {
      if (viewerRef.current) {
        void viewerRef.current.disconnect(false);
        viewerRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [connectToSession, attemptCount]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const handleRequestControl = () => {
    if (!viewerRef.current || !dataChannelOpen) return;
    setControlNotice('Waiting for customer to approve mouse & keyboard control…');
    setControlState('requested');
    viewerRef.current.sendControlMessage({
      type: 'control_request',
      adminEmail: adminEmail || 'Administrator',
    });
  };

  const handleReleaseControl = () => {
    if (viewerRef.current && dataChannelOpen) {
      viewerRef.current.sendControlMessage({ type: 'control_release' });
    }
    setControlState('idle');
    setControlNotice('Remote control released.');
  };

  const handleMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!isControlActive || !videoRef.current || !viewerRef.current) return;
    const now = performance.now();
    if (now - lastMoveSentRef.current < MOUSE_MOVE_THROTTLE_MS) return;
    const coords = getNormalizedVideoCoords(videoRef.current, e.clientX, e.clientY);
    if (!coords) return;
    lastMoveSentRef.current = now;
    viewerRef.current.sendControlMessage({
      type: 'mouse_move',
      x: coords.x,
      y: coords.y,
    });
  };

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!isControlActive || !videoRef.current || !viewerRef.current) return;
    e.preventDefault();
    videoSurfaceRef.current?.focus();
    const button = mapMouseButton(e.button);
    if (!button) return;
    const coords = getNormalizedVideoCoords(videoRef.current, e.clientX, e.clientY);
    if (!coords) return;
    viewerRef.current.sendControlMessage({
      type: 'mouse_down',
      button,
      x: coords.x,
      y: coords.y,
    });
  };

  const handleMouseUp = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!isControlActive || !videoRef.current || !viewerRef.current) return;
    e.preventDefault();
    const button = mapMouseButton(e.button);
    if (!button) return;
    const coords = getNormalizedVideoCoords(videoRef.current, e.clientX, e.clientY);
    if (!coords) return;
    viewerRef.current.sendControlMessage({
      type: 'mouse_up',
      button,
      x: coords.x,
      y: coords.y,
    });
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (!isControlActive || !viewerRef.current) return;
    e.preventDefault();
    viewerRef.current.sendControlMessage({
      type: 'mouse_wheel',
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isControlActive || !viewerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    viewerRef.current.sendControlMessage({
      type: 'key_down',
      key: e.key,
      code: e.code,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      metaKey: e.metaKey,
    });
  };

  const handleKeyUp = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isControlActive || !viewerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    viewerRef.current.sendControlMessage({
      type: 'key_up',
      key: e.key,
      code: e.code,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      metaKey: e.metaKey,
    });
  };

  const handleToggleFullscreen = async () => {
    if (!containerRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await containerRef.current.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be restricted in nested iframes
    }
  };

  const handleTerminate = async () => {
    setTerminating(true);
    if (viewerRef.current) {
      await viewerRef.current.disconnect(true);
      viewerRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    await onTerminateSession(session);
    setTerminating(false);
    onCloseViewer();
  };

  const handleCloseLocalViewer = async () => {
    if (viewerRef.current) {
      if (isControlActive) {
        viewerRef.current.sendControlMessage({ type: 'control_release' });
      }
      await viewerRef.current.disconnect(false);
      viewerRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (session.status !== 'disconnected') {
      await updateSessionByAdmin(session.sessionId, {
        status: 'waiting',
        connectionStatus: 'pending',
      }).catch(() => undefined);
    }
    onCloseViewer();
  };

  const statusMeta = (() => {
    switch (connectionState) {
      case 'connected':
        return { text: 'Live Stream Connected', dot: 'bg-[#16A34A]', color: 'text-[#16A34A]', live: true };
      case 'connecting':
        return { text: 'Connecting via WebRTC…', dot: 'bg-[#D97706]', color: 'text-[#D97706]', live: true };
      case 'failed':
        return { text: 'Connection Failed', dot: 'bg-[#DC2626]', color: 'text-[#DC2626]', live: false };
      case 'disconnected':
        return { text: 'Disconnected', dot: 'bg-slate-400', color: 'text-slate-500', live: false };
      default:
        return { text: 'Pending', dot: 'bg-slate-400', color: 'text-slate-500', live: false };
    }
  })();

  return (
    <section
      ref={containerRef}
      aria-label="Live Screen Viewer"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
    >
      {/* Viewer Header Bar */}
      <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 bg-white">
        <div className="min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <h2 className="text-sm font-semibold text-[#0F172A] truncate">
              {session.customerLabel}
            </h2>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {session.sessionId}
            </span>
            <span aria-hidden="true" className="text-slate-300">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium">
              {statusMeta.live && (
                <span className={`w-2 h-2 rounded-full ${statusMeta.dot}`} aria-hidden="true" />
              )}
              <span className={statusMeta.color}>{statusMeta.text}</span>
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {session.browserInfo} · {streamResolution} ·{' '}
            {isControlActive
              ? customerAgentConnected
                ? 'Full Mouse & Keyboard Control Active'
                : 'Control Approved (Waiting for Customer Desktop Agent)'
              : customerAgentConnected
                ? 'Desktop Agent Paired · Ready for Control'
                : 'View-only · Request control to interact'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {connectionState === 'connected' && dataChannelOpen && (
            <>
              {controlState === 'granted' ? (
                <button
                  type="button"
                  onClick={handleReleaseControl}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#16A34A] rounded-lg hover:bg-[#15803D] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <MousePointer2 className="w-3.5 h-3.5" />
                  Release Control
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleRequestControl}
                  disabled={controlState === 'requested'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <MousePointer2 className="w-3.5 h-3.5" />
                  {controlState === 'requested' ? 'Waiting for Approval…' : 'Request Control'}
                </button>
              )}
            </>
          )}

          {connectionState === 'failed' && session.status !== 'disconnected' && (
            <button
              type="button"
              onClick={() => setAttemptCount((c) => c + 1)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleFullscreen}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          </button>

          <button
            type="button"
            onClick={handleTerminate}
            disabled={terminating || session.status === 'disconnected'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#DC2626] rounded-lg hover:bg-[#B91C1C] transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <MonitorOff className="w-3.5 h-3.5" />
            {terminating ? 'Disconnecting…' : 'Disconnect'}
          </button>

          <button
            type="button"
            onClick={handleCloseLocalViewer}
            aria-label="Close screen viewer"
            className="p-1.5 text-slate-500 hover:text-[#0F172A] hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Live Video Surface (captures mouse, scroll, and keyboard when control is granted) */}
      <div
        ref={videoSurfaceRef}
        tabIndex={isControlActive ? 0 : -1}
        onFocus={() => setSurfaceFocused(true)}
        onBlur={() => setSurfaceFocused(false)}
        onMouseMove={handleMouseMove}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onContextMenu={(e) => {
          if (isControlActive) e.preventDefault();
        }}
        className={`relative bg-[#0B1120] w-full flex-1 aspect-video ${
          isFullscreen ? 'max-h-none' : 'max-h-[72vh]'
        } flex items-center justify-center outline-none select-none ${
          isControlActive ? 'cursor-crosshair' : ''
        } ${isControlActive && surfaceFocused ? 'ring-2 ring-inset ring-[#16A34A]' : ''}`}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) {
              setStreamResolution(`${v.videoWidth}x${v.videoHeight}`);
            }
            void v.play().catch(() => undefined);
          }}
          onResize={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) {
              setStreamResolution(`${v.videoWidth}x${v.videoHeight}`);
            }
          }}
          className={`w-full h-full object-contain pointer-events-none ${
            hasStream ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {!hasStream && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-8 text-center">
            {connectionState === 'connecting' ? (
              <>
                <div className="w-9 h-9 rounded-full border-2 border-slate-700 border-t-[#60A5FA] animate-spin mb-4" />
                <p className="text-sm font-medium text-white">
                  Establishing encrypted WebRTC video stream…
                </p>
                <p className="text-xs text-slate-400 mt-1.5 max-w-md">
                  Waiting for offer/answer handshake and ICE candidates from{' '}
                  <span className="font-mono text-slate-300">{session.sessionId}</span>.
                </p>
              </>
            ) : (
              <>
                <AlertCircle className="w-8 h-8 text-slate-400 mb-3" />
                <p className="text-sm font-medium text-white">
                  {connectionState === 'disconnected'
                    ? 'Screen sharing session ended'
                    : 'Unable to display live screen'}
                </p>
                {errorMsg && (
                  <p className="text-xs text-slate-300 mt-1.5 max-w-md leading-relaxed">
                    {errorMsg}
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Control Status Footer Bar */}
      {(isControlActive || controlNotice) && hasStream && (
        <div
          className={`px-5 py-2.5 border-t flex flex-wrap items-center justify-between gap-3 text-xs ${
            isControlActive && customerAgentConnected
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#14532D]'
              : isControlActive && !customerAgentConnected
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-[#F8FAFC] border-slate-200 text-slate-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {isControlActive && !customerAgentConnected ? (
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            ) : (
              <Keyboard className="w-4 h-4 shrink-0" />
            )}
            <span>
              {isControlActive && !customerAgentConnected
                ? 'Control approved, but customer has not paired the MyRemote Windows Control Agent yet. Ask them to run the agent and enter the pairing token to enable OS clicks & typing.'
                : controlNotice ||
                  'Remote mouse & keyboard active — click inside the video to capture keyboard shortcuts.'}
            </span>
          </div>

          {isControlActive && (
            <span className="font-mono text-[11px] shrink-0">
              {surfaceFocused ? 'Keyboard Captured' : 'Click Screen for Keyboard'}
            </span>
          )}
        </div>
      )}

      {errorMsg && hasStream && (
        <div className="px-5 py-3 bg-amber-50 border-t border-amber-200 flex items-center gap-2 text-xs text-amber-900">
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
    </section>
  );
}
