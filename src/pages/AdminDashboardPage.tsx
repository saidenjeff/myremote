import {
  Activity,
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Laptop,
  LogOut,
  Menu,
  Monitor,
  MonitorOff,
  Search,
  Shield,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  type Timestamp,
} from 'firebase/firestore';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { DesktopRemoteViewer } from '../components/DesktopRemoteViewer';
import { LiveScreenViewer } from '../components/LiveScreenViewer';
import { LiveWriteUnitCard } from '../components/LiveWriteUnitCard';
import { MyRemoteLogo } from '../components/MyRemoteLogo';
import { useAuth } from '../contexts/AuthContext';
import {
  disconnectDesktopSession,
  formatDesktopId,
  isDesktopHeartbeatFresh,
  removeDesktopSession,
  subscribeToDesktopSessions,
  verifyDesktopCredentials,
  type DesktopSessionRecord,
} from '../lib/desktopSessions';
import {
  OperationType,
  db,
  defaultSignalingTransport,
  handleFirestoreError,
} from '../lib/firebase';
import {
  addAuthorizedAdmin,
  deleteSessionByAdmin,
  logSessionEvent,
  removeAuthorizedAdmin,
  updateSessionByAdmin,
} from '../lib/sessions';
import { signalAdminTerminateSession } from '../lib/signaling';
import type { AdminRecord, ScreenSession, SessionLogEntry } from '../lib/types';
import { isTurnConfigured } from '../lib/webrtcConfig';
import { downloadMyRemoteDesktopApp } from '../lib/windowsAgentLauncher';
import { hydrateTodayUsageFromFirestore } from '../lib/writeUnitTracker';

type DashboardTab = 'desktop' | 'sessions' | 'logs' | 'admins';
type SessionFilter = 'all' | 'online' | 'active' | 'disconnected';

function formatTimestamp(ts: Timestamp | null): string {
  if (!ts) return 'Just now';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(ts.toDate());
  } catch {
    return '—';
  }
}

