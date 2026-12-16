@echo off
title Trishul Edge Agent - Diagnose
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
if exist venv\Scripts\python.exe set PY=venv\Scripts\python.exe
%PY% trishul_edge_agent.py diagnose
pause
