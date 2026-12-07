@echo off
setlocal EnableDelayedExpansion
title Build & Sign MyRemoteDesktop.exe

echo ============================================================================
echo  MyRemote Desktop - Build & Authenticode Code-Signing Script
echo ============================================================================
echo.

set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"

if not exist "%CSC%" (
  echo ERROR: Built-in .NET Framework C# compiler ^(csc.exe^) not found.
  pause
  exit /b 1
)

if not exist "%~dp0..\public\agent" mkdir "%~dp0..\public\agent"
set "OUT_EXE=%~dp0..\public\agent\MyRemoteDesktop.exe"

echo [1/2] Compiling MyRemoteDesktop.cs...
"%CSC%" /nologo /target:winexe /optimize+ /platform:anycpu ^
  /out:"%OUT_EXE%" ^
  /r:System.dll ^
  /r:System.Core.dll ^
  /r:System.Drawing.dll ^
  /r:System.Windows.Forms.dll ^
  /r:System.Web.Extensions.dll ^
  "%~dp0MyRemoteDesktop.cs"

if errorlevel 1 (
  echo ERROR: Compilation failed.
  pause
  exit /b 1
)

echo Built: %OUT_EXE%
echo.

REM Locate Windows SDK signtool.exe if installed
set "SIGNTOOL="
for /f "delims=" %%F in ('where signtool.exe 2^>nul') do set "SIGNTOOL=%%F"
if "%SIGNTOOL%"=="" (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%ProgramFiles(x86)%\Windows Kits\10\bin\10.*" 2^>nul') do (
    if exist "%ProgramFiles(x86)%\Windows Kits\10\bin\%%D\x64\signtool.exe" (
      set "SIGNTOOL=%ProgramFiles(x86)%\Windows Kits\10\bin\%%D\x64\signtool.exe"
      goto :found_signtool
    )
  )
)
:found_signtool

echo [2/2] Code Signing Options:
echo   1. Sign with a Trusted CA .pfx Certificate (for public customers - removes SmartScreen)
echo   2. Create & trust a LOCAL Self-Signed Certificate (works ONLY on THIS PC / internal PCs)
echo   3. Skip signing (unsigned .exe)
echo.
set /p "SIGN_MODE=Choose option [1/2/3]: "

if "%SIGN_MODE%"=="1" (
  if "%SIGNTOOL%"=="" (
    echo.
    echo ERROR: signtool.exe not found. Install the free Windows 10/11 SDK
    echo ^(only "Windows SDK Signing Tools for Desktop Apps" is needed^).
    pause
    exit /b 1
  )
  set /p "PFX_PATH=Full path to your .pfx certificate file: "
  set /p "PFX_PASS=Certificate password: "
  echo Signing with SHA-256 + RFC 3161 timestamp...
  "%SIGNTOOL%" sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /f "!PFX_PATH!" /p "!PFX_PASS!" "%OUT_EXE%"
  if errorlevel 1 (
    echo ERROR: Signing failed. Verify certificate path and password.
    pause
    exit /b 1
  )
  echo.
  echo SUCCESS! MyRemoteDesktop.exe is digitally signed and timestamped.
  "%SIGNTOOL%" verify /pa /v "%OUT_EXE%"
) else if "%SIGN_MODE%"=="2" (
  echo.
  echo Creating local Authenticode certificate and signing MyRemoteDesktop.exe...
  echo ^(Note: Requires Administrator rights to trust on this PC; only trusted on PCs where this cert is installed.^)
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object { $_.Subject -eq 'CN=MyRemote Local Trust' } | Select-Object -First 1; if (-not $cert) { $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=MyRemote Local Trust' -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(3) }; $tmpCer = Join-Path $env:TEMP 'MyRemoteLocalTrust.cer'; Export-Certificate -Cert $cert -FilePath $tmpCer -Force | Out-Null; Import-Certificate -FilePath $tmpCer -CertStoreLocation Cert:\CurrentUser\Root | Out-Null; Import-Certificate -FilePath $tmpCer -CertStoreLocation Cert:\CurrentUser\TrustedPublisher | Out-Null; Set-AuthenticodeSignature -FilePath '%OUT_EXE%' -Certificate $cert -HashAlgorithm SHA256 | Format-List Status,StatusMessage"
  echo.
  echo Signed with local certificate ^(trusted for current user on this PC^).
) else (
  echo Skipped signing. Unsigned binary saved at %OUT_EXE%.
)

echo.
pause
