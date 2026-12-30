@echo off
setlocal
set "DIR=%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File "%DIR%core\ui.ps1"
if errorlevel 1 (
  echo.
  echo Patcher exited with an error. Press any key to close...
  pause >nul
)
endlocal
