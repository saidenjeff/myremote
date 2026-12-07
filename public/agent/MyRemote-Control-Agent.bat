@echo off
setlocal
title MyRemote Desktop Control Agent
set "SELF=%~f0"
echo Starting MyRemote Desktop Control Agent...
powershell.exe -STA -NoProfile -ExecutionPolicy Bypass -Command "try { $raw = [System.IO.File]::ReadAllText($env:SELF, [System.Text.Encoding]::UTF8); $parts = $raw -split ('###MYREMOTE_' + 'CS_START###'); if ($parts.Length -lt 2) { throw 'Agent source missing.' }; $id = [System.Guid]::NewGuid().ToString('N'); $cs = Join-Path $env:TEMP ('MyRemoteAgent-' + $id + '.cs'); $bin = Join-Path $env:TEMP ('MyRemoteAgent-' + $id + '.exe'); [System.IO.File]::WriteAllText($cs, $parts[1].Trim(), [System.Text.Encoding]::UTF8); $csc64 = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'; $csc32 = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'; $csc = if (Test-Path $csc64) { $csc64 } else { $csc32 }; if (-not (Test-Path $csc)) { throw '.NET Framework 4.x compiler not found.' }; & $csc '/nologo' '/optimize+' '/target:winexe' ('/out:' + $bin) '/r:System.dll' '/r:System.Drawing.dll' '/r:System.Windows.Forms.dll' '/r:System.Web.Extensions.dll' $cs; if ($LASTEXITCODE -ne 0 -or -not (Test-Path $bin)) { throw 'Failed to compile MyRemoteAgent.' }; $bytes = [System.IO.File]::ReadAllBytes($bin); Remove-Item -LiteralPath $cs,$bin -Force -ErrorAction SilentlyContinue; Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions; $asm = [System.Reflection.Assembly]::Load($bytes); $asm.EntryPoint.Invoke($null, $null) } catch { Write-Host $_.Exception.Message -ForegroundColor Red; Read-Host 'Press Enter to exit'; exit 1 }"
exit /b
###MYREMOTE_CS_START###
// =============================================================================
// MyRemote Desktop Control Agent (Native Windows GUI .exe)
// =============================================================================
// Compiles with Windows built-in C# 5 compiler (no Visual Studio or SDK needed):
//   Run windows-agent\Build-MyRemoteAgent.bat on Windows 10 / 11
//   Output: public\agent\MyRemoteAgent.exe (~25 KB standalone executable)
//
// Security design:
// - Binds strictly to loopback 127.0.0.1:47821 (never exposed to network)
// - Generates a fresh 12-character cryptographic Pairing Token on every launch
// - Explicit Stop & Disconnect button + closing the window revokes input instantly
// =============================================================================

