@echo off
rem People counter with live video window (press q or close the window to quit)
cd /d "%~dp0"
.venv\Scripts\python.exe person_counter.py --show
