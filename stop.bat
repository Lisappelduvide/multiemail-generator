@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul
cd /d "%~dp0"

set "PORT=8765"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
set "STOPPS=%~dp0server\stop_server.ps1"

if not exist "%STOPPS%" goto NO_SCRIPT

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%STOPPS%" -Root "%~dp0." -Port %PORT%
set "RC=%errorlevel%"
echo.
if "%RC%"=="0" goto STOPPED
if "%RC%"=="2" goto NOT_RUNNING
if "%RC%"=="3" goto NOT_RUNNING
echo [ERROR] Stop failed ^(exit code %RC%^). See the message above.
echo.
pause
exit /b 1

:STOPPED
echo [OK] Local server stopped. You can close this window.
echo.
exit /b 0

:NOT_RUNNING
echo [INFO] Local server is not running.
echo.
exit /b 0

:NO_SCRIPT
echo.
echo [ERROR] Missing file: server\stop_server.ps1
echo Restore the project files, then run stop.bat again.
echo.
pause
exit /b 1
