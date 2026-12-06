@echo off
rem People counter - run manually (preview window: run.bat --show)
cd /d "%~dp0"
.venv\Scripts\python.exe person_counter.py %*
