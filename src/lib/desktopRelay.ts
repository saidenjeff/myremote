import type { User } from 'firebase/auth';
import type {
  DesktopQualityMode,
  DesktopRemoteCommand,
  DesktopSessionRecord,
} from './desktopSessions';

export interface RelayBinaryFrame {
  seq: number;
  width: number;
  height: number;
  blob: Blob;
}

export interface DesktopRelayCallbacks {
  onConnectionChange?: (state: 'connecting' | 'connected' | 'disconnected', message?: string) => void;
  onHostsUpdate?: (hosts: DesktopSessionRecord[]) => void;
  onSubscribed?: (host: DesktopSessionRecord) => void;
  onSubscribeError?: (message: string) => void;
  onHostOffline?: (desktopId: string, message: string) => void;
  onFrame?: (frame: RelayBinaryFrame) => void;
  onClipboardSync?: (text: string, seq: number) => void;
}

const DEFAULT_FALLBACK_RELAY_URL =
  'wss://ais-pre-elqiklcyrweep6zbabjxdm-138775117950.asia-southeast1.run.app/ws/desktop';

export function resolveDesktopRelayUrl(): string {
  const envUrl = import.meta.env.VITE_DESKTOP_RELAY_URL?.trim();
  if (envUrl) return envUrl;

  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.host;
    // Netlify static hosting does not run server.ts; fall back to the live Node.js relay server
    if (host.endsWith('.netlify.app')) {
      return DEFAULT_FALLBACK_RELAY_URL;
    }
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${host}/ws/desktop`;
  }

  return DEFAULT_FALLBACK_RELAY_URL;
}

function mapHostPayloadToRecord(raw: Record<string, unknown>): DesktopSessionRecord {
  const statusRaw = String(raw.status || 'online');
  const status =
    statusRaw === 'connected' || statusRaw === 'offline' ? statusRaw : 'online';
  return {
    desktopId: String(raw.desktopId || ''),
    password: String(raw.password || ''),
    deviceToken: String(raw.deviceToken || ''),
    deviceTokenProof: '',
    machineName: String(raw.machineName || 'Windows PC'),
    osInfo: String(raw.osInfo || 'Windows'),
    screenWidth: Number(raw.screenWidth || 1920),
    screenHeight: Number(raw.screenHeight || 1080),
    status,
    controlAllowed: raw.controlAllowed !== false,
    viewerActive: Boolean(raw.viewerActive),
    activeAdminEmail: String(raw.activeAdminEmail || ''),
    lastHeartbeatMs: Number(raw.lastHeartbeatMs || Date.now()),
    createdAt: null,
    updatedAt: null,
  };
}

/**
 * Authenticated WebSocket client for the Admin Dashboard & DesktopRemoteViewer.
 * Transfers ALL live HD video frames, mouse/keyboard input, and clipboard data
 * 100% off-database (zero Firestore writes!).
 */
export class AdminDesktopRelayClient {
  private ws: WebSocket | null = null;
  private user: User;
  private callbacks: DesktopRelayCallbacks;
  private closed = false;
  private authenticated = false;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private pendingSubscription: {
    desktopId: string;
    password?: string;
    qualityMode: DesktopQualityMode;
  } | null = null;

  constructor(user: User, callbacks: DesktopRelayCallbacks) {
    this.user = user;
    this.callbacks = callbacks;
  }

  public setCallbacks(callbacks: DesktopRelayCallbacks): void {
    this.callbacks = callbacks;
  }

  public start(): void {
    this.closed = false;
    void this.connect();
  }

  public stop(): void {
    this.closed = true;
    this.authenticated = false;
    this.pendingSubscription = null;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'Admin disconnect');
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
  }

  public subscribeHost(
    desktopId: string,
    qualityMode: DesktopQualityMode = 'hd',
    password?: string,
  ): void {
    const cleanId = desktopId.replace(/\D/g, '');
    this.pendingSubscription = { desktopId: cleanId, password, qualityMode };
    if (this.authenticated && this.ws?.readyState === WebSocket.OPEN) {
      this.sendJson({
        type: 'admin_subscribe',
        desktopId: cleanId,
        password: password?.trim().toUpperCase() || '',
        qualityMode,
      });
    }
  }

  public unsubscribeHost(): void {
    this.pendingSubscription = null;
    if (this.authenticated && this.ws?.readyState === WebSocket.OPEN) {
      this.sendJson({ type: 'admin_unsubscribe' });
    }
  }

  public setQualityMode(mode: DesktopQualityMode): void {
    if (this.pendingSubscription) {
      this.pendingSubscription.qualityMode = mode;
    }
    if (this.authenticated && this.ws?.readyState === WebSocket.OPEN) {
      this.sendJson({ type: 'quality', mode });
    }
  }

  public sendCommands(cmds: DesktopRemoteCommand[]): void {
    if (cmds.length === 0) return;
    if (this.authenticated && this.ws?.readyState === WebSocket.OPEN) {
      this.sendJson({ type: 'input', cmds });
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch {
        // Ignore transient write error
      }
    }
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    this.authenticated = false;
    this.callbacks.onConnectionChange?.('connecting');

    let idToken = '';
    try {
      idToken = await this.user.getIdToken();
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (this.closed) return;

    const relayUrl = resolveDesktopRelayUrl();
    let socket: WebSocket;
    try {
      socket = new WebSocket(relayUrl);
      socket.binaryType = 'arraybuffer';
    } catch {
      this.callbacks.onConnectionChange?.('disconnected', 'Unable to open WebSocket relay.');
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.closed) {
        socket.close();
        return;
      }
      this.sendJson({ type: 'admin_auth', idToken });
      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.sendJson({ type: 'ping' });
      }, 20_000);
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.closed) return;

      // Binary HD JPEG frame: [0x01][seq:4][w:2][h:2][flags:1][jpeg bytes...]
      if (event.data instanceof ArrayBuffer) {
        const buf = event.data;
        if (buf.byteLength <= 10) return;
        const view = new DataView(buf);
        if (view.getUint8(0) !== 0x01) return;
        const seq = view.getUint32(1, false);
        const width = view.getUint16(5, false);
        const height = view.getUint16(7, false);
        const jpegBlob = new Blob([buf.slice(10)], { type: 'image/jpeg' });
        this.callbacks.onFrame?.({ seq, width, height, blob: jpegBlob });
        return;
      }

      if (typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type || '');
      if (type === 'admin_authenticated') {
        this.authenticated = true;
        this.callbacks.onConnectionChange?.('connected');
        if (Array.isArray(msg.hosts)) {
          this.callbacks.onHostsUpdate?.(
            msg.hosts.map((h) => mapHostPayloadToRecord(h as Record<string, unknown>)),
          );
        }
        if (this.pendingSubscription) {
          this.sendJson({
            type: 'admin_subscribe',
            desktopId: this.pendingSubscription.desktopId,
            password: this.pendingSubscription.password?.trim().toUpperCase() || '',
            qualityMode: this.pendingSubscription.qualityMode,
          });
        }
        return;
      }

      if (type === 'auth_error') {
        this.authenticated = false;
        this.callbacks.onConnectionChange?.(
          'disconnected',
          String(msg.message || 'Admin relay authentication failed.'),
        );
        return;
      }

      if (type === 'hosts_list' && Array.isArray(msg.hosts)) {
        this.callbacks.onHostsUpdate?.(
          msg.hosts.map((h) => mapHostPayloadToRecord(h as Record<string, unknown>)),
        );
        return;
      }

      if (type === 'subscribed' && msg.host && typeof msg.host === 'object') {
        this.callbacks.onSubscribed?.(mapHostPayloadToRecord(msg.host as Record<string, unknown>));
        return;
      }

      if (type === 'subscribe_error') {
        this.callbacks.onSubscribeError?.(String(msg.message || 'Unable to connect to desktop.'));
        return;
      }

      if (type === 'host_offline') {
        this.callbacks.onHostOffline?.(
          String(msg.desktopId || ''),
          String(msg.message || 'Remote computer went offline.'),
        );
        return;
      }

      if (type === 'clipboard_sync') {
        const text = String(msg.text || '');
        const seq = Number(msg.seq || Date.now());
        if (text) {
          this.callbacks.onClipboardSync?.(text, seq);
        }
      }
    };

    socket.onclose = () => {
      this.authenticated = false;
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (!this.closed) {
        this.callbacks.onConnectionChange?.('disconnected', 'Reconnecting to live relay…');
        this.scheduleReconnect();
      }
    };

    socket.onerror = () => {
      // Handled by onclose
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, 2500);
  }
}
