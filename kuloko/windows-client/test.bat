@echo off
REM ==========================================================================
REM  Kuloko Prep - run every test suite.
REM
REM  CONFIDENTIAL. Patent application in preparation.
REM
REM    test.bat          everything (about 4 minutes; the sidecar suite
REM                      genuinely parses documents and that is slow)
REM    test.bat quick    skips the sidecar and end-to-end suites (~10 seconds)
REM
REM  Starts the mock appliance itself if it is not already running, and stops
REM  it again on the way out. Exits non-zero if anything failed, so it can go
REM  straight into CI.
REM ==========================================================================

setlocal EnableDelayedExpansion
set "ROOT=%~dp0"
set "FAILED="
set "MOCKPID="
set "QUICK="
if /i "%~1"=="quick" set "QUICK=1"

REM --- Where the two Python environments live -------------------------------
REM The mock has its own venv. The sidecar uses the Docling environment from
REM the disk-spill spike; override with KPREP_PYTHON if yours is elsewhere.
set "MOCK_PY=%ROOT%mock-appliance\.venv\Scripts\python.exe"
REM Searched for rather than fixed at one path, same as dev.bat: the
REM environment is gigabytes of models, so it lives wherever the machine has
REM room. A flat if-exist chain, not a :label subroutine - cmd.exe mis-seeks
REM labels in LF-only batch files. Keep this file pure ASCII.
if not defined KPREP_PYTHON if exist "D:\kuloko-spike\venv\Scripts\python.exe" set "KPREP_PYTHON=D:\kuloko-spike\venv\Scripts\python.exe"
if not defined KPREP_PYTHON if exist "C:\kuloko-spike\venv\Scripts\python.exe" set "KPREP_PYTHON=C:\kuloko-spike\venv\Scripts\python.exe"
REM Pre-seeded Whisper checkpoints. Absent, the transcription tests assert the
REM refusal rather than downloading a model mid-suite -- which is the correct
REM behaviour to cover anyway. See ADR-004.
if not defined KULOKO_PREP_MODELS if exist "D:\kuloko-spike\models\whisper" set "KULOKO_PREP_MODELS=D:\kuloko-spike\models\whisper"
if not defined KULOKO_PREP_MODELS if exist "C:\kuloko-spike\models\whisper" set "KULOKO_PREP_MODELS=C:\kuloko-spike\models\whisper"

echo.
echo === Checking prerequisites ===

if not exist "%MOCK_PY%" (
  echo   MISSING: the mock appliance's virtual environment.
  echo   Create it with:
  echo       cd "%ROOT%mock-appliance"
  echo       python -m venv .venv
  echo       .venv\Scripts\python -m pip install -r requirements.txt pytest requests
  exit /b 1
)
echo   mock appliance venv   OK

if not exist "%KPREP_PYTHON%" (
  echo   MISSING: the Docling environment. Looked in D:\kuloko-spike and C:\kuloko-spike.
  echo   Set KPREP_PYTHON to a Python that has docling 2.127.0 and onnxruntime installed.
  exit /b 1
)
echo   docling environment   OK

where cargo >nul 2>&1
if errorlevel 1 (
  echo   MISSING: cargo. Install the Rust toolchain.
  exit /b 1
)
echo   cargo                 OK

if not exist "%ROOT%app\node_modules" (
  echo   MISSING: the app's node_modules. Run: cd app ^&^& pnpm install
  exit /b 1
)
echo   app dependencies      OK

REM --- Start the mock appliance, unless one is already listening ------------
echo.
echo === Mock appliance ===
curl -s -o nul http://127.0.0.1:8787/openapi.json
if not errorlevel 1 (
  echo   Already running on port 8787 - leaving it alone.
  echo.
  echo   NOTE: that mock was started by something else, probably a dev.bat
  echo   window, and it is running whatever code it loaded at the time. If you
  echo   have edited fixtures.py or main.py since, restart it or these tests
  echo   are checking stale behaviour.
  goto :mock_ready
)

