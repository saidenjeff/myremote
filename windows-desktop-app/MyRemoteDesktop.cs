// =============================================================================
// MyRemote Desktop — Standalone UltraViewer-Style Windows Remote Control App
// =============================================================================
// Single-file native Windows desktop application:
//   - 100% Off-Database Binary WebSocket HD Streaming (zero Firestore frame writes!)
//   - Instant Mouse, Keyboard, and Two-Way Clipboard Sync over WebSockets
//   - Permanent 9-Digit Partner ID & Password + Auto-Minimize & Background Tray
//
// Compiles cleanly with Windows built-in C# 5 compiler (zero SDK / NuGet needed):
//   Run windows-desktop-app\Build-MyRemoteDesktop.bat on Windows 10 / 11
//   Output: public\agent\MyRemoteDesktop.exe (~45 KB standalone executable)
// =============================================================================

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("MyRemote Desktop")]
[assembly: AssemblyDescription("MyRemote Remote Support and Desktop Control Client")]
[assembly: AssemblyCompany("MyRemote")]
[assembly: AssemblyProduct("MyRemote Desktop")]
[assembly: AssemblyCopyright("Copyright (c) 2026 MyRemote")]
[assembly: AssemblyVersion("3.0.0.0")]
[assembly: AssemblyFileVersion("3.0.0.0")]

namespace MyRemoteDesktop
{
    internal static class NativeWin32
    {
        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        private static extern bool GetCursorInfo(out CURSORINFO pci);

        [DllImport("user32.dll")]
        private static extern bool DrawIconEx(
            IntPtr hdc, int xLeft, int yTop, IntPtr hIcon,
            int cxWidth, int cyHeight, int istepIfAniCur,
            IntPtr hbrFlickerFreeDraw, int diFlags);

        private const int CURSOR_SHOWING = 0x00000001;
        private const int DI_NORMAL = 0x0003;

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int x;
            public int y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct CURSORINFO
        {
            public int cbSize;
            public int flags;
            public IntPtr hCursor;
            public POINT ptScreenPos;
        }

        private const uint INPUT_MOUSE = 0;
        private const uint INPUT_KEYBOARD = 1;

        private const uint MOUSEEVENTF_MOVE = 0x0001;
        private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        private const uint MOUSEEVENTF_LEFTUP = 0x0004;
        private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        private const uint MOUSEEVENTF_WHEEL = 0x0800;
        private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

        private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        private const uint KEYEVENTF_KEYUP = 0x0002;
        private const uint KEYEVENTF_UNICODE = 0x0004;

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public uint type;
            public InputUnion u;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        private static readonly Dictionary<string, ushort> CodeToVk = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase)
        {
            { "Backspace", 0x08 }, { "Tab", 0x09 }, { "Enter", 0x0D }, { "NumpadEnter", 0x0D },
            { "ShiftLeft", 0xA0 }, { "ShiftRight", 0xA1 },
            { "ControlLeft", 0xA2 }, { "ControlRight", 0xA3 },
            { "AltLeft", 0xA4 }, { "AltRight", 0xA5 },
            { "Pause", 0x13 }, { "CapsLock", 0x14 }, { "Escape", 0x1B }, { "Space", 0x20 },
            { "PageUp", 0x21 }, { "PageDown", 0x22 }, { "End", 0x23 }, { "Home", 0x24 },
            { "ArrowLeft", 0x25 }, { "ArrowUp", 0x26 }, { "ArrowRight", 0x27 }, { "ArrowDown", 0x28 },
            { "PrintScreen", 0x2C }, { "Insert", 0x2D }, { "Delete", 0x2E },
            { "Digit0", 0x30 }, { "Digit1", 0x31 }, { "Digit2", 0x32 }, { "Digit3", 0x33 }, { "Digit4", 0x34 },
            { "Digit5", 0x35 }, { "Digit6", 0x36 }, { "Digit7", 0x37 }, { "Digit8", 0x38 }, { "Digit9", 0x39 },
            { "KeyA", 0x41 }, { "KeyB", 0x42 }, { "KeyC", 0x43 }, { "KeyD", 0x44 }, { "KeyE", 0x45 },
            { "KeyF", 0x46 }, { "KeyG", 0x47 }, { "KeyH", 0x48 }, { "KeyI", 0x49 }, { "KeyJ", 0x4A },
            { "KeyK", 0x4B }, { "KeyL", 0x4C }, { "KeyM", 0x4D }, { "KeyN", 0x4E }, { "KeyO", 0x4F },
            { "KeyP", 0x50 }, { "KeyQ", 0x51 }, { "KeyR", 0x52 }, { "KeyS", 0x53 }, { "KeyT", 0x54 },
            { "KeyU", 0x55 }, { "KeyV", 0x56 }, { "KeyW", 0x57 }, { "KeyX", 0x58 }, { "KeyY", 0x59 }, { "KeyZ", 0x5A },
            { "MetaLeft", 0x5B }, { "MetaRight", 0x5C }, { "ContextMenu", 0x5D },
            { "Numpad0", 0x60 }, { "Numpad1", 0x61 }, { "Numpad2", 0x62 }, { "Numpad3", 0x63 }, { "Numpad4", 0x64 },
            { "Numpad5", 0x65 }, { "Numpad6", 0x66 }, { "Numpad7", 0x67 }, { "Numpad8", 0x68 }, { "Numpad9", 0x69 },
            { "NumpadMultiply", 0x6A }, { "NumpadAdd", 0x6B }, { "NumpadSubtract", 0x6D }, { "NumpadDecimal", 0x6E }, { "NumpadDivide", 0x6F },
            { "F1", 0x70 }, { "F2", 0x71 }, { "F3", 0x72 }, { "F4", 0x73 }, { "F5", 0x74 }, { "F6", 0x75 },
            { "F7", 0x76 }, { "F8", 0x77 }, { "F9", 0x78 }, { "F10", 0x79 }, { "F11", 0x7A }, { "F12", 0x7B },
            { "NumLock", 0x90 }, { "ScrollLock", 0x91 },
            { "Semicolon", 0xBA }, { "Equal", 0xBB }, { "Comma", 0xBC }, { "Minus", 0xBD },
            { "Period", 0xBE }, { "Slash", 0xBF }, { "Backquote", 0xC0 },
            { "BracketLeft", 0xDB }, { "Backslash", 0xDC }, { "BracketRight", 0xDD }, { "Quote", 0xDE }
        };

