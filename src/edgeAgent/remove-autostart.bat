@echo off
title Trishul Edge Agent - Disable Auto-Start
schtasks /Delete /TN "Trishul Edge Agent" /F
echo Auto-start removed (run setup-autostart.bat to enable it again).
pause
