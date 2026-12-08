@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul
cd /d "%~dp0"

set "PORT=8765"
set "URL=http://127.0.0.1:%PORT%/index.html"
set "APIURL=http://127.0.0.1:%PORT%/api/state"
set "SERVER=%~dp0server\server.py"
set "PIDFILE=%~dp0data\server.pid"
set "LOGFILE=%~dp0server.log"
set "SYS=%SystemRoot%\System32"
set "PS=%SYS%\WindowsPowerShell\v1.0\powershell.exe"

rem ---------------------------------------------------------------------------
rem 1) Already running? Open the page directly, never start a second instance.
rem ---------------------------------------------------------------------------
call :IS_LISTENING
if errorlevel 1 goto NOT_RUNNING
echo [INFO] Local server is already running on port %PORT%.
goto OPEN_BROWSER

:NOT_RUNNING

rem ---------------------------------------------------------------------------
rem 2) Drop a stale PID file left behind by a crashed run.
rem ---------------------------------------------------------------------------
if exist "%PIDFILE%" del /q "%PIDFILE%" >nul 2>nul

rem ---------------------------------------------------------------------------
rem 3) Locate the Python 3 interpreter, then use pythonw.exe from the same
rem    folder. pythonw.exe is a GUI subsystem binary: no console window at all.
rem ---------------------------------------------------------------------------
set "PYEXE="
for /f "usebackq delims=" %%I in (`py -3 -c "import sys;print(sys.executable)" 2^>nul`) do if not defined PYEXE set "PYEXE=%%I"
if defined PYEXE goto HAVE_PY
for /f "usebackq delims=" %%I in (`python -c "import sys;print(sys.executable)" 2^>nul`) do if not defined PYEXE set "PYEXE=%%I"
:HAVE_PY
if not defined PYEXE goto NO_PYTHON
if not exist "%PYEXE%" goto NO_PYTHON

for %%I in ("%PYEXE%") do set "PYDIR=%%~dpI"
set "PYW=%PYDIR%pythonw.exe"
if not exist "%PYW%" goto NO_PYTHONW

rem ---------------------------------------------------------------------------
rem 4) Launch in the background, then wait until the API really answers.
rem ---------------------------------------------------------------------------
start "" "%PYW%" "%SERVER%" %PORT%
call :WAIT_READY
if errorlevel 1 goto START_FAILED

:OPEN_BROWSER
"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; for ($i=0; $i -lt 10; $i++) { try { Invoke-WebRequest -UseBasicParsing -Uri '%APIURL%' -Headers @{'X-Local-App'='1'} -TimeoutSec 2 | Out-Null; exit 0 } catch { Start-Sleep -Milliseconds 500 } }; exit 1"
if errorlevel 1 goto PORT_BUSY

start "" "%URL%"
echo.
echo Local server : %URL%
echo Data files   : %cd%\data
echo Log file     : %LOGFILE%
echo Runs in background (pythonw.exe, no console window).
echo Stop it with : stop.bat
echo.
exit /b 0

rem ---------------------------------------------------------------------------
rem Subroutines
rem ---------------------------------------------------------------------------
:IS_LISTENING
"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "if (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
exit /b %errorlevel%

:WAIT_READY
"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; for ($i=0; $i -lt 20; $i++) { if (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue) { try { Invoke-WebRequest -UseBasicParsing -Uri '%APIURL%' -Headers @{'X-Local-App'='1'} -TimeoutSec 2 | Out-Null; exit 0 } catch { } }; Start-Sleep -Milliseconds 500 }; exit 1"
exit /b %errorlevel%

rem ---------------------------------------------------------------------------
rem Error handling
rem ---------------------------------------------------------------------------
:NO_PYTHON
echo.
echo [ERROR] Python 3 was not found.
echo Install Python 3 (python.org) and make sure "py" or "python" works in a
echo new command prompt, then run start.bat again.
echo.
pause
exit /b 1

:NO_PYTHONW
echo.
echo [ERROR] pythonw.exe was not found next to this interpreter:
echo         %PYEXE%
echo.
echo pythonw.exe ships with every standard Python 3 for Windows install and is
echo required for silent background start. Repair or reinstall Python 3, then
echo run start.bat again.
echo.
pause
exit /b 1

:PORT_BUSY
echo.
echo [ERROR] Port %PORT% is occupied by another program, or the server did not
echo         answer on %APIURL%.
echo Close the other program (or change PORT in start.bat/stop.bat) and retry.
echo Recent log lines (%LOGFILE%):
"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "if (Test-Path -LiteralPath '%LOGFILE%') { Get-Content -LiteralPath '%LOGFILE%' -Encoding UTF8 -Tail 8 } else { '(no log yet)' }"
echo.
pause
exit /b 1

:START_FAILED
echo.
echo [ERROR] The local server did not start on 127.0.0.1:%PORT%.
echo         Recent log lines (%LOGFILE%):
"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "if (Test-Path -LiteralPath '%LOGFILE%') { Get-Content -LiteralPath '%LOGFILE%' -Encoding UTF8 -Tail 8 } else { '(no log yet)' }"
echo.
echo Common causes:
echo   1. Port %PORT% is used by another program.
echo   2. The Python installation is broken (missing standard library).
echo   3. Security software blocked pythonw.exe from reading this folder.
echo.
pause
exit /b 1
