# =============================================================================
# MyRemote — Local Windows Desktop Control Agent (Explicit Consent)
# =============================================================================
# Runs strictly on loopback (127.0.0.1:47821) with a one-time pairing token.
# Translates WebRTC DataChannel mouse & keyboard commands forwarded by the
# customer's MyRemote browser tab into real Windows OS input via user32.dll.
# Press Ctrl+C or close this window at any time to immediately revoke control.
# =============================================================================

param(
  [int]$Port = 47821,
  [string]$Token = ""
)

$ErrorActionPreference = "Stop"

# Generate cryptographically random 12-character pairing token if not provided
if ([string]::IsNullOrWhiteSpace($Token)) {
  $alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
  $bytes = New-Object byte[] 12
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $chars = for ($i = 0; $i -lt 12; $i++) { $alphabet[$bytes[$i] % $alphabet.Length] }
  $Token = -join $chars
}

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class MyRemoteNativeInput {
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
    private struct INPUT {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    private static readonly Dictionary<string, ushort> CodeToVk = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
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

    private static readonly HashSet<string> ExtendedCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "Insert", "Delete", "Home", "End", "PageUp", "PageDown",
        "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
        "ControlRight", "AltRight", "MetaLeft", "MetaRight", "NumpadEnter", "NumpadDivide"
    };

    private static int ClampNormalized(double n) {
        if (n < 0.0) n = 0.0;
        if (n > 1.0) n = 1.0;
        return (int)Math.Round(n * 65535.0);
    }

    public static void MoveMouse(double nx, double ny) {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].u.mi.dx = ClampNormalized(nx);
        inputs[0].u.mi.dy = ClampNormalized(ny);
        inputs[0].u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE;
        SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void MouseButton(string button, bool isDown, double nx, double ny) {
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

    public static void MouseWheel(double deltaY) {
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

    public static void KeyEvent(string code, string key, bool isDown) {
        ushort vk;
        if (!string.IsNullOrEmpty(code) && CodeToVk.TryGetValue(code, out vk)) {
            uint flags = isDown ? 0u : KEYEVENTF_KEYUP;
            if (ExtendedCodes.Contains(code)) flags |= KEYEVENTF_EXTENDEDKEY;

            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].u.ki.wVk = vk;
            inputs[0].u.ki.dwFlags = flags;
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
            return;
        }

        // Unicode fallback for non-US characters
        if (!string.IsNullOrEmpty(key) && key.Length == 1) {
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].u.ki.wScan = (ushort)key[0];
            inputs[0].u.ki.dwFlags = KEYEVENTF_UNICODE | (isDown ? 0u : KEYEVENTF_KEYUP);
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }
    }
}
"@

[MyRemoteNativeInput]::SetProcessDPIAware() | Out-Null

$listener = New-Object System.Net.HttpListener
$prefix = "http://127.0.0.1:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()

Clear-Host
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  MyRemote — Local Windows Desktop Control Agent" -ForegroundColor White
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Listening strictly on : ws://127.0.0.1:$Port" -ForegroundColor Gray
Write-Host "  One-Time Pairing Token: $Token" -ForegroundColor Green
Write-Host ""
Write-Host "  1. Open MyRemote in your browser and click 'Share My Screen'." -ForegroundColor White
Write-Host "  2. Enter the Pairing Token above in the 'Desktop Control Agent' panel." -ForegroundColor White
Write-Host "  3. Approve remote control when the administrator requests it." -ForegroundColor White
Write-Host ""
Write-Host "  Press Ctrl+C or close this window at any time to stop control." -ForegroundColor Yellow
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""

try {
  while ($listener.IsListening) {
    $contextTask = $listener.GetContextAsync()
    while (-not $contextTask.AsyncWaitHandle.WaitOne(200)) { }
    $context = $contextTask.GetAwaiter().GetResult()

    if (-not $context.Request.IsWebSocketRequest) {
      $context.Response.StatusCode = 400
      $context.Response.Close()
      continue
    }

    $providedToken = $context.Request.QueryString["token"]
    if ($providedToken -ne $Token) {
      Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Rejected connection with invalid pairing token." -ForegroundColor Red
      $context.Response.StatusCode = 403
      $context.Response.Close()
      continue
    }

    $wsContext = $context.AcceptWebSocketAsync($null).GetAwaiter().GetResult()
    $ws = $wsContext.WebSocket
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Browser paired! Ready for authorized remote mouse & keyboard control." -ForegroundColor Green

    $buffer = New-Object byte[] 8192
    $segment = New-Object System.ArraySegment[byte] -ArgumentList @(,$buffer)

    try {
      while ($ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
        $ms = New-Object System.IO.MemoryStream
        do {
          $recvTask = $ws.ReceiveAsync($segment, [System.Threading.CancellationToken]::None)
          $result = $recvTask.GetAwaiter().GetResult()
          if ($result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
            break
          }
          $ms.Write($buffer, 0, $result.Count)
        } while (-not $result.EndOfMessage)

        if ($result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
          break
        }

        $json = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
        $ms.Dispose()
        if ([string]::IsNullOrWhiteSpace($json)) { continue }

        try {
          $cmd = $json | ConvertFrom-Json
          switch ($cmd.type) {
            "mouse_move" {
              [MyRemoteNativeInput]::MoveMouse([double]$cmd.x, [double]$cmd.y)
            }
            "mouse_down" {
              [MyRemoteNativeInput]::MouseButton([string]$cmd.button, $true, [double]$cmd.x, [double]$cmd.y)
            }
            "mouse_up" {
              [MyRemoteNativeInput]::MouseButton([string]$cmd.button, $false, [double]$cmd.x, [double]$cmd.y)
            }
            "mouse_wheel" {
              [MyRemoteNativeInput]::MouseWheel([double]$cmd.deltaY)
            }
            "key_down" {
              [MyRemoteNativeInput]::KeyEvent([string]$cmd.code, [string]$cmd.key, $true)
            }
            "key_up" {
              [MyRemoteNativeInput]::KeyEvent([string]$cmd.code, [string]$cmd.key, $false)
            }
          }
        } catch {
          # Ignore malformed JSON packets
        }
      }
    } finally {
      if ($ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
        $ws.CloseAsync([System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure, "Closing", [System.Threading.CancellationToken]::None).Wait(1000) | Out-Null
      }
      $ws.Dispose()
      Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Browser disconnected. Waiting for next pairing..." -ForegroundColor Yellow
    }
  }
} finally {
  $listener.Stop()
  $listener.Close()
}
