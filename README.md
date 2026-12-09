# OTP Inbox

The company phones forward their SMS and WhatsApp codes here. Each team member signs in with their own account, picks a phone, and sees its codes live.

```
Phone 1 (OTP Inbox app) ─┐
Phone 2 (OTP Inbox app) ─┼──▶ OTP Inbox server ──(live)──▶ team on Windows / Mac / Linux / Android / iPhone
Phone N (OTP Inbox app) ─┘
```

## One app for everyone
- **Android:** install the OTP Inbox app. Team members sign in and read codes in it. On the company phones, the same app also forwards that phone's SMS and WhatsApp codes (⋮ → Company phone setup).
- **Windows / Mac / Linux / iPhone:** open the address in a browser, sign in, and click **Install app** (on iPhone: Share → Add to Home Screen). It's the same screens and the same account.

## What it does
- **Personal logins.** An admin creates an account for each person. Admins can reset passwords and remove people, and removed people are signed out everywhere.
- **Pick a phone.** The home screen shows every company phone with its number, whether it's online, and its latest code. Tap one to see its messages, with **All / SMS / WhatsApp** tabs. "All phones" shows everything together.
- **SMS and WhatsApp.** The Android app forwards every SMS, plus WhatsApp and WhatsApp Business messages that look like a code. Personal WhatsApp chats aren't forwarded unless you turn that on in the app.
- **No mix-ups.** Before requesting an OTP, open that phone and click **I need a code**. You can also type the service. The next matching code is marked **"For you"** on your screen and **"For Ali"** on everyone else's.
- The code is pulled out of the message automatically; tap it to copy. Everyone sees who copied which code.
- Phone health: battery level, and a warning if SMS permission or notification access is off, or the phone has gone offline.
- Sound and desktop notifications. It installs as an app on any OS (PWA). Messages are deleted after 24 hours.
- The server needs only Node.js 20.12+ and has no other dependencies.

## 1. Run the server
```bash
cp .env.example .env      # set ADMIN_PASSWORD
npm start                 # or double-click start.bat on Windows
```
On first start, the server creates the admin account from `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Change that password later in the app (account menu → Change password).

The phones must reach the server over the internet over HTTPS. `start.bat` runs a free Cloudflare quick tunnel, but its address changes on every restart. For a permanent address, use a named Cloudflare tunnel or a cloud host (a `Dockerfile` is included; mount a volume at `/app/data`).

### Free hosting on Render (no PC needed)
1. **Upstash** (free storage, because Render's free plan has no permanent disk): sign up at upstash.com, then *Create Database* → Redis, region **Singapore**. On the database page, copy **UPSTASH_REDIS_REST_URL** and **UPSTASH_REDIS_REST_TOKEN** (REST API section).
2. **Render**: sign up at render.com with GitHub → **New → Blueprint** → choose this repository. Fill in `ADMIN_PASSWORD` and the two Upstash values, then **Apply**.
3. Your permanent address is `https://otp-inbox-xxxx.onrender.com` (this one: https://otp-inbox-b194.onrender.com). The free plan sleeps after 15 minutes without visits; the included `keep-awake` GitHub workflow visits it every 10 minutes, and phones queue messages if it's waking up.

## 2. Add team members
Go to **⚙ Manage → Team members → Add**. Give each person their username and password.

## 3. Connect each company phone (Android)
1. **⚙ Manage → Phones → Add phone.** Enter a name and the phone's number(s). You'll get a **pairing code**, which works once and expires in 30 minutes.
2. On the phone, install the **company-phone app** from `https://YOUR-SERVER/otp-inbox-company.apk`. Android will ask you to allow installs from your browser. (Everyone else uses `otp-inbox.apk`. The company app also reads each SMS directly, so codes arrive in full even on Android 15. It runs in the background only and changes nothing else on the phone.)
3. Open **OTP Inbox** and enter the server address. Then tap **⋮ → Company phone setup**, enter the pairing code, and tap **Connect**.
4. Turn on the three items in the app's checklist: **SMS**, **WhatsApp codes** (notification access) and **Run in the background**.
   - If Android says **"Restricted setting"**: tap *Open app info* → ⋮ → **Allow restricted settings**, then try again. Android does this for apps not installed from the Play Store.
5. Tap **Send a test message**. It should appear on that phone's page within a second.
6. **Android 15 and newer** hide codes in notifications ("Sensitive notification content hidden"). The company app avoids this by reading SMS directly once you tap **Allow** next to *Read SMS codes*. If a phone won't allow that, fix it once instead: turn on USB debugging (Settings → About phone → tap *OS version* 7 times → Developer options), plug the phone into a Windows PC and double-click **`fix-phones.bat`**. It downloads Google's platform-tools the first time and fixes every plugged-in phone. USB debugging can be turned off afterwards.

Leave the phones on, charging and online. To move a phone entry to a different device, use **Re-pair**, which disconnects the old device.

### Building the Android app
The source is in [`android/`](android/), written in Kotlin with no extra libraries. Either:
- Push this folder to a GitHub repository. The included workflow (`.github/workflows/android.yml`) builds `app-release.apk`; download it from the run's *Artifacts*. Or:
- Install Android Studio, open `android/`, and run *Build → Build APK(s)*.

Put the built file at `public/otp-inbox.apk` so phones can download it from your server.

### Without the app
Any "SMS to URL" forwarder app can still post to `POST /api/sms?key=WEBHOOK_KEY&phone=Phone%20name` (JSON `{"from", "text", "sim"}`). The phone then appears automatically, marked as using a forwarder app.

## Security notes
- Use HTTPS. Each phone has its own secret token. Re-pairing or deleting a phone revokes it immediately.
- Login and pairing are limited to 10 attempts per 15 minutes per IP.
- Remove people's accounts when they leave. That signs them out everywhere.

## Testing
```bash
npm test      # 49 server tests: accounts, admin rights, pairing, SMS/WhatsApp, code assignment, live updates, security
npm run qa    # 117 browser checks (every button) in headless Chrome/Edge, desktop + phone size; screenshots in test/qa-output/
```
Both start their own throwaway server and data folder, so they never touch real accounts or messages.

## Demo and screenshots
```bash
npm run demo      # demo on http://localhost:3100 with 4 phones, 3 people and simulated codes (your data is untouched)
npm run gallery   # with the demo running: screenshots of every screen → test/qa-output/gallery/index.html
```
Demo logins: `admin` / `demo-admin`, `asha` / `demo-asha`, `bilal` / `demo-bilal`.
