@echo off
chcp 65001 >nul
title ChatsParty Launcher
cd /d "%~dp0"

rem ---- keep a trace: read %TEMP%\chatsparty-launch.log if the window vanishes ----
set "LOGFILE=%TEMP%\chatsparty-launch.log"
echo [%date% %time%] start.bat cwd=%CD% >> "%LOGFILE%"

rem ---- record inherited env: a stray ELECTRON_RUN_AS_NODE / NODE_OPTIONS breaks Electron ----
echo [%date% %time%] env EARUN=[%ELECTRON_RUN_AS_NODE%] NODE_OPTIONS=[%NODE_OPTIONS%] >> "%LOGFILE%"

rem ---- make sure node.exe is reachable ----
rem NOTE: goto instead of if(...( ... )). %PATH% contains "Program Files (x86)" on many
rem       machines, and the parenthesis breaks cmd's parser inside a parenthesized block.
where node >nul 2>nul
if not errorlevel 1 goto :node_ok
if exist "C:\Program Files\nodejs\node.exe" set "PATH=%PATH%;C:\Program Files\nodejs"
where node >nul 2>nul
if not errorlevel 1 goto :node_ok
echo.
echo [ERROR] node.exe not found. Please install Node.js 18+ from https://nodejs.org
echo.
echo [%date% %time%] ERROR node.exe not found >> "%LOGFILE%"
pause
exit /b 1
:node_ok

node scripts\launch.cjs
set EXITCODE=%ERRORLEVEL%
echo [%date% %time%] exit=%EXITCODE% >> "%LOGFILE%"

rem exit code 3 = another instance is already running (launcher printed the reason)
if "%EXITCODE%"=="3" (
  echo.
  echo [INFO] ChatsParty is already running - see the message above.
  echo        Only one copy can run at a time. Look for the tray icon,
  echo        or end electron.exe in Task Manager before starting again.
  echo.
  pause
  exit /b 0
)

if not "%EXITCODE%"=="0" (
  echo.
  echo [ERROR] Exit code %EXITCODE%. Scroll up for details.
  echo.
  pause
)
rem ---- hold 5s even on clean exit: the window must never flash away ----
rem       ping instead of timeout: timeout refuses to run when stdin is redirected
if "%EXITCODE%"=="0" ping -n 6 127.0.0.1 >nul
exit /b %EXITCODE%
