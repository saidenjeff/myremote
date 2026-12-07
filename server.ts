import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Load public Firebase config to verify admin Firebase ID tokens server-side
interface FirebaseAppletConfig {
  apiKey?: string;
  projectId?: string;
  firestoreDatabaseId?: string;
}

let appletConfig: FirebaseAppletConfig = {};
try {
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    appletConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseAppletConfig;
  }
} catch {
  appletConfig = {};
}

const FIREBASE_API_KEY = process.env.VITE_FIREBASE_API_KEY || appletConfig.apiKey || '';
const FIREBASE_PROJECT_ID = process.env.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId || '';
const FIREBASE_DB_ID =
  process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
  appletConfig.firestoreDatabaseId ||
  '(default)';
const BOOTSTRAPPED_ADMIN_EMAIL = 'saidenjeff@gmail.com';

// ---------------------------------------------------------------------------
// Server-side Firebase ID token verification (no Admin SDK IAM required)
// ---------------------------------------------------------------------------
interface VerifiedAdmin {
  uid: string;
  email: string;
  expiresAt: number;
}

const verifiedAdminCache = new Map<string, VerifiedAdmin>();

async function verifyFirebaseAdminToken(idToken: string): Promise<VerifiedAdmin | null> {
  if (!idToken || idToken.length < 50 || idToken.length > 8192 || !FIREBASE_API_KEY) {
    return null;
  }

  const cached = verifiedAdminCache.get(idToken);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!lookupRes.ok) return null;

    const data = (await lookupRes.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = data.users?.[0];
    if (!user?.localId || !user?.email) return null;

    const uid = user.localId;
    const email = user.email;
    const emailVerified = Boolean(user.emailVerified);

    let isAdmin =
      emailVerified && email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

    if (!isAdmin && FIREBASE_PROJECT_ID) {
      // Verify Firestore admins/{uid} record using the caller's own verified ID token
      const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        FIREBASE_PROJECT_ID,
      )}/databases/${encodeURIComponent(FIREBASE_DB_ID)}/documents/admins/${encodeURIComponent(uid)}`;
      const docRes = await fetch(adminDocUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (docRes.ok) {
        const docJson = (await docRes.json()) as {
          fields?: { role?: { stringValue?: string } };
        };
        if (docJson.fields?.role?.stringValue === 'admin') {
          isAdmin = true;
        }
      }
    }

    if (!isAdmin) return null;

    const verified: VerifiedAdmin = {
      uid,
      email,
      expiresAt: Date.now() + 5 * 60 * 1000, // Cache verified token for 5 minutes
    };
    verifiedAdminCache.set(idToken, verified);
    if (verifiedAdminCache.size > 200) {
      const oldestKey = verifiedAdminCache.keys().next().value;
      if (oldestKey) verifiedAdminCache.delete(oldestKey);
    }
    return verified;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Off-Database Real-Time Remote Desktop WebSocket Relay State
// ---------------------------------------------------------------------------
interface DesktopHostRecord {
  desktopId: string;
  password: string;
  deviceToken: string;
  machineName: string;
  osInfo: string;
  screenWidth: number;
  screenHeight: number;
  controlAllowed: boolean;
  connectedAtMs: number;
  lastSeenMs: number;
  ws: WebSocket;
  viewers: Set<AdminClientRecord>;
  lastBinaryFrame: Buffer | null;
}

interface AdminClientRecord {
  uid: string;
  email: string;
  ws: WebSocket;
  watchingDesktopId: string | null;
}

const hostsById = new Map<string, DesktopHostRecord>();
const adminClients = new Set<AdminClientRecord>();

function isValidNineDigitId(val: unknown): val is string {
  return typeof val === 'string' && /^[0-9]{9}$/.test(val);
}

function isValidToken(val: unknown): val is string {
  return typeof val === 'string' && /^[a-zA-Z0-9_-]{32,64}$/.test(val);
}

function sanitizeText(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send failure on closing socket
    }
  }
}

function serializeHostSummary(host: DesktopHostRecord) {
  const viewerEmails = Array.from(host.viewers).map((v) => v.email);
  return {
    desktopId: host.desktopId,
    password: host.password,
    deviceToken: host.deviceToken,
    machineName: host.machineName,
    osInfo: host.osInfo,
    screenWidth: host.screenWidth,
    screenHeight: host.screenHeight,
    controlAllowed: host.controlAllowed,
    status: host.viewers.size > 0 ? 'connected' : 'online',
    viewerActive: host.viewers.size > 0,
    activeAdminEmail: viewerEmails[0] || '',
    lastHeartbeatMs: host.lastSeenMs,
    connectedAtMs: host.connectedAtMs,
    transport: 'websocket',
  };
}

function broadcastHostsToAdmins(): void {
  const list = Array.from(hostsById.values())
    .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
    .map(serializeHostSummary);
  const message = JSON.stringify({ type: 'hosts_list', hosts: list });
  for (const admin of adminClients) {
    if (admin.ws.readyState === WebSocket.OPEN) {
      try {
        admin.ws.send(message);
      } catch {
        // Ignore stale admin socket
      }
    }
  }
}

function notifyHostViewerState(host: DesktopHostRecord): void {
  const active = host.viewers.size > 0;
  const firstViewer = active ? Array.from(host.viewers)[0] : null;
  sendJson(host.ws, {
    type: 'viewer_state',
    active,
    adminEmail: firstViewer ? firstViewer.email : '',
  });
}

function detachAdminFromHost(admin: AdminClientRecord): void {
  if (!admin.watchingDesktopId) return;
  const host = hostsById.get(admin.watchingDesktopId);
  admin.watchingDesktopId = null;
  if (host) {
    host.viewers.delete(admin);
    notifyHostViewerState(host);
    broadcastHostsToAdmins();
  }
}

function setupDesktopWebSocketRelay(server: http.Server): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024, // 2 MiB max binary HD JPEG frame
    perMessageDeflate: false, // JPEG is already compressed; skip CPU overhead
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname === '/ws/desktop') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
      return;
    }
    // Let non-desktop upgrades (if any) close cleanly
    socket.destroy();
  });

  // Periodic keepalive ping so dead NAT sockets are cleaned up automatically
  const pingInterval = setInterval(() => {
    for (const host of hostsById.values()) {
      if (host.ws.readyState === WebSocket.OPEN) {
        host.ws.ping();
      }
    }
    for (const admin of adminClients) {
      if (admin.ws.readyState === WebSocket.OPEN) {
        admin.ws.ping();
      }
    }
  }, 25_000);

  wss.on('close', () => {
    clearInterval(pingInterval);
  });

  wss.on('connection', (ws: WebSocket) => {
    let role: 'unknown' | 'host' | 'admin' = 'unknown';
    let hostRecord: DesktopHostRecord | null = null;
    let adminRecord: AdminClientRecord | null = null;

    // Require authentication within 15 seconds of connecting
    const authTimeout = setTimeout(() => {
      if (role === 'unknown' && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 15_000);

    ws.on('pong', () => {
      if (hostRecord) {
        hostRecord.lastSeenMs = Date.now();
      }
    });

    ws.on('message', async (raw: RawData, isBinary: boolean) => {
      // Fast-path binary HD video frames: Host -> Watching Admins (zero JSON parsing, zero DB writes!)
      if (isBinary) {
        if (role !== 'host' || !hostRecord) return;
        const buf = Buffer.isBuffer(raw)
          ? raw
          : Array.isArray(raw)
            ? Buffer.concat(raw)
            : Buffer.from(raw);
        if (buf.length < 10 || buf.length > 2 * 1024 * 1024) return;

        hostRecord.lastSeenMs = Date.now();
        hostRecord.lastBinaryFrame = buf;

        for (const viewer of hostRecord.viewers) {
          if (viewer.ws.readyState === WebSocket.OPEN && viewer.ws.bufferedAmount < 4 * 1024 * 1024) {
            try {
              viewer.ws.send(buf, { binary: true });
            } catch {
              // Ignore viewer send error
            }
          }
        }
        return;
      }

      // Text JSON control / registration / signaling messages
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      const type = typeof msg.type === 'string' ? msg.type : '';

      // 1. Windows Desktop Host registration
      if (role === 'unknown' && type === 'host_register') {
        const desktopId = msg.desktopId;
        const deviceToken = msg.deviceToken;
        const password = sanitizeText(msg.password, 12).toUpperCase();
        if (!isValidNineDigitId(desktopId) || !isValidToken(deviceToken) || !/^[A-Z0-9]{6,12}$/.test(password)) {
          sendJson(ws, { type: 'error', message: 'Invalid host registration credentials.' });
          ws.close(4003, 'Invalid credentials');
          return;
        }

        // Prevent hijacking an already-online desktopId with a different deviceToken
        const existing = hostsById.get(desktopId);
        if (existing && existing.deviceToken !== deviceToken && existing.ws.readyState === WebSocket.OPEN) {
          sendJson(ws, { type: 'error', message: 'Desktop ID conflict.' });
          ws.close(4009, 'Desktop ID already active');
          return;
        }

        clearTimeout(authTimeout);
        role = 'host';

        const inheritedViewers = existing ? existing.viewers : new Set<AdminClientRecord>();
        if (existing && existing.ws !== ws) {
          try {
            existing.ws.close(4000, 'Replaced by reconnect');
          } catch {
            // Ignore close error
          }
        }

        const now = Date.now();
        hostRecord = {
          desktopId,
          password,
          deviceToken,
          machineName: sanitizeText(msg.machineName, 80, 'Windows-PC'),
          osInfo: sanitizeText(msg.osInfo, 120, 'Windows'),
          screenWidth: Math.max(320, Math.min(7680, Number(msg.screenWidth) || 1920)),
          screenHeight: Math.max(240, Math.min(4320, Number(msg.screenHeight) || 1080)),
          controlAllowed: msg.controlAllowed !== false,
          connectedAtMs: existing ? existing.connectedAtMs : now,
          lastSeenMs: now,
          ws,
          viewers: inheritedViewers,
          lastBinaryFrame: null,
        };
        hostsById.set(desktopId, hostRecord);

        sendJson(ws, { type: 'host_registered', desktopId });
        if (hostRecord.viewers.size > 0) {
          notifyHostViewerState(hostRecord);
        }
        broadcastHostsToAdmins();
        return;
      }

      // 2. Administrator Browser authentication (verified via Firebase ID Token!)
      if (role === 'unknown' && type === 'admin_auth') {
        const idToken = typeof msg.idToken === 'string' ? msg.idToken : '';
        const verified = await verifyFirebaseAdminToken(idToken);
        if (!verified) {
          sendJson(ws, { type: 'auth_error', message: 'Unauthorized administrator token.' });
          ws.close(4003, 'Unauthorized');
          return;
        }

        clearTimeout(authTimeout);
        role = 'admin';
        adminRecord = {
          uid: verified.uid,
          email: verified.email,
          ws,
          watchingDesktopId: null,
        };
        adminClients.add(adminRecord);

        const list = Array.from(hostsById.values())
          .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
          .map(serializeHostSummary);
        sendJson(ws, { type: 'admin_authenticated', email: verified.email, hosts: list });
        return;
      }

      // 3. Host messages after registration
      if (role === 'host' && hostRecord) {
        hostRecord.lastSeenMs = Date.now();

        if (type === 'host_status') {
          if (typeof msg.controlAllowed === 'boolean') {
            hostRecord.controlAllowed = msg.controlAllowed;
            broadcastHostsToAdmins();
          }
          return;
        }

        if (type === 'clipboard_sync') {
          const text = sanitizeText(msg.text, 16000);
          const seq = Number(msg.seq) || Date.now();
          if (text) {
            for (const viewer of hostRecord.viewers) {
              sendJson(viewer.ws, {
                type: 'clipboard_sync',
                desktopId: hostRecord.desktopId,
                text,
                seq,
              });
            }
          }
          return;
        }

        if (type === 'ping') {
          sendJson(ws, { type: 'pong', ts: Date.now() });
          return;
        }
        return;
      }

      // 4. Admin messages after authentication
      if (role === 'admin' && adminRecord) {
        if (type === 'admin_subscribe') {
          const desktopId = typeof msg.desktopId === 'string' ? msg.desktopId.replace(/\D/g, '') : '';
          const qualityMode = msg.qualityMode === 'balanced' ? 'balanced' : 'hd';
          const targetHost = hostsById.get(desktopId);

          if (!targetHost || targetHost.ws.readyState !== WebSocket.OPEN) {
            sendJson(ws, {
              type: 'host_offline',
              desktopId,
              message: 'That computer is currently offline or not connected to the live relay.',
            });
            return;
          }

          // Optional password verification if admin connected via Partner ID + Password form
          if (typeof msg.password === 'string' && msg.password.trim()) {
            if (msg.password.trim().toUpperCase() !== targetHost.password.toUpperCase()) {
              sendJson(ws, { type: 'subscribe_error', message: 'Incorrect Password for that Partner ID.' });
              return;
            }
          }

          if (adminRecord.watchingDesktopId && adminRecord.watchingDesktopId !== desktopId) {
            detachAdminFromHost(adminRecord);
          }

          adminRecord.watchingDesktopId = desktopId;
          targetHost.viewers.add(adminRecord);

          sendJson(ws, {
            type: 'subscribed',
            host: serializeHostSummary(targetHost),
          });
          notifyHostViewerState(targetHost);
          sendJson(targetHost.ws, { type: 'quality', mode: qualityMode });
          broadcastHostsToAdmins();

          // Immediately deliver latest cached HD frame if available
          if (targetHost.lastBinaryFrame && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(targetHost.lastBinaryFrame, { binary: true });
            } catch {
              // Ignore send error
            }
          }
          return;
        }

        if (type === 'admin_unsubscribe') {
          detachAdminFromHost(adminRecord);
          return;
        }

        if (type === 'quality' && adminRecord.watchingDesktopId) {
          const host = hostsById.get(adminRecord.watchingDesktopId);
          if (host) {
            sendJson(host.ws, {
              type: 'quality',
              mode: msg.mode === 'balanced' ? 'balanced' : 'hd',
            });
          }
          return;
        }

        if (type === 'input' && adminRecord.watchingDesktopId) {
          const host = hostsById.get(adminRecord.watchingDesktopId);
          if (host && host.controlAllowed && Array.isArray(msg.cmds) && msg.cmds.length <= 64) {
            sendJson(host.ws, {
              type: 'input',
              cmds: msg.cmds,
            });
          }
          return;
        }

        if (type === 'ping') {
          sendJson(ws, { type: 'pong', ts: Date.now() });
          return;
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (role === 'host' && hostRecord) {
        if (hostsById.get(hostRecord.desktopId) === hostRecord) {
          hostsById.delete(hostRecord.desktopId);
          for (const viewer of hostRecord.viewers) {
            if (viewer.watchingDesktopId === hostRecord.desktopId) {
              viewer.watchingDesktopId = null;
            }
            sendJson(viewer.ws, {
              type: 'host_offline',
              desktopId: hostRecord.desktopId,
              message: `${hostRecord.machineName} disconnected.`,
            });
          }
          broadcastHostsToAdmins();
        }
      } else if (role === 'admin' && adminRecord) {
        detachAdminFromHost(adminRecord);
        adminClients.delete(adminRecord);
      }
    });

    ws.on('error', () => {
      // Handled cleanly in close event
    });
  });
}

// ---------------------------------------------------------------------------
// Express HTTP Server + Static /agent Downloads + Vite Middleware (dev)
// ---------------------------------------------------------------------------
async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      relayTransport: 'websocket',
      onlineDesktops: hostsById.size,
    });
  });

  // Always serve /agent/* binaries with explicit download headers and strict 404 when absent
  app.use('/agent', (req, res, next) => {
    const rawUrl = (req.url || '/').split('?')[0];
    const safeName = path.basename(decodeURIComponent(rawUrl));
    if (!safeName || safeName === '/' || safeName === '.') {
      next();
      return;
    }

    const agentDir = path.resolve(__dirname, IS_PROD ? 'dist/agent' : 'public/agent');
    const filePath = path.resolve(agentDir, safeName);
    if (!filePath.startsWith(agentDir + path.sep)) {
      res.status(403).end('Forbidden');
      return;
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }

    const ext = path.extname(safeName).toLowerCase();
    if (ext === '.bat' || ext === '.exe') {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    } else if (ext === '.ps1') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    }

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(fs.statSync(filePath).size));
      res.status(200).end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });

  const server = http.createServer(app);
  setupDesktopWebSocketRelay(server);

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MyRemote server listening on http://0.0.0.0:${PORT} (WebSocket relay: /ws/desktop)`);
  });
}

void startServer();
