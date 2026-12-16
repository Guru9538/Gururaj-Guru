@echo off
title Trishul Edge Agent - Enable Auto-Start
cd /d "%~dp0"
echo Creating a Windows scheduled task so Trishul Edge Agent starts automatically
echo whenever this PC starts (at user logon)...
schtasks /Create /TN "Trishul Edge Agent" /TR "\"%~dp0start.bat\"" /SC ONLOGON /RL HIGHEST /F
if %errorlevel%==0 (
    echo.
    echo SUCCESS! The agent will now start automatically when the PC starts.
    echo Starting it right now too...
    start "" "%~dp0start.bat"
) else (
    echo.
    echo FAILED - please right-click this file and choose "Run as administrator".
)
echo.
echo TIP 1: Set Windows to never sleep: Settings ^> System ^> Power ^> Sleep = Never
echo TIP 2: If the PC boots to the lock screen, enable auto sign-in:
echo        press Win+R, type: netplwiz  then untick "Users must enter a user name..."
pause
