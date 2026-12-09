# Lets OTP Inbox see codes on Android 15+ company phones, which otherwise show
# "Sensitive notification content hidden". Needed once per phone; it survives restarts and app updates.
# Plug in every company phone (USB debugging on), then double-click fix-phones.bat.
$ErrorActionPreference = 'Stop'
$package = 'com.otpinbox.forwarder'
$toolsDir = Join-Path $PSScriptRoot '..\tools'
$adb = Join-Path $toolsDir 'platform-tools\adb.exe'

if (-not (Test-Path $adb)) {
  Write-Host 'Downloading Android platform-tools from Google (about 13 MB)...'
  $zip = Join-Path $env:TEMP 'platform-tools-latest-windows.zip'
  Invoke-WebRequest 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath $toolsDir -Force
  Remove-Item $zip
}

& $adb start-server | Out-Null
$lines = & $adb devices | Select-Object -Skip 1 | Where-Object { $_ -match '\t' }
if (-not $lines) {
  Write-Host 'No phone found. Plug it in with a USB cable, turn on USB debugging, and run this again.' -ForegroundColor Yellow
  exit 1
}

foreach ($line in $lines) {
  $serial, $state = $line -split '\t'
  if ($state -ne 'device') {
    Write-Host "$serial : tap 'Allow' on the phone's USB debugging prompt, then run this again." -ForegroundColor Yellow
    continue
  }
  $model = (& $adb -s $serial shell getprop ro.product.model).Trim()
  if (-not (& $adb -s $serial shell pm list packages $package)) {
    Write-Host "$model : OTP Inbox isn't installed, skipped." -ForegroundColor Yellow
    continue
  }
  & $adb -s $serial shell appops set $package RECEIVE_SENSITIVE_NOTIFICATIONS allow
  $result = & $adb -s $serial shell appops get $package RECEIVE_SENSITIVE_NOTIFICATIONS
  if ("$result" -match 'allow') {
    Write-Host "$model : done. OTP Inbox can now see codes." -ForegroundColor Green
  } else {
    Write-Host "$model : didn't take ($result)." -ForegroundColor Red
  }
}
Write-Host 'You can unplug the phones and turn USB debugging off again.'
