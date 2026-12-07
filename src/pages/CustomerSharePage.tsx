import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Eye,
  Keyboard,
  Lock,
  Monitor,
  MonitorOff,
  MousePointer2,
  Plug,
  ShieldCheck,
  Terminal,
  Unplug,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { MyRemoteLogo } from '../components/MyRemoteLogo';
import {
  LocalAgentBridge,
  type LocalAgentConnectionState,
} from '../lib/localAgentBridge';
import type { AdminControlMessage } from '../lib/remoteControl';
import {
  createCustomerSession,
  disconnectCustomerSession,
  type CreatedCustomerSession,
} from '../lib/sessions';
import { CustomerScreenBroadcaster } from '../lib/signaling';
import type { ConnectionStatus } from '../lib/types';
import { LIMITS } from '../lib/validation';
import {
  downloadMyRemoteDesktopApp,
  downloadWindowsAgentBat,
} from '../lib/windowsAgentLauncher';

type SharePhase = 'idle' | 'requesting' | 'sharing' | 'ended';

export function CustomerSharePage() {
  const [phase, setPhase] = useState<SharePhase>('idle');
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('pending');
  const [customerLabelInput, setCustomerLabelInput] = useState('');
  const [activeSession, setActiveSession] = useState<CreatedCustomerSession | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [endNotice, setEndNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  // Remote mouse & keyboard control state
  const [pendingControlAdmin, setPendingControlAdmin] = useState<string | null>(null);
  const [controlGranted, setControlGranted] = useState(false);
  const [agentTokenInput, setAgentTokenInput] = useState('');
  const [agentState, setAgentState] = useState<LocalAgentConnectionState>('disconnected');
  const [agentMessage, setAgentMessage] = useState<string | null>(null);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [lastAdminPointer, setLastAdminPointer] = useState<{ x: number; y: number } | null>(null);
  const [exeAvailable, setExeAvailable] = useState(false);
  const [desktopExeAvailable, setDesktopExeAvailable] = useState(false);

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const broadcasterRef = useRef<CustomerScreenBroadcaster | null>(null);
  const sessionRef = useRef<CreatedCustomerSession | null>(null);
  const agentBridgeRef = useRef<LocalAgentBridge | null>(null);
  const controlGrantedRef = useRef(false);
  const stoppingRef = useRef(false);

  const isDisplayMediaSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');

  // Initialize LocalAgentBridge once
  useEffect(() => {
    const bridge = new LocalAgentBridge({
      onStateChange: (nextState, message) => {
        setAgentState(nextState);
        setAgentMessage(message || null);
        const connected = nextState === 'connected';
        broadcasterRef.current?.sendControlMessage({
          type: 'agent_status',
          agentConnected: connected,
        });
      },
    });
    agentBridgeRef.current = bridge;

    return () => {
      bridge.disconnect();
      agentBridgeRef.current = null;
    };
  }, []);

  // Detect whether precompiled Windows .exe binaries have been deployed under public/agent/
  // Ignore Netlify SPA HTML fallback responses by verifying content-type is not text/html.
  useEffect(() => {
    let cancelled = false;
    fetch('/agent/MyRemoteDesktop.exe', { method: 'HEAD' })
      .then((res) => {
        if (cancelled) return;
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !contentType.includes('text/html')) {
          setDesktopExeAvailable(true);
        }
      })
      .catch(() => {});

    fetch('/agent/MyRemoteAgent.exe', { method: 'HEAD' })
      .then((res) => {
        if (cancelled) return;
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !contentType.includes('text/html')) {
          setExeAvailable(true);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const handleIncomingControlMessage = useCallback((msg: AdminControlMessage) => {
    if (msg.type === 'control_request') {
      if (controlGrantedRef.current) {
        broadcasterRef.current?.sendControlMessage({
          type: 'control_status',
          granted: true,
          agentConnected: Boolean(agentBridgeRef.current?.isConnected()),
        });
      } else {
        setPendingControlAdmin(msg.adminEmail || 'Administrator');
      }
      return;
    }

    if (msg.type === 'control_release') {
      controlGrantedRef.current = false;
      setControlGranted(false);
      setPendingControlAdmin(null);
      setLastAdminPointer(null);
      return;
    }

    // Ignore any mouse/keyboard input unless customer has explicitly granted control
    if (!controlGrantedRef.current) return;

    if (msg.type === 'mouse_move' || msg.type === 'mouse_down' || msg.type === 'mouse_up') {
      setLastAdminPointer({ x: msg.x, y: msg.y });
    }

    // Forward real mouse & keyboard input to the paired local Windows Control Agent
    agentBridgeRef.current?.sendInput(msg);
  }, []);

  const teardownSession = useCallback(
    async (reason: string, notifyAdminFirestore = true) => {
      if (stoppingRef.current) return;
      stoppingRef.current = true;

      controlGrantedRef.current = false;
      setControlGranted(false);
      setPendingControlAdmin(null);
      setLastAdminPointer(null);

      const currentSession = sessionRef.current;
      const currentBroadcaster = broadcasterRef.current;
      const currentStream = streamRef.current;

      broadcasterRef.current = null;
      streamRef.current = null;
      sessionRef.current = null;

      if (currentStream) {
        for (const track of currentStream.getTracks()) {
          track.onended = null;
          track.stop();
        }
      }

      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = null;
      }

      if (currentBroadcaster) {
        try {
          currentBroadcaster.sendControlMessage({
            type: 'control_status',
            granted: false,
            agentConnected: Boolean(agentBridgeRef.current?.isConnected()),
            reason: 'revoked',
          });
          await currentBroadcaster.stop();
        } catch (err) {
          console.warn('Broadcaster cleanup warning:', err);
        }
      }

      if (notifyAdminFirestore && currentSession) {
        await disconnectCustomerSession(
          currentSession.sessionId,
          currentSession.sessionToken,
          reason,
        );
      }

      setActiveSession(null);
      setConnectionStatus('disconnected');
      setPhase('ended');
      setEndNotice(reason);
      stoppingRef.current = false;
    },
    [],
  );

  // Clean up on tab close or component unmount
  useEffect(() => {
    const handleBeforeUnload = () => {
      const currentSession = sessionRef.current;
      if (currentSession) {
        void disconnectCustomerSession(
          currentSession.sessionId,
          currentSession.sessionToken,
          'Customer closed the browser tab',
        );
      }
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
      if (sessionRef.current || streamRef.current) {
        void teardownSession('Customer navigated away from the sharing page', true);
      }
    };
  }, [teardownSession]);

  // Attach MediaStream to local preview video element whenever sharing starts
  useEffect(() => {
    if (phase === 'sharing' && previewVideoRef.current && streamRef.current) {
      previewVideoRef.current.srcObject = streamRef.current;
      void previewVideoRef.current.play().catch(() => undefined);
    }
  }, [phase, activeSession]);

  const handleStartSharing = async () => {
    setErrorMessage(null);
    setEndNotice(null);

    if (!isDisplayMediaSupported) {
      setErrorMessage(
        'Screen sharing requires a desktop browser with Display Media support (Chrome, Edge, Firefox, or Safari 13+).',
      );
      return;
    }

    setPhase('requesting');

    let mediaStream: MediaStream;
    try {
      mediaStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });
    } catch (err) {
      setPhase('idle');
      const domError = err as { name?: string; message?: string };
      if (domError?.name === 'NotAllowedError' || domError?.name === 'AbortError') {
        setErrorMessage(
          'Screen sharing permission was canceled. Click "Share My Screen" whenever you are ready to approve access.',
        );
      } else {
        setErrorMessage(
          domError?.message || 'Unable to start screen capture. Please verify browser permissions.',
        );
      }
      return;
    }

    const videoTrack = mediaStream.getVideoTracks()[0];
    if (!videoTrack) {
      for (const track of mediaStream.getTracks()) track.stop();
      setPhase('idle');
      setErrorMessage('No video track was returned by your browser.');
      return;
    }

    const settings = videoTrack.getSettings();
    const screenResolution =
      settings.width && settings.height ? `${settings.width}x${settings.height}` : 'Adaptive';

    let createdSession: CreatedCustomerSession;
    try {
      createdSession = await createCustomerSession({
        customerLabel: customerLabelInput.trim() || undefined,
        screenResolution,
      });
    } catch (err) {
      for (const track of mediaStream.getTracks()) track.stop();
      setPhase('idle');
      setErrorMessage(
        err instanceof Error
          ? `Could not register session with Firebase: ${err.message}`
          : 'Could not register session with Firebase.',
      );
      return;
    }

    streamRef.current = mediaStream;
    sessionRef.current = createdSession;
    setActiveSession(createdSession);
    setConnectionStatus('pending');
    setPhase('sharing');

    videoTrack.onended = () => {
      void teardownSession('Screen sharing ended from browser controls', true);
    };

    const broadcaster = new CustomerScreenBroadcaster({
      sessionId: createdSession.sessionId,
      sessionToken: createdSession.sessionToken,
      transport: createdSession.signalingTransport,
      stream: mediaStream,
      callbacks: {
        onConnectionStateChange: (nextState) => {
          setConnectionStatus(nextState);
        },
        onControlChannelStateChange: (open) => {
          if (open) {
            broadcaster.sendControlMessage({
              type: 'agent_status',
              agentConnected: Boolean(agentBridgeRef.current?.isConnected()),
            });
          } else {
            controlGrantedRef.current = false;
            setControlGranted(false);
            setPendingControlAdmin(null);
            setLastAdminPointer(null);
          }
        },
        onControlMessage: handleIncomingControlMessage,
        onAdminTerminated: () => {
          void teardownSession('Administrator ended the screen-sharing session', false);
        },
        onError: (msg) => {
          setErrorMessage(msg);
        },
      },
    });

    broadcasterRef.current = broadcaster;

    try {
      await broadcaster.start();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? `Signaling initialization failed: ${err.message}`
          : 'Signaling initialization failed.',
      );
      await teardownSession('Signaling setup failed', true);
    }
  };

  const handleStopSharing = async () => {
    await teardownSession('You stopped screen sharing', true);
  };

  const handleApproveControl = () => {
    controlGrantedRef.current = true;
    setControlGranted(true);
    setPendingControlAdmin(null);
    broadcasterRef.current?.sendControlMessage({
      type: 'control_status',
      granted: true,
      agentConnected: Boolean(agentBridgeRef.current?.isConnected()),
    });
  };

  const handleDenyControl = () => {
    controlGrantedRef.current = false;
    setControlGranted(false);
    setPendingControlAdmin(null);
    broadcasterRef.current?.sendControlMessage({
      type: 'control_status',
      granted: false,
      agentConnected: Boolean(agentBridgeRef.current?.isConnected()),
      reason: 'denied',
    });
  };

  const handleRevokeControl = () => {
    controlGrantedRef.current = false;
    setControlGranted(false);
    setLastAdminPointer(null);
    broadcasterRef.current?.sendControlMessage({
      type: 'control_status',
      granted: false,
      agentConnected: Boolean(agentBridgeRef.current?.isConnected()),
      reason: 'revoked',
    });
  };

  const handleConnectAgent = (e: FormEvent) => {
    e.preventDefault();
    agentBridgeRef.current?.connect(agentTokenInput);
  };

  const handleDisconnectAgent = () => {
    agentBridgeRef.current?.disconnect();
  };

  const handleCopySessionId = async () => {
    if (!activeSession) return;
    try {
      await navigator.clipboard.writeText(activeSession.sessionId);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const oneLinePowerShellCommand =
    typeof window !== 'undefined'
      ? `powershell -NoProfile -ExecutionPolicy Bypass -Command "iwr '${window.location.origin}/agent/myremote-agent.ps1' -OutFile $env:TEMP\\myremote-agent.ps1; & $env:TEMP\\myremote-agent.ps1"`
      : '';

  const handleCopyPowerShellCommand = async () => {
    if (!oneLinePowerShellCommand) return;
    try {
      await navigator.clipboard.writeText(oneLinePowerShellCommand);
      setCopiedCommand(true);
      setTimeout(() => setCopiedCommand(false), 2500);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const getStatusPresentation = () => {
    if (phase === 'requesting') {
      return {
        label: 'Waiting for browser permission',
        sublabel: 'Select a screen, window, or tab in your browser prompt.',
        colorClass: 'text-[#D97706]',
        dotClass: 'bg-[#D97706]',
        showLiveDot: false,
      };
    }
    if (phase === 'sharing') {
      if (connectionStatus === 'connected') {
        return {
          label: controlGranted
            ? 'Screen Sharing Active — Remote Control Enabled'
            : 'Screen Sharing Active — Administrator Viewing',
          sublabel: controlGranted
            ? agentState === 'connected'
              ? 'Live WebRTC stream + Windows mouse & keyboard control active.'
              : 'Control approved. Pair the Windows Desktop Control Agent to execute OS clicks & typing.'
            : 'Live encrypted WebRTC video stream is connected (view-only).',
          colorClass: 'text-[#16A34A]',
          dotClass: 'bg-[#16A34A]',
          showLiveDot: true,
        };
      }
      if (connectionStatus === 'connecting') {
        return {
          label: 'Screen Sharing Active — Connecting to Administrator',
          sublabel: 'Negotiating peer-to-peer WebRTC connection…',
          colorClass: 'text-[#D97706]',
          dotClass: 'bg-[#D97706]',
          showLiveDot: true,
        };
      }
      if (connectionStatus === 'failed') {
        return {
          label: 'Connection Failed',
          sublabel: 'Peer-to-peer connection could not be completed.',
          colorClass: 'text-[#DC2626]',
          dotClass: 'bg-[#DC2626]',
          showLiveDot: false,
        };
      }
      return {
        label: 'Screen Sharing Active — Waiting for Administrator',
        sublabel: 'Your session is listed in the Admin Dashboard and ready to connect.',
        colorClass: 'text-[#16A34A]',
        dotClass: 'bg-[#16A34A]',
        showLiveDot: true,
      };
    }
    if (phase === 'ended') {
      return {
        label: 'Disconnected',
        sublabel: endNotice || 'Your screen-sharing session has ended and all tracks are stopped.',
        colorClass: 'text-slate-600',
        dotClass: 'bg-slate-400',
        showLiveDot: false,
      };
    }
    return {
      label: 'Ready to share',
      sublabel: 'Nothing is captured until you explicitly approve the browser prompt.',
      colorClass: 'text-slate-600',
      dotClass: 'bg-slate-300',
      showLiveDot: false,
    };
  };

  const statusInfo = getStatusPresentation();

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#0F172A]">
      {/* Strict 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <Link
            to="/"
            className="focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded"
          >
            <MyRemoteLogo />
          </Link>

          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            <a
              href="#how-it-works"
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
            >
              How It Works
            </a>
            <a
              href="#desktop-agent"
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
            >
              Remote Control
            </a>
            <a
              href="#security"
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
            >
              Security
            </a>
            <a
              href="#faq"
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
            >
              FAQ
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <Link
              to="/admin/login"
              className="px-4 py-2 text-sm font-medium text-[#0F172A] border border-slate-200 rounded-lg hover:bg-slate-50 hover:border-slate-300 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              Admin Login
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero & Active Screen Sharing Workspace */}
        <section className="max-w-6xl mx-auto px-6 pt-14 pb-20 md:pt-20 md:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-14 items-start">
            {/* Left Column: Primary Copy & Controls */}
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-6 space-y-6"
            >
              <h1 className="text-[clamp(2.25rem,4vw,3.5rem)] font-bold tracking-tight leading-[1.08] text-[#0F172A] [text-wrap:balance]">
                Share Your Screen Securely
              </h1>

              <p className="text-base md:text-lg text-slate-600 leading-relaxed max-w-xl">
                Share your entire screen, application window, or browser tab directly with an
                authorized administrator over encrypted WebRTC. Optionally grant mouse and keyboard
                control with explicit approval and the lightweight Windows Desktop Control Agent.
              </p>

              {/* Admin Remote Control Request Banner */}
              {phase === 'sharing' && pendingControlAdmin && !controlGranted && (
                <div
                  role="alertdialog"
                  aria-live="assertive"
                  className="bg-[#EFF6FF] border border-[#BFDBFE] rounded-xl p-5 space-y-3"
                >
                  <div className="flex items-start gap-2.5">
                    <MousePointer2 className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-semibold text-[#0F172A]">
                        Administrator Requesting Mouse &amp; Keyboard Control
                      </p>
                      <p className="text-xs text-slate-700 mt-1 leading-relaxed">
                        <strong className="font-medium">{pendingControlAdmin}</strong> wants to
                        control your mouse and keyboard. Only allow if you trust this support
                        session. You can revoke control at any moment.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={handleApproveControl}
                      className="px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors cursor-pointer"
                    >
                      Allow Mouse &amp; Keyboard Control
                    </button>
                    <button
                      type="button"
                      onClick={handleDenyControl}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      Keep View-Only
                    </button>
                  </div>
                </div>
              )}

              {/* Active Remote Control Kill-Switch Banner */}
              {phase === 'sharing' && controlGranted && (
                <div
                  role="status"
                  className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5">
                    <Keyboard className="w-4 h-4 text-amber-700 shrink-0" />
                    <div>
                      <p className="text-sm font-semibold text-amber-950">
                        Remote Mouse &amp; Keyboard Control Active
                      </p>
                      <p className="text-xs text-amber-800">
                        {agentState === 'connected'
                          ? 'Desktop Control Agent is receiving clicks and keystrokes.'
                          : 'Pair the Windows Desktop Control Agent below so clicks & typing take effect on Windows.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleRevokeControl}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-[#DC2626] rounded-lg hover:bg-[#B91C1C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Revoke Control
                  </button>
                </div>
              )}

              {/* Active Banner when sharing */}
              {phase === 'sharing' && activeSession && (
                <div
                  role="status"
                  aria-live="polite"
                  className="bg-[#F0FDF4] border border-[#BBF7D0] rounded-xl p-5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="w-2.5 h-2.5 rounded-full bg-[#16A34A] shrink-0"
                        aria-hidden="true"
                      />
                      <span className="text-sm font-semibold text-[#14532D]">
                        Screen Sharing Active
                      </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-[#166534]">
                      {activeSession.screenResolution}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1 border-t border-[#DCFCE7]">
                    <div>
                      <p className="text-xs text-[#166534]">Temporary Session ID</p>
                      <p className="text-lg font-mono font-semibold tracking-tight text-[#0F172A] tabular-nums">
                        {activeSession.sessionId}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopySessionId}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F172A] bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {copiedId ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-slate-500" />
                          Copy ID
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* Optional Name / Device Label before sharing */}
              {phase !== 'sharing' && (
                <div className="max-w-md">
                  <label
                    htmlFor="customer-label"
                    className="block text-sm font-medium text-[#0F172A] mb-1.5"
                  >
                    Your name or workstation (optional)
                  </label>
                  <input
                    id="customer-label"
                    type="text"
                    value={customerLabelInput}
                    maxLength={LIMITS.CUSTOMER_LABEL_MAX}
                    onChange={(e) => setCustomerLabelInput(e.target.value)}
                    placeholder="e.g., Alex — Reception Desk PC"
                    disabled={phase === 'requesting'}
                    className="w-full h-11 px-3.5 text-sm text-[#0F172A] bg-white border border-slate-300 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-colors disabled:bg-slate-50"
                  />
                </div>
              )}

              {/* Primary CTA & Full Control Agent Download */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                {phase !== 'sharing' ? (
                  <button
                    type="button"
                    onClick={handleStartSharing}
                    disabled={phase === 'requesting' || !isDisplayMediaSupported}
                    className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 text-base font-semibold text-white bg-[#1D4ED8] rounded-xl hover:bg-[#1E40AF] active:scale-[0.99] transition-all disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    <Monitor className="w-5 h-5" />
                    {phase === 'requesting' ? 'Requesting Permission…' : 'Share My Screen'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStopSharing}
                    className="inline-flex items-center justify-center gap-2.5 px-7 py-3.5 text-base font-semibold text-white bg-[#DC2626] rounded-xl hover:bg-[#B91C1C] active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#DC2626]"
                  >
                    <MonitorOff className="w-5 h-5" />
                    Stop Sharing
                  </button>
                )}

                {desktopExeAvailable ? (
                  <a
                    href="/agent/MyRemoteDesktop.exe"
                    download="MyRemoteDesktop.exe"
                    className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-base font-semibold text-[#0F172A] bg-white border border-slate-300 rounded-xl hover:bg-slate-50 hover:border-slate-400 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    <Download className="w-4 h-4 text-[#1D4ED8]" />
                    Download MyRemoteDesktop.exe
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={downloadMyRemoteDesktopApp}
                    className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-base font-semibold text-[#0F172A] bg-white border border-slate-300 rounded-xl hover:bg-slate-50 hover:border-slate-400 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    <Download className="w-4 h-4 text-[#1D4ED8]" />
                    Download Desktop App (ID &amp; Pass)
                  </button>
                )}
              </div>

              {/* Real-Time Connection Status Indicator */}
              <div className="pt-2 border-t border-slate-100">
                <div className="flex items-center gap-2.5 text-sm">
                  {statusInfo.showLiveDot && (
                    <span
                      className={`w-2 h-2 rounded-full ${statusInfo.dotClass} shrink-0`}
                      aria-hidden="true"
                    />
                  )}
                  <span className={`font-medium ${statusInfo.colorClass}`}>{statusInfo.label}</span>
                </div>
                <p className="text-xs text-slate-500 mt-1">{statusInfo.sublabel}</p>
              </div>

              {/* Error or Browser Support Notice */}
              {!isDisplayMediaSupported && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900"
                >
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Your current browser does not support{' '}
                    <code className="font-mono text-xs">getDisplayMedia()</code>. Open this page on
                    a desktop browser (Chrome, Edge, Firefox, or Safari) to share your screen.
                  </span>
                </div>
              )}

              {errorMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-900"
                >
                  <AlertCircle className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}
            </motion.div>

            {/* Right Column: Live Local Preview + Desktop Control Agent Pairing */}
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, delay: 0.05, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-6 space-y-5"
            >
              <div className="bg-[#F8FAFC] border border-slate-200 rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 bg-white flex items-center justify-between gap-4">
                  <span className="text-sm font-semibold text-[#0F172A]">
                    {phase === 'sharing' ? 'Your Live Shared Screen' : 'Live Share Preview'}
                  </span>
                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    {activeSession
                      ? `${activeSession.sessionId} · ${activeSession.signalingTransport.toUpperCase()}`
                      : 'Encrypted · WebRTC'}
                  </span>
                </div>

                {phase === 'sharing' ? (
                  <div className="bg-[#0F172A] aspect-video w-full flex items-center justify-center relative">
                    <video
                      ref={previewVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-contain"
                    />
                    {controlGranted && lastAdminPointer && (
                      <div
                        aria-hidden="true"
                        style={{
                          left: `${lastAdminPointer.x * 100}%`,
                          top: `${lastAdminPointer.y * 100}%`,
                        }}
                        className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full border-2 border-white bg-[#1D4ED8]/80 pointer-events-none"
                      />
                    )}
                  </div>
                ) : (
                  <div className="aspect-video w-full flex flex-col items-center justify-center text-center p-8 bg-[#F8FAFC]">
                    <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 flex items-center justify-center mb-4">
                      <Monitor className="w-6 h-6 text-[#0F172A]" />
                    </div>
                    <p className="text-sm font-semibold text-[#0F172A] mb-1.5">
                      {phase === 'ended'
                        ? 'Screen sharing has stopped'
                        : 'No screen is currently being shared'}
                    </p>
                    <p className="text-xs text-slate-500 max-w-sm leading-relaxed">
                      Click <strong className="text-slate-700 font-medium">Share My Screen</strong>{' '}
                      and select your <strong className="text-slate-700 font-medium">Entire Screen</strong>{' '}
                      if you plan to allow mouse and keyboard control.
                    </p>
                  </div>
                )}

                <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>Encrypted peer-to-peer WebRTC video &amp; control channel</span>
                  <span>
                    {agentState === 'connected' ? 'Desktop Agent Paired' : 'View-Only Default'}
                  </span>
                </div>
              </div>

              {/* Desktop Control Agent Pairing Panel */}
              <div
                id="desktop-agent"
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-sm font-semibold text-[#0F172A]">
                      Enable Full Mouse &amp; Keyboard Control (Windows)
                    </h2>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      Download and double-click the Windows Control Agent (no CMD needed), then
                      paste its one-time Pairing Token below so an administrator can control your
                      mouse and keyboard after you approve.
                    </p>
                  </div>
                  <span
                    className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                      agentState === 'connected' ? 'text-[#16A34A]' : 'text-slate-500'
                    }`}
                  >
                    {agentState === 'connected'
                      ? 'Agent Paired'
                      : agentState === 'connecting'
                        ? 'Connecting…'
                        : 'Not Paired'}
                  </span>
                </div>

                {/* Step 1: Launch Local Agent */}
                <div className="flex flex-wrap items-center gap-2.5">
                  {exeAvailable ? (
                    <a
                      href="/agent/MyRemoteAgent.exe"
                      download="MyRemoteAgent.exe"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F172A] rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download MyRemoteAgent.exe (Windows)
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={downloadWindowsAgentBat}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F172A] rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download Windows Control Agent (1-Click)
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleCopyPowerShellCommand}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F172A] bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedCommand ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                        Copied Run Command
                      </>
                    ) : (
                      <>
                        <Terminal className="w-3.5 h-3.5" />
                        Copy 1-Line PowerShell Command
                      </>
                    )}
                  </button>

                  {exeAvailable && (
                    <button
                      type="button"
                      onClick={downloadWindowsAgentBat}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0F172A] bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      MyRemote-Control-Agent.bat
                    </button>
                  )}
                </div>

                {/* Step 2: Pair with One-Time Token */}
                <form onSubmit={handleConnectAgent} className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    value={agentTokenInput}
                    onChange={(e) => setAgentTokenInput(e.target.value.toUpperCase())}
                    placeholder="Paste 12-char Pairing Token from agent window"
                    disabled={agentState === 'connected' || agentState === 'connecting'}
                    maxLength={24}
                    aria-label="Desktop Control Agent Pairing Token"
                    className="flex-1 h-10 px-3 text-xs font-mono tracking-wider text-[#0F172A] bg-white border border-slate-300 rounded-lg placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 disabled:bg-slate-50"
                  />

                  {agentState === 'connected' ? (
                    <button
                      type="button"
                      onClick={handleDisconnectAgent}
                      className="inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-medium text-[#DC2626] bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Unplug className="w-3.5 h-3.5" />
                      Disconnect Agent
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={agentState === 'connecting' || !agentTokenInput.trim()}
                      className="inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-semibold text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plug className="w-3.5 h-3.5" />
                      {agentState === 'connecting' ? 'Pairing…' : 'Pair Agent'}
                    </button>
                  )}
                </form>

                {agentMessage && (
                  <p
                    className={`text-xs ${
                      agentState === 'connected'
                        ? 'text-[#16A34A]'
                        : agentState === 'error'
                          ? 'text-[#DC2626]'
                          : 'text-slate-500'
                    }`}
                  >
                    {agentMessage}
                  </p>
                )}
              </div>
            </motion.div>
          </div>
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="border-t border-slate-200 bg-[#F8FAFC]">
          <div className="max-w-6xl mx-auto px-6 py-16 md:py-20">
            <div className="max-w-xl mb-12">
              <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-[#0F172A] mb-2">
                How MyRemote works
              </h2>
              <p className="text-sm md:text-base text-slate-600">
                Built on standard browser screen capture, encrypted peer-to-peer WebRTC channels,
                and an optional zero-install Windows localhost control bridge.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <div className="space-y-2.5">
                <p className="text-xs font-mono font-medium text-[#1D4ED8] tabular-nums">01.</p>
                <h3 className="text-base font-semibold text-[#0F172A]">
                  Approve Screen Sharing
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Click Share My Screen and pick your entire screen, window, or browser tab in the
                  browser dialog. Nothing is captured without explicit consent.
                </p>
              </div>

              <div className="space-y-2.5">
                <p className="text-xs font-mono font-medium text-[#1D4ED8] tabular-nums">02.</p>
                <h3 className="text-base font-semibold text-[#0F172A]">
                  Optional Full Mouse &amp; Keyboard Control
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Run the local Windows Control Agent, pair its one-time token, and click Allow
                  when the administrator requests control. Mouse and keystrokes stream directly
                  over WebRTC.
                </p>
              </div>

              <div className="space-y-2.5">
                <p className="text-xs font-mono font-medium text-[#1D4ED8] tabular-nums">03.</p>
                <h3 className="text-base font-semibold text-[#0F172A]">
                  Instant One-Click Kill Switch
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Click Revoke Control, Stop Sharing, or close the local agent terminal window at
                  any moment to cut off screen video and OS input immediately.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Security & Privacy */}
        <section id="security" className="border-t border-slate-200 bg-white">
          <div className="max-w-6xl mx-auto px-6 py-16 md:py-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
              <div className="lg:col-span-5">
                <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-[#0F172A] mb-3">
                  Explicit consent at every layer
                </h2>
                <p className="text-sm md:text-base text-slate-600 leading-relaxed">
                  Remote control is disabled by default on every session and requires both local
                  token pairing and live customer approval.
                </p>
              </div>

              <div className="lg:col-span-7 divide-y divide-slate-200 border-t border-b border-slate-200">
                <div className="py-5 flex items-start gap-4">
                  <Eye className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      Two-Step Remote Control Consent
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">
                      Sessions always start view-only. Remote mouse and keyboard input only
                      activates after you pair your one-time local agent token and click Allow on
                      the administrator&apos;s request.
                    </p>
                  </div>
                </div>

                <div className="py-5 flex items-start gap-4">
                  <Lock className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      Loopback-Only Control Agent
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">
                      The Windows agent binds strictly to <code className="font-mono text-xs">127.0.0.1:47821</code>{' '}
                      with a fresh one-time pairing token—never exposed to the network and zero
                      background service installed.
                    </p>
                  </div>
                </div>

                <div className="py-5 flex items-start gap-4">
                  <ShieldCheck className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      Authorized Administrators Only
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">
                      Active sessions are protected by Firebase Authentication and strict Firestore
                      security rules so only verified administrators can connect.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Concise FAQ */}
        <section id="faq" className="border-t border-slate-200 bg-[#F8FAFC]">
          <div className="max-w-6xl mx-auto px-6 py-16">
            <h2 className="text-2xl font-bold tracking-tight text-[#0F172A] mb-8">
              Frequently asked questions
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <div>
                <h3 className="text-sm font-semibold text-[#0F172A] mb-1.5">
                  Why is a Windows Control Agent needed?
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  For security, browsers do not allow websites to move your OS mouse or type into
                  desktop apps. The lightweight localhost script bridges your approved WebRTC
                  session to native Windows input.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#0F172A] mb-1.5">
                  Should I share a tab or my Entire Screen for control?
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Select <strong>Entire Screen</strong> in the browser prompt so the administrator&apos;s
                  click coordinates map accurately to your full Windows desktop.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#0F172A] mb-1.5">
                  How do I revoke control immediately?
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Click <strong>Revoke Control</strong>, click <strong>Stop Sharing</strong>, or
                  press <code className="font-mono text-xs">Ctrl+C</code> / close the PowerShell
                  agent window.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-3">
            <MyRemoteLogo size="sm" />
            <span aria-hidden="true">·</span>
            <span>Real-time screen sharing &amp; explicit-consent remote control</span>
          </div>
          <div className="flex items-center gap-5">
            <Link to="/admin/login" className="hover:text-[#0F172A] transition-colors">
              Admin Login
            </Link>
            <span>© {new Date().getFullYear()} MyRemote</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
