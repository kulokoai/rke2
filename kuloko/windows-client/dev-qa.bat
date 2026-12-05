@echo off
REM ==========================================================================
REM  Kuloko Prep - run the dev build against the REAL QA appliance.
REM
REM  No mock appliance, no local stack, no account seeding: the app signs in
REM  to the shared QA server with your own account, exactly as the installed
REM  QA app does - but running THIS checkout's code.
REM
REM  The three launchers:
REM    dev.bat            mock appliance on this PC (contract testing)
REM    dev-appliance.bat  full appliance stack running on this PC (Docker)
REM    dev-qa.bat         the shared QA appliance (this file)
REM
REM  Needs:
REM    - the QA appliance's CA trusted by the app:
REM        %PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem  (the QA installer put it
REM        there; dev-appliance.bat setups may have replaced it with the local
REM        stack's CA - if sign-in fails on TLS, restore the QA one)
REM    - the appliance-matched Docling env: <drive>:\kuloko-spike\venv-299
REM    - the appliance-matched Docling weights: <drive>:\kuloko-spike\models\docling-299
REM
REM  Override the address with KULOKO_QA_URL if QA moves.
REM  The QA server is SHARED: purge what you upload when you are done.
REM ==========================================================================

setlocal
set "ROOT=%~dp0"

REM 7443 again since 2026-10-28 (Tery; 9443 from 2026-10-26). The server's
REM certificate names query.rag.local only (no IP), so keep the host name and
REM the hosts-file entry. 7443's CA is local\qa-ca.crt, 9443's is
REM local\qa-internal-ca.crt (two different CAs, both named "Kuloko QA CA"):
REM appliance-ca.pem can hold both, one after the other.
if not defined KULOKO_QA_URL set "KULOKO_QA_URL=https://query.rag.local:7443"
set "KULOKO_PREP_APPLIANCE_URL=%KULOKO_QA_URL%"
set "VITE_DEFAULT_APPLIANCE_URL=%KULOKO_QA_URL%"

REM Unconditional, like dev-appliance.bat: a terminal (or VS Code) started
REM before the user-scope variables changed may still carry the mock's 2.127
REM environment, which the real appliance refuses.
REM
REM   dev-qa.bat        QA on Docling 2.99 (docling-serve v1.22.0) - today.
REM   dev-qa.bat 2127   QA once Mike has moved it to Docling 2.127
REM                     (docling-serve v1.33.0, WP-D127 / WP-V5): the 2.127
REM                     environment and weights, plus the Whisper and face
REM                     detector models video needs. Only against an appliance
REM                     that publishes 2.127, or every file falls back.
set "KP_DOCLING=299"
if "%~1"=="2127" set "KP_DOCLING=2127"
set "KULOKO_PREP_SIDECAR_PYTHON="
if exist "D:\kuloko-spike\venv-%KP_DOCLING%\Scripts\python.exe" set "KULOKO_PREP_SIDECAR_PYTHON=D:\kuloko-spike\venv-%KP_DOCLING%\Scripts\python.exe"
if not defined KULOKO_PREP_SIDECAR_PYTHON if exist "C:\kuloko-spike\venv-%KP_DOCLING%\Scripts\python.exe" set "KULOKO_PREP_SIDECAR_PYTHON=C:\kuloko-spike\venv-%KP_DOCLING%\Scripts\python.exe"
set "KULOKO_PREP_DOCLING_ARTIFACTS="
if exist "D:\kuloko-spike\models\docling-%KP_DOCLING%" set "KULOKO_PREP_DOCLING_ARTIFACTS=D:\kuloko-spike\models\docling-%KP_DOCLING%"
if not defined KULOKO_PREP_DOCLING_ARTIFACTS if exist "C:\kuloko-spike\models\docling-%KP_DOCLING%" set "KULOKO_PREP_DOCLING_ARTIFACTS=C:\kuloko-spike\models\docling-%KP_DOCLING%"
REM Video (2.127 only): Whisper large-v3-turbo, and opencv\face_detection_yunet_2023mar.onnx.
if "%KP_DOCLING%"=="2127" if exist "D:\kuloko-spike\models\whisper" set "KULOKO_PREP_MODELS=D:\kuloko-spike\models\whisper"
if "%KP_DOCLING%"=="2127" if not exist "D:\kuloko-spike\models\whisper" if exist "C:\kuloko-spike\models\whisper" set "KULOKO_PREP_MODELS=C:\kuloko-spike\models\whisper"
set "KULOKO_PREP_SIDECAR_SCRIPT=%ROOT%sidecar\kuloko_prep_sidecar.py"
set "CA=%PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem"

if not defined KULOKO_PREP_SIDECAR_PYTHON echo MISSING: the appliance-matched Docling env (D: or C:\kuloko-spike\venv-%KP_DOCLING%). & exit /b 1
if not defined KULOKO_PREP_DOCLING_ARTIFACTS echo MISSING: the Docling weights (D: or C:\kuloko-spike\models\docling-%KP_DOCLING%). & exit /b 1
if not exist "%CA%" echo MISSING: %CA% - the QA appliance's CA. Reinstall the QA app or copy its CA there. & exit /b 1
if not exist "%ROOT%app\node_modules" echo MISSING: the app's dependencies. Run: cd app ^&^& pnpm install & exit /b 1

REM --ssl-no-revoke: Windows curl (schannel) cannot check revocation for a
REM private CA. Any HTTP answer means the server and the CA both work.
curl -s -o nul --ssl-no-revoke --cacert "%CA%" %KULOKO_QA_URL%/
if errorlevel 1 echo The QA appliance at %KULOKO_QA_URL% is not reachable with the CA in %CA%. & exit /b 1

echo.
echo   Appliance:   %KULOKO_QA_URL%   (shared QA server - purge your test uploads)
echo   CA:          %CA%
echo   Docling:     %KULOKO_PREP_SIDECAR_PYTHON%
echo   Sign in as:  your own QA account
echo.
echo Starting Kuloko Prep (first run compiles the Rust backend) ...
pushd "%ROOT%app"
call pnpm tauri dev
popd
exit /b 0
