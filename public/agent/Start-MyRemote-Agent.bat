@echo off
title MyRemote Desktop Control Agent
echo Starting MyRemote Windows Control Agent...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0myremote-agent.ps1"
pause
