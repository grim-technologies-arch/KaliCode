@echo off
setlocal
cd /d "%~dp0"
title KaliCode

if "%~1"=="" goto ui
if /i "%~1"=="ui" goto ui
if /i "%~1"=="help" goto help
node "%~dp0engine\kalicode.mjs" %*
exit /b %ERRORLEVEL%

:ui
set "ELECTRON=%~dp0app\node_modules\electron\dist\electron.exe"
if exist "%ELECTRON%" (
  start "" "%ELECTRON%" "%~dp0app"
  exit /b 0
)
echo [KaliCode] Electron binary not found at app\node_modules\electron\dist\electron.exe
echo [KaliCode] Starting the engine and opening the UI in an Edge app window instead...
start "KaliCode engine" /min cmd /c "node ""%~dp0engine\kalicode.mjs"" up"
timeout /t 2 /nobreak >nul
start "" msedge --app=http://127.0.0.1:47800/ --window-size=1480,940
exit /b 0

:help
echo KaliCode launcher
echo   KaliCode.cmd                 open the desktop app (Electron)
echo   KaliCode.cmd ui              same as above
echo   KaliCode.cmd up              run the engine in the foreground (console)
echo   KaliCode.cmd hunt [--max N]  brute-force a fresh Cloudflare WARP exit now
echo   KaliCode.cmd probe           probe the current exit against the free gateway
echo   KaliCode.cmd status          show state, exit, ledger
echo   KaliCode.cmd doctor          check node / opencode / wireproxy / electron
echo   KaliCode.cmd jb list^|apply^|off ...
echo   KaliCode.cmd stop            stop engine + sidecar + lane
exit /b 0
