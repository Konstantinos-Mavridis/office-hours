@echo off
setlocal

rem Port the site listens on.
set "SITE_PORT=8080"

rem 0 = only this computer can open the site.
rem 1 = colleagues can open it too (see docs\README.md, "Sharing it").
set "SITE_SHARE=0"

rem Everything you type is kept here. Back up this folder.
set "SITE_DATA=%~dp0data"

rem 1 = show busy times from classic Outlook's calendar (see docs\README.md, "Outlook calendar").
set "SITE_OUTLOOK=0"

rem 1 = open the page in your browser on start.
set "SITE_OPEN=1"

powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\server.ps1"
if not errorlevel 1 goto :eof

rem Windows refuses scripts from a ZIP that was downloaded and not unblocked. Its own message does not say so.
( findstr "ZoneId=[34]" < "%~dp0scripts\server.ps1:Zone.Identifier" ) >nul 2>nul && (
    echo.
    echo Windows has blocked these files, because they came from the internet.
    echo Right-click the ZIP that you downloaded, choose Properties, tick Unblock,
    echo and extract it again over this folder. Your data folder stays as it is.
    echo.
)
pause
