@echo off
setlocal
cd /d "%~dp0"
node scripts/tavus-start.mjs
if errorlevel 1 pause
endlocal

