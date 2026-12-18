@echo off
setlocal
cd /d "%~dp0"
echo Synthetic data only. Keep this window open and select NT8 in the local workstation.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0bridge.ps1" demo
if errorlevel 1 pause