using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace MyRemoteAgent
{
    internal static class NativeInput
    {
        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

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
    }

    internal sealed class AgentForm : Form
    {
        private const int Port = 47821;
        private readonly string _pairingToken;
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();
        private HttpListener _listener;
        private WebSocket _activeSocket;

        private readonly Label _statusLabel;
        private readonly Label _statusDot;
        private readonly TextBox _tokenBox;
        private readonly Button _copyButton;
        private readonly Button _disconnectButton;

        public AgentForm()
        {
            _pairingToken = GenerateToken(12);

            this.Text = "MyRemote Desktop Control Agent";
            this.ClientSize = new Size(440, 290);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.White;
            this.Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            Label titleLabel = new Label();
            titleLabel.Text = "MyRemote Control Agent";
            titleLabel.Font = new Font("Segoe UI", 14f, FontStyle.Bold);
            titleLabel.ForeColor = Color.FromArgb(15, 23, 42);
            titleLabel.Location = new Point(24, 20);
            titleLabel.AutoSize = true;
            this.Controls.Add(titleLabel);

            Label subtitleLabel = new Label();
            subtitleLabel.Text = "Paste this one-time Pairing Token in your MyRemote browser tab to enable mouse and keyboard control.";
            subtitleLabel.ForeColor = Color.FromArgb(71, 85, 105);
            subtitleLabel.Location = new Point(24, 52);
            subtitleLabel.Size = new Size(392, 38);
            this.Controls.Add(subtitleLabel);

            Label tokenCaption = new Label();
            tokenCaption.Text = "One-Time Pairing Token";
            tokenCaption.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold);
            tokenCaption.ForeColor = Color.FromArgb(51, 65, 85);
            tokenCaption.Location = new Point(24, 98);
            tokenCaption.AutoSize = true;
            this.Controls.Add(tokenCaption);

            _tokenBox = new TextBox();
            _tokenBox.Text = _pairingToken;
            _tokenBox.ReadOnly = true;
            _tokenBox.Font = new Font("Consolas", 15f, FontStyle.Bold);
            _tokenBox.ForeColor = Color.FromArgb(15, 23, 42);
            _tokenBox.BackColor = Color.FromArgb(248, 250, 252);
            _tokenBox.BorderStyle = BorderStyle.FixedSingle;
            _tokenBox.TextAlign = HorizontalAlignment.Center;
            _tokenBox.Location = new Point(24, 120);
            _tokenBox.Size = new Size(270, 36);
            this.Controls.Add(_tokenBox);

            _copyButton = new Button();
            _copyButton.Text = "Copy Token";
            _copyButton.FlatStyle = FlatStyle.Flat;
            _copyButton.FlatAppearance.BorderSize = 0;
            _copyButton.BackColor = Color.FromArgb(29, 78, 216);
            _copyButton.ForeColor = Color.White;
            _copyButton.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            _copyButton.Location = new Point(304, 120);
            _copyButton.Size = new Size(112, 34);
            _copyButton.Cursor = Cursors.Hand;
            _copyButton.Click += OnCopyTokenClick;
            this.Controls.Add(_copyButton);

            _statusDot = new Label();
            _statusDot.Text = "\u25CF";
            _statusDot.Font = new Font("Segoe UI", 11f, FontStyle.Regular);
            _statusDot.ForeColor = Color.FromArgb(217, 119, 6);
            _statusDot.Location = new Point(24, 174);
            _statusDot.AutoSize = true;
            this.Controls.Add(_statusDot);

            _statusLabel = new Label();
            _statusLabel.Text = "Waiting for browser pairing on 127.0.0.1:" + Port;
            _statusLabel.ForeColor = Color.FromArgb(51, 65, 85);
            _statusLabel.Location = new Point(44, 176);
            _statusLabel.Size = new Size(372, 22);
            this.Controls.Add(_statusLabel);

            Label safetyNote = new Label();
            safetyNote.Text = "Listening locally only (127.0.0.1). Close this window anytime to stop control immediately.";
            safetyNote.Font = new Font("Segoe UI", 8.5f, FontStyle.Regular);
            safetyNote.ForeColor = Color.FromArgb(100, 116, 139);
            safetyNote.Location = new Point(24, 206);
            safetyNote.Size = new Size(392, 30);
            this.Controls.Add(safetyNote);

            _disconnectButton = new Button();
            _disconnectButton.Text = "Stop Agent & Revoke Control";
            _disconnectButton.FlatStyle = FlatStyle.Flat;
            _disconnectButton.FlatAppearance.BorderSize = 0;
            _disconnectButton.BackColor = Color.FromArgb(220, 38, 38);
            _disconnectButton.ForeColor = Color.White;
            _disconnectButton.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            _disconnectButton.Location = new Point(24, 240);
            _disconnectButton.Size = new Size(392, 34);
            _disconnectButton.Cursor = Cursors.Hand;
            _disconnectButton.Click += OnStopClick;
            this.Controls.Add(_disconnectButton);

            this.Shown += OnFormShown;
            this.FormClosing += OnFormClosing;
        }

        private void OnCopyTokenClick(object sender, EventArgs e)
        {
            try
            {
                Clipboard.SetText(_pairingToken);
                _copyButton.Text = "Copied!";
                System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
                t.Interval = 1800;
                t.Tick += delegate
                {
                    t.Stop();
                    t.Dispose();
                    if (!this.IsDisposed) _copyButton.Text = "Copy Token";
                };
                t.Start();
            }
            catch
            {
                // Ignore clipboard lock errors
            }
        }

        private void OnStopClick(object sender, EventArgs e)
        {
            this.Close();
        }

        private void OnFormShown(object sender, EventArgs e)
        {
            try
            {
                _listener = new HttpListener();
                _listener.Prefixes.Add(string.Format("http://127.0.0.1:{0}/", Port));
                _listener.Start();
                Task.Run(new Func<Task>(AcceptLoopAsync));
            }
            catch (Exception ex)
            {
                UpdateStatus("Failed to bind 127.0.0.1:" + Port + " (" + ex.Message + ")", Color.FromArgb(220, 38, 38));
                MessageBox.Show(
                    "Could not start MyRemote Control Agent on port " + Port + ".\n\nMake sure no other MyRemote Agent window is already open.\n\nDetails: " + ex.Message,
                    "MyRemote Control Agent",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            _cts.Cancel();
            try
            {
                if (_activeSocket != null && _activeSocket.State == WebSocketState.Open)
                {
                    _activeSocket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "Agent closed", CancellationToken.None).Wait(500);
                }
            }
            catch { }

            try
            {
                if (_listener != null && _listener.IsListening)
                {
                    _listener.Stop();
                    _listener.Close();
                }
            }
            catch { }
        }

        private void UpdateStatus(string text, Color dotColor)
        {
            if (this.IsDisposed) return;
            if (this.InvokeRequired)
            {
                try
                {
                    this.BeginInvoke(new Action(delegate
                    {
                        if (!this.IsDisposed)
                        {
                            _statusLabel.Text = text;
                            _statusDot.ForeColor = dotColor;
                        }
                    }));
                }
                catch { }
                return;
            }
            _statusLabel.Text = text;
            _statusDot.ForeColor = dotColor;
        }

        private async Task AcceptLoopAsync()
        {
            while (!_cts.IsCancellationRequested && _listener != null && _listener.IsListening)
            {
                HttpListenerContext context = null;
                try
                {
                    context = await _listener.GetContextAsync();
                }
                catch
                {
                    break;
                }

                if (!context.Request.IsWebSocketRequest)
                {
                    context.Response.StatusCode = 400;
                    context.Response.Close();
                    continue;
                }

                string providedToken = context.Request.QueryString["token"];
                if (!string.Equals(providedToken, _pairingToken, StringComparison.Ordinal))
                {
                    context.Response.StatusCode = 403;
                    context.Response.Close();
                    UpdateStatus("Rejected invalid pairing token attempt.", Color.FromArgb(220, 38, 38));
                    continue;
                }

                HttpListenerWebSocketContext wsContext = null;
                try
                {
                    wsContext = await context.AcceptWebSocketAsync(null);
                }
                catch
                {
                    context.Response.StatusCode = 500;
                    context.Response.Close();
                    continue;
                }

                await HandleSocketAsync(wsContext.WebSocket);
            }
        }

        private async Task HandleSocketAsync(WebSocket ws)
        {
            _activeSocket = ws;
            UpdateStatus("Browser paired — OS mouse & keyboard ready.", Color.FromArgb(22, 163, 74));

            JavaScriptSerializer serializer = new JavaScriptSerializer();
            byte[] buffer = new byte[8192];

            try
            {
                while (ws.State == WebSocketState.Open && !_cts.IsCancellationRequested)
                {
                    using (MemoryStream ms = new MemoryStream())
                    {
                        WebSocketReceiveResult result;
                        do
                        {
                            result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), _cts.Token);
                            if (result.MessageType == WebSocketMessageType.Close)
                            {
                                break;
                            }
                            ms.Write(buffer, 0, result.Count);
                        }
                        while (!result.EndOfMessage);

                        if (result.MessageType == WebSocketMessageType.Close)
                        {
                            break;
                        }

                        string json = Encoding.UTF8.GetString(ms.ToArray());
                        if (string.IsNullOrWhiteSpace(json)) continue;

                        try
                        {
                            Dictionary<string, object> cmd = serializer.Deserialize<Dictionary<string, object>>(json);
                            if (cmd == null || !cmd.ContainsKey("type")) continue;
                            string type = Convert.ToString(cmd["type"]);

                            if (type == "mouse_move")
                            {
                                NativeInput.MoveMouse(GetDouble(cmd, "x"), GetDouble(cmd, "y"));
                            }
                            else if (type == "mouse_down")
                            {
                                NativeInput.MouseButton(GetString(cmd, "button"), true, GetDouble(cmd, "x"), GetDouble(cmd, "y"));
                            }
                            else if (type == "mouse_up")
                            {
                                NativeInput.MouseButton(GetString(cmd, "button"), false, GetDouble(cmd, "x"), GetDouble(cmd, "y"));
                            }
                            else if (type == "mouse_wheel")
                            {
                                NativeInput.MouseWheel(GetDouble(cmd, "deltaY"));
                            }
                            else if (type == "key_down")
                            {
                                NativeInput.KeyEvent(GetString(cmd, "code"), GetString(cmd, "key"), true);
                            }
                            else if (type == "key_up")
                            {
                                NativeInput.KeyEvent(GetString(cmd, "code"), GetString(cmd, "key"), false);
                            }
                        }
                        catch
                        {
                            // Ignore malformed packets
                        }
                    }
                }
            }
            catch
            {
                // Socket closed or cancelled
            }

            _activeSocket = null;

            if (ws.State == WebSocketState.Open || ws.State == WebSocketState.CloseReceived)
            {
                try
                {
                    await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closed", CancellationToken.None);
                }
                catch
                {
                    // Ignore close handshake errors
                }
            }

            try
            {
                ws.Dispose();
            }
            catch
            {
                // Ignore dispose errors
            }

            UpdateStatus("Disconnected. Waiting for browser pairing on 127.0.0.1:" + Port, Color.FromArgb(217, 119, 6));
        }

        private static double GetDouble(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return 0.0;
            return Convert.ToDouble(val);
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return string.Empty;
            return Convert.ToString(val);
        }

        private static string GenerateToken(int length)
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
    }

    public static class Program
    {
        [STAThread]
        public static void Main()
        {
            try { NativeInput.SetProcessDPIAware(); } catch { }
            try { Application.EnableVisualStyles(); } catch { }
            try { Application.SetCompatibleTextRenderingDefault(false); } catch { }
            Application.Run(new AgentForm());
        }
    }
}
