@echo off
chcp 65001 >nul
title Restaurant System
cd /d "%~dp0"
if not exist node_modules (
  echo Installing... please wait / Installation en cours...
  call npm install --omit=dev
)
node --no-warnings local\server.js
pause
