@echo off
rem People counter - first-time setup (needs Python 3.12)
cd /d "%~dp0"
py -3.12 -m venv .venv
if errorlevel 1 (
  echo [ERROR] Python 3.12 not found. Install it from python.org first.
  pause
  exit /b 1
)
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements.txt
if not exist config.json copy config.example.json config.json
echo.
echo Done. Edit config.json, then test with run.bat
pause
