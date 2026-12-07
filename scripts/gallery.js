'use strict';
// Screenshots every screen of a running demo (npm run demo) into test/qa-output/gallery/index.html:
// admin and member, desktop and mobile, light and dark, every dialog, and the Android-app view.
// Run with: npm run gallery   (needs Chrome or Edge; set BROWSER=/path/to/chrome if it isn't found)

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE = process.env.DEMO_URL || 'http://localhost:3100';
const OUT = path.join(__dirname, '..', 'test', 'qa-output', 'gallery');
const BROWSER = [
  process.env.BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(p => p && fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shots = [];

async function browserSession() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'otp-gallery-'));
  const port = 9400 + Math.floor(Math.random() * 500);
  const proc = spawn(BROWSER, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 60; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(250); } }
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let id = 0;
  const pending = {};
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending[m.id]) { pending[m.id](m); delete pending[m.id]; } };
  const cdp = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  const s = {
    cdp,
    ev: async x => (await cdp('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value,
    async size(w, h, mobile = false) { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile }); },
    async dark(on) { await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: on ? 'dark' : 'light' }] }); },
    async go(hash, wait = 700) { await s.ev(`location.hash = ${JSON.stringify(hash)}`); await sleep(wait); },
    async login(user, pass) {
      await cdp('Page.navigate', { url: BASE }); await sleep(1200);
      await s.ev(`(() => { const f = document.querySelector('#login-form'); f.username.value = ${JSON.stringify(user)}; f.password.value = ${JSON.stringify(pass)}; f.requestSubmit(); })()`);
      await sleep(1500);
    },
    async shot(section, title, note, { full = false } = {}) {
      const file = `${String(shots.length + 1).padStart(2, '0')}.png`;
      const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full });
      fs.writeFileSync(path.join(OUT, file), Buffer.from(r.result.data, 'base64'));
      const metrics = await cdp('Page.getLayoutMetrics');
      shots.push({ section, title, note, file, mobile: metrics.result.cssVisualViewport.clientWidth < 600 });
    },
    close() { ws.close(); proc.kill(); setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }, 500); },
  };
  return s;
}

const phoneId = (s, i) => s.ev(`document.querySelectorAll('#phone-nav .nav-phone, .phone-card:not(.all)')[${i}]?.getAttribute('href')`);

