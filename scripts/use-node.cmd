@echo off
if defined ICPC_NODE_DIR (
  set "PATH=%ICPC_NODE_DIR%;%PATH%"
) else if exist "%~dp0..\work\node-runtime\node-v24.15.0-win-x64\node.exe" (
  set "PATH=%~dp0..\work\node-runtime\node-v24.15.0-win-x64;%PATH%"
)
node -e "const [major,minor]=process.versions.node.split('.').map(Number); if (!(major===24 && minor>=15 || major>=26)) { console.error('Node.js 24.15.0 or a newer supported release is required. Set ICPC_NODE_DIR to a portable runtime directory if needed.'); process.exit(1); }"
exit /b %errorlevel%
