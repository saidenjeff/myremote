# MyRemote — Web-Based Real-Time Screen Sharing & Remote Control

MyRemote is a browser-based real-time screen sharing and explicit-consent remote control application powered by **React**, **Vite**, **WebRTC** (Video + `RTCDataChannel`), and **Firebase** (Authentication, Cloud Firestore, and Firebase Realtime Database), ready for deployment on **Netlify**.

- **Customer Screen Share (`/`)**: Explicit browser-approved screen capture via `navigator.mediaDevices.getDisplayMedia()`, temporary session IDs, live preview, optional local Windows Desktop Control Agent pairing, explicit remote control approval/revoke kill-switch, and instant one-click stop.
- **Admin Login (`/admin/login`)**: Protected Firebase Authentication login (Email/Password and Google Sign-In) with Firestore RBAC verification (`admins/{uid}`).
- **Admin Dashboard (`/admin`)**: Real-time session overview metrics, automatic detection of new customer sessions, large live WebRTC screen viewer with **Request/Release Control** (mouse movement, left/right/middle clicks, scroll wheel, and full keyboard input), session activity logs, and authorized administrator management.

---

## Project Structure

```text
.
├── database.rules.json            # Firebase Realtime Database security rules
├── eslint.config.mjs              # ESLint config with @firebase/eslint-plugin-security-rules
├── firebase-applet-config.json    # Provisioned Firebase web config
├── firebase-blueprint.json        # Firestore schema blueprint
├── firebase.json                  # Firebase CLI rules manifest
├── firestore.rules                # Hardened Cloud Firestore security rules
├── index.html                     # HTML entry point & fonts
├── netlify.toml                   # Netlify build, SPA redirects, and display-capture header
├── package.json
├── .github/workflows/
│   └── build-windows-agent.yml    # GitHub Actions workflow to compile MyRemoteAgent.exe on Windows
├── public/
│   ├── _redirects                 # Netlify SPA redirect fallback
│   └── agent/
│       ├── MyRemote-Control-Agent.bat # Single-file 1-click Windows launcher (compiles & opens GUI .exe)
│       ├── myremote-agent.ps1     # Localhost Windows SendInput PowerShell agent
│       └── Start-MyRemote-Agent.bat # Legacy companion launcher for myremote-agent.ps1
├── windows-agent/
│   ├── MyRemoteAgent.cs           # Native Windows WinForms GUI agent (C# 5, zero dependencies)
│   └── Build-MyRemoteAgent.bat    # 1-click Windows builder -> public/agent/MyRemoteAgent.exe
├── security_spec.md               # Phase 0 security invariants & adversarial test payloads
├── vite.config.ts
└── src/
    ├── App.tsx                    # React Router (/, /admin/login, /admin)
    ├── index.css                  # Tailwind CSS v4 & typography tokens
    ├── main.tsx
    ├── components/
    │   ├── ErrorBoundary.tsx
    │   ├── LiveScreenViewer.tsx   # Admin live WebRTC <video> viewer & remote mouse/keyboard input
    │   ├── MyRemoteLogo.tsx
    │   └── ProtectedAdminRoute.tsx
    ├── contexts/
    │   └── AuthContext.tsx        # Firebase Auth & admin RBAC state
    ├── lib/
    │   ├── firebase.ts            # Firebase Auth, Firestore & RTDB init + error handling
    │   ├── localAgentBridge.ts    # Customer browser WebSocket bridge to 127.0.0.1:47821
    │   ├── remoteControl.ts       # WebRTC DataChannel protocol & video coordinate mapper
    │   ├── sessions.ts            # Firestore sessions, logs, and admin registry helpers
    │   ├── signaling.ts           # Dual-transport WebRTC signaling (RTDB + Firestore) + DataChannel
    │   ├── types.ts               # Shared TypeScript interfaces
    │   ├── validation.ts          # Blueprint-synced payload validation, SDP normalizer & tokens
    │   └── webrtcConfig.ts        # STUN defaults + optional TURN server env configuration
    └── pages/
        ├── AdminDashboardPage.tsx # /admin dashboard
        ├── AdminLoginPage.tsx     # /admin/login
        └── CustomerSharePage.tsx  # / customer landing, screen capture & control approval page
```

