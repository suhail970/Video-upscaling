@echo off
title Free AI Video Upscaler (Local Max GPU)
cd /d "%~dp0"

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 exit /b 1
)

if not exist "src\weights\realesrgan\x4v3.bin" (
  echo Downloading verified model weights...
  call node scripts\fetch-weights.mjs
  if errorlevel 1 exit /b 1
)

if not exist "dist\index.html" (
  echo Building production bundle...
  call npm run build
  if errorlevel 1 exit /b 1
)

echo Launching local server on http://127.0.0.1:8080 ...
echo TIP: For max RTX 3050 GPU utilization in Windows:
echo   Settings ^> System ^> Display ^> Graphics ^> set Chrome/Edge to "High performance".
node scripts\serve.mjs --port 8080 --open

