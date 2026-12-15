@echo off
setlocal
cd /d "%~dp0"

where cmake >nul 2>nul
if errorlevel 1 (
  echo CMake was not found. Install Visual Studio 2022 with Desktop development with C++ and CMake.
  exit /b 1
)

cmake -S . -B build -A Win32 -DTMP_ENABLE_OCR=OFF
if errorlevel 1 exit /b 1
cmake --build build --config Release
if errorlevel 1 exit /b 1

if not exist "dist" mkdir "dist"
copy /Y "build\Release\truckersmp-chat-translator.exe" "dist\truckersmp-chat-translator.exe" >nul
copy /Y "config.ini" "dist\config.ini" >nul
if not exist "dist\scripts" mkdir "dist\scripts"
copy /Y "scripts\translator.js" "dist\scripts\translator.js" >nul

echo.
echo Build complete: dist\truckersmp-chat-translator.exe
endlocal
