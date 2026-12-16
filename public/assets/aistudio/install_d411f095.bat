@echo off
title ZeroLabs Edge Agent - Install
cd /d "%~dp0"
echo Installing ZeroLabs Edge Agent requirements (one-time, needs internet)...
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
%PY% --version || (echo Python not found! Install Python 3.10+ from python.org and tick "Add to PATH". & pause & exit /b 1)
%PY% -m pip install --upgrade pip
%PY% -m pip install -r requirements.txt
if not exist config.yaml copy config.example.yaml config.yaml
echo.
echo Done! Now edit config.yaml (right-click, Open with Notepad) with your
echo camera_id, device_key and RTSP URL, then double-click start.bat
pause
