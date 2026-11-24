@echo off
cd /d "%~dp0"
echo.
echo   ========= Auto-start settings =========
echo   1 = ENABLE  (start at logon + check every 5 minutes)
echo   2 = DISABLE (no auto start; run start.bat manually)
echo.
choice /c 12 /n /m "Choose 1 or 2: "
if errorlevel 2 goto off
if errorlevel 1 goto on

:on
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v NowwaWMS /t REG_SZ /d "wscript.exe \"%~dp0start-hidden.vbs\"" /f >nul
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v NowwaWMS-Watchdog /t REG_SZ /d "wscript.exe \"%~dp0watchdog.vbs\"" /f >nul
echo.
echo   Auto-start ENABLED. Starting service and watchdog now ...
wscript.exe "%~dp0start-hidden.vbs"
start "" wscript.exe "%~dp0watchdog.vbs"
echo   Done.
goto end

:off
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v NowwaWMS /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v NowwaWMS-Watchdog /f >nul 2>&1
echo.
echo   Auto-start DISABLED. (Running service is not affected.)
goto end

:end
echo.
pause
