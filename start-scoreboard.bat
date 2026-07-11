@echo off
title Indoor Hockey Scoreboard Server
echo Checking dependencies...
if not exist node_modules (
    echo Installing packages...
    call npm install
)
echo ====================================================
echo GETTING LOCAL IP ADDRESSES...
echo Please connect your TV and phones to the same Wi-Fi.
echo Open one of the following addresses in your browser:
echo ====================================================
powershell -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { Write-Host '  http://' $_.IPAddress ':7777/' -ForegroundColor Green }"
echo ====================================================
echo Starting central scoreboard server...
npm start
pause
