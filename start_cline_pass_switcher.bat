@echo off
chcp 65001 >nul
setlocal

rem ============================================================
rem  Cline Pass 上游控制台 启动脚本
rem  用法：双击本文件，或在终端执行 start_cline_pass_switcher.bat
rem  可选参数：端口号，例如 start_cline_pass_switcher.bat 8080
rem ============================================================

rem 切换到脚本所在位置（支持从任意位置/快捷方式启动）
cd /d "%~dp0"

title Cline Pass Switcher

echo ============================================================
echo   Cline Pass 上游控制台 
echo   当前路径: "%CD%" 
echo ============================================================
echo.

rem ---- 检查 Node.js ----
where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 未找到 node 命令，请先安装 Node.js ^(^>=18^)：https://nodejs.org/ 
    echo.
    pause
    exit /b 1
)
for /f "delims=" %%v in ('node -v') do set "NODE_VERSION=%%v"
echo [信息] Node.js 版本: %NODE_VERSION% 

rem ---- 检查 server.js ----
if not exist "server.js" (
    echo [错误] 当前路径下未找到 server.js，请确认脚本与 server.js 在同一位置。 
    echo.
    pause
    exit /b 1
)

rem ---- 可选端口参数（也可直接改 config.json 里的 port）----
set "PORT=%~1"
if defined PORT (
    echo [信息] 使用指定端口: %PORT% 
) else (
    echo [信息] 使用 config.json 中配置的端口 
)

echo.
echo [信息] 正在启动服务，按 Ctrl+C 可停止... 
echo.

rem ---- 交给看护进程启动：崩溃后自动重启（策略见 supervise.mjs）----
node supervise.mjs node server.js
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
    echo [错误] 服务异常退出，退出码: %EXIT_CODE%
    echo         看护进程会在这类崩溃后自动重启；若窗口停在这里，说明它已放弃重启，原因见上方日志：
    echo         ^(1^) 端口被占用 —— 可换端口重试，例如：start_cline_pass_switcher.bat 8080
    echo         ^(2^) 连续多次启动失败（看护进程达到重启上限后停止，避免疯狂拉起进程）
) else (
    echo [信息] 服务已停止。 
)
echo.
pause
exit /b %EXIT_CODE%
