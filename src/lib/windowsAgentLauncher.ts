import agentCSharpSource from '../../windows-agent/MyRemoteAgent.cs?raw';
import desktopAppCSharpSource from '../../windows-desktop-app/MyRemoteDesktop.cs?raw';
import { resolveDesktopRelayUrl } from './desktopRelay';

function buildSelfRunningBat(title: string, csharpSource: string, prefix: string): string {
  const header = [
    '@echo off',
    'setlocal',
    `title ${title}`,
    'set "SELF=%~f0"',
    `echo Starting ${title}...`,
    `powershell.exe -STA -NoProfile -ExecutionPolicy Bypass -Command "try { $raw = [System.IO.File]::ReadAllText($env:SELF, [System.Text.Encoding]::UTF8); $parts = $raw -split ('###MYREMOTE_' + 'CS_START###'); if ($parts.Length -lt 2) { throw 'Source missing.' }; $id = [System.Guid]::NewGuid().ToString('N'); $cs = Join-Path $env:TEMP ('${prefix}-' + $id + '.cs'); $bin = Join-Path $env:TEMP ('${prefix}-' + $id + '.exe'); [System.IO.File]::WriteAllText($cs, $parts[1].Trim(), [System.Text.Encoding]::UTF8); $csc64 = Join-Path $env:WINDIR 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'; $csc32 = Join-Path $env:WINDIR 'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'; $csc = if (Test-Path $csc64) { $csc64 } else { $csc32 }; if (-not (Test-Path $csc)) { throw '.NET Framework 4.x compiler not found.' }; & $csc '/nologo' '/optimize+' '/target:winexe' ('/out:' + $bin) '/r:System.dll' '/r:System.Core.dll' '/r:System.Drawing.dll' '/r:System.Windows.Forms.dll' '/r:System.Web.Extensions.dll' $cs; if ($LASTEXITCODE -ne 0 -or -not (Test-Path $bin)) { throw 'Compilation failed.' }; $bytes = [System.IO.File]::ReadAllBytes($bin); Remove-Item -LiteralPath $cs,$bin -Force -ErrorAction SilentlyContinue; Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions; $asm = [System.Reflection.Assembly]::Load($bytes); $asm.EntryPoint.Invoke($null, $null) } catch { Write-Host $_.Exception.Message -ForegroundColor Red; Read-Host 'Press Enter to exit'; exit 1 }"`,
    'exit /b',
    '###MYREMOTE_CS_START###',
  ].join('\r\n');

  const normalizedCSharp = csharpSource.replace(/\r?\n/g, '\r\n');
  return `${header}\r\n${normalizedCSharp}\r\n`;
}

function triggerBinaryDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'application/octet-stream' });
  const objectUrl = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 5000);
}

/**
 * Downloads the standalone UltraViewer-style MyRemote Desktop App (Screen + Mouse + Keyboard
 * over off-database WebSocket relay with permanent 9-digit ID & Password).
 */
export function downloadMyRemoteDesktopApp(): void {
  const activeRelayUrl = resolveDesktopRelayUrl().replace(/"/g, '');
  const configuredSource = desktopAppCSharpSource.replace(
    /private const string DefaultRelayUrl = "[^"]+";/,
    `private const string DefaultRelayUrl = "${activeRelayUrl}";`,
  );
  const content = buildSelfRunningBat(
    'MyRemote Desktop (UltraViewer Mode)',
    configuredSource,
    'MyRemoteDesktop',
  );
  triggerBinaryDownload(content, 'MyRemote-Desktop-App.bat');
}

/**
 * Downloads the companion Localhost Mouse/Keyboard Control Agent for browser WebRTC sessions.
 */
export function downloadWindowsAgentBat(): void {
  const content = buildSelfRunningBat(
    'MyRemote Desktop Control Agent',
    agentCSharpSource,
    'MyRemoteAgent',
  );
  triggerBinaryDownload(content, 'MyRemote-Control-Agent.bat');
}
