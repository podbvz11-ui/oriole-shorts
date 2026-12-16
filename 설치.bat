@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
rem 꾀꼬리 쇼츠 엔진에 필요한 도구를 설치한다: Node.js, Python, AI 연결 도구(Codex), 영상 처리 도구(PyAV)
rem 없는 도구는 설치할지 먼저 묻고, Windows 기본 설치 도구(winget)로 설치한다.

rem ---------------------------------------------------------------- 1) Node.js
where node >nul 2>nul
if errorlevel 1 call :install_node
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js를 찾지 못했어요. https://nodejs.org 에서 LTS 버전을 설치한 뒤 쇼츠엔진.bat을 다시 실행해 주세요.
  exit /b 1
)

rem ---------------------------------------------------------------- 2) AI 연결 도구 (Codex)
if exist "node_modules\@openai\codex-win32-x64" goto codex_ok
if exist "..\node_modules\@openai\codex-win32-x64" goto codex_ok
echo [설치] AI 연결 도구(Codex)를 내려받는 중...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo AI 연결 도구 설치에 실패했어요. 인터넷 연결을 확인하고 다시 실행해 주세요.
  exit /b 1
)
:codex_ok

rem ---------------------------------------------------------------- 3) Python + 영상 처리 도구 (PyAV)
if exist ".venv\Scripts\python.exe" goto venv_ok
if exist "..\.venv\Scripts\python.exe" goto done
call :find_python
if not defined PY call :install_python
if not defined PY call :find_python
if not defined PY (
  echo.
  echo Python 3.10 이상을 찾지 못했어요. https://www.python.org 에서 설치한 뒤 쇼츠엔진.bat을 다시 실행해 주세요.
  exit /b 1
)
echo [설치] 영상 처리 환경을 만드는 중...
%PY% -m venv .venv
if not exist ".venv\Scripts\python.exe" (
  echo 영상 처리 환경을 만들지 못했어요.
  exit /b 1
)
:venv_ok
".venv\Scripts\python.exe" -c "import av, numpy, PIL, cv2" >nul 2>nul
if not errorlevel 1 goto done
echo [설치] 영상 처리 도구(PyAV 등)를 내려받는 중...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q --upgrade pip
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q "av==19.1.0" numpy pillow "opencv-python-headless<5"
if errorlevel 1 (
  echo 영상 처리 도구 설치에 실패했어요. 인터넷 연결을 확인하고 다시 실행해 주세요.
  exit /b 1
)

:done
echo 필요한 도구가 모두 준비됐어요.
exit /b 0

rem ---------------------------------------------------------------- 도우미
:find_python
set PY=
rem 영상 처리 도구가 확실히 지원하는 버전(3.12·3.13)을 먼저 찾는다
for %%v in (3.12 3.13 3.11 3.14 3.10) do (
  py -%%v -c "import sys" >nul 2>nul && set "PY=py -%%v" && exit /b 0
)
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul && set PY=py -3 && exit /b 0
python -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul && set PY=python && exit /b 0
for %%v in (314 313 312 311 310) do (
  if exist "%LOCALAPPDATA%\Programs\Python\Python%%v\python.exe" (
    set PY="%LOCALAPPDATA%\Programs\Python\Python%%v\python.exe"
    exit /b 0
  )
)
exit /b 0

:install_node
echo.
echo Node.js가 이 PC에 없어요. (엔진을 실행하는 데 필요해요)
choice /c YN /m "Windows 설치 도구(winget)로 Node.js LTS를 지금 설치할까요? 설치하면 Node.js 사용 약관에 동의하게 돼요"
if errorlevel 2 exit /b 0
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
set "PATH=%PATH%;%ProgramFiles%\nodejs;%LOCALAPPDATA%\Programs\nodejs"
exit /b 0

:install_python
echo.
echo Python이 이 PC에 없어요. (영상을 읽고 쇼츠를 만드는 데 필요해요)
choice /c YN /m "Windows 설치 도구(winget)로 Python 3.12를 지금 설치할까요? 설치하면 Python 사용 약관에 동의하게 돼요"
if errorlevel 2 exit /b 0
winget install -e --id Python.Python.3.12 --scope user --accept-source-agreements --accept-package-agreements
exit /b 0
