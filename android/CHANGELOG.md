# OTP Inbox for Android

## 2.5
- Company phones now read each SMS in full, so OTP codes arrive even where Android 15 hides them
  ("Sensitive notification content hidden"). Tap Allow next to "Read SMS codes" once.
- Still one app, running in the background only; nothing else on the phone changes.

## 2.3
- The home screen option is gone again: OTP Inbox only runs in the background.
- Codes hidden by Android 15 are fixed once per phone with fix-phones.bat on the admin's computer.

## 2.2
- Android 15 hides codes from apps ("Sensitive notification content hidden"). The status screen now
  shows this and the one-time fix, and the admin page warns about it.

## 2.1
- Pairing turns the phone into a company phone: it opens to its status screen, never a login.
- Xiaomi: the battery step opens Battery saver ("No restrictions") and is checked by eye, since Xiaomi hides it from apps.
- WhatsApp's own notices (like "Checking for new messages") are no longer forwarded.
- First screen asks how the phone is used. Company phones need no login: just a pairing code.
- Company phones open to a status screen showing when the last SMS and WhatsApp code were forwarded.
- The server address is filled in for you.

## 2.0.13
- Clearer "what's new" text in update messages.

## 2.0
- SMS are read from the Messages app's notifications, so they arrive on Xiaomi/Redmi/POCO too and the
  app no longer needs the SMS permission (one less reason for Play Protect warnings).
- Signed with the permanent release key. From now on, updates install over the old app.
- In-app updates: "Update available → Update now"; you stay signed in and the phone stays paired.
- Company phone setup: one "notification access" step for SMS and WhatsApp, plus Autostart on Xiaomi.

## 1.2
- New design, no extra title bar; company phone setup and server address in the account menu.
