@echo off
if "%~1"=="" (
  echo Usage: windows-local-up.cmd hosts
  echo        windows-local-up.cmd setup
  echo        windows-local-up.cmd up
  echo        windows-local-up.cmd sidecars
  echo        windows-local-up.cmd rebuild
  echo        windows-local-up.cmd bootstrap
  echo        windows-local-up.cmd reset-admin
  echo        windows-local-up.cmd status
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows-local-up.ps1" -Step %~1
exit /b %ERRORLEVEL%
