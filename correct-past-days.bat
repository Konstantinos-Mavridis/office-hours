@echo off
setlocal

rem Opens the page on which days that are over can be corrected (see docs\README.md,
rem "Correcting days that are over"). The site itself has to be running: start.bat.

rem The port is the one in start.bat.
set "SITE_PORT=8080"
for /f "tokens=2 delims==" %%p in ('findstr /r /i /c:"^ *set .*SITE_PORT=" ^< "%~dp0start.bat"') do set "SITE_PORT=%%p"
set "SITE_PORT=%SITE_PORT:"=%"
set "SITE_PORT=%SITE_PORT: =%"

curl.exe --noproxy "*" -s -o nul --max-time 5 "http://localhost:%SITE_PORT%/"
if errorlevel 1 (
    echo The site is not running. Double-click start.bat first, then this file again.
    pause
    exit /b 1
)
start "" "http://localhost:%SITE_PORT%/?correct"
