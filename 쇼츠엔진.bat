@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 꾀꼬리 쇼츠 엔진

rem 처음 실행이거나 빠진 도구가 있으면 설치부터 한다
call "%~dp0설치.bat"
if errorlevel 1 (
  pause
  exit /b 1
)

echo.
echo 꾀꼬리 쇼츠 엔진을 시작해요. 이 창을 닫으면 엔진이 꺼져요.
node engine\server.mjs
pause
