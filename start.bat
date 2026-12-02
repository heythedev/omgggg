@echo off
rem Starts OTP Inbox and (if cloudflared is installed) a public HTTPS address for it.
cd /d "%~dp0"
start "OTP Inbox server" cmd /k node server.js
where cloudflared >nul 2>nul
if %errorlevel%==0 (
  start "OTP Inbox public address" cmd /k cloudflared tunnel --url http://localhost:3000
  echo Look in the "OTP Inbox public address" window for a line like https://xxxx.trycloudflare.com
) else (
  echo cloudflared is not installed - the app only works on this PC: http://localhost:3000
)
