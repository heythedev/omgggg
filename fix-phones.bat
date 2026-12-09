@echo off
rem Lets OTP Inbox see codes on Android 15+ company phones. See scripts\fix-phones.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\fix-phones.ps1"
pause
