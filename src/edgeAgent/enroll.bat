@echo off
title Trishul Edge Agent - Enroll Faces
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
if exist venv\Scripts\python.exe set PY=venv\Scripts\python.exe
if not exist faces mkdir faces
echo Building face embeddings from faces\^<StudentID^>.jpg ...
%PY% trishul_edge_agent.py enroll
pause
