@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
if not exist "node_modules\electron\dist\electron.exe" call node "node_modules\electron\install.js"
if not exist "node_modules\electron\dist\electron.exe" (echo Setup did not finish. Check your internet connection and start again. & pause & exit /b 1)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
