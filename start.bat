@echo off
cd /d "%~dp0"
echo.
echo   ================ Nowwa WMS ================
echo   Starting service ...
wscript.exe "%~dp0start-hidden.vbs"
if errorlevel 2 goto fail
if errorlevel 1 goto fail
echo   [OK] Service is ready: http://127.0.0.1:8090
start "" http://127.0.0.1:8090
echo.
echo   Service runs in background. You can close this window.
pause
exit /b 0
:fail
echo.
echo   [ERROR] Service failed to start.
echo   Please send these files to your admin:
echo     data\start.log
echo     data\server.log
pause
exit /b 1