---

## 1. Firebase Console Setup

1. Open the [Firebase Console](https://console.firebase.google.com/) and select your project.
2. **Enable Authentication**:
   - Go to **Build -> Authentication -> Sign-in method**.
   - Enable **Email/Password** (required for email & password admin login).
   - Optionally keep **Google** enabled for verified Google admin sign-in.
   - Under **Authentication -> Settings -> Authorized domains**, add your Netlify domain (e.g., `your-site.netlify.app`) and `localhost`.
3. **Create an Authorized Administrator Account**:
   - Go to **Authentication -> Users -> Add user** and create your admin email & password.
   - Copy the newly created user's **User UID**.
   - Open **Firestore Database** and create a document in the `admins` collection:
     - Document ID: `<paste-user-uid>`
     - Fields:
       - `uid` (string): `<paste-user-uid>`
       - `email` (string): `your-admin@company.com`
       - `role` (string): `admin`
       - `createdAt` (timestamp): current timestamp
4. **Enable Realtime Database (Optional / Recommended for High-Frequency Signaling)**:
   - Go to **Build -> Realtime Database -> Create Database**.
   - Copy the database URL (`https://<project-id>-default-rtdb.firebaseio.com`) into `VITE_FIREBASE_DATABASE_URL`.
   - Deploy `database.rules.json` (paste into the Realtime Database **Rules** tab or run `firebase deploy --only database`).
   - *Note*: If `VITE_FIREBASE_DATABASE_URL` is not configured, MyRemote automatically uses token-gated Cloud Firestore signaling under `/sessions/{sessionId}/channels/{sessionToken}` so WebRTC works immediately without extra steps.
5. **Deploy Firestore Security Rules**:
   - Deploy `firestore.rules` via the Firebase Console **Firestore -> Rules** tab or Firebase CLI (`firebase deploy --only firestore:rules`).
   - Always review and audit security rules before broad public production use.

---

## 2. Local Windows Setup Instructions

1. Install **Node.js 20 LTS** from [nodejs.org](https://nodejs.org/).
2. Open **PowerShell** or **Command Prompt** in the project folder.
3. Copy `.env.example` to `.env` and fill in your Firebase public web configuration values:
   ```powershell
   copy .env.example .env
   ```
4. Install dependencies:
   ```powershell
   npm install
   ```
5. Start the local development server (runs on `http://localhost:3000`):
   ```powershell
   npm run dev
   ```
6. Build and verify the production bundle (`dist/`):
   ```powershell
   npm run build
   ```

---

## 3. Netlify Deployment Instructions

1. Push this repository to GitHub, GitLab, or Bitbucket (do **not** commit `.env`).
2. Log in to [Netlify](https://app.netlify.com/) and click **Add new site -> Import an existing project**.
3. Verify the build settings (automatically read from `netlify.toml`):
   - **Build command**: `npm run build`
   - **Publish directory**: `dist`
4. Open **Site configuration -> Environment variables** and add your `VITE_FIREBASE_*` keys (and optional `VITE_TURN_*` keys) from `.env.example`.
5. Click **Deploy site**.
6. Copy your live Netlify HTTPS URL (e.g., `https://myremote-app.netlify.app`) and add it to **Firebase Console -> Authentication -> Settings -> Authorized domains**.

---

## 4. Using Full Remote Mouse & Keyboard Control (Windows)

Web browsers intentionally sandbox websites from moving your operating system mouse cursor or typing into other desktop applications. MyRemote bridges approved WebRTC `RTCDataChannel` input commands to real Windows OS input using a lightweight local Windows GUI Control Agent (`127.0.0.1:47821`):

### Building the Standalone `MyRemoteAgent.exe` (~25 KB, No SDK Needed)

1. **On any Windows 10/11 PC**: Double-click `windows-agent\Build-MyRemoteAgent.bat` (uses Windows' built-in `.NET Framework 4.x csc.exe` — no Visual Studio or SDK required). It compiles `public/agent/MyRemoteAgent.exe` in ~2 seconds.
2. **Or via GitHub Actions**: Run the **Build MyRemote Windows Agent (.exe)** workflow (`.github/workflows/build-windows-agent.yml`) and download `MyRemoteAgent.exe` into `public/agent/MyRemoteAgent.exe`.
3. **Redeploy to Netlify**: As soon as `public/agent/MyRemoteAgent.exe` is present in the deployed site, the customer page automatically switches to a direct **Download MyRemoteAgent.exe (Windows)** button.
4. **Zero-setup fallback**: Even before building the `.exe`, customers can click **Download Windows Control Agent (1-Click)** (`MyRemote-Control-Agent.bat`), which compiles and opens the exact same native Windows GUI window automatically on double-click.

### Customer & Admin Remote Control Flow

1. **Customer shares Entire Screen**: On `/`, click **Share My Screen** and choose **Entire Screen** so coordinates map 1:1 to the Windows desktop.
2. **Customer opens the Windows Control Agent**: Download and double-click **MyRemoteAgent.exe** (or **MyRemote-Control-Agent.bat**). A native **MyRemote Control Agent** window opens displaying a fresh 12-character **Pairing Token**.
3. **Customer pairs the one-time token**: Click **Copy Token** in the agent window, paste it into the **Enable Full Mouse & Keyboard Control (Windows)** panel on `/`, and click **Pair Agent**.
4. **Admin requests control**: In `/admin`, click **View Screen** and then click **Request Control**.
5. **Customer approves**: Click **Allow Mouse & Keyboard Control** on `/`. The administrator can now move the mouse, left/right/middle click, scroll, and type directly on the customer's Windows desktop.
6. **Instant kill-switch**: Click **Revoke Control**, **Stop Sharing**, or **Stop Agent & Revoke Control** (or close the agent window) at any time to immediately stop OS input.

---

## 5. End-to-End Testing Checklist

Test using two separate browser windows (or two separate computers):

1. Open `/` in **Window A** (Customer).
2. Click **Share My Screen** and approve **Entire Screen** in the native browser prompt.
3. Confirm **Screen Sharing Active** and a temporary Session ID (`MR-...`) appear in Window A.
4. Open `/admin/login` in **Window B** (Admin) and sign in with an authorized administrator account.
5. Confirm the new customer session appears automatically in **Connected Devices & Sessions** on `/admin`.
6. Click **View Screen** in Window B and verify the customer's actual live screen streams inside the Live Screen Viewer.
7. Optionally pair the Windows Control Agent in Window A, click **Request Control** in Window B, click **Allow** in Window A, and verify mouse clicks & typing control the desktop.
8. Click **Stop Sharing** in Window A (or **Disconnect** in Window B) and verify all media tracks stop and the session updates to **Disconnected**.

---

## 6. Troubleshooting Guide

- **`getDisplayMedia` is unavailable or blocked**: Browsers require **HTTPS** (or `localhost`) for screen capture. Ensure you are accessing your Netlify `https://` URL on a desktop browser (Chrome, Edge, Firefox, or Safari 13+).
- **Remote clicks don't move the Windows cursor**: Confirm the customer ran `myremote-agent.ps1` / `Start-MyRemote-Agent.bat`, paired the 12-character token (showing **Agent Paired**), shared **Entire Screen** (not a single tab), and clicked **Allow Mouse & Keyboard Control**.
- **Email/Password login returns `auth/operation-not-allowed`**: Enable the Email/Password provider in Firebase Console -> Authentication -> Sign-in method.
- **"Access denied" after signing in**: Verify the user's UID exists in the Firestore `admins/{uid}` collection with `role: "admin"`.
- **WebRTC stays on "Connecting…" across different networks**: Corporate firewalls or symmetric NATs often block direct STUN peer-to-peer connections. Configure a TURN relay server using `VITE_TURN_URL`, `VITE_TURN_USERNAME`, and `VITE_TURN_CREDENTIAL`.
- **404 when refreshing `/admin` or `/admin/login` on Netlify**: Confirm `netlify.toml` and `public/_redirects` are present in your deployed repository.