(async () => {
  if (!BROWSER) throw new Error('No Chrome/Edge found. Set BROWSER=/path/to/chrome');
  try { await fetch(BASE); } catch { throw new Error(`Demo not running at ${BASE}. Start it with: npm run demo`); }
  fs.mkdirSync(OUT, { recursive: true });
  // Clear old pictures but keep the folder (it may be open in Explorer).
  for (const f of fs.readdirSync(OUT)) if (/\.(png|html)$/.test(f)) fs.rmSync(path.join(OUT, f));

  // ---------- Admin on a computer ----------
  let s = await browserSession();
  await s.size(1440, 900);
  await s.cdp('Page.navigate', { url: BASE }); await sleep(1200);
  await s.shot('Sign in', 'Sign-in screen (computer)', 'Everyone signs in with their own username and password.');
  await s.login('admin', 'demo-admin');
  const A = 'Admin on a computer';
  await s.shot(A, 'Overview', 'Sidebar lists every company phone. Cards show each phone\'s latest code, status and battery. One phone is offline on purpose.');
  const sales = await phoneId(s, 0);
  const accounts = await phoneId(s, 1);
  const support = await phoneId(s, 2);
  const delivery = await phoneId(s, 3);
  await s.go(sales);
  await s.shot(A, 'Sales phone (dual SIM)', 'Health chips at the top. "This code is for you" because Admin asked for the HDFC code. Bilal is waiting for a Flipkart code.');
  await s.shot(A, 'Sales phone: whole page', 'Every message on this phone, newest first.', { full: true });
  await s.go(accounts);
  await s.shot(A, 'Accounts phone: WhatsApp access off', 'Warning tells the team WhatsApp codes won\'t arrive until notification access is turned on. The Amazon code is marked for Asha.');
  await s.go(support);
  await s.shot(A, 'Support phone: low battery', 'Battery warning appears below 15%.');
  await s.go(delivery);
  await s.shot(A, 'Delivery phone: never connected', 'Clear message instead of an empty page.');
  await s.go('#/all');
  await s.shot(A, 'All messages', 'Every phone in one list. Each message is labelled with the phone that received it.');
  await s.ev(`document.querySelector('.tab[data-source=whatsapp]').click()`); await sleep(400);
  await s.shot(A, 'WhatsApp tab', 'Filter by SMS or WhatsApp. The tabs show counts.');
  await s.ev(`document.querySelector('.tab[data-source=""]').click()`);
  await s.go(sales);
  await s.ev(`document.querySelector('#service').value = 'Paytm'; document.querySelector('#wait-form').requestSubmit()`); await sleep(800);
  await s.shot(A, '"I need a code" request', 'The request shows to everyone, with a countdown bar. The green toast confirms it.');
  await s.ev(`document.querySelector('.msg.mine .otp, .msg .otp')?.click()`); await sleep(500);
  await s.shot(A, 'Code copied', 'The button turns into ✓ Copied, and "Copied by Admin" is recorded for everyone.');
  await s.ev(`[...document.querySelectorAll('#waits button')].forEach(b => b.click())`); await sleep(300);

  const M = 'Manage (admin only)';
  await s.go('#/admin');
  await s.shot(M, 'Phones', 'Edit, re-pair or delete each company phone. Status shows paired / not connected.');
  await s.ev(`document.querySelector('#add-phone-btn').click()`); await sleep(400);
  await s.shot(M, 'Add phone dialog', 'Name plus the phone\'s numbers.');
  await s.ev(`(() => { const f = document.querySelector('#modal form'); f.elements.name.value = 'Warehouse phone'; f.elements.numbers.value = '+91 93333 44444'; f.requestSubmit(); })()`); await sleep(900);
  await s.shot(M, 'Pairing code', 'Step-by-step instructions with copy buttons. It switches to "✓ connected" when the phone pairs.');
  await s.ev(`document.querySelector('#modal').close()`); await sleep(300);
  await s.ev(`[...document.querySelectorAll('#admin-phones .admin-row')].find(r => r.innerText.includes('Warehouse')).querySelector('.danger-ghost').click()`); await sleep(400);
  await s.shot(M, 'Delete confirmation', 'Destructive actions always ask first.');
  await s.ev(`document.querySelector('#modal form').requestSubmit()`); await sleep(600);
  await s.ev(`[...document.querySelectorAll('#admin-phones .admin-row')][0].querySelector('button').click()`); await sleep(400);
  await s.shot(M, 'Edit phone', 'Rename a phone or update its numbers.');
  await s.ev(`document.querySelector('#modal').close()`); await sleep(200);
  await s.ev(`document.querySelector('[data-admin-tab=team]').click()`); await sleep(400);
  await s.shot(M, 'Team', 'Admins and members. You can\'t delete or demote yourself.');
  await s.ev(`document.querySelector('#add-user-btn').click()`); await sleep(300);
  await s.ev(`[...document.querySelectorAll('#modal button')].find(b => b.textContent.includes('Generate')).click()`); await sleep(200);
  await s.shot(M, 'Add member', 'Generate a strong password with one click. Role: member or admin.');
  await s.ev(`document.querySelector('#modal').close()`); await sleep(200);
  await s.ev(`document.querySelector('#account').click()`); await sleep(300);
  await s.shot(M, 'Account menu', 'Manage, the Android app download, change password and sign out.');
  await s.ev(`document.querySelector('#change-password').click()`); await sleep(400);
  await s.shot(M, 'Change password', '');
  await s.ev(`document.querySelector('#modal').close()`);
  await s.dark(true); await s.go(sales);
  await s.shot('Dark mode', 'Phone page in dark mode', 'Follows the computer or phone\'s dark-mode setting automatically.');
  await s.go('#/');
  await s.shot('Dark mode', 'Overview in dark mode', '');
  s.close();

  // ---------- Team member on a computer ----------
  s = await browserSession();
  await s.size(1440, 900);
  await s.login('asha', 'demo-asha');
  const U = 'Team member (Asha) on a computer';
  await s.shot(U, 'Overview', 'No Manage link. "1 for you" shows on the phone with Asha\'s code.');
  await s.go(await phoneId(s, 1));
  await s.shot(U, 'Her code on the Accounts phone', 'Asha asked for the Amazon code, so it\'s marked for her and highlighted. Scroll the picture to see it.', { full: true });
  await s.go(await phoneId(s, 0));
  await s.shot(U, 'Codes requested by others', 'Codes for other people are labelled "Requested by …" and don\'t make a sound for her.');
  await s.ev(`[...document.querySelectorAll('.msg')].find(m => m.innerText.includes('Requested by'))?.querySelector('.otp')?.click()`); await sleep(400);
  await s.shot(U, 'Copying someone else\'s code', 'Asks first, so codes don\'t get used by the wrong person.');
  await s.ev(`document.querySelector('#modal').close()`);
  await s.ev(`document.querySelector('#account').click()`); await sleep(300);
  await s.shot(U, 'Account menu (member)', 'No admin options.');
  s.close();

  // ---------- Mobile ----------
  s = await browserSession();
  await s.size(390, 844, true);
  const P = 'On a mobile phone (browser or installed app)';
  await s.cdp('Page.navigate', { url: BASE }); await sleep(1200);
  await s.shot(P, 'Sign in', '');
  await s.login('admin', 'demo-admin');
  await s.shot(P, 'Overview', 'Stats and phone cards stack in one column.');
  await s.shot(P, 'Overview: whole page', '', { full: true });
  await s.go(await phoneId(s, 0));
  await s.shot(P, 'Phone page', 'Back arrow top left. Big code, one-tap copy.');
  await s.shot(P, 'Phone page: whole page', '', { full: true });
  await s.go('#/admin');
  await s.shot(P, 'Manage', '');
  await s.ev(`document.querySelector('#add-phone-btn').click()`); await sleep(400);
  await s.shot(P, 'Dialog on mobile', '');
  await s.ev(`document.querySelector('#modal').close()`);
  await s.dark(true); await s.go(await phoneId(s, 0));
  await s.shot(P, 'Dark mode on mobile', '');
  s.close();

  // ---------- Inside the Android app ----------
  s = await browserSession();
  await s.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.OtpInboxAndroid = { openPhoneSetup() {}, changeServer() {}, reload() {}, phoneName() { return 'Sales phone'; } };` });
  await s.cdp('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-A155F; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36' });
  await s.size(390, 844, true);
  await s.login('admin', 'demo-admin');
  const D = 'Inside the Android app (on a company phone)';
  await s.shot(D, 'Inbox inside the app', 'The same screens as the website. No browser bar and no extra title bar.');
  await s.ev(`document.querySelector('#account').click()`); await sleep(300);
  await s.shot(D, 'Account menu in the app', '"This phone: Sales phone" opens company phone setup. "Change server address" is also here. No download link, since the app is installed.');
  s.close();

  // ---------- gallery page ----------
  const sections = [...new Set(shots.map(x => x.section))];
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>OTP Inbox: every screen</title>
<style>
  :root { --bg:#f5f7fb; --card:#fff; --text:#0e1525; --muted:#6b7690; --border:#e3e7ef; --brand:#2563eb; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0a0d14; --card:#111622; --text:#e8ecf4; --muted:#8590a8; --border:#232b3b; --brand:#6d9bff; } }
  * { box-sizing: border-box; } body { margin:0; background:var(--bg); color:var(--text); font:15px/1.5 "Segoe UI", system-ui, sans-serif; }
  header { padding:40px 24px 8px; max-width:1240px; margin:0 auto; } h1 { margin:0; font-size:32px; letter-spacing:-.02em; }
  header p { color:var(--muted); margin:6px 0 0; } nav { display:flex; flex-wrap:wrap; gap:8px; margin-top:18px; }
  nav a { color:var(--brand); text-decoration:none; font-weight:600; font-size:13px; border:1px solid var(--border); background:var(--card); padding:6px 12px; border-radius:99px; }
  section { max-width:1240px; margin:0 auto; padding:24px; } h2 { font-size:20px; margin:16px 0 14px; }
  .grid { display:grid; gap:18px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 560px), 1fr)); }
  .grid.mobile { grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
  figure { margin:0; background:var(--card); border:1px solid var(--border); border-radius:14px; overflow:hidden; }
  figure a { display:block; background:#e9edf5; } figure img { display:block; width:100%; height:auto; }
  .grid.mobile figure a { max-height:620px; overflow:hidden; }
  figcaption { padding:12px 14px; } figcaption strong { display:block; } figcaption span { color:var(--muted); font-size:13px; }
</style></head><body>
<header><h1>OTP Inbox: every screen</h1>
<p>Captured from the demo (npm run demo) on ${esc(new Date().toLocaleString())}. Click any picture to see it full size.</p>
<nav>${sections.map((x, i) => `<a href="#s${i}">${esc(x)}</a>`).join('')}</nav></header>
${sections.map((sec, i) => {
  const items = shots.filter(x => x.section === sec);
  const mobile = items.every(x => x.mobile);
  return `<section id="s${i}"><h2>${esc(sec)}</h2><div class="grid${mobile ? ' mobile' : ''}">${items.map(x =>
    `<figure><a href="${x.file}" target="_blank"><img src="${x.file}" alt="${esc(x.title)}" loading="lazy"></a><figcaption><strong>${esc(x.title)}</strong>${x.note ? `<span>${esc(x.note)}</span>` : ''}</figcaption></figure>`).join('')}</div></section>`;
}).join('\n')}
</body></html>`;
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  console.log(`${shots.length} screenshots → ${path.join(OUT, 'index.html')}`);
  setTimeout(() => process.exit(0), 600);
})().catch(err => { console.error(err.message || err); process.exit(1); });
