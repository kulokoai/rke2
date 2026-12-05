@echo off
REM Restore the local working tree to the pre-OS-shell checkpoint.
REM This does NOT use git commit / push. It is destructive to later local edits.
if not "%~1"=="YES" (
  echo Usage: windows-restore-os-checkpoint.cmd YES
  echo Restores stash "checkpoint: before OS-shell UX" and ref refs/checkpoints/before-os-shell-ux
  exit /b 1
)
cd /d "%~dp0.."
git reset --hard HEAD
git clean -fd
git stash apply refs/checkpoints/before-os-shell-ux
echo Restored checkpoint. Review git status.
exit /b %ERRORLEVEL%
