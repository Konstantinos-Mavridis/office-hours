@echo off
rem Checks the site with invented data. Your own data and a running site are not touched.
rem Add -NoBrowser to leave out the checks that need a hidden Edge window.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0run.ps1" %*
pause
