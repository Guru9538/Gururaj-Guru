@echo off
title ZeroLabs Edge Agent Update
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
if exist venv\Scripts\python.exe set PY=venv\Scripts\python.exe
if not exist config.yaml (echo Existing config.yaml not found. Extract this package into your installed agent folder. & pause & exit /b 1)
%PY% zerolabs_edge_agent.py check-config
if errorlevel 1 (echo Update check failed. See the error above. & pause & exit /b 1)
echo Update checked. Keep your existing faces, embeddings.pkl and queue.db.
echo Close any old agent window, then run start.bat.
pause