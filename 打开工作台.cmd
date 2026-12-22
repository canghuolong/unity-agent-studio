@echo off
cd /d "%~dp0"
node "plugins\unity-agent-studio\server.mjs" --open
if errorlevel 1 pause
