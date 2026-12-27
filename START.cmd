@echo off
setlocal
cd /d "%~dp0"
where pwsh >nul 2>nul
if errorlevel 1 (
  echo PowerShell 7 is required. Install it explicitly, then run START.cmd again.
  echo Read START-HERE.md for prerequisites and validation status.
  pause
  exit /b 1
)
pwsh -NoLogo -NoProfile -File "%~dp0build.ps1" -Task Run
if errorlevel 1 (
  echo Build or startup failed. Read the error above; the catalog was not reset.
  pause
  exit /b 1
)
