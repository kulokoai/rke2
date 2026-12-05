@echo off
REM Reset the local administrator password (argon2id, printed once).
REM Requires the kuloko stack to be running. Does not push or commit.
REM Optional: set KULOKO_RESET_PASSWORD (min 12 chars) to choose the temp password.
call "%~dp0windows-local-up.cmd" reset-admin
exit /b %ERRORLEVEL%
