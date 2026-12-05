@echo off
REM ==========================================================================
REM  Kuloko Prep - test the INSTALLED app's runtime download (WP-RT1), with no
REM  appliance: a local HTTPS test appliance stands in for one.
REM
REM  Run from an ADMINISTRATOR prompt, after installing the light installer
REM  (target\release\bundle\nsis\Kuloko QA_*_x64-setup.exe):
REM
REM    test-installed-runtime.bat           update the runtime already there
REM    test-installed-runtime.bat -Fresh    delete it first: a first install
REM
REM  The app's appliance address and CA file are backed up, pointed at the
REM  test appliance, and restored afterwards. Details: tools\test-installed-runtime.ps1
REM ==========================================================================

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\test-installed-runtime.ps1" %*
set "RC=%ERRORLEVEL%"
pause
exit /b %RC%
