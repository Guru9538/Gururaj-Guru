@echo off
title Trishul Edge Agent - Install
cd /d "%~dp0"
echo Installing Trishul Edge Agent requirements (one-time, needs internet)...
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
%PY% --version || (echo Python not found! Install Python 3.10+ from python.org and tick "Add to PATH". & pause & exit /b 1)
%PY% -m pip install --upgrade pip
%PY% -m pip install -r requirements.txt
if not exist config.yaml copy config.example.yaml config.yaml
echo.
echo Done! Next run enroll.bat (after adding faces\^<StudentID^>.jpg), then double-click start.bat
pause
