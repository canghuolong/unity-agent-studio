@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist ".agents\plugins\marketplace.json" goto incomplete
if not exist "plugins\unity-agent-studio\plugin.json" goto incomplete
where node >nul 2>&1 || goto requirements
where git >nul 2>&1 || goto requirements
where codex >nul 2>&1 || goto requirements
node -e "if (Number(process.versions.node.split('.')[0]) < 24) process.exit(1)" || goto requirements
call codex login status
if errorlevel 1 goto login
call codex plugin marketplace add .
if errorlevel 1 goto fail
call codex plugin add unity-agent-studio@unity-workbench-local
if errorlevel 1 goto fail
call codex plugin list --marketplace unity-workbench-local
if errorlevel 1 goto fail
echo Open a new Codex local chat. Keep this folder for future updates.
pause
exit /b 0
:incomplete
echo Extract the complete ZIP, including the .agents folder.
goto enderror
:requirements
echo Install Node.js 24, Git and Codex CLI first. See INSTALL.md.
goto enderror
:login
echo Run codex login with your own account, then try again.
goto enderror
:fail
echo Check the error above and the marketplace source in INSTALL.md.
:enderror
pause
exit /b 1
