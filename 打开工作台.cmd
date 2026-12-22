@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist ".agents\plugins\marketplace.json" goto incomplete
if not exist "plugins\unity-agent-studio\plugin.json" goto incomplete
where node >nul 2>&1 || goto requirements
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" || goto requirements
set "mode=--open"
if "%~1"=="--url" set "mode=--url"
node --disable-warning=ExperimentalWarning "plugins\unity-agent-studio\server.mjs" %mode%
set "result=%ERRORLEVEL%"
if not defined CI if not "%result%"=="0" pause
exit /b %result%
:incomplete
echo Extract the full ZIP, including the .agents folder. See INSTALL.md.
goto enderror
:requirements
echo Install Node.js 24 and check PATH. See INSTALL.md.
:enderror
if not defined CI pause
exit /b 1
