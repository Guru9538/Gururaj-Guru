@echo off
title ZeroLabs Edge Agent - Disable Auto-Start
schtasks /Delete /TN "ZeroLabs Edge Agent" /F
echo Auto-start removed (run setup-autostart.bat to enable it again).
pause
