@echo off
REM ==========================================================================
REM  Kuloko Prep - run the app against the REAL local appliance
REM  (https://query.rag.local, or KULOKO_LOCAL_HOST - see
REM  scripts\windows-local-host.cmd), not the mock. dev.bat is the mock.
REM
REM  CONFIDENTIAL. Patent application in preparation.
REM
REM  Needs, once:
REM    - the appliance stack up:   scripts\windows-local-up.cmd (see the repo)
REM    - its CA trusted by the app: %PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem
REM      (compose\caddy\certs\local-ca.crt - the CA that signed Caddy's cert)
REM    - the appliance-matched Docling env: <drive>:\kuloko-spike\venv-299
REM      and its weights: <drive>:\kuloko-spike\models\docling-299
REM      (WP-P1: docling-slim 2.99.0 + docling-jobkit 1.21.0, pinned to the
REM       docling-serve:v1.22.0 image; weights copied out of that image)
REM
REM  Sign in as (password: compartment-smoke-password-55):
REM    zz-smoke-p1-cassie-demo   Protected B, member of p1-smoke-heron
REM    zz-smoke-p1-alba-demo     Protected B, no compartments
REM  Re-seeded on every start - the regression suite sweeps zz-smoke-* accounts.
REM
REM  No :labels in this file, deliberately: cmd.exe mis-seeks labels in LF-only
REM  batch files (see dev.bat). Keep it pure ASCII.
REM ==========================================================================

setlocal
set "ROOT=%~dp0"
set "REPO=%ROOT%.."

REM The appliance-matched environment. Unconditional: a user-scope
REM KULOKO_PREP_SIDECAR_PYTHON may still point at the mock's 2.127 env.
set "KULOKO_PREP_SIDECAR_PYTHON="
if exist "D:\kuloko-spike\venv-299\Scripts\python.exe" set "KULOKO_PREP_SIDECAR_PYTHON=D:\kuloko-spike\venv-299\Scripts\python.exe"
if not defined KULOKO_PREP_SIDECAR_PYTHON if exist "C:\kuloko-spike\venv-299\Scripts\python.exe" set "KULOKO_PREP_SIDECAR_PYTHON=C:\kuloko-spike\venv-299\Scripts\python.exe"
set "KULOKO_PREP_DOCLING_ARTIFACTS="
if exist "D:\kuloko-spike\models\docling-299" set "KULOKO_PREP_DOCLING_ARTIFACTS=D:\kuloko-spike\models\docling-299"
if not defined KULOKO_PREP_DOCLING_ARTIFACTS if exist "C:\kuloko-spike\models\docling-299" set "KULOKO_PREP_DOCLING_ARTIFACTS=C:\kuloko-spike\models\docling-299"
set "KULOKO_PREP_SIDECAR_SCRIPT=%ROOT%sidecar\kuloko_prep_sidecar.py"
set "CA=%PROGRAMDATA%\Kuloko\Prep\appliance-ca.pem"
REM The local stack's hostname. query.rag.local unless this workstation gave
REM the stack a second name (scripts\windows-local-host.cmd) because its
REM query.rag.local points at a remote QA server. Env var wins, then
REM compose\.env. This script seeds via docker exec, so it is always LOCAL.
if not defined KULOKO_LOCAL_HOST for /f "usebackq tokens=1,* delims==" %%a in (`findstr /b /c:"KULOKO_LOCAL_HOST=" "%REPO%\compose\.env" 2^>nul`) do set "KULOKO_LOCAL_HOST=%%b"
if not defined KULOKO_LOCAL_HOST set "KULOKO_LOCAL_HOST=query.rag.local"
set "APPLIANCE=https://%KULOKO_LOCAL_HOST%"
set "VITE_DEFAULT_APPLIANCE_URL=%APPLIANCE%"
set "KULOKO_PREP_APPLIANCE_URL=%APPLIANCE%"

if not defined KULOKO_PREP_SIDECAR_PYTHON echo MISSING: the appliance-matched Docling env (D: or C:\kuloko-spike\venv-299). & exit /b 1
if not defined KULOKO_PREP_DOCLING_ARTIFACTS echo MISSING: the Docling weights (D: or C:\kuloko-spike\models\docling-299). & exit /b 1
if not exist "%CA%" echo MISSING: %CA% - copy compose\caddy\certs\local-ca.crt there. & exit /b 1
if not exist "%ROOT%app\node_modules" echo MISSING: the app's dependencies. Run: cd app ^&^& pnpm install & exit /b 1

REM --ssl-no-revoke: Windows curl (schannel) cannot check revocation for a
REM private dev CA; the chain is still verified against %CA%.
curl -s -o nul --ssl-no-revoke --cacert "%CA%" %APPLIANCE%/
if errorlevel 1 echo The appliance at %APPLIANCE% is not reachable. Start the stack first. & exit /b 1

echo Seeding the demo accounts ...
docker exec -i -e SMOKE_RUN_ID=demo kuloko-api python - < "%REPO%\tests\wpp1_setup.py"
if errorlevel 1 echo Could not seed the demo accounts - is the kuloko-api container up? & exit /b 1

echo.
echo   Appliance:   %APPLIANCE%   (CA: %CA%)
echo   Docling:     %KULOKO_PREP_SIDECAR_PYTHON%
echo   Sign in as:  zz-smoke-p1-cassie-demo / compartment-smoke-password-55   (has a compartment)
echo                zz-smoke-p1-alba-demo   / compartment-smoke-password-55   (has none)
echo   Accepts:     PDF, DOCX, PPTX, XLSX, TXT, MD, HTML, PNG, JPEG - the appliance decides
echo.
echo Starting Kuloko Prep (first run compiles the Rust backend) ...
pushd "%ROOT%app"
call pnpm tauri dev
popd
exit /b 0
