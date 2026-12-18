@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0bridge.ps1" update
set "result=%errorlevel%"
if /i not "%~1"=="--no-pause" pause
exit /b %result%