echo   Starting on 127.0.0.1:8787 ...
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command ^
  "(Start-Process -FilePath '%MOCK_PY%' -ArgumentList '-m','uvicorn','main:app','--host','127.0.0.1','--port','8787','--log-level','warning' -WorkingDirectory '%ROOT%mock-appliance' -PassThru -WindowStyle Hidden).Id"`) do set "MOCKPID=%%P"

REM Poll rather than sleeping a fixed amount - uvicorn's start time varies.
for /l %%i in (1,1,30) do (
  curl -s -o nul http://127.0.0.1:8787/openapi.json
  if not errorlevel 1 goto :mock_started
  powershell -NoProfile -Command "Start-Sleep -Milliseconds 500" >nul
)
echo   FAILED to start the mock appliance.
call :stop_mock
exit /b 1

:mock_started
echo   Started ^(pid !MOCKPID!^)
:mock_ready

REM --- 1. The appliance contract --------------------------------------------
REM Also runnable against the real kuloko-api:
REM     set KPREP_BASE=https://query.rag.local
echo.
echo === 1/6  Appliance contract ===
pushd "%ROOT%mock-appliance"
"%MOCK_PY%" -m pytest test_contract.py -q -p no:cacheprovider
if errorlevel 1 set "FAILED=!FAILED! contract"
REM faces-contract/1 (docs/Kuloko_Faces_API_Contract_PROPOSED.md), same mock.
"%MOCK_PY%" -m pytest test_faces_contract.py -q -p no:cacheprovider
if errorlevel 1 set "FAILED=!FAILED! faces-contract"
popd

REM --- 2. The Rust unit tests -----------------------------------------------
echo.
echo === 2/6  Backend unit tests ===
REM Run from src-tauri, NOT with --manifest-path from here. Cargo discovers
REM .cargo/config.toml relative to the working directory, and that config adds
REM the common-controls v6 manifest dependency every test binary needs in
REM order to start at all. From the wrong directory the config is ignored and
REM the command-surface tests die before main with STATUS_ENTRYPOINT_NOT_FOUND.
REM
REM Single-threaded: the temp-directory tests share one real directory under
REM %%LOCALAPPDATA%% and each one sweeps it.
pushd "%ROOT%app\src-tauri"
cargo test --lib -- --test-threads=1
if errorlevel 1 set "FAILED=!FAILED! backend-unit"
popd

REM --- 3. The no-egress guard -----------------------------------------------
REM A hard product constraint, not a lint preference. See constraint 4.
echo.
echo === 3/6  No-egress guard ===
pushd "%ROOT%app"
node scripts\check-no-egress.mjs
if errorlevel 1 set "FAILED=!FAILED! no-egress"
popd

if defined QUICK (
  echo.
  echo === 4/6  Sidecar               SKIPPED ^(quick^) ===
  echo === 5/6  Walking skeleton      SKIPPED ^(quick^) ===
  echo === 6/6  Command surface       SKIPPED ^(quick^) ===
  goto :summary
)

REM --- 4. The sidecar -------------------------------------------------------
REM Slow because it genuinely parses the canary corpus, including the OCR
REM path. Includes the proof that no document content reaches disk.
echo.
echo === 4/6  Sidecar ^(~3 min, really parses documents^) ===
pushd "%ROOT%sidecar"
"%KPREP_PYTHON%" -m pytest test_sidecar.py -q -p no:cacheprovider
if errorlevel 1 set "FAILED=!FAILED! sidecar"
popd

REM --- 5. The walking skeleton ----------------------------------------------
REM One document end to end against the real mock and the real sidecar.
echo.
echo === 5/6  Walking skeleton, end to end ^(~1 min^) ===
pushd "%ROOT%app\src-tauri"
cargo test --test walking_skeleton -- --test-threads=1
if errorlevel 1 set "FAILED=!FAILED! walking-skeleton"
popd

REM --- 6. The command surface -----------------------------------------------
REM The frontend-to-backend seam: does invoke() actually reach these commands,
REM with argument names that match. Driven through Tauri's mock runtime.
echo.
echo === 6/6  Command surface ^(~20 s^) ===
pushd "%ROOT%app\src-tauri"
cargo test --test command_surface -- --test-threads=1
if errorlevel 1 set "FAILED=!FAILED! command-surface"
popd

:summary
call :stop_mock
echo.
echo ==========================================================================
if defined FAILED (
  echo   FAILED:!FAILED!
  echo ==========================================================================
  exit /b 1
)
echo   All suites passed.
echo ==========================================================================
exit /b 0

REM --------------------------------------------------------------------------
:stop_mock
REM Only stop a mock this script started. One that was already running belongs
REM to someone else - probably a dev.bat window - and killing it would be rude.
if defined MOCKPID (
  echo.
  echo Stopping the mock appliance ^(pid %MOCKPID%^) ...
  taskkill /PID %MOCKPID% /T /F >nul 2>&1
)
exit /b 0
