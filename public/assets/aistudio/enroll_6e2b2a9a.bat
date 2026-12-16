@echo off
title ZeroLabs Edge Agent - Enroll Faces
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
if not exist faces mkdir faces
echo Put student photos in the "faces" folder named as ^<StudentID^>.jpg then press any key.
pause
%PY% zerolabs_edge_agent.py enroll
pause