        private static readonly HashSet<string> ExtendedCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Insert", "Delete", "Home", "End", "PageUp", "PageDown",
            "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
            "ControlRight", "AltRight", "MetaLeft", "MetaRight", "NumpadEnter", "NumpadDivide"
        };

        public static void DrawCursorOnGraphics(Graphics g, int originX, int originY)
        {
            try
            {
                CURSORINFO ci = new CURSORINFO();
                ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
                if (GetCursorInfo(out ci) && ci.flags == CURSOR_SHOWING && ci.hCursor != IntPtr.Zero)
                {
                    IntPtr hdc = g.GetHdc();
                    try
                    {
                        DrawIconEx(hdc, ci.ptScreenPos.x - originX, ci.ptScreenPos.y - originY, ci.hCursor, 0, 0, 0, IntPtr.Zero, DI_NORMAL);
                    }
                    finally
                    {
                        g.ReleaseHdc(hdc);
                    }
                }
            }
            catch
            {
                // Non-fatal if cursor cannot be drawn
            }
        }

        private static int ClampNormalized(double n)
        {
            if (n < 0.0) n = 0.0;
            if (n > 1.0) n = 1.0;
            return (int)Math.Round(n * 65535.0);
        }

        public static void MoveMouse(double nx, double ny)
        {
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_MOUSE;
            inputs[0].u.mi.dx = ClampNormalized(nx);
            inputs[0].u.mi.dy = ClampNormalized(ny);
            inputs[0].u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE;
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void MouseButton(string button, bool isDown, double nx, double ny)
        {
            MoveMouse(nx, ny);
            uint flag = 0;
            if (button == "left") flag = isDown ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
            else if (button == "right") flag = isDown ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
            else if (button == "middle") flag = isDown ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
            if (flag == 0) return;

            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_MOUSE;
            inputs[0].u.mi.dwFlags = flag;
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void MouseWheel(double deltaY)
        {
            int ticks = (int)Math.Round(-deltaY * 1.2);
            if (ticks == 0) ticks = deltaY > 0 ? -120 : 120;
            if (ticks > 600) ticks = 600;
            if (ticks < -600) ticks = -600;

            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_MOUSE;
            inputs[0].u.mi.dwFlags = MOUSEEVENTF_WHEEL;
            inputs[0].u.mi.mouseData = unchecked((uint)ticks);
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void TypeText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            List<INPUT> list = new List<INPUT>(text.Length * 2);
            for (int i = 0; i < text.Length; i++)
            {
                char ch = text[i];
                if (ch == '\r') continue;
                if (ch == '\n')
                {
                    INPUT kd = new INPUT();
                    kd.type = INPUT_KEYBOARD;
                    kd.u.ki.wVk = 0x0D;
                    list.Add(kd);

                    INPUT ku = new INPUT();
                    ku.type = INPUT_KEYBOARD;
                    ku.u.ki.wVk = 0x0D;
                    ku.u.ki.dwFlags = KEYEVENTF_KEYUP;
                    list.Add(ku);
                    continue;
                }

                INPUT down = new INPUT();
                down.type = INPUT_KEYBOARD;
                down.u.ki.wScan = (ushort)ch;
                down.u.ki.dwFlags = KEYEVENTF_UNICODE;
                list.Add(down);

                INPUT up = new INPUT();
                up.type = INPUT_KEYBOARD;
                up.u.ki.wScan = (ushort)ch;
                up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
                list.Add(up);
            }

            if (list.Count > 0)
            {
                SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
            }
        }

        public static void KeyEvent(string code, string key, bool isDown)
        {
            ushort vk;
            if (!string.IsNullOrEmpty(code) && CodeToVk.TryGetValue(code, out vk))
            {
                uint flags = isDown ? 0u : KEYEVENTF_KEYUP;
                if (ExtendedCodes.Contains(code)) flags |= KEYEVENTF_EXTENDEDKEY;

                INPUT[] inputs = new INPUT[1];
                inputs[0].type = INPUT_KEYBOARD;
                inputs[0].u.ki.wVk = vk;
                inputs[0].u.ki.dwFlags = flags;
                SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
                return;
            }

            if (!string.IsNullOrEmpty(key) && key.Length == 1)
            {
                INPUT[] inputs = new INPUT[1];
                inputs[0].type = INPUT_KEYBOARD;
                inputs[0].u.ki.wScan = (ushort)key[0];
                inputs[0].u.ki.dwFlags = KEYEVENTF_UNICODE | (isDown ? 0u : KEYEVENTF_KEYUP);
                SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
            }
        }

        public static void SendCtrlCombo(ushort keyVk)
        {
            INPUT[] inputs = new INPUT[4];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].u.ki.wVk = 0xA2; // ControlLeft

            inputs[1].type = INPUT_KEYBOARD;
            inputs[1].u.ki.wVk = keyVk;

            inputs[2].type = INPUT_KEYBOARD;
            inputs[2].u.ki.wVk = keyVk;
            inputs[2].u.ki.dwFlags = KEYEVENTF_KEYUP;

            inputs[3].type = INPUT_KEYBOARD;
            inputs[3].u.ki.wVk = 0xA2;
            inputs[3].u.ki.dwFlags = KEYEVENTF_KEYUP;

            SendInput(4, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void SendShortcut(string name)
        {
            if (name == "win")
            {
                KeyEvent("MetaLeft", "", true);
                KeyEvent("MetaLeft", "", false);
            }
            else if (name == "esc")
            {
                KeyEvent("Escape", "", true);
                KeyEvent("Escape", "", false);
            }
            else if (name == "alt_tab")
            {
                KeyEvent("AltLeft", "", true);
                KeyEvent("Tab", "", true);
                KeyEvent("Tab", "", false);
                KeyEvent("AltLeft", "", false);
            }
            else if (name == "show_desktop")
            {
                KeyEvent("MetaLeft", "", true);
                KeyEvent("KeyD", "d", true);
                KeyEvent("KeyD", "d", false);
                KeyEvent("MetaLeft", "", false);
            }
            else if (name == "task_mgr")
            {
                KeyEvent("ControlLeft", "", true);
                KeyEvent("ShiftLeft", "", true);
                KeyEvent("Escape", "", true);
                KeyEvent("Escape", "", false);
                KeyEvent("ShiftLeft", "", false);
                KeyEvent("ControlLeft", "", false);
            }
        }
    }

    internal static class PersistentIdentity
    {
        public static string ConfigDir
        {
            get
            {
                string root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                return Path.Combine(root, "MyRemoteDesktop");
            }
        }

        private static string ConfigPath
        {
            get { return Path.Combine(ConfigDir, "device.cfg"); }
        }

        public static string RelayConfigPath
        {
            get { return Path.Combine(ConfigDir, "relay.cfg"); }
        }

        public static void LoadOrCreate(out string desktopId, out string password, out string deviceToken)
        {
            try
            {
                if (File.Exists(ConfigPath))
                {
                    string[] lines = File.ReadAllLines(ConfigPath, Encoding.UTF8);
                    if (lines.Length >= 3)
                    {
                        string id = lines[0].Trim();
                        string pw = lines[1].Trim().ToUpperInvariant();
                        string tok = lines[2].Trim();
                        if (IsNineDigits(id) && pw.Length >= 6 && pw.Length <= 12 && tok.Length >= 32 && tok.Length <= 64)
                        {
                            desktopId = id;
                            password = pw;
                            deviceToken = tok;
                            return;
                        }
                    }
                }
            }
            catch
            {
                // Fall through and generate fresh identity if file is unreadable
            }

            desktopId = GenerateDigits(9);
            password = GeneratePassword(6);
            deviceToken = GenerateSecretToken(40);

            try
            {
                if (!Directory.Exists(ConfigDir))
                {
                    Directory.CreateDirectory(ConfigDir);
                }
                File.WriteAllLines(ConfigPath, new string[] { desktopId, password, deviceToken }, Encoding.UTF8);
            }
            catch
            {
                // Non-fatal if AppData is read-only
            }
        }

        private static bool IsNineDigits(string s)
        {
            if (string.IsNullOrEmpty(s) || s.Length != 9) return false;
            for (int i = 0; i < 9; i++)
            {
                if (s[i] < '0' || s[i] > '9') return false;
            }
            return true;
        }

        private static string GenerateDigits(int length)
        {
            byte[] bytes = new byte[length];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            char[] chars = new char[length];
            for (int i = 0; i < length; i++)
            {
                int digit = bytes[i] % 10;
                if (i == 0 && digit == 0) digit = 1 + (bytes[i] % 9);
                chars[i] = (char)('0' + digit);
            }
            return new string(chars);
        }

        private static string GeneratePassword(int length)
        {
            const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
            byte[] bytes = new byte[length];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            char[] chars = new char[length];
            for (int i = 0; i < length; i++)
            {
                chars[i] = alphabet[bytes[i] % alphabet.Length];
            }
            return new string(chars);
        }

        private static string GenerateSecretToken(int length)
        {
            const string alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
            byte[] bytes = new byte[length];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            char[] chars = new char[length];
            for (int i = 0; i < length; i++)
            {
                chars[i] = alphabet[bytes[i] % alphabet.Length];
            }
            return new string(chars);
        }
    }

    // Optional one-time lightweight metadata registration in Firestore (never writes frames, input, clipboard, or heartbeats)
    internal static class OptionalDirectorySync
    {
        private const string ProjectId = "gen-lang-client-0160626284";
        private const string DatabaseId = "ai-studio-6666d29a-1172-48ba-858c-e04cff385f24";
        private const string ApiKey = "AIzaSyDOXgkWVGpNZ1JN-g3XvN97qc8E3TKhEC4";

        private static Dictionary<string, object> Str(string val)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["stringValue"] = val ?? "";
            return d;
        }

        private static Dictionary<string, object> Int(long val)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["integerValue"] = val.ToString(CultureInfo.InvariantCulture);
            return d;
        }

        private static Dictionary<string, object> Bool(bool val)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["booleanValue"] = val;
            return d;
        }

        private static Dictionary<string, object> Ts(DateTime utc)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["timestampValue"] = utc.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
            return d;
        }

        public static void TrySaveDirectoryRecordOnce(
            string desktopId,
            string password,
            string deviceToken,
            string machineName,
            string osInfo,
            int screenWidth,
            int screenHeight,
            bool controlAllowed,
            long nowMs)
        {
            try
            {
                DateTime now = DateTime.UtcNow;
                string baseUrl = "https://firestore.googleapis.com/v1/projects/" + ProjectId +
                                 "/databases/" + DatabaseId + "/documents/desktop_sessions/" + desktopId +
                                 "?key=" + Uri.EscapeDataString(ApiKey);

                // First try lightweight update of existing record
                Dictionary<string, object> updateFields = new Dictionary<string, object>();
                updateFields["password"] = Str(password);
                updateFields["controlAllowed"] = Bool(controlAllowed);
                updateFields["status"] = Str("online");
                updateFields["viewerActive"] = Bool(false);
                updateFields["activeAdminEmail"] = Str("");
                updateFields["lastHeartbeatMs"] = Int(nowMs);
                updateFields["deviceTokenProof"] = Str(deviceToken);
                updateFields["machineName"] = Str(machineName);
                updateFields["osInfo"] = Str(osInfo);
                updateFields["screenWidth"] = Int(screenWidth);
                updateFields["screenHeight"] = Int(screenHeight);
                updateFields["updatedAt"] = Ts(now);

                string updateUrl = baseUrl +
                    "&currentDocument.exists=true" +
                    "&updateMask.fieldPaths=password" +
                    "&updateMask.fieldPaths=controlAllowed" +
                    "&updateMask.fieldPaths=status" +
                    "&updateMask.fieldPaths=viewerActive" +
                    "&updateMask.fieldPaths=activeAdminEmail" +
                    "&updateMask.fieldPaths=lastHeartbeatMs" +
                    "&updateMask.fieldPaths=deviceTokenProof" +
                    "&updateMask.fieldPaths=machineName" +
                    "&updateMask.fieldPaths=osInfo" +
                    "&updateMask.fieldPaths=screenWidth" +
                    "&updateMask.fieldPaths=screenHeight" +
                    "&updateMask.fieldPaths=updatedAt";

                if (TryPatch(updateUrl, updateFields)) return;

                // Otherwise create once if new device
                Dictionary<string, object> createFields = new Dictionary<string, object>();
                createFields["desktopId"] = Str(desktopId);
                createFields["password"] = Str(password);
                createFields["deviceToken"] = Str(deviceToken);
                createFields["deviceTokenProof"] = Str("");
                createFields["machineName"] = Str(machineName);
                createFields["osInfo"] = Str(osInfo);
                createFields["screenWidth"] = Int(screenWidth);
                createFields["screenHeight"] = Int(screenHeight);
                createFields["status"] = Str("online");
                createFields["controlAllowed"] = Bool(controlAllowed);
                createFields["viewerActive"] = Bool(false);
                createFields["activeAdminEmail"] = Str("");
                createFields["lastHeartbeatMs"] = Int(nowMs);
                createFields["createdAt"] = Ts(now);
                createFields["updatedAt"] = Ts(now);

                TryPatch(baseUrl + "&currentDocument.exists=false", createFields);
            }
            catch
            {
                // Completely non-fatal: live WebSocket relay operates independently even if Firestore quota is full
            }
        }

        private static bool TryPatch(string url, Dictionary<string, object> fields)
        {
            try
            {
                Dictionary<string, object> payload = new Dictionary<string, object>();
                payload["fields"] = fields;
                JavaScriptSerializer s = new JavaScriptSerializer();
                byte[] bodyBytes = Encoding.UTF8.GetBytes(s.Serialize(payload));

                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "PATCH";
                req.Timeout = 8000;
                req.ReadWriteTimeout = 8000;
                req.ContentType = "application/json; charset=utf-8";
                req.ContentLength = bodyBytes.Length;
                req.Proxy = null;

                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(bodyBytes, 0, bodyBytes.Length);
                }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 300;
                }
            }
            catch
            {
                return false;
            }
        }
    }

    internal sealed class DesktopAppForm : Form
    {
        private const string DefaultRelayUrl = "wss://ais-pre-elqiklcyrweep6zbabjxdm-138775117950.asia-southeast1.run.app/ws/desktop";

        private readonly string _desktopId;
        private readonly string _password;
        private readonly string _deviceToken;
        private readonly string _machineName;
        private readonly string _osInfo;
        private readonly int _screenWidth;
        private readonly int _screenHeight;
        private readonly string _relayUrl;

        private volatile bool _running = true;
        private volatile bool _forceExit = false;
        private volatile bool _wsConnected = false;
        private volatile bool _viewerActive = false;
        private volatile bool _controlAllowed = true;
        private volatile bool _hdQuality = true;
        private volatile bool _useSystemProxy = false;
        private bool _autoMinimizeDone = false;

        private ClientWebSocket _ws;
        private CancellationTokenSource _wsCts;
        private readonly object _wsSendLock = new object();

        private string _activeAdminEmail = "";
        private long _frameSeq = 0;
        private string _lastFrameHash = "";

        private long _clipboardSeq = 0;
        private string _lastSyncedClipboard = "";
        private readonly object _clipSyncLock = new object();

        private readonly TextBox _idBox;
        private readonly TextBox _passBox;
        private readonly Button _copyBothButton;
        private readonly CheckBox _controlCheckBox;
        private readonly Label _statusDot;
        private readonly Label _statusLabel;
        private readonly Label _detailLabel;
        private readonly Button _hideToTrayButton;
        private readonly NotifyIcon _trayIcon;
        private readonly System.Windows.Forms.Timer _autoHideTimer;
        private readonly System.Windows.Forms.Timer _clipboardWatchTimer;

        private readonly ImageCodecInfo _jpegCodec;

        public DesktopAppForm()
        {
            PersistentIdentity.LoadOrCreate(out _desktopId, out _password, out _deviceToken);
            _relayUrl = ResolveRelayUrl();
            _machineName = Sanitize(Environment.MachineName, 80, "Windows-PC");

            Rectangle bounds = Screen.PrimaryScreen.Bounds;
            _screenWidth = Math.Max(320, Math.Min(7680, bounds.Width));
            _screenHeight = Math.Max(240, Math.Min(4320, bounds.Height));
            _osInfo = Sanitize("Windows (" + _screenWidth + "x" + _screenHeight + ")", 120, "Windows");
            _jpegCodec = FindJpegCodec();

            this.Text = "MyRemote Desktop";
            this.ClientSize = new Size(440, 358);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.White;
            this.Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            // Top brand header
            Panel header = new Panel();
            header.BackColor = Color.FromArgb(15, 23, 42);
            header.Location = new Point(0, 0);
            header.Size = new Size(440, 64);
            this.Controls.Add(header);

            Label brandTitle = new Label();
            brandTitle.Text = "MyRemote Desktop";
            brandTitle.Font = new Font("Segoe UI", 14f, FontStyle.Bold);
            brandTitle.ForeColor = Color.White;
            brandTitle.Location = new Point(22, 11);
            brandTitle.AutoSize = true;
            header.Controls.Add(brandTitle);

            Label brandSub = new Label();
            brandSub.Text = "Permanent ID & Password  |  Direct WebSocket HD Relay";
            brandSub.Font = new Font("Segoe UI", 8.25f, FontStyle.Regular);
            brandSub.ForeColor = Color.FromArgb(148, 163, 184);
            brandSub.Location = new Point(23, 38);
            brandSub.AutoSize = true;
            header.Controls.Add(brandSub);

            // Your ID row
            Label idCaption = new Label();
            idCaption.Text = "Your ID (Permanent)";
            idCaption.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            idCaption.ForeColor = Color.FromArgb(51, 65, 85);
            idCaption.Location = new Point(24, 80);
            idCaption.AutoSize = true;
            this.Controls.Add(idCaption);

            _idBox = new TextBox();
            _idBox.Text = FormatDesktopId(_desktopId);
            _idBox.ReadOnly = true;
            _idBox.Font = new Font("Consolas", 16f, FontStyle.Bold);
            _idBox.ForeColor = Color.FromArgb(15, 23, 42);
            _idBox.BackColor = Color.FromArgb(248, 250, 252);
            _idBox.BorderStyle = BorderStyle.FixedSingle;
            _idBox.TextAlign = HorizontalAlignment.Center;
            _idBox.Location = new Point(24, 102);
            _idBox.Size = new Size(256, 36);
            this.Controls.Add(_idBox);

            _copyBothButton = new Button();
            _copyBothButton.Text = "Copy ID & Pass";
            _copyBothButton.FlatStyle = FlatStyle.Flat;
            _copyBothButton.FlatAppearance.BorderSize = 0;
            _copyBothButton.BackColor = Color.FromArgb(29, 78, 216);
            _copyBothButton.ForeColor = Color.White;
            _copyBothButton.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            _copyBothButton.Location = new Point(290, 102);
            _copyBothButton.Size = new Size(126, 34);
            _copyBothButton.Cursor = Cursors.Hand;
            _copyBothButton.Click += OnCopyBothClick;
            this.Controls.Add(_copyBothButton);

            // Password row
            Label passCaption = new Label();
            passCaption.Text = "Password (Permanent)";
            passCaption.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            passCaption.ForeColor = Color.FromArgb(51, 65, 85);
            passCaption.Location = new Point(24, 150);
            passCaption.AutoSize = true;
            this.Controls.Add(passCaption);

            _passBox = new TextBox();
            _passBox.Text = _password;
            _passBox.ReadOnly = true;
            _passBox.Font = new Font("Consolas", 16f, FontStyle.Bold);
            _passBox.ForeColor = Color.FromArgb(29, 78, 216);
            _passBox.BackColor = Color.FromArgb(248, 250, 252);
            _passBox.BorderStyle = BorderStyle.FixedSingle;
            _passBox.TextAlign = HorizontalAlignment.Center;
            _passBox.Location = new Point(24, 172);
            _passBox.Size = new Size(392, 36);
            this.Controls.Add(_passBox);

            // Remote control checkbox
            _controlCheckBox = new CheckBox();
            _controlCheckBox.Text = "Allow Remote Mouse, Keyboard && Clipboard Control";
            _controlCheckBox.Checked = true;
            _controlCheckBox.ForeColor = Color.FromArgb(15, 23, 42);
            _controlCheckBox.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            _controlCheckBox.Location = new Point(24, 222);
            _controlCheckBox.AutoSize = true;
            _controlCheckBox.CheckedChanged += OnControlToggleChanged;
            this.Controls.Add(_controlCheckBox);

            // Status card
            Panel statusCard = new Panel();
            statusCard.BackColor = Color.FromArgb(248, 250, 252);
            statusCard.BorderStyle = BorderStyle.FixedSingle;
            statusCard.Location = new Point(24, 252);
            statusCard.Size = new Size(392, 48);
            this.Controls.Add(statusCard);

            _statusDot = new Label();
            _statusDot.Text = "\u25CF";
            _statusDot.Font = new Font("Segoe UI", 12f, FontStyle.Regular);
            _statusDot.ForeColor = Color.FromArgb(217, 119, 6);
            _statusDot.Location = new Point(10, 8);
            _statusDot.AutoSize = true;
            statusCard.Controls.Add(_statusDot);

            _statusLabel = new Label();
            _statusLabel.Text = "Connecting to live WebSocket relay...";
            _statusLabel.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            _statusLabel.ForeColor = Color.FromArgb(15, 23, 42);
            _statusLabel.Location = new Point(30, 7);
            _statusLabel.Size = new Size(352, 18);
            statusCard.Controls.Add(_statusLabel);

            _detailLabel = new Label();
            _detailLabel.Text = "PC: " + _machineName + "  |  " + _screenWidth + "x" + _screenHeight;
            _detailLabel.Font = new Font("Segoe UI", 8f, FontStyle.Regular);
            _detailLabel.ForeColor = Color.FromArgb(100, 116, 139);
            _detailLabel.Location = new Point(30, 26);
            _detailLabel.Size = new Size(352, 16);
            statusCard.Controls.Add(_detailLabel);

            // Bottom button (Minimize to background tray)
            _hideToTrayButton = new Button();
            _hideToTrayButton.Text = "Hide to Background (Keep Same ID && Password)";
            _hideToTrayButton.FlatStyle = FlatStyle.Flat;
            _hideToTrayButton.FlatAppearance.BorderSize = 0;
            _hideToTrayButton.BackColor = Color.FromArgb(15, 23, 42);
            _hideToTrayButton.ForeColor = Color.White;
            _hideToTrayButton.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            _hideToTrayButton.Location = new Point(24, 310);
            _hideToTrayButton.Size = new Size(392, 34);
            _hideToTrayButton.Cursor = Cursors.Hand;
            _hideToTrayButton.Click += delegate { MinimizeToTray(); };
            this.Controls.Add(_hideToTrayButton);

            // System Tray Icon & Menu so closing window keeps running in background
            ContextMenuStrip trayMenu = new ContextMenuStrip();
            trayMenu.Items.Add("Show MyRemote Desktop", null, delegate { RestoreFromTray(); });
            trayMenu.Items.Add("Copy ID && Password", null, OnCopyBothClick);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("Quit MyRemote Completely", null, delegate { ForceExitApp(); });

            _trayIcon = new NotifyIcon();
            _trayIcon.Icon = SystemIcons.Application;
            _trayIcon.Text = "MyRemote Desktop - ID: " + FormatDesktopId(_desktopId);
            _trayIcon.ContextMenuStrip = trayMenu;
            _trayIcon.Visible = true;
            _trayIcon.DoubleClick += delegate { RestoreFromTray(); };
            _trayIcon.MouseClick += delegate(object s, MouseEventArgs me)
            {
                if (me.Button == MouseButtons.Left) RestoreFromTray();
            };

            // Auto-minimize 2 seconds after ID & Password are online
            _autoHideTimer = new System.Windows.Forms.Timer();
            _autoHideTimer.Interval = 2000;
            _autoHideTimer.Tick += delegate
            {
                _autoHideTimer.Stop();
                if (!_autoMinimizeDone && !this.IsDisposed)
                {
                    _autoMinimizeDone = true;
                    MinimizeToTray();
                }
            };

            // Watch remote clipboard changes every 1.2s while admin is connected
            _clipboardWatchTimer = new System.Windows.Forms.Timer();
            _clipboardWatchTimer.Interval = 1200;
            _clipboardWatchTimer.Tick += OnClipboardWatchTick;
            _clipboardWatchTimer.Start();

            this.Shown += OnFormShown;
            this.FormClosing += OnFormClosing;
        }

        private static string ResolveRelayUrl()
        {
            try
            {
                string env = Environment.GetEnvironmentVariable("MYREMOTE_RELAY_URL");
                if (!string.IsNullOrWhiteSpace(env))
                {
                    string trimmed = env.Trim();
                    if (trimmed.StartsWith("wss://", StringComparison.OrdinalIgnoreCase) ||
                        trimmed.StartsWith("ws://", StringComparison.OrdinalIgnoreCase))
                    {
                        return trimmed;
                    }
                }
            }
            catch { }

            try
            {
                if (File.Exists(PersistentIdentity.RelayConfigPath))
                {
                    string[] lines = File.ReadAllLines(PersistentIdentity.RelayConfigPath, Encoding.UTF8);
                    for (int i = 0; i < lines.Length; i++)
                    {
                        string candidate = lines[i].Trim();
                        if (candidate.StartsWith("wss://", StringComparison.OrdinalIgnoreCase) ||
                            candidate.StartsWith("ws://", StringComparison.OrdinalIgnoreCase))
                        {
                            return candidate;
                        }
                    }
                }
            }
            catch { }

            return DefaultRelayUrl;
        }

        public void RestoreFromTraySafe()
        {
            if (this.IsDisposed) return;
            try
            {
                if (this.InvokeRequired)
                {
                    this.BeginInvoke(new Action(RestoreFromTray));
                }
                else
                {
                    RestoreFromTray();
                }
            }
            catch { }
        }

        private void MinimizeToTray()
        {
            if (this.IsDisposed) return;
            this.ShowInTaskbar = false;
            this.Hide();
        }

        private void RestoreFromTray()
        {
            if (this.IsDisposed) return;
            this.ShowInTaskbar = true;
            this.Show();
            if (this.WindowState == FormWindowState.Minimized)
            {
                this.WindowState = FormWindowState.Normal;
            }
            this.BringToFront();
            this.Activate();
        }

        private void ForceExitApp()
        {
            _forceExit = true;
            this.Close();
        }

        private void OnCopyBothClick(object sender, EventArgs e)
        {
            try
            {
                string clip = "MyRemote ID: " + FormatDesktopId(_desktopId) + " | Password: " + _password;
                Clipboard.SetText(clip);
                _copyBothButton.Text = "Copied!";
                System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
                t.Interval = 1800;
                t.Tick += delegate
                {
                    t.Stop();
                    t.Dispose();
                    if (!this.IsDisposed) _copyBothButton.Text = "Copy ID & Pass";
                };
                t.Start();
            }
            catch { }
        }

        private void OnControlToggleChanged(object sender, EventArgs e)
        {
            _controlAllowed = _controlCheckBox.Checked;
            if (_wsConnected)
            {
                bool allowed = _controlAllowed;
                ThreadPool.QueueUserWorkItem(delegate
                {
                    Dictionary<string, object> msg = new Dictionary<string, object>();
                    msg["type"] = "host_status";
                    msg["controlAllowed"] = allowed;
                    SendJsonOverWebSocket(msg);
                });
            }
        }

        private void OnClipboardWatchTick(object sender, EventArgs e)
        {
            if (!_viewerActive || !_wsConnected || !_running) return;
            try
            {
                if (Clipboard.ContainsText())
                {
                    string text = Clipboard.GetText();
                    if (!string.IsNullOrEmpty(text))
                    {
                        if (text.Length > 15500) text = text.Substring(0, 15500);
                        bool shouldPush = false;
                        lock (_clipSyncLock)
                        {
                            if (text != _lastSyncedClipboard)
                            {
                                _lastSyncedClipboard = text;
                                shouldPush = true;
                            }
                        }
                        if (shouldPush)
                        {
                            PushClipboardOverWebSocket(text);
                        }
                    }
                }
            }
            catch { }
        }

        private void PushClipboardOverWebSocket(string text)
        {
            if (!_wsConnected || !_running) return;
            string payloadText = text ?? "";
            if (payloadText.Length > 15500) payloadText = payloadText.Substring(0, 15500);
            long nextSeq = Interlocked.Increment(ref _clipboardSeq);

            ThreadPool.QueueUserWorkItem(delegate
            {
                Dictionary<string, object> msg = new Dictionary<string, object>();
                msg["type"] = "clipboard_sync";
                msg["text"] = payloadText;
                msg["seq"] = nextSeq;
                SendJsonOverWebSocket(msg);
            });
        }

        private void PerformRemotePaste(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            if (text.Length > 15500) text = text.Substring(0, 15500);

            lock (_clipSyncLock)
            {
                _lastSyncedClipboard = text;
            }

            try
            {
                this.Invoke(new Action(delegate
                {
                    try
                    {
                        Clipboard.SetText(text);
                    }
                    catch { }
                }));
                Thread.Sleep(45);
                NativeWin32.SendCtrlCombo(0x56); // Ctrl+V
            }
            catch { }
        }

        private void PerformRemoteCopy(bool cut)
        {
            try
            {
                NativeWin32.SendCtrlCombo(cut ? (ushort)0x58 : (ushort)0x43); // Ctrl+X or Ctrl+C
                Thread.Sleep(130);

                string copied = "";
                this.Invoke(new Action(delegate
                {
                    try
                    {
                        if (Clipboard.ContainsText())
                        {
                            copied = Clipboard.GetText();
                        }
                    }
                    catch { }
                }));

                if (!string.IsNullOrEmpty(copied))
                {
                    if (copied.Length > 15500) copied = copied.Substring(0, 15500);
                    lock (_clipSyncLock)
                    {
                        _lastSyncedClipboard = copied;
                    }
                    PushClipboardOverWebSocket(copied);
                }
            }
            catch { }
        }

        private void OnFormShown(object sender, EventArgs e)
        {
            // Optional fire-and-forget 1-time Firestore directory upsert (zero frames/input/heartbeats)
            ThreadPool.QueueUserWorkItem(delegate
            {
                OptionalDirectorySync.TrySaveDirectoryRecordOnce(
                    _desktopId,
                    _password,
                    _deviceToken,
                    _machineName,
                    _osInfo,
                    _screenWidth,
                    _screenHeight,
                    _controlAllowed,
                    NowUnixMs()
                );
            });

            Thread relayThread = new Thread(new ThreadStart(WebSocketRelayLoop));
            relayThread.IsBackground = true;
            relayThread.Start();

            Thread frameThread = new Thread(new ThreadStart(ScreenStreamLoop));
            frameThread.IsBackground = true;
            frameThread.Start();
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            // Keep running in background tray with the exact same ID & Password on normal close!
            if (!_forceExit && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                MinimizeToTray();
                return;
            }

            _running = false;
            _viewerActive = false;
            _wsConnected = false;

            try { _autoHideTimer.Stop(); } catch { }
            try { _clipboardWatchTimer.Stop(); } catch { }
            try { _trayIcon.Visible = false; _trayIcon.Dispose(); } catch { }

            try
            {
                CancellationTokenSource cts = _wsCts;
                if (cts != null) cts.Cancel();
            }
            catch { }

            try
            {
                ClientWebSocket ws = _ws;
                if (ws != null && ws.State == WebSocketState.Open)
                {
                    using (CancellationTokenSource closeCts = new CancellationTokenSource(1000))
                    {
                        ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "App exit", closeCts.Token).Wait();
                    }
                }
            }
            catch { }
        }

        private void UpdateUiStatus(string status, string detail, Color dotColor, bool startAutoMinimize)
        {
            if (this.IsDisposed) return;
            try
            {
                this.BeginInvoke(new Action(delegate
                {
                    if (!this.IsDisposed)
                    {
                        _statusLabel.Text = status;
                        _detailLabel.Text = detail;
                        _statusDot.ForeColor = dotColor;
                        if (startAutoMinimize && !_autoMinimizeDone)
                        {
                            _autoHideTimer.Start();
                        }
                    }
                }));
            }
            catch { }
        }

        private static JavaScriptSerializer CreateSerializer()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = 4 * 1024 * 1024;
            return s;
        }

        private bool SendJsonOverWebSocket(Dictionary<string, object> payload)
        {
            try
            {
                string json = CreateSerializer().Serialize(payload);
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                lock (_wsSendLock)
                {
                    ClientWebSocket ws = _ws;
                    CancellationTokenSource cts = _wsCts;
                    if (ws == null || cts == null || ws.State != WebSocketState.Open || cts.IsCancellationRequested)
                    {
                        return false;
                    }
                    ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, cts.Token).Wait();
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private bool SendBinaryFrameOverWebSocket(long seq, int width, int height, byte[] jpegBytes)
        {
            if (jpegBytes == null || jpegBytes.Length == 0) return false;
            try
            {
                // Binary packet header (10 bytes): [0x01][seq:4BE][width:2BE][height:2BE][flags:1][raw JPEG]
                byte[] packet = new byte[10 + jpegBytes.Length];
                uint uSeq = (uint)(seq & 0xFFFFFFFFL);
                packet[0] = 0x01;
                packet[1] = (byte)((uSeq >> 24) & 0xFF);
                packet[2] = (byte)((uSeq >> 16) & 0xFF);
                packet[3] = (byte)((uSeq >> 8) & 0xFF);
                packet[4] = (byte)(uSeq & 0xFF);
                packet[5] = (byte)((width >> 8) & 0xFF);
                packet[6] = (byte)(width & 0xFF);
                packet[7] = (byte)((height >> 8) & 0xFF);
                packet[8] = (byte)(height & 0xFF);
                packet[9] = 0x00;
                Buffer.BlockCopy(jpegBytes, 0, packet, 10, jpegBytes.Length);

                lock (_wsSendLock)
                {
                    ClientWebSocket ws = _ws;
                    CancellationTokenSource cts = _wsCts;
                    if (ws == null || cts == null || ws.State != WebSocketState.Open || cts.IsCancellationRequested)
                    {
                        return false;
                    }
                    ws.SendAsync(new ArraySegment<byte>(packet), WebSocketMessageType.Binary, true, cts.Token).Wait();
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private void WebSocketRelayLoop()
        {
            JavaScriptSerializer serializer = CreateSerializer();
            int attempt = 0;

            while (_running)
            {
                attempt++;
                ClientWebSocket ws = null;
                CancellationTokenSource loopCts = null;

                try
                {
                    ws = new ClientWebSocket();
                    ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
                    ws.Options.Proxy = _useSystemProxy ? WebRequest.GetSystemWebProxy() : null;
                    loopCts = new CancellationTokenSource();

                    using (CancellationTokenSource connectCts = new CancellationTokenSource(15000))
                    {
                        ws.ConnectAsync(new Uri(_relayUrl), connectCts.Token).Wait();
                    }

                    lock (_wsSendLock)
                    {
                        _ws = ws;
                        _wsCts = loopCts;
                        _wsConnected = true;
                    }

                    // Register this Windows PC on the live WebSocket relay
                    Dictionary<string, object> reg = new Dictionary<string, object>();
                    reg["type"] = "host_register";
                    reg["desktopId"] = _desktopId;
                    reg["password"] = _password;
                    reg["deviceToken"] = _deviceToken;
                    reg["machineName"] = _machineName;
                    reg["osInfo"] = _osInfo;
                    reg["screenWidth"] = _screenWidth;
                    reg["screenHeight"] = _screenHeight;
                    reg["controlAllowed"] = _controlAllowed;

                    if (!SendJsonOverWebSocket(reg))
                    {
                        throw new IOException("Failed to send host registration.");
                    }

                    attempt = 0;
                    UpdateUiStatus(
                        _autoMinimizeDone ? "Ready to Connect (Running in Background)" : "Ready — Live Relay (Auto-minimizing in 2s...)",
                        "ID: " + FormatDesktopId(_desktopId) + "  |  Password: " + _password,
                        Color.FromArgb(22, 163, 74),
                        !_autoMinimizeDone
                    );

                    byte[] recvBuf = new byte[64 * 1024];
                    while (_running && ws.State == WebSocketState.Open)
                    {
                        using (MemoryStream ms = new MemoryStream())
                        {
                            WebSocketReceiveResult result = null;
                            do
                            {
                                result = ws.ReceiveAsync(new ArraySegment<byte>(recvBuf), loopCts.Token).Result;
                                if (result.MessageType == WebSocketMessageType.Close)
                                {
                                    break;
                                }
                                if (result.Count > 0)
                                {
                                    ms.Write(recvBuf, 0, result.Count);
                                }
                            }
                            while (!result.EndOfMessage && ms.Length < 2 * 1024 * 1024);

                            if (result == null || result.MessageType == WebSocketMessageType.Close)
                            {
                                break;
                            }

                            if (result.MessageType == WebSocketMessageType.Text && ms.Length > 0)
                            {
                                string json = Encoding.UTF8.GetString(ms.ToArray());
                                HandleRelayMessage(json, serializer);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    if (!_wsConnected)
                    {
                        // Toggle direct vs system proxy on failed connection attempts
                        _useSystemProxy = !_useSystemProxy;
                    }

                    string msgText = ExtractErrorMessage(ex);
                    if (_running)
                    {
                        UpdateUiStatus(
                            "Reconnecting to live relay (#" + attempt + ")...",
                            msgText,
                            Color.FromArgb(220, 38, 38),
                            false
                        );
                    }
                }
                finally
                {
                    _viewerActive = false;
                    _activeAdminEmail = "";
                    lock (_wsSendLock)
                    {
                        _wsConnected = false;
                        if (_ws == ws) _ws = null;
                        if (_wsCts == loopCts) _wsCts = null;
                    }
                    try { if (loopCts != null) { loopCts.Cancel(); loopCts.Dispose(); } } catch { }
                    try { if (ws != null) ws.Dispose(); } catch { }
                }

                if (_running)
                {
                    for (int i = 0; i < 30 && _running; i++) Thread.Sleep(100);
                }
            }
        }

        private void HandleRelayMessage(string json, JavaScriptSerializer serializer)
        {
            Dictionary<string, object> msg = null;
            try
            {
                msg = serializer.Deserialize<Dictionary<string, object>>(json);
            }
            catch
            {
                return;
            }
            if (msg == null) return;

            string type = GetString(msg, "type");
            if (type == "viewer_state")
            {
                bool nextActive = GetBool(msg, "active");
                string adminEmail = GetString(msg, "adminEmail");

                _viewerActive = nextActive;
                _activeAdminEmail = adminEmail;

                if (_viewerActive)
                {
                    _lastFrameHash = "";
                    string who = string.IsNullOrEmpty(adminEmail) ? "Administrator" : adminEmail;
                    UpdateUiStatus(
                        "Connected — Live HD Screen & Control Active",
                        "Admin: " + who + (_controlAllowed ? " (Full Control ON)" : " (View-Only)"),
                        Color.FromArgb(29, 78, 216),
                        false
                    );
                }
                else
                {
                    UpdateUiStatus(
                        "Ready to Connect (Running in Background)",
                        "ID: " + FormatDesktopId(_desktopId) + "  |  Password: " + _password,
                        Color.FromArgb(22, 163, 74),
                        false
                    );
                }
                return;
            }

            if (type == "quality")
            {
                string mode = GetString(msg, "mode");
                _hdQuality = (mode != "balanced");
                _lastFrameHash = "";
                return;
            }

            if (type == "input")
            {
                if (_controlAllowed && msg.ContainsKey("cmds"))
                {
                    object[] cmds = msg["cmds"] as object[];
                    try
                    {
                        ExecuteCommandsArray(cmds);
                    }
                    catch { }
                }
            }
        }

        private void ExecuteCommandsArray(object[] items)
        {
            if (items == null) return;

            for (int i = 0; i < items.Length; i++)
            {
                if (!_controlAllowed || !_running) break;
                Dictionary<string, object> cmd = items[i] as Dictionary<string, object>;
                if (cmd == null || !cmd.ContainsKey("t")) continue;

                string t = Convert.ToString(cmd["t"]);
                if (t == "mm")
                {
                    NativeWin32.MoveMouse(GetDouble(cmd, "x"), GetDouble(cmd, "y"));
                }
                else if (t == "md")
                {
                    NativeWin32.MouseButton(GetString(cmd, "b"), true, GetDouble(cmd, "x"), GetDouble(cmd, "y"));
                }
                else if (t == "mu")
                {
                    NativeWin32.MouseButton(GetString(cmd, "b"), false, GetDouble(cmd, "x"), GetDouble(cmd, "y"));
                }
                else if (t == "mw")
                {
                    NativeWin32.MouseWheel(GetDouble(cmd, "dy"));
                }
                else if (t == "txt")
                {
                    NativeWin32.TypeText(GetString(cmd, "s"));
                }
                else if (t == "kd")
                {
                    NativeWin32.KeyEvent(GetString(cmd, "c"), GetString(cmd, "k"), true);
                }
                else if (t == "ku")
                {
                    NativeWin32.KeyEvent(GetString(cmd, "c"), GetString(cmd, "k"), false);
                }
                else if (t == "sc")
                {
                    NativeWin32.SendShortcut(GetString(cmd, "n"));
                }
                else if (t == "clip_paste")
                {
                    PerformRemotePaste(GetString(cmd, "text"));
                }
                else if (t == "clip_copy")
                {
                    PerformRemoteCopy(false);
                }
                else if (t == "clip_cut")
                {
                    PerformRemoteCopy(true);
                }
            }
        }

        private void ScreenStreamLoop()
        {
            while (_running)
            {
                if (!_viewerActive || !_wsConnected)
                {
                    Thread.Sleep(200);
                    continue;
                }

                long startedMs = NowUnixMs();
                try
                {
                    // Full crisp 1080p HD over binary WebSockets — zero Firestore writes!
                    int targetMaxW = _hdQuality ? 1920 : 1366;
                    long jpegQuality = _hdQuality ? 75L : 60L;
                    int maxRawBytes = _hdQuality ? 650000 : 320000;

                    int outW;
                    int outH;
                    byte[] jpegBytes = CaptureScreenJpegAdaptive(targetMaxW, jpegQuality, maxRawBytes, out outW, out outH);

                    if (jpegBytes != null && jpegBytes.Length > 0 && jpegBytes.Length < 1500000)
                    {
                        string hash = FastHash(jpegBytes);
                        if (hash != _lastFrameHash)
                        {
                            long nextSeq = Interlocked.Increment(ref _frameSeq);
                            if (SendBinaryFrameOverWebSocket(nextSeq, outW, outH, jpegBytes))
                            {
                                _lastFrameHash = hash;
                            }
                        }
                    }
                }
                catch
                {
                    Thread.Sleep(200);
                }

                long elapsed = NowUnixMs() - startedMs;
                int targetInterval = _hdQuality ? 110 : 100;
                int waitMs = targetInterval - (int)elapsed;
                if (waitMs > 15) Thread.Sleep(waitMs);
            }
        }

        private byte[] CaptureScreenJpegAdaptive(int maxWidth, long quality, int maxRawBytes, out int outW, out int outH)
        {
            Rectangle bounds = Screen.PrimaryScreen.Bounds;
            int srcW = bounds.Width;
            int srcH = bounds.Height;

            using (Bitmap fullBmp = new Bitmap(srcW, srcH, PixelFormat.Format24bppRgb))
            {
                using (Graphics g = Graphics.FromImage(fullBmp))
                {
                    g.CopyFromScreen(bounds.X, bounds.Y, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
                    NativeWin32.DrawCursorOnGraphics(g, bounds.X, bounds.Y);
                }

                byte[] result = EncodeScaledJpeg(fullBmp, maxWidth, quality, out outW, out outH);
                if (result != null && result.Length > maxRawBytes)
                {
                    result = EncodeScaledJpeg(fullBmp, Math.Min(maxWidth, 1600), 62L, out outW, out outH);
                }
                if (result != null && result.Length > maxRawBytes)
                {
                    result = EncodeScaledJpeg(fullBmp, 1280, 50L, out outW, out outH);
                }
                return result;
            }
        }

        private byte[] EncodeScaledJpeg(Bitmap fullBmp, int maxWidth, long quality, out int outW, out int outH)
        {
            int srcW = fullBmp.Width;
            int srcH = fullBmp.Height;

            if (srcW <= maxWidth)
            {
                // Native 1:1 pixel capture — zero downscale blur!
                outW = srcW;
                outH = srcH;
                return SaveJpegBytes(fullBmp, quality);
            }

            double scale = (double)maxWidth / (double)srcW;
            outW = Math.Max(320, (int)Math.Round(srcW * scale));
            outH = Math.Max(240, (int)Math.Round(srcH * scale));

            using (Bitmap resized = new Bitmap(outW, outH, PixelFormat.Format24bppRgb))
            {
                using (Graphics g2 = Graphics.FromImage(resized))
                {
                    g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g2.SmoothingMode = SmoothingMode.HighQuality;
                    g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g2.CompositingQuality = CompositingQuality.HighQuality;
                    g2.DrawImage(fullBmp, 0, 0, outW, outH);
                }
                return SaveJpegBytes(resized, quality);
            }
        }

        private byte[] SaveJpegBytes(Bitmap bmp, long quality)
        {
            using (MemoryStream ms = new MemoryStream())
            {
                if (_jpegCodec != null)
                {
                    using (EncoderParameters ep = new EncoderParameters(1))
                    {
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                        bmp.Save(ms, _jpegCodec, ep);
                    }
                }
                else
                {
                    bmp.Save(ms, ImageFormat.Jpeg);
                }
                return ms.ToArray();
            }
        }

        private static ImageCodecInfo FindJpegCodec()
        {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            for (int i = 0; i < codecs.Length; i++)
            {
                if (string.Equals(codecs[i].MimeType, "image/jpeg", StringComparison.OrdinalIgnoreCase))
                {
                    return codecs[i];
                }
            }
            return null;
        }

        private static string FastHash(byte[] data)
        {
            using (SHA1 sha = SHA1.Create())
            {
                byte[] hash = sha.ComputeHash(data);
                return Convert.ToBase64String(hash);
            }
        }

        private static long NowUnixMs()
        {
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            return (long)(DateTime.UtcNow - epoch).TotalMilliseconds;
        }

        private static string FormatDesktopId(string nineDigits)
        {
            if (string.IsNullOrEmpty(nineDigits) || nineDigits.Length != 9) return nineDigits;
            return nineDigits.Substring(0, 3) + " " + nineDigits.Substring(3, 3) + " " + nineDigits.Substring(6, 3);
        }

        private static string Sanitize(string input, int maxLen, string fallback)
        {
            if (string.IsNullOrWhiteSpace(input)) return fallback;
            string trimmed = input.Trim();
            if (trimmed.Length > maxLen) trimmed = trimmed.Substring(0, maxLen);
            return trimmed;
        }

        private static string ExtractErrorMessage(Exception ex)
        {
            Exception curr = ex;
            while (curr != null && curr.InnerException != null)
            {
                curr = curr.InnerException;
            }
            string m = curr != null ? curr.Message : "Connection closed.";
            if (string.IsNullOrEmpty(m)) return "Unable to reach relay server.";
            return m.Length > 85 ? m.Substring(0, 85) : m;
        }

        private static double GetDouble(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return 0.0;
            return Convert.ToDouble(val);
        }

        private static bool GetBool(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return false;
            return Convert.ToBoolean(val);
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return string.Empty;
            return Convert.ToString(val);
        }
    }

    public static class Program
    {
        private static Mutex _singleInstanceMutex;
        private static EventWaitHandle _restoreEvent;
        private static volatile bool _appActive = true;

        [STAThread]
        public static void Main()
        {
            bool createdNew;
            _singleInstanceMutex = new Mutex(true, "MyRemoteDesktop_SingleInstance_Mutex", out createdNew);
            if (!createdNew)
            {
                // Already running in background tray — signal it to show the ID & Password window
                try
                {
                    EventWaitHandle existingEvent = EventWaitHandle.OpenExisting("MyRemoteDesktop_RestoreWindow_Event");
                    existingEvent.Set();
                    existingEvent.Close();
                }
                catch { }
                return;
            }

            try
            {
                _restoreEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "MyRemoteDesktop_RestoreWindow_Event");
            }
            catch { }

            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls;
            }
            catch { }
            try
            {
                ServicePointManager.DefaultConnectionLimit = 16;
                ServicePointManager.Expect100Continue = false;
                ServicePointManager.UseNagleAlgorithm = false;
            }
            catch { }

            try { NativeWin32.SetProcessDPIAware(); } catch { }
            try { Application.EnableVisualStyles(); } catch { }
            try { Application.SetCompatibleTextRenderingDefault(false); } catch { }

            DesktopAppForm mainForm = new DesktopAppForm();

            if (_restoreEvent != null)
            {
                Thread restoreListener = new Thread(new ThreadStart(delegate
                {
                    while (_appActive)
                    {
                        try
                        {
                            if (_restoreEvent.WaitOne(500))
                            {
                                mainForm.RestoreFromTraySafe();
                            }
                        }
                        catch
                        {
                            break;
                        }
                    }
                }));
                restoreListener.IsBackground = true;
                restoreListener.Start();
            }

            try
            {
                Application.Run(mainForm);
            }
            finally
            {
                _appActive = false;
                try
                {
                    if (_restoreEvent != null)
                    {
                        _restoreEvent.Set();
                        _restoreEvent.Close();
                    }
                }
                catch { }
                try
                {
                    if (_singleInstanceMutex != null)
                    {
                        _singleInstanceMutex.ReleaseMutex();
                        _singleInstanceMutex.Dispose();
                    }
                }
                catch { }
            }
        }
    }
}