export function AdminDashboardPage() {
  const { user, authReady, isAuthorizedAdmin, linkOrUpdateEmailPassword, logout } = useAuth();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<DashboardTab>('desktop');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // UltraViewer-style standalone Windows Desktop sessions
  const [desktopSessions, setDesktopSessions] = useState<DesktopSessionRecord[]>([]);
  const [desktopLoading, setDesktopLoading] = useState(true);
  const [activeDesktopId, setActiveDesktopId] = useState<string | null>(null);
  const [partnerIdInput, setPartnerIdInput] = useState('');
  const [partnerPassInput, setPartnerPassInput] = useState('');
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [copiedCredId, setCopiedCredId] = useState<string | null>(null);
  const [desktopExeAvailable, setDesktopExeAvailable] = useState(false);

  const [sessions, setSessions] = useState<ScreenSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [logs, setLogs] = useState<SessionLogEntry[]>([]);
  const [admins, setAdmins] = useState<AdminRecord[]>([]);

  const [statusFilter, setStatusFilter] = useState<SessionFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewingSessionId, setViewingSessionId] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  // Add admin form state
  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [adminFormStatus, setAdminFormStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [addingAdmin, setAddingAdmin] = useState(false);

  // Set/link Email & Password login for current signed-in admin
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [confirmAdminPassword, setConfirmAdminPassword] = useState('');
  const [passwordStatus, setPasswordStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [savingPassword, setSavingPassword] = useState(false);
  const [statusTick, setStatusTick] = useState(0);
  const [usageHydrated, setUsageHydrated] = useState(false);

  const uid = user?.uid ?? null;

  useEffect(() => {
    const timer = window.setInterval(() => setStatusTick((t) => t + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Detect whether precompiled MyRemoteDesktop.exe is deployed
  useEffect(() => {
    let cancelled = false;
    fetch('/agent/MyRemoteDesktop.exe', { method: 'HEAD' })
      .then((res) => {
        if (cancelled) return;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !ct.includes('text/html')) {
          setDesktopExeAvailable(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Real-time listener for standalone Windows Desktop App sessions (ID + Password)
  useEffect(() => {
    if (!authReady || !uid || !isAuthorizedAdmin) return;
    return subscribeToDesktopSessions(
      (records) => {
        setDesktopSessions(records);
        setDesktopLoading(false);
      },
      () => {
        setDesktopLoading(false);
        setDashboardError('Failed to listen to remote desktop devices.');
      },
    );
  }, [authReady, uid, isAuthorizedAdmin]);

  // Real-time listener for customer sessions
  useEffect(() => {
    if (!authReady || !uid || !isAuthorizedAdmin) return;
    const path = 'sessions';
    const sessionsQuery = query(
      collection(db, path),
      orderBy('createdAt', 'desc'),
      limit(50),
    );

    const unsubscribe = onSnapshot(
      sessionsQuery,
      (snapshot) => {
        const items: ScreenSession[] = snapshot.docs.map((docSnap) => {
          const data = docSnap.data() as ScreenSession;
          return {
            ...data,
            sessionId: data.sessionId || docSnap.id,
          };
        });
        setSessions(items);
        setSessionsLoading(false);
      },
      (error) => {
        setSessionsLoading(false);
        setDashboardError('Failed to listen to customer sessions.');
        handleFirestoreError(error, OperationType.LIST, path);
      },
    );

    return unsubscribe;
  }, [authReady, uid, isAuthorizedAdmin]);

  // One-time read-only backfill of today's estimated write units from existing Firestore docs (0 writes)
  useEffect(() => {
    if (!authReady || !uid || !isAuthorizedAdmin || desktopLoading || sessionsLoading || usageHydrated) {
      return;
    }
    setUsageHydrated(true);
    void hydrateTodayUsageFromFirestore(desktopSessions, sessions).catch(() => {});
  }, [
    authReady,
    uid,
    isAuthorizedAdmin,
    desktopLoading,
    sessionsLoading,
    usageHydrated,
    desktopSessions,
    sessions,
  ]);

  // Real-time listener for session_logs when logs tab is active
  useEffect(() => {
    if (!authReady || !uid || !isAuthorizedAdmin || activeTab !== 'logs') return;
    const path = 'session_logs';
    const logsQuery = query(
      collection(db, path),
      orderBy('createdAt', 'desc'),
      limit(50),
    );

    const unsubscribe = onSnapshot(
      logsQuery,
      (snapshot) => {
        const items: SessionLogEntry[] = snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SessionLogEntry, 'id'>),
        }));
        setLogs(items);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      },
    );

    return unsubscribe;
  }, [authReady, uid, isAuthorizedAdmin, activeTab]);

  // Real-time listener for admins when admins tab is active
  useEffect(() => {
    if (!authReady || !uid || !isAuthorizedAdmin || activeTab !== 'admins') return;
    const path = 'admins';
    const adminsQuery = query(collection(db, path), limit(50));

    const unsubscribe = onSnapshot(
      adminsQuery,
      (snapshot) => {
        const items: AdminRecord[] = snapshot.docs.map((d) => d.data() as AdminRecord);
        setAdmins(items);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      },
    );

    return unsubscribe;
  }, [authReady, uid, isAuthorizedAdmin, activeTab]);

  const metrics = useMemo(() => {
    const total = sessions.length;
    const active = sessions.filter((s) => s.status === 'active').length;
    const online = sessions.filter((s) => s.status === 'waiting' || s.status === 'active').length;
    const disconnected = sessions.filter((s) => s.status === 'disconnected').length;
    return { total, active, online, disconnected };
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (statusFilter === 'online' && s.status === 'disconnected') return false;
      if (statusFilter === 'active' && s.status !== 'active') return false;
      if (statusFilter === 'disconnected' && s.status !== 'disconnected') return false;
      if (q) {
        const hay = `${s.sessionId} ${s.customerLabel} ${s.browserInfo} ${s.status}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sessions, statusFilter, searchQuery]);

  const activeViewedSession = useMemo(
    () => sessions.find((s) => s.sessionId === viewingSessionId) ?? null,
    [sessions, viewingSessionId],
  );

  const activeDesktopSession = useMemo(
    () => desktopSessions.find((d) => d.desktopId === activeDesktopId) ?? null,
    [desktopSessions, activeDesktopId],
  );

  const sortedDesktopSessions = useMemo(() => {
    void statusTick;
    return [...desktopSessions].sort((a, b) => {
      const aOnline = isDesktopHeartbeatFresh(a) ? 1 : 0;
      const bOnline = isDesktopHeartbeatFresh(b) ? 1 : 0;
      if (aOnline !== bOnline) return bOnline - aOnline;
      return (b.lastHeartbeatMs || 0) - (a.lastHeartbeatMs || 0);
    });
  }, [desktopSessions, statusTick]);

  const desktopMetrics = useMemo(() => {
    void statusTick;
    const total = desktopSessions.length;
    const online = desktopSessions.filter((d) => isDesktopHeartbeatFresh(d)).length;
    const connected = desktopSessions.filter((d) => d.status === 'connected' && d.viewerActive).length;
    const offline = total - online;
    return { total, online, connected, offline };
  }, [desktopSessions, statusTick]);

  const handleConnectByCredentials = async (e: FormEvent) => {
    e.preventDefault();
    setConnectError(null);
    setConnectBusy(true);
    try {
      const matched = await verifyDesktopCredentials(partnerIdInput, partnerPassInput);
      setActiveDesktopId(matched.desktopId);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Unable to connect with that ID and Password.');
    } finally {
      setConnectBusy(false);
    }
  };

  const handleQuickConnectDesktop = (device: DesktopSessionRecord) => {
    setConnectError(null);
    setPartnerIdInput(formatDesktopId(device.desktopId));
    setPartnerPassInput(device.password);
    setActiveDesktopId(device.desktopId);
  };

  const handleCopyDesktopCreds = async (device: DesktopSessionRecord) => {
    try {
      await navigator.clipboard.writeText(
        `ID: ${formatDesktopId(device.desktopId)} | Password: ${device.password}`,
      );
      setCopiedCredId(device.desktopId);
      setTimeout(() => setCopiedCredId(null), 1800);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleRemoveDesktop = async (device: DesktopSessionRecord) => {
    setActionBusyId(device.desktopId);
    try {
      if (activeDesktopId === device.desktopId) setActiveDesktopId(null);
      await removeDesktopSession(device);
    } catch (err) {
      setDashboardError(err instanceof Error ? err.message : 'Unable to remove desktop record.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDisconnectDesktopRow = async (device: DesktopSessionRecord) => {
    setActionBusyId(device.desktopId);
    try {
      if (activeDesktopId === device.desktopId) setActiveDesktopId(null);
      await disconnectDesktopSession(device);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDisconnectSession = async (session: ScreenSession) => {
    if (!user) return;
    setActionBusyId(session.sessionId);
    setDashboardError(null);
    try {
      await signalAdminTerminateSession(
        session.sessionId,
        session.sessionToken,
        session.signalingTransport,
      );
      await updateSessionByAdmin(session.sessionId, {
        status: 'disconnected',
        connectionStatus: 'disconnected',
        authorizedAdminUid: user.uid,
        authorizedAdminEmail: user.email || '',
      });
      await logSessionEvent({
        sessionId: session.sessionId,
        event: 'admin_disconnected',
        actorRole: 'admin',
        actorId: user.uid,
        details: `Administrator ${user.email || user.uid} disconnected the session`,
      }).catch(() => undefined);

      if (viewingSessionId === session.sessionId) {
        setViewingSessionId(null);
      }
    } catch (err) {
      setDashboardError(err instanceof Error ? err.message : 'Unable to disconnect session.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    setActionBusyId(sessionId);
    setDashboardError(null);
    try {
      if (viewingSessionId === sessionId) setViewingSessionId(null);
      await deleteSessionByAdmin(sessionId);
    } catch (err) {
      setDashboardError(err instanceof Error ? err.message : 'Unable to delete session record.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleAddAdmin = async (e: FormEvent) => {
    e.preventDefault();
    setAdminFormStatus(null);
    setAddingAdmin(true);
    try {
      await addAuthorizedAdmin(newAdminUid, newAdminEmail);
      setNewAdminUid('');
      setNewAdminEmail('');
      setAdminFormStatus({ type: 'ok', text: 'Authorized administrator added.' });
    } catch (err) {
      setAdminFormStatus({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not add administrator.',
      });
    } finally {
      setAddingAdmin(false);
    }
  };

  const handleRemoveAdmin = async (targetUid: string) => {
    setAdminFormStatus(null);
    try {
      await removeAuthorizedAdmin(targetUid);
      setAdminFormStatus({ type: 'ok', text: 'Administrator access revoked.' });
    } catch (err) {
      setAdminFormStatus({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not remove administrator.',
      });
    }
  };

  const handleSaveAdminPassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordStatus(null);
    if (newAdminPassword.length < 6) {
      setPasswordStatus({ type: 'err', text: 'Password must be at least 6 characters long.' });
      return;
    }
    if (newAdminPassword !== confirmAdminPassword) {
      setPasswordStatus({ type: 'err', text: 'Passwords do not match.' });
      return;
    }
    setSavingPassword(true);
    const result = await linkOrUpdateEmailPassword(newAdminPassword);
    setSavingPassword(false);
    setPasswordStatus({ type: result.ok ? 'ok' : 'err', text: result.message });
    if (result.ok) {
      setNewAdminPassword('');
      setConfirmAdminPassword('');
    }
  };

  const handleSignOut = async () => {
    setViewingSessionId(null);
    setActiveDesktopId(null);
    await logout();
    navigate('/admin/login', { replace: true });
  };

  const tabTitles: Record<DashboardTab, string> = {
    desktop: 'Remote Desktop (ID & Password)',
    sessions: 'Browser Screen Sessions',
    logs: 'Session Activity Logs',
    admins: 'Authorized Administrators',
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/35 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Sidebar Navigation (240px desktop) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-60 bg-white border-r border-slate-200 flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between">
          <Link to="/admin" onClick={() => setActiveTab('sessions')}>
            <MyRemoteLogo size="sm" />
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation menu"
            className="p-1.5 text-slate-500 hover:text-[#0F172A] lg:hidden cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1" aria-label="Dashboard navigation">
          <button
            type="button"
            onClick={() => {
              setActiveTab('desktop');
              setSidebarOpen(false);
            }}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'desktop'
                ? 'bg-[#0F172A] text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F172A]'
            }`}
          >
            <span className="inline-flex items-center gap-2.5">
              <Laptop className="w-4 h-4 shrink-0" />
              <span>Remote Desktop</span>
            </span>
            {desktopMetrics.online > 0 && (
              <span className="text-[11px] font-mono tabular-nums text-[#22C55E]">
                {desktopMetrics.online}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('sessions');
              setSidebarOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'sessions'
                ? 'bg-[#0F172A] text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F172A]'
            }`}
          >
            <Monitor className="w-4 h-4 shrink-0" />
            <span>Browser Sessions</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('logs');
              setSidebarOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'logs'
                ? 'bg-[#0F172A] text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F172A]'
            }`}
          >
            <Activity className="w-4 h-4 shrink-0" />
            <span>Activity Logs</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('admins');
              setSidebarOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'admins'
                ? 'bg-[#0F172A] text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F172A]'
            }`}
          >
            <Shield className="w-4 h-4 shrink-0" />
            <span>Authorized Admins</span>
          </button>

          <div className="pt-4 mt-4 border-t border-slate-200">
            <Link
              to="/"
              target="_blank"
              rel="noreferrer"
              className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-slate-600 hover:text-[#0F172A] hover:bg-slate-100 rounded-lg transition-colors"
            >
              <span>Open Customer Page</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#0F172A] truncate">
              {user?.displayName || 'Administrator'}
            </p>
            <p className="text-xs text-slate-500 truncate">{user?.email}</p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Dashboard Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Breadcrumb Bar */}
        <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-6 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
              className="p-1.5 text-slate-600 hover:text-[#0F172A] lg:hidden cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400">Admin</span>
              <span className="text-slate-300">/</span>
              <span className="font-semibold text-[#0F172A] truncate">
                {tabTitles[activeTab]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-5 shrink-0">
            <span className="hidden md:inline text-xs text-slate-500 font-mono">
              Signaling: {defaultSignalingTransport.toUpperCase()} ·{' '}
              {isTurnConfigured() ? 'STUN + TURN' : 'STUN'}
            </span>
            <button
              type="button"
              onClick={handleSignOut}
              className="px-3.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 md:p-8 max-w-[1360px] w-full mx-auto space-y-6">
          {dashboardError && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-900 flex items-center justify-between gap-4"
            >
              <span>{dashboardError}</span>
              <button
                type="button"
                onClick={() => setDashboardError(null)}
                className="text-xs font-medium text-red-700 hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Live Daily Firestore Write Unit Meter (0 extra Firestore writes) */}
          <LiveWriteUnitCard />

          {activeTab === 'desktop' && (
            <>
              {/* Desktop KPI Strip */}
              <section aria-label="Desktop Metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Registered PCs</p>
                  <p className="text-3xl font-bold tracking-tight text-[#0F172A] mt-2 font-mono tabular-nums">
                    {desktopMetrics.total}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Online Ready</p>
                  <p className="text-3xl font-bold tracking-tight text-[#16A34A] mt-2 font-mono tabular-nums">
                    {desktopMetrics.online}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Active Control</p>
                  <p className="text-3xl font-bold tracking-tight text-[#1D4ED8] mt-2 font-mono tabular-nums">
                    {desktopMetrics.connected}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Offline</p>
                  <p className="text-3xl font-bold tracking-tight text-slate-500 mt-2 font-mono tabular-nums">
                    {desktopMetrics.offline}
                  </p>
                </div>
              </section>

              {/* UltraViewer-Style Connect by Partner ID & Password Card */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[#0F172A]">
                      Control Remote Computer (UltraViewer Mode)
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Enter a customer’s 9-digit Partner ID and Password—or click Connect directly
                      in the live devices table below.
                    </p>
                  </div>
                  {desktopExeAvailable ? (
                    <a
                      href="/agent/MyRemoteDesktop.exe"
                      download="MyRemoteDesktop.exe"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0F172A] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      Download MyRemoteDesktop.exe
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={downloadMyRemoteDesktopApp}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0F172A] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      Download Customer Desktop App
                    </button>
                  )}
                </div>

                <form
                  onSubmit={handleConnectByCredentials}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
                >
                  <div className="sm:col-span-5">
                    <label
                      htmlFor="partner-id-input"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Partner ID
                    </label>
                    <input
                      id="partner-id-input"
                      type="text"
                      value={partnerIdInput}
                      onChange={(e) => setPartnerIdInput(e.target.value)}
                      placeholder="e.g., 482 910 374"
                      className="w-full h-10 px-3 text-sm font-mono tracking-wider text-[#0F172A] bg-white border border-slate-300 rounded-lg placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label
                      htmlFor="partner-pass-input"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Password
                    </label>
                    <input
                      id="partner-pass-input"
                      type="text"
                      value={partnerPassInput}
                      onChange={(e) => setPartnerPassInput(e.target.value.toUpperCase())}
                      placeholder="6-char password"
                      className="w-full h-10 px-3 text-sm font-mono tracking-wider text-[#0F172A] bg-white border border-slate-300 rounded-lg placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <button
                      type="submit"
                      disabled={connectBusy || !partnerIdInput.trim() || !partnerPassInput.trim()}
                      className="w-full h-10 inline-flex items-center justify-center gap-2 px-4 text-xs font-semibold text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {connectBusy ? 'Connecting…' : 'Connect to Desktop'}
                    </button>
                  </div>
                </form>

                {connectError && (
                  <p role="alert" className="text-xs text-[#DC2626] font-medium">
                    {connectError}
                  </p>
                )}
              </section>

              {/* Active Remote Desktop Viewer */}
              {activeDesktopSession && user && (
                <DesktopRemoteViewer
                  key={activeDesktopSession.desktopId}
                  session={activeDesktopSession}
                  adminEmail={user.email || ''}
                  onClose={() => setActiveDesktopId(null)}
                />
              )}

              {/* Online Desktop Apps Table (shows ID & Password live!) */}
              <section
                aria-label="Desktop Remote Control Devices"
                className="bg-white border border-slate-200 rounded-xl overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-[#0F172A]">
                      Desktop App Devices (Live IDs &amp; Passwords)
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Every Windows PC running MyRemote Desktop appears here automatically with its
                      Partner ID and Password.
                    </p>
                  </div>
                </div>

                {desktopLoading ? (
                  <div className="p-6 space-y-3">
                    <div className="h-4 w-48 bg-slate-100 rounded animate-pulse" />
                    <div className="h-4 w-64 bg-slate-100 rounded animate-pulse" />
                  </div>
                ) : desktopSessions.length === 0 ? (
                  <div className="px-6 py-14 text-center">
                    <div className="w-11 h-11 rounded-xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
                      <Laptop className="w-5 h-5 text-slate-500" />
                    </div>
                    <p className="text-sm font-semibold text-[#0F172A]">
                      No Windows Desktop Apps online yet
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
                      Download and double-click the MyRemote Desktop App on any Windows PC. Its
                      9-digit Partner ID and Password will appear here automatically for one-click
                      screen, mouse, and keyboard control.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-[#F8FAFC] text-xs font-medium text-slate-500">
                          <th className="py-3 px-5">Partner ID</th>
                          <th className="py-3 px-4">Password</th>
                          <th className="py-3 px-4">Computer / Display</th>
                          <th className="py-3 px-4">Status</th>
                          <th className="py-3 px-4">Control</th>
                          <th className="py-3 px-5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {sortedDesktopSessions.map((device) => {
                          const online = isDesktopHeartbeatFresh(device);
                          const isViewing = activeDesktopId === device.desktopId;
                          const busy = actionBusyId === device.desktopId;

                          return (
                            <tr
                              key={device.desktopId}
                              className={`transition-colors ${
                                isViewing ? 'bg-[#EFF6FF]/60' : 'hover:bg-slate-50/80'
                              }`}
                            >
                              <td className="py-3.5 px-5 font-mono text-sm font-bold text-[#0F172A] tabular-nums whitespace-nowrap">
                                {formatDesktopId(device.desktopId)}
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap">
                                <div className="inline-flex items-center gap-2">
                                  <span className="font-mono text-sm font-bold text-[#1D4ED8] tabular-nums">
                                    {device.password}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyDesktopCreds(device)}
                                    title="Copy ID & Password"
                                    className="p-1 text-slate-400 hover:text-[#0F172A] transition-colors cursor-pointer"
                                  >
                                    {copiedCredId === device.desktopId ? (
                                      <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                              </td>
                              <td className="py-3.5 px-4">
                                <p className="text-sm font-medium text-[#0F172A] truncate max-w-[220px]">
                                  {device.machineName}
                                </p>
                                <p className="text-xs text-slate-500 tabular-nums">
                                  {device.osInfo}
                                </p>
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap">
                                <span
                                  className={`text-xs font-semibold ${
                                    device.status === 'connected' && device.viewerActive
                                      ? 'text-[#1D4ED8]'
                                      : online
                                        ? 'text-[#16A34A]'
                                        : 'text-slate-400'
                                  }`}
                                >
                                  {device.status === 'connected' && device.viewerActive
                                    ? 'Connected'
                                    : online
                                      ? 'Online · Ready'
                                      : 'Offline'}
                                </span>
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap text-xs text-slate-600">
                                {device.controlAllowed ? 'Mouse & Keyboard' : 'View-Only'}
                              </td>
                              <td className="py-3.5 px-5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-2">
                                  {online ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleQuickConnectDesktop(device)}
                                        disabled={busy}
                                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                          isViewing
                                            ? 'bg-[#0F172A] text-white'
                                            : 'bg-[#1D4ED8] text-white hover:bg-[#1E40AF]'
                                        }`}
                                      >
                                        <Monitor className="w-3.5 h-3.5" />
                                        {isViewing ? 'Connected' : 'Connect'}
                                      </button>
                                      {device.viewerActive && (
                                        <button
                                          type="button"
                                          onClick={() => void handleDisconnectDesktopRow(device)}
                                          disabled={busy}
                                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#DC2626] bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                                        >
                                          <MonitorOff className="w-3.5 h-3.5" />
                                          Disconnect
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => void handleRemoveDesktop(device)}
                                      disabled={busy}
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-[#DC2626] transition-colors cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      Remove
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {activeTab === 'sessions' && (
            <>
              {/* Overview KPI Strip */}
              <section aria-label="Session Metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Total Sessions</p>
                  <p className="text-3xl font-bold tracking-tight text-[#0F172A] mt-2 font-mono tabular-nums">
                    {metrics.total}
                  </p>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Active Sessions</p>
                  <p className="text-3xl font-bold tracking-tight text-[#16A34A] mt-2 font-mono tabular-nums">
                    {metrics.active}
                  </p>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Online Customers</p>
                  <p className="text-3xl font-bold tracking-tight text-[#1D4ED8] mt-2 font-mono tabular-nums">
                    {metrics.online}
                  </p>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs font-medium text-slate-500">Disconnected Sessions</p>
                  <p className="text-3xl font-bold tracking-tight text-slate-600 mt-2 font-mono tabular-nums">
                    {metrics.disconnected}
                  </p>
                </div>
              </section>

              {/* Live Screen Viewer when an Admin clicks View Screen */}
              {activeViewedSession && user && (
                <LiveScreenViewer
                  key={activeViewedSession.sessionId}
                  session={activeViewedSession}
                  adminUid={user.uid}
                  adminEmail={user.email || ''}
                  onCloseViewer={() => setViewingSessionId(null)}
                  onTerminateSession={handleDisconnectSession}
                />
              )}

              {/* Connected Devices / Sessions Table */}
              <section
                aria-label="Connected Devices and Sessions"
                className="bg-white border border-slate-200 rounded-xl overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-[#0F172A]">
                      Connected Devices &amp; Sessions
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      New customer sessions appear automatically via real-time Firebase listeners.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {/* Segmented Status Filter */}
                    <div
                      role="tablist"
                      aria-label="Filter sessions"
                      className="inline-flex items-center p-1 bg-slate-100 rounded-lg"
                    >
                      {(
                        [
                          ['all', 'All'],
                          ['online', 'Online'],
                          ['active', 'Active'],
                          ['disconnected', 'Disconnected'],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          role="tab"
                          aria-selected={statusFilter === value}
                          onClick={() => setStatusFilter(value)}
                          className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            statusFilter === value
                              ? 'bg-white text-[#0F172A] shadow-xs'
                              : 'text-slate-600 hover:text-[#0F172A]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {/* Search Input */}
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search session ID or device…"
                        aria-label="Search sessions"
                        className="h-9 pl-8 pr-3 w-56 text-xs text-[#0F172A] bg-white border border-slate-200 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                      />
                    </div>
                  </div>
                </div>

                {sessionsLoading ? (
                  <div className="divide-y divide-slate-100">
                    {[1, 2, 3].map((row) => (
                      <div key={row} className="px-5 py-4 flex items-center justify-between gap-4">
                        <div className="h-4 w-32 bg-slate-100 rounded animate-pulse" />
                        <div className="h-4 w-44 bg-slate-100 rounded animate-pulse" />
                        <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
                        <div className="h-8 w-36 bg-slate-100 rounded animate-pulse" />
                      </div>
                    ))}
                  </div>
                ) : filteredSessions.length === 0 ? (
                  <div className="px-6 py-14 text-center">
                    <div className="w-11 h-11 rounded-xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
                      <Monitor className="w-5 h-5 text-slate-500" />
                    </div>
                    <p className="text-sm font-semibold text-[#0F172A]">
                      {sessions.length === 0
                        ? 'No customer screen-sharing sessions yet'
                        : 'No sessions match your current filter'}
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
                      {sessions.length === 0
                        ? 'Open the Customer Screen Share page in another window or computer and click Share My Screen. Approved sessions will appear here automatically.'
                        : 'Try clearing the search query or switching to the All filter tab.'}
                    </p>
                    {sessions.length === 0 && (
                      <Link
                        to="/"
                        target="_blank"
                        rel="noreferrer"
                        className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors"
                      >
                        Open Customer Page
                        <ExternalLink className="w-3.5 h-3.5" />
                      </Link>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-[#F8FAFC] text-xs font-medium text-slate-500">
                          <th className="py-3 px-5">Session ID</th>
                          <th className="py-3 px-4">Customer / Device</th>
                          <th className="py-3 px-4">Session Status</th>
                          <th className="py-3 px-4">Connection</th>
                          <th className="py-3 px-4">Created</th>
                          <th className="py-3 px-5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {filteredSessions.map((session) => {
                          const isOnline = session.status !== 'disconnected';
                          const isViewingThis = viewingSessionId === session.sessionId;
                          const isBusy = actionBusyId === session.sessionId;

                          const statusColor =
                            session.status === 'active'
                              ? 'text-[#16A34A]'
                              : session.status === 'waiting'
                                ? 'text-[#1D4ED8]'
                                : 'text-slate-500';

                          const statusLabel =
                            session.status === 'active'
                              ? 'Active'
                              : session.status === 'waiting'
                                ? 'Online · Waiting'
                                : 'Disconnected';

                          const connLabel =
                            session.connectionStatus === 'connected'
                              ? 'Connected'
                              : session.connectionStatus === 'connecting'
                                ? 'Connecting…'
                                : session.connectionStatus === 'failed'
                                  ? 'Failed'
                                  : session.connectionStatus === 'disconnected'
                                    ? 'Disconnected'
                                    : 'Pending';

                          return (
                            <tr
                              key={session.sessionId}
                              className={`transition-colors ${
                                isViewingThis ? 'bg-[#EFF6FF]/60' : 'hover:bg-slate-50/80'
                              }`}
                            >
                              <td className="py-3.5 px-5 font-mono text-xs font-semibold text-[#0F172A] tabular-nums whitespace-nowrap">
                                {session.sessionId}
                              </td>
                              <td className="py-3.5 px-4">
                                <p className="text-sm font-medium text-[#0F172A] truncate max-w-[240px]">
                                  {session.customerLabel}
                                </p>
                                <p className="text-xs text-slate-500 tabular-nums">
                                  {session.browserInfo} · {session.screenResolution}
                                </p>
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap">
                                <span className={`text-xs font-semibold ${statusColor}`}>
                                  {statusLabel}
                                </span>
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap text-xs text-slate-600">
                                {connLabel}
                              </td>
                              <td className="py-3.5 px-4 whitespace-nowrap text-xs font-mono text-slate-500 tabular-nums">
                                {formatTimestamp(session.createdAt)}
                              </td>
                              <td className="py-3.5 px-5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-2">
                                  {isOnline ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => setViewingSessionId(session.sessionId)}
                                        disabled={isBusy}
                                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                          isViewingThis
                                            ? 'bg-[#0F172A] text-white'
                                            : 'bg-[#1D4ED8] text-white hover:bg-[#1E40AF]'
                                        }`}
                                      >
                                        <Monitor className="w-3.5 h-3.5" />
                                        {isViewingThis ? 'Viewing' : 'View Screen'}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => void handleDisconnectSession(session)}
                                        disabled={isBusy}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#DC2626] bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                      >
                                        <MonitorOff className="w-3.5 h-3.5" />
                                        Disconnect
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteSession(session.sessionId)}
                                      disabled={isBusy}
                                      title="Remove disconnected session record"
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-[#DC2626] transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      Remove
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {activeTab === 'logs' && (
            <section
              aria-label="Session Activity Logs"
              className="bg-white border border-slate-200 rounded-xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="text-base font-semibold text-[#0F172A]">Session Activity Logs</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Audit trail stored in Firestore <code className="font-mono">session_logs</code>.
                </p>
              </div>

              {logs.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <p className="text-sm font-medium text-[#0F172A]">No session events recorded yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Lifecycle events appear here automatically when customers share or disconnect.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-[#F8FAFC] text-xs font-medium text-slate-500">
                        <th className="py-3 px-5">Timestamp</th>
                        <th className="py-3 px-4">Session ID</th>
                        <th className="py-3 px-4">Event</th>
                        <th className="py-3 px-4">Actor</th>
                        <th className="py-3 px-5">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {logs.map((entry) => (
                        <tr key={entry.id} className="hover:bg-slate-50/80">
                          <td className="py-3 px-5 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                            {formatTimestamp(entry.createdAt)}
                          </td>
                          <td className="py-3 px-4 font-mono font-medium text-[#0F172A] whitespace-nowrap">
                            {entry.sessionId}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                            {entry.event}
                          </td>
                          <td className="py-3 px-4 text-slate-600 capitalize whitespace-nowrap">
                            {entry.actorRole}
                          </td>
                          <td className="py-3 px-5 text-slate-600">{entry.details}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === 'admins' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h2 className="text-base font-semibold text-[#0F172A]">
                    Authorized Administrators
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Only accounts registered in the Firestore{' '}
                    <code className="font-mono">admins</code> collection can view customer screens.
                  </p>
                </div>

                <div className="divide-y divide-slate-100">
                  {admins.length === 0 ? (
                    <p className="px-5 py-8 text-sm text-slate-500">No admin records found.</p>
                  ) : (
                    admins.map((admin) => (
                      <div
                        key={admin.uid}
                        className="px-5 py-4 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#0F172A] truncate">
                            {admin.email}
                          </p>
                          <p className="text-xs font-mono text-slate-500 truncate mt-0.5">
                            UID: {admin.uid}
                          </p>
                        </div>

                        {admin.uid === user?.uid ? (
                          <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
                            Current account
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleRemoveAdmin(admin.uid)}
                            className="px-3 py-1.5 text-xs font-medium text-[#DC2626] border border-red-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              <div className="lg:col-span-5 space-y-6">
                <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      Set Email &amp; Password Login
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Link or update an Email &amp; Password credential for{' '}
                      <span className="font-mono text-[#0F172A]">{user?.email}</span> so you can
                      sign in without Google. Requires Email/Password enabled in Firebase Console
                      → Authentication → Sign-in method.
                    </p>
                  </div>

                  {passwordStatus && (
                    <div
                      className={`p-3 rounded-lg text-xs border ${
                        passwordStatus.type === 'ok'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-900'
                      }`}
                    >
                      {passwordStatus.text}
                    </div>
                  )}

                  <form onSubmit={handleSaveAdminPassword} className="space-y-3">
                    <div>
                      <label
                        htmlFor="admin-new-password"
                        className="block text-xs font-medium text-[#0F172A] mb-1"
                      >
                        New Password
                      </label>
                      <input
                        id="admin-new-password"
                        type="password"
                        required
                        minLength={6}
                        autoComplete="new-password"
                        value={newAdminPassword}
                        onChange={(e) => setNewAdminPassword(e.target.value)}
                        placeholder="Minimum 6 characters"
                        className="w-full h-10 px-3 text-xs text-[#0F172A] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="admin-confirm-password"
                        className="block text-xs font-medium text-[#0F172A] mb-1"
                      >
                        Confirm Password
                      </label>
                      <input
                        id="admin-confirm-password"
                        type="password"
                        required
                        minLength={6}
                        autoComplete="new-password"
                        value={confirmAdminPassword}
                        onChange={(e) => setConfirmAdminPassword(e.target.value)}
                        placeholder="Re-enter password"
                        className="w-full h-10 px-3 text-xs text-[#0F172A] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingPassword || !newAdminPassword || !confirmAdminPassword}
                      className="w-full h-10 inline-flex items-center justify-center gap-2 px-4 text-xs font-semibold text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {savingPassword ? 'Saving…' : 'Save Email & Password Login'}
                    </button>
                  </form>
                </section>

                <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">
                      Grant Administrator Access
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Create the user in Firebase Console → Authentication → Users, then copy their
                      UID here to authorize them in Firestore.
                    </p>
                  </div>

                  {adminFormStatus && (
                    <div
                      className={`p-3 rounded-lg text-xs border ${
                        adminFormStatus.type === 'ok'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-900'
                      }`}
                    >
                      {adminFormStatus.text}
                    </div>
                  )}

                  <form onSubmit={handleAddAdmin} className="space-y-3.5">
                    <div>
                      <label
                        htmlFor="new-admin-uid"
                        className="block text-xs font-medium text-[#0F172A] mb-1"
                      >
                        Firebase Auth UID
                      </label>
                      <input
                        id="new-admin-uid"
                        type="text"
                        required
                        value={newAdminUid}
                        onChange={(e) => setNewAdminUid(e.target.value)}
                        placeholder="Paste UID from Firebase Auth"
                        className="w-full h-10 px-3 text-xs font-mono text-[#0F172A] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="new-admin-email"
                        className="block text-xs font-medium text-[#0F172A] mb-1"
                      >
                        Administrator Email
                      </label>
                      <input
                        id="new-admin-email"
                        type="email"
                        required
                        value={newAdminEmail}
                        onChange={(e) => setNewAdminEmail(e.target.value)}
                        placeholder="support-admin@company.com"
                        className="w-full h-10 px-3 text-xs text-[#0F172A] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={addingAdmin || !newAdminUid.trim() || !newAdminEmail.trim()}
                      className="w-full h-10 inline-flex items-center justify-center gap-2 px-4 text-xs font-semibold text-white bg-[#0F172A] rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      {addingAdmin ? 'Adding…' : 'Authorize Administrator'}
                    </button>
                  </form>
                </section>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
