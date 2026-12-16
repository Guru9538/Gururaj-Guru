@echo off
title Trishul Edge Agent - Classroom Coverage
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
if exist venv\Scripts\python.exe set PY=venv\Scripts\python.exe
echo Run this with the class SEATED and looking at the board.
%PY% trishul_edge_agent.py coverage %1
pause
