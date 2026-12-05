@echo off
REM ==========================================================================
REM  Kuloko Prep - test the workstation runtime download (WP-RT1) on this PC.
REM
REM  Nothing here touches the real appliance or your real runtime:
REM
REM    1. A test "appliance" folder, laid out exactly as the server's
REM         C:\kuloko-rt-test\installer\runtime\   (server: /mnt/data/shared/
REM                                                  rag-files/installer/runtime)
REM       is filled from build\prep-runtime-pieces - pieces first, manifest last.
REM    2. That folder is served on http://127.0.0.1:8765 by the appliance's OWN
REM       router (backend\kuloko_api\routers\prep_runtime.py).
REM    3. The app's OWN updater downloads, checks and installs it into
REM         C:\kuloko-rt-test\workstation\     (real one: %LOCALAPPDATA%\Kuloko\
REM                                              Prep\runtime)
REM    4. The installed Python is asked to load Docling, Whisper and OpenCV.
REM
REM    test-runtime.bat          as above
REM    test-runtime.bat again    step 3 again: proves an up-to-date runtime
REM                              downloads nothing
REM    test-runtime.bat clean    delete C:\kuloko-rt-test
REM
REM  Needs: build\prep-runtime-pieces (tools\build-prep-runtime.ps1 -Pieces),
REM  D:\kuloko-spike\venv-api (the backend's Python), Rust.
REM ==========================================================================

setlocal
set "ROOT=%~dp0"
set "TEST=C:\kuloko-rt-test"
set "PIECES=%ROOT%build\prep-runtime-pieces"
set "SERVE=%TEST%\installer\runtime"
set "PORT=8765"
set "API_PY=D:\kuloko-spike\venv-api\Scripts\python.exe"

if /i "%~1"=="clean" (
    rmdir /s /q "%TEST%" 2>nul
    echo Removed %TEST%.
    exit /b 0
)

if not exist "%PIECES%\manifest.json" echo MISSING: %PIECES% - run: powershell -ExecutionPolicy Bypass -File "%ROOT%tools\build-prep-runtime.ps1" -Pieces & exit /b 1
if not exist "%API_PY%" echo MISSING: %API_PY% - the backend's Python environment. & exit /b 1

REM -- 1. Publish into the test appliance folder ------------------------------
if /i not "%~1"=="again" (
    echo == Publishing %PIECES% to %SERVE%
    mkdir "%SERVE%" 2>nul
    del /q "%SERVE%\manifest.json" 2>nul
    copy /y "%PIECES%\*.zip" "%SERVE%\" >nul || (echo Copy failed. & exit /b 1)
    copy /y "%PIECES%\manifest.json" "%SERVE%\" >nul
)

REM -- 2. Serve it ---------------------------------------------------------------
echo == Starting the test appliance on http://127.0.0.1:%PORT% (its own window; closed at the end)
start "kuloko-rt-test-server" /min "%API_PY%" "%ROOT%tools\serve_prep_runtime.py" "%TEST%\installer" %PORT%
REM The first manifest request hashes every piece (several GB): give it time.
set /a TRIES=0
:wait
set /a TRIES+=1
curl -s -o nul --max-time 120 http://127.0.0.1:%PORT%/api/prep/runtime/manifest && goto served
if %TRIES% geq 30 set "RC=1" & echo The test appliance did not start. & goto stop
REM ping, not timeout: timeout refuses to run without an interactive console.
ping -n 3 127.0.0.1 >nul
goto wait
:served
curl -s --max-time 300 http://127.0.0.1:%PORT%/api/prep/runtime/manifest
echo.

REM -- 3. Download and install, with the app's own updater -------------------
echo == Downloading into %TEST%\workstation
set "KULOKO_PREP_APPLIANCE_URL=http://127.0.0.1:%PORT%"
set "KULOKO_PREP_RUNTIME_DIR=%TEST%\workstation"
set "KULOKO_PREP_SIDECAR_PYTHON="
pushd "%ROOT%app\src-tauri"
cargo run --quiet --example runtime_update
set "RC=%ERRORLEVEL%"
popd
if not "%RC%"=="0" echo == FAILED: the runtime did not install (above). & goto stop

REM -- 4. The installed runtime loads what document preparation needs --------
echo == Checking the installed runtime
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "(Get-Content '%TEST%\workstation\current.json' | ConvertFrom-Json).python"`) do set "PYDIR=%TEST%\workstation\pieces\%%P"
for /f "usebackq delims=" %%M in (`powershell -NoProfile -Command "(Get-Content '%TEST%\workstation\current.json' | ConvertFrom-Json).media"`) do set "MEDIA=%TEST%\workstation\pieces\%%M\whisper"
"%PYDIR%\python\python.exe" -I -c "import docling, whisper, cv2, importlib.metadata as m; print('  docling', m.version('docling-slim'), '- whisper, cv2 import OK')"
if errorlevel 1 set "RC=1" & echo == FAILED: the installed Python cannot load its packages. & goto stop
if not exist "%MEDIA%\large-v3-turbo.pt" set "RC=1" & echo == FAILED: no Whisper model at %MEDIA%. & goto stop
if not exist "%MEDIA%\opencv\face_detection_yunet_2023mar.onnx" set "RC=1" & echo == FAILED: no face model at %MEDIA%\opencv. & goto stop
echo   Whisper and face models in place.
echo.
echo == PASSED. Run "test-runtime.bat again" to prove a current runtime downloads nothing.

:stop
taskkill /fi "WINDOWTITLE eq kuloko-rt-test-server*" /t /f >nul 2>&1
exit /b %RC%
