@echo off
rem ===========================================================================
rem  Kuloko workstation stack, from this Windows checkout (double-click or run
rem  from a terminal). NOT an appliance deploy: the appliance is updated only by
rem  auto/deploy.sh on the Ubuntu server.
rem
rem    workstation-up.bat              Caddy on 80/443   (https://query.rag.local/)
rem    workstation-up.bat alongside    Caddy on 8080/8443 (if something holds 443)
rem
rem  Needs: Docker Desktop with WSL integration on for "Ubuntu", and this line
rem  in C:\Windows\System32\drivers\etc\hosts (edit as administrator):
rem      127.0.0.1  query.rag.local
rem  Builds from the checkout's CURRENT COMMIT (commit first), copied to
rem  ~/kuloko-ws on the WSL disk. See compose\workstation-up.sh.
rem ===========================================================================
setlocal
set "PLACEMENT=%~1"
if "%PLACEMENT%"=="" set "PLACEMENT=clean"
if /I not "%PLACEMENT%"=="clean" if /I not "%PLACEMENT%"=="alongside" (
  echo Usage: %~nx0 [clean^|alongside]
  exit /b 2
)

rem -- hosts entry -----------------------------------------------------------
findstr /R /C:"query\.rag\.local" "%SystemRoot%\System32\drivers\etc\hosts" >nul 2>&1
if errorlevel 1 (
  echo.
  echo WARNING: query.rag.local is not in your hosts file. Add this line, as administrator,
  echo          to %SystemRoot%\System32\drivers\etc\hosts :
  echo              127.0.0.1  query.rag.local
  echo          The stack still starts; the browser just will not find it until then.
  echo.
)

rem -- Docker Desktop --------------------------------------------------------
docker info >nul 2>&1
if errorlevel 1 (
  echo Starting Docker Desktop...
  start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
  for /L %%i in (1,1,60) do (
    timeout /t 5 /nobreak >nul
    docker info >nul 2>&1 && goto docker_ready
  )
  echo ERROR: Docker Desktop did not start within 5 minutes.
  exit /b 1
)
:docker_ready
echo Docker Desktop is running.

rem -- the WSL half ----------------------------------------------------------
set "HERE=%~dp0.."
set "HERE_FWD=%HERE:\=/%"
for /f "delims=" %%p in ('wsl -d Ubuntu -- wslpath -a "%HERE_FWD%"') do set "SRC=%%p"
if "%SRC%"=="" (
  echo ERROR: could not reach the Ubuntu WSL distribution.
  exit /b 1
)
rem A git WORKTREE's .git file points at its repository with a Windows path,
rem which git inside WSL cannot follow. So Windows git packs the current
rem commit into a bundle, and WSL fetches from that file instead.
git -C "%~dp0.." diff --quiet HEAD -- 2>nul || echo NOTE: uncommitted changes are NOT included. Commit first to see them.
set "BUNDLE=%TEMP%\kuloko-ws.bundle"
git -C "%~dp0.." bundle create "%BUNDLE%" HEAD >nul 2>&1
if errorlevel 1 (
  echo ERROR: could not bundle the current commit with git.
  exit /b 1
)
rem Forward slashes: wslpath loses backslashes on the way through wsl.exe.
set "BUNDLE_FWD=%BUNDLE:\=/%"
for /f "delims=" %%b in ('wsl -d Ubuntu -- wslpath -a "%BUNDLE_FWD%"') do set "WSL_BUNDLE=%%b"
wsl -d Ubuntu -- bash "%SRC%/compose/workstation-up.sh" "%WSL_BUNDLE%" %PLACEMENT%
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%
