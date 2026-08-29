@echo off
chcp 65001 >nul
echo [NEXUS FORGE] 正在启动后端 (8787) 与前端 (5173)...
start "nexus-server" cmd /k "cd /d %~dp0server && npm start"
start "nexus-client" cmd /k "cd /d %~dp0client && npm run dev"
echo.
echo 前端: http://localhost:5173   后端: http://localhost:8787
echo 若提示模块缺失，请先在 server / client 目录分别执行 npm install