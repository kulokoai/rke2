@echo off
REM ==========================================================================
REM  Kuloko Prep - generate a test corpus.
REM
REM  CONFIDENTIAL. Patent application in preparation.
REM
REM    testdata.bat          write the corpus to .\testdata
REM    testdata.bat big      also the 600 MB over-the-limit file (sparse,
REM                          costs no real disk)
REM
REM  Generated rather than downloaded, and the reason matters: every file
REM  carries the string KULOKOCANARY wherever the format allows. That is what
REM  makes the "no document content on disk" checks mean anything - any file
REM  on the machine can be tested directly rather than guessed at. A PDF from
REM  the internet tells you nothing when you go looking for a spill.
REM
REM  Safe to re-run; it overwrites in place.
REM ==========================================================================

setlocal
set "ROOT=%~dp0"
if not defined KPREP_PYTHON set "KPREP_PYTHON=C:\kuloko-spike\venv\Scripts\python.exe"

if not exist "%KPREP_PYTHON%" (
  echo MISSING: the Docling environment at "%KPREP_PYTHON%".
  echo Set KPREP_PYTHON to a Python that has the document libraries installed.
  exit /b 1
)

REM The generator needs these. They live in the Docling environment because
REM that is already the "documents" environment on this machine; nothing in
REM the shipped product depends on any of them.
"%KPREP_PYTHON%" -c "import reportlab, PIL, docx, pptx, openpyxl" 2>nul
if errorlevel 1 (
  echo Installing the document libraries the generator needs ...
  "%KPREP_PYTHON%" -m pip install --quiet reportlab pillow python-docx python-pptx openpyxl
  if errorlevel 1 (
    echo FAILED to install them. Install by hand:
    echo   "%KPREP_PYTHON%" -m pip install reportlab pillow python-docx python-pptx openpyxl
    exit /b 1
  )
)

if /i "%~1"=="big" (
  "%KPREP_PYTHON%" "%ROOT%tools\make_testdata.py" --out "%ROOT%testdata" --big
) else (
  "%KPREP_PYTHON%" "%ROOT%tools\make_testdata.py" --out "%ROOT%testdata"
)
if errorlevel 1 exit /b 1

echo Point the app's file picker at:
echo   %ROOT%testdata
echo.
echo See scenarios.md for what each file should do.
exit /b 0
