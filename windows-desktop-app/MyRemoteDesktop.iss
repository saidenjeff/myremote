; =============================================================================
; Inno Setup Script for MyRemote Desktop Installer (MyRemoteDesktop-Setup.exe)
; =============================================================================
; 1. Build & sign public\agent\MyRemoteDesktop.exe first (Sign-And-Build.bat)
; 2. Install free Inno Setup 6 (https://jrsoftware.org/isinfo.php)
; 3. Compile this script in Inno Setup to produce MyRemoteDesktop-Setup.exe
; 4. Sign MyRemoteDesktop-Setup.exe with your trusted Code Signing certificate
; =============================================================================

[Setup]
AppId={{8F6E2B3D-9A41-4C5E-A28D-5C194F309A12}
AppName=MyRemote Desktop
AppVersion=2.0.0
AppPublisher=MyRemote
DefaultDirName={localappdata}\MyRemoteDesktop
DefaultGroupName=MyRemote Desktop
PrivilegesRequired=lowest
OutputDir=..\public\agent
OutputBaseFilename=MyRemoteDesktop-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\MyRemoteDesktop.exe

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"
Name: "autostart"; Description: "Start MyRemote Desktop automatically with Windows (same permanent ID && Password)"; GroupDescription: "Startup:"

[Files]
Source: "..\public\agent\MyRemoteDesktop.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\MyRemote Desktop"; Filename: "{app}\MyRemoteDesktop.exe"
Name: "{autodesktop}\MyRemote Desktop"; Filename: "{app}\MyRemoteDesktop.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "MyRemoteDesktop"; ValueData: """{app}\MyRemoteDesktop.exe"""; Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{app}\MyRemoteDesktop.exe"; Description: "Launch MyRemote Desktop now (auto-minimizes to background in 2s)"; Flags: nowait postinstall skipifsilent
