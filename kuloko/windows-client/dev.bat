@echo off
REM ==========================================================================
REM  Kuloko Prep - start everything needed to use the app by hand.
REM
REM  CONFIDENTIAL. Patent application in preparation.
REM
REM  Starts the mock appliance in its own window, then launches the app.
REM  Closing the app closes the mock too.
REM
REM  Sign in at http://127.0.0.1:8787 as either:
REM
REM    analyst / prep      ceiling "Restricted", holds documents.compartment,
REM                        two compartments in scope. Use this one to see the
REM                        compartment picker.
REM    constable / prep    ceiling "Sensitive", no compartment capability.
REM                        Use this one to confirm NO picker is rendered -
REM                        not a disabled one.
REM
REM  Test documents: C:\kuloko-spike\docs (native_text.pdf, scanned_ocr.pdf,
REM  report.docx, briefing.pptx, evidence.xlsx, big_images.pdf). Every one
REM  contains the string KULOKOCANARY, so you can check any file on disk for
REM  document content that escaped.
REM
REM  Capture is ON. Every package the appliance receives is written to
REM  mock-appliance\captures\<timestamp>\, because the app itself provides no
REM  viewer for extraction output and never will (constraint 2, FR-T6).
REM
REM    dev.bat nocapture     turn it off - use this when checking the
REM                          "nothing reaches disk" claims, so appliance-side
REM                          captures cannot be mistaken for a client-side
REM                          spill
REM ==========================================================================

setlocal
set "ROOT=%~dp0"
set "MOCK_PY=%ROOT%mock-appliance\.venv\Scripts\python.exe"

REM Point the app at this checkout's sidecar rather than the hard-coded
REM default, so it keeps working if the repo moves.
REM
REM The Docling environment is SEARCHED FOR rather than fixed at one path. It
REM lives outside the repo (it is gigabytes of models), so its location varies
REM per machine - and a single hard-coded C: path is a standing trap: a
REM workstation short of space on C: puts it on another drive, the default
REM misses it, and the error tells you to set a variable you then have to set
REM again in every new shell. Candidates are tried in order; the first that
REM exists wins. Setting KULOKO_PREP_SIDECAR_PYTHON still overrides all of it.
REM
REM  Written as a flat chain rather than a :label subroutine on purpose. These
REM  .bat files are LF-only, and cmd.exe resolves batch labels by seeking a
REM  byte offset - past a certain point in an LF-only file the seek lands
REM  wrong and `call :label` dies with "The system cannot find the batch label
REM  specified". It fails for the SECOND such subroutine and not the first,
REM  which makes it look like a logic bug rather than a parser one. Repetitive
REM  beats clever here.
set "KP_V2=D:\kuloko-spike\venv\Scripts\python.exe"
set "KP_V3=C:\kuloko-spike\venv\Scripts\python.exe"
if not defined KULOKO_PREP_SIDECAR_PYTHON if exist "%KP_V2%" set "KULOKO_PREP_SIDECAR_PYTHON=%KP_V2%"
if not defined KULOKO_PREP_SIDECAR_PYTHON if exist "%KP_V3%" set "KULOKO_PREP_SIDECAR_PYTHON=%KP_V3%"
set "KULOKO_PREP_SIDECAR_SCRIPT=%ROOT%sidecar\kuloko_prep_sidecar.py"

REM Pre-seeded Whisper checkpoints. The installer's job in production; here it
REM is a directory you populate once. NOT covered by the HF offline flags --
REM openai-whisper fetches from openaipublic.azureedge.net and load_model has
REM no local_files_only on this path, so an unseeded install would DOWNLOAD.
REM The sidecar refuses the profile instead; see ADR-004.
REM Searched the same way, and derived from wherever the Docling environment
REM was found - the two are seeded together and have never lived apart.
set "KP_M2=D:\kuloko-spike\models\whisper"
set "KP_M3=C:\kuloko-spike\models\whisper"
if not defined KULOKO_PREP_MODELS if exist "%KP_M2%" set "KULOKO_PREP_MODELS=%KP_M2%"
if not defined KULOKO_PREP_MODELS if exist "%KP_M3%" set "KULOKO_PREP_MODELS=%KP_M3%"

REM --- Where captured packages go -------------------------------------------
REM
REM Under mock-appliance\, deliberately. This is the APPLIANCE's copy of what
REM it received - it is not the workstation's footprint, and it must not sit
REM anywhere the "no document content on disk" checks look. Putting it under
REM %%LOCALAPPDATA%%\Kuloko would make scenario 11's canary grep report a spill
REM that never happened.
REM
REM A new timestamped folder per run, so nothing is ever deleted and the
REM newest run is the one that sorts last.
set "CAPTURE="
if /i "%~1"=="nocapture" goto :no_capture
for /f "usebackq delims=" %%T in (`powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH-mm-ss"`) do set "STAMP=%%T"
set "CAPTURE=%ROOT%mock-appliance\captures\%STAMP%"
set "KPREP_CAPTURE_DIR=%CAPTURE%"
:no_capture

