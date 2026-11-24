@echo off
chcp 65001 >nul
title Warehouse System - Open Port 8090
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting administrator privileges...
    powershell -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)
netsh advfirewall firewall delete rule name="WarehouseSystem-8090" >nul 2>&1
netsh advfirewall firewall add rule name="WarehouseSystem-8090" dir=in action=allow protocol=TCP localport=8090 profile=any
echo.
echo [OK] Firewall rule added: TCP 8090 allowed for LAN access.
echo Colleagues can open the system at http://THIS-PC-IP:8090
echo (Find the exact address in Settings - Share to Colleagues)
pause
