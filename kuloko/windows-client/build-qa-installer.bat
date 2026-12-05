@echo off
REM ==========================================================================
REM  Kuloko QA installer - build the setup .exe to hand to someone with no
REM  dev tools. A thin wrapper: build-qa-installer.ps1 does the work.
REM
REM    build-qa-installer.bat                   the light installer, QA at 7443
REM
REM  The installer carries no Prep runtime (WP-RT1): the app downloads it from
REM  the appliance. Build and publish that separately:
REM    tools\build-prep-runtime.ps1 -Pieces    then auto/DEPLOY.md
REM
REM  Any other build-qa-installer.ps1 option passes through as written, e.g.
REM    -SkipReachabilityCheck   or   -Url ... -Ip ... -CaFile ...
REM
REM  The installer lands under app\src-tauri\target\release\bundle\nsis\.
REM ==========================================================================

setlocal
set "ROOT=%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%build-qa-installer.ps1" %*
set "RC=%ERRORLEVEL%"

echo.
if not "%RC%"=="0" echo Installer build FAILED (exit %RC%) - see the message above.
if "%RC%"=="0" echo Done. Open: %ROOT%app\src-tauri\target\release\bundle\nsis\
pause
exit /b %RC%
