@echo off
setlocal
title Build MyRemoteDesktop.exe (UltraViewer-Style App)

set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"

if not exist "%CSC%" (
  echo ERROR: Built-in .NET Framework C# compiler ^(csc.exe^) was not found on this machine.
  pause
  exit /b 1
)

if not exist "%~dp0..\public\agent" mkdir "%~dp0..\public\agent"

echo Compiling MyRemoteDesktop.cs into public\agent\MyRemoteDesktop.exe...
"%CSC%" /nologo /target:winexe /optimize+ /platform:anycpu ^
  /out:"%~dp0..\public\agent\MyRemoteDesktop.exe" ^
  /r:System.dll ^
  /r:System.Core.dll ^
  /r:System.Drawing.dll ^
  /r:System.Windows.Forms.dll ^
  /r:System.Web.Extensions.dll ^
  "%~dp0MyRemoteDesktop.cs"

if errorlevel 1 (
  echo.
  echo Build failed. See errors above.
  pause
  exit /b 1
)

echo.
echo SUCCESS! Built standalone UltraViewer-style Windows app:
echo   %~dp0..\public\agent\MyRemoteDesktop.exe
echo.
echo Next step: Commit/deploy public\agent\MyRemoteDesktop.exe to Netlify.
echo Your homepage button will automatically serve MyRemoteDesktop.exe directly!
echo.
pause
