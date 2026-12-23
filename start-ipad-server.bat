@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo   UEG // CN171-11 重型工程吊车全息装配终端 (iPad 局域网服务)
echo ============================================================
echo.
echo 请确保 iPad 与本电脑连接同一个 Wi-Fi，在 iPad Safari 打开：
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /i "IPv4"') do (
  echo   http://%%a:8765
)
echo.
echo 按 Ctrl+C 可随时关闭服务。
echo ============================================================
python -m http.server 8765
pause
