@echo off
title Trishul Edge Agent
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
if exist venv\Scripts\python.exe set PY=venv\Scripts\python.exe
if not exist config.yaml (echo config.yaml missing - run install.bat first and check config.yaml. & pause & exit /b 1)
:loop
%PY% trishul_edge_agent.py run
echo Agent stopped or crashed - restarting in 10 seconds... (close this window to stop)
timeout /t 10 >nul
goto loop
