@echo off
title ZeroLabs Edge Agent - Diagnose
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (set PY=python) else (set PY=py)
%PY% zerolabs_edge_agent.py diagnose
pause
