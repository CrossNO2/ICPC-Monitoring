@echo off
setlocal
cd /d "%~dp0.."
call "%~dp0use-node.cmd"
if errorlevel 1 exit /b 1
if not exist node_modules (
  echo Run npm ci from the repository root first.
  exit /b 1
)
call npm run dev -w apps/desktop