if not exist "%MOCK_PY%" (
  echo MISSING: the mock appliance's virtual environment.
  echo   cd "%ROOT%mock-appliance"
  echo   python -m venv .venv
  echo   .venv\Scripts\python -m pip install -r requirements.txt
  exit /b 1
)
if not exist "%KULOKO_PREP_SIDECAR_PYTHON%" (
  echo MISSING: the Docling environment. Looked in:
  echo   %ROOT%..\kuloko-spike\venv\Scripts\python.exe
  echo   D:\kuloko-spike\venv\Scripts\python.exe
  echo   C:\kuloko-spike\venv\Scripts\python.exe
  echo.
  echo Build one ^(needs ~7 GB, so pick a drive with room^):
  echo   py -m venv ^<drive^>:\kuloko-spike\venv
  echo   ^<drive^>:\kuloko-spike\venv\Scripts\python -m pip install docling==2.127.0 openai-whisper onnxruntime
  echo.
  echo Or set KULOKO_PREP_SIDECAR_PYTHON to a Python that has docling 2.127.0.
  exit /b 1
)
if not exist "%ROOT%app\node_modules" (
  echo MISSING: the app's dependencies. Run: cd app ^&^& pnpm install
  exit /b 1
)

REM --- Mock appliance -------------------------------------------------------
set "MOCKPID="
curl -s -o nul http://127.0.0.1:8787/openapi.json
if not errorlevel 1 (
  echo Mock appliance already running on port 8787 - reusing it.
  goto :mock_ready
)

echo Starting the mock appliance on 127.0.0.1:8787 ...
REM Its own visible window, so you can watch the requests the app makes -
REM which is the quickest way to see that it talks to nothing else.
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command ^
  "(Start-Process -FilePath '%MOCK_PY%' -ArgumentList '-m','uvicorn','main:app','--host','127.0.0.1','--port','8787' -WorkingDirectory '%ROOT%mock-appliance' -PassThru).Id"`) do set "MOCKPID=%%P"

for /l %%i in (1,1,30) do (
  curl -s -o nul http://127.0.0.1:8787/openapi.json
  if not errorlevel 1 goto :mock_started
  powershell -NoProfile -Command "Start-Sleep -Milliseconds 500" >nul
)
echo FAILED to start the mock appliance.
if defined MOCKPID taskkill /PID %MOCKPID% /T /F >nul 2>&1
exit /b 1

:mock_started
echo Mock appliance ready ^(pid %MOCKPID%^).
:mock_ready

echo.
echo   Contract browser:  http://127.0.0.1:8787/docs
echo   Sign in as:        analyst / prep      (has compartments)
echo                      constable / prep    (has none)
echo   Test documents:    C:\kuloko-spike\docs
if defined CAPTURE (
  echo   Captures:          %CAPTURE%
  echo                      manifest.json, source, extraction.json, extraction.txt
  echo                      per document, on every outcome including rejected
) else (
  echo   Captures:          OFF ^(nocapture^)
)
echo.
echo   To force an outcome while the app is running, from another terminal:
echo     curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" ^^
echo          -d "{\"force_outcome\":\"accepted-fallback\",\"force_outcome_reason\":\"testing\"}"
echo     curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" ^^
echo          -d "{\"force_handshake\":\"unsupported\"}"
echo     curl -X POST http://127.0.0.1:8787/api/mock/control -H "Content-Type: application/json" ^^
echo          -d "{\"ingest_delay_seconds\":60}"
echo     curl -X POST http://127.0.0.1:8787/api/mock/reset
echo.
echo   See scenarios.md for what each of those should look like in the UI.
echo.

REM --- The app --------------------------------------------------------------
REM Blocks until you close the app. First run compiles the Rust backend and
REM takes a few minutes.
echo Starting Kuloko Prep ...
pushd "%ROOT%app"
call pnpm tauri dev
popd

if defined MOCKPID (
  echo.
  echo Stopping the mock appliance ^(pid %MOCKPID%^) ...
  taskkill /PID %MOCKPID% /T /F >nul 2>&1
)

REM --- What was captured ----------------------------------------------------
if defined CAPTURE if exist "%CAPTURE%" (
  set "COUNT=0"
  for /d %%D in ("%CAPTURE%\*") do set /a COUNT+=1
  setlocal EnableDelayedExpansion
  echo.
  echo !COUNT! document^(s^) captured in:
  echo   %CAPTURE%
  echo.
  echo Read the extracted text with:
  echo   type "%CAPTURE%\<document>\extraction.txt"
  echo.
  echo Or open the folder:
  echo   explorer "%CAPTURE%"
  endlocal
  echo.
  echo These files contain document text. Fine for the canary corpus; never
  echo point this at real classified material.
)
exit /b 0


