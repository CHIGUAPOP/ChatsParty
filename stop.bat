@echo off
chcp 65001 >nul
title ChatsParty Stopper
cd /d "%~dp0"

rem ---- keep a trace: read %TEMP%\chatsparty-stop.log if the window vanishes ----
set "LOGFILE=%TEMP%\chatsparty-stop.log"
echo [%date% %time%] stop.bat cwd=%CD% >> "%LOGFILE%"

rem ---- make sure node.exe is reachable ----
rem NOTE: use goto instead of if(...( ... )). %PATH% here contains "Program Files (x86)"
rem       and the parenthesis breaks cmd's parser inside a block.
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

node scripts\stop.cjs %*
set EXITCODE=%ERRORLEVEL%
echo [%date% %time%] exit=%EXITCODE% >> "%LOGFILE%"

if not "%EXITCODE%"=="0" (
  echo.
  echo [ERROR] Exit code %EXITCODE%. Scroll up for details.
  echo.
  pause
)
rem ---- hold 3s so the result stays readable ----
rem       ping instead of timeout: timeout refuses to run when stdin is redirected
ping -n 4 127.0.0.1 >nul
exit /b %EXITCODE%
