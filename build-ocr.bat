@echo off
setlocal
cd /d "%~dp0"
where cmake >nul 2>nul
if errorlevel 1 (
  echo CMake was not found. Install Visual Studio 2022 with Desktop development with C++ and a Windows 10 SDK.
  exit /b 1
)
cmake -S . -B build-ocr -A Win32 -DTMP_ENABLE_OCR=ON
if errorlevel 1 exit /b 1
cmake --build build-ocr --config Release
if errorlevel 1 exit /b 1
if not exist "dist-ocr" mkdir "dist-ocr"
copy /Y "build-ocr\Release\truckersmp-chat-translator.exe" "dist-ocr\truckersmp-chat-translator.exe" >nul
copy /Y "config.ini" "dist-ocr\config.ini" >nul
if not exist "dist-ocr\scripts" mkdir "dist-ocr\scripts"
copy /Y "scripts\translator.js" "dist-ocr\scripts\translator.js" >nul
echo.
echo OCR build complete: dist-ocr\truckersmp-chat-translator.exe
endlocal
