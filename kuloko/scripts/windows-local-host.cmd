@echo off
REM Give the local appliance a second hostname (default local-query.rag.local)
REM so it is reachable while query.rag.local points at a remote QA server.
REM   windows-local-host.cmd [hostname] [-UpdateHosts]
REM See scripts\windows-local-host.ps1.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows-local-host.ps1" %*
exit /b %ERRORLEVEL%
