@echo off
title Unraw
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Download it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing dependencies, first run only...
  call npm install --no-fund --no-audit || goto :fail
)

if not exist .next\BUILD_ID (
  echo Building the app, first run only...
  call npm run build || goto :fail
)

echo.
echo Unraw: http://localhost:3000
echo Close this window to stop it.
echo.
start "" http://localhost:3000
call npx next start -p 3000
pause
exit /b 0

:fail
echo Something went wrong, see the messages above.
pause
exit /b 1
