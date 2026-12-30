@echo off
setlocal
cd /d "%~dp0.."
call "%~dp0use-node.cmd"
if errorlevel 1 exit /b 1
if not exist .env (
  echo Copy .env.example to .env and set ADMIN_PASSWORD before starting.
  exit /b 1
)
if not exist node_modules (
  echo Run npm ci from the repository root first.
  exit /b 1
)
call npm run build -w apps/web
if errorlevel 1 exit /b 1
echo Open http://127.0.0.1:4000 in your browser for the proctor dashboard.
call npm run start -w apps/server
