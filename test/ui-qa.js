'use strict';
// Browser QA: drives a real headless Chrome/Edge through every screen, as admin and as a member, with
// simulated company phones. Starts its own server with throwaway data.
// Run with: npm run qa   (set BROWSER=/path/to/chrome if it isn't found; screenshots go to test/qa-output/)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const ADMINPW = 'qa-admin-123';
const OUT = path.join(__dirname, 'qa-output');
fs.mkdirSync(OUT, { recursive: true });
const EDGE = [
  process.env.BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(p => p && fs.existsSync(p));
if (!EDGE) { console.error('No Chrome or Edge found. Set BROWSER=/path/to/chrome'); process.exit(1); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (cond, label, extra = '') => { results.push(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  [' + extra + ']' : ''}`); };
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => r(port)); }); });

let BASE, serverProc, dataDir, profile, edge;

async function startServer() {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'otp-inbox-qa-'));
  const port = await freePort();
  BASE = `http://localhost:${port}`;
  serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, SECURE_COOKIE: 'false', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: ADMINPW },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/'); return; } catch { await sleep(50); } }
}

function cleanup() {
  edge?.kill();
  serverProc?.kill();
  setTimeout(() => {
    for (const dir of [dataDir, profile]) try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }, 500);
}

const api = async (p, { body, cookie, bearer } = {}) => {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (bearer) h.authorization = 'Bearer ' + bearer;
  if (cookie) h.cookie = cookie;
  const r = await fetch(BASE + p, { method: body !== undefined ? 'POST' : 'GET', headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return r.json().catch(() => ({}));
};

(async () => {
  await startServer();
  const debugPort = await freePort();
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'otp-inbox-qa-browser-'));
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
    '--window-size=1280,900', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 60; i++) { try { targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json(); break; } catch { await sleep(250); } }
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = {}; const errors = []; const dialogs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
    if (m.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/api\/me.*401|status of 401/.test(m.params.entry.text + m.params.entry.url)) errors.push('LOG ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
    if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params.message); cdp('Page.handleJavaScriptDialog', { accept: true, promptText: dialogAnswer }); }
  };
  let dialogAnswer = '';
  const cdp = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error('eval failed: ' + expr.slice(0, 80) + ' :: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200));
    return r.result?.result?.value;
  };
  const shot = async name => {
    const r = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'));
  };
  const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.innerText || '')`);
  const visible = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.offsetParent !== null; })()`);
  const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; };
  const click = sel => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const fill = (formSel, values) => ev(`(() => { const f = document.querySelector(${JSON.stringify(formSel)}); const v = ${JSON.stringify(values)};
    for (const [k, val] of Object.entries(v)) f.elements[k].value = val; f.requestSubmit(); })()`);

  await cdp('Runtime.enable'); await cdp('Log.enable'); await cdp('Page.enable');
  await cdp('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: BASE }).catch(() => {});

  // ---- 1. Sign-in screen ----
  await cdp('Page.navigate', { url: BASE }); await sleep(1200);
  check(await visible('#login-form'), 'login screen shows when signed out');
  await fill('#login-form', { username: 'admin', password: 'wrong' }); await sleep(600);
  check((await text('#login-error')).includes('Wrong username or password'), 'wrong password shows an error', await text('#login-error'));
  await fill('#login-form', { username: 'Admin', password: ` ${ADMINPW} ` });
  check(await waitFor(() => visible('#view-phones')), 'admin signs in (case/space tolerant) and lands on phone list');
  check((await text('#phone-grid')).includes('in ⚙ Manage'), 'empty state explains how to add phones', (await text('#phone-grid')).slice(0, 80));
  check(await visible('#admin-link'), 'admin sees ⚙ Manage');
  await shot('qa-01-empty-home.png');

  // ---- 2. Admin: add phones and a member ----
  await click('#admin-link'); await sleep(800);
  check(await visible('#view-admin'), 'Manage page opens');
  await fill('#add-phone', { name: 'Phone 1', numbers: '+91 98765 11111 / +91 98765 11112' }); await sleep(700);
  const code1 = (await text('.pair-code')).trim();
  check(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code1), 'adding a phone shows a pairing code', code1);
  check((await text('#pair-box')).includes(BASE), 'pairing box shows the server address');
  check((await text('#pair-box')).includes('Company phone setup'), 'pairing box explains the in-app steps');
  await shot('qa-02-pair-code.png');
  await fill('#add-phone', { name: 'Phone 2', numbers: '+91 90000 22222' }); await sleep(700);
  const code2 = (await text('.pair-code')).trim();
  await fill('#add-user', { name: 'Asha Rao', username: 'asha', password: 'asha123', role: 'member' }); await sleep(900);
  check((await text('#admin-users')).includes('Asha Rao'), 'new member appears in the team list');
  await fill('#add-user', { name: 'Dup', username: 'asha', password: 'xxxxxx', role: 'member' }); await sleep(700);
  check((await text('#toast')).includes('taken'), 'duplicate username shows a clear message', await text('#toast'));

  // ---- 3. Phones connect (simulated Android app) ----
  const t1 = (await api('/api/device/pair', { body: { code: code1, model: 'Samsung Galaxy A15' } })).token;
  const t2 = (await api('/api/device/pair', { body: { code: code2, model: 'Redmi 13' } })).token;
  check(!!t1 && !!t2, 'both phones pair with the codes shown on screen');
  await api('/api/device/heartbeat', { bearer: t1, body: { battery: 76, sms: true, notifications: true, model: 'Samsung Galaxy A15' } });
  await api('/api/device/heartbeat', { bearer: t2, body: { battery: 18, sms: true, notifications: false, model: 'Redmi 13' } });
  await sleep(700);
  check((await text('#admin-phones')).includes('Paired · Samsung Galaxy A15'), 'Manage page updates live when a phone pairs', (await text('#admin-phones')).slice(0, 120));
  check((await text('#pair-box')).includes('Phone 2 is connected'), 'pairing box confirms when the phone connects', (await text('#pair-box')).slice(0, 80));

  // ---- 4. Home grid ----
  await ev(`location.hash = '#/'`); await sleep(700);
  const grid = await text('#phone-grid');
  check(grid.includes('Phone 1') && grid.includes('Phone 2') && grid.includes('All phones'), 'home shows both phones + All phones');
  check(grid.includes('+91 98765 11111'), 'phone numbers shown on cards');
  check((grid.match(/online/g) || []).length >= 2, 'both phones show online');

  // ---- 5. Phone page, "I need a code", live delivery ----
  await click('.phone-card'); await sleep(700);
  check((await text('#phone-head')).includes('Phone 1') && (await text('#phone-head')).includes('76%'), 'phone page shows name + battery');
  await ev(`document.querySelector('#service').value = 'HDFC'`); await click('#wait-form button[type=submit]');
  check(await waitFor(async () => (await text('#waits')).includes('You are waiting for HDFC')), 'waiting banner shows', JSON.stringify(await text('#waits')) + ' toast=' + await text('#toast') + ' html=' + (await ev("document.querySelector('#waits').outerHTML")).slice(0, 200));
  await api('/api/device/messages', { bearer: t1, body: { source: 'sms', sim: '2', from: 'VM-HDFCBK', text: 'Rs 5000 debited. OTP for NetBanking login is 739215. Valid for 5 mins.' } });
  await sleep(900);
  check((await text('#list')).includes('739215'), 'new SMS appears instantly without refreshing');
  check((await text('.msg')).includes('This code is for you'), 'code is marked "for you"');
  check((await text('.msg')).includes('SIM 2'), 'SIM slot badge shown');
  check((await text('#toast')).includes('Your code from VM-HDFCBK'), 'toast announces your code', await text('#toast'));
  check(!(await text('#waits')).includes('HDFC'), 'waiting banner clears once the code arrives');
  await shot('qa-03-code-for-you.png');

  await click('.msg .otp'); await sleep(700);
  check((await text('.msg')).includes('Copied by Admin'), '"Copied by" shows after tapping the code', (await text('.msg .foot')));
  check((await text('#toast')).includes('Code 739215 copied'), 'copy confirms with a toast', await text('#toast'));

  // WhatsApp + tabs + search
  await api('/api/device/messages', { bearer: t1, body: { source: 'whatsapp', from: 'Zomato', text: 'Your Zomato login code is 6619. It expires in 10 minutes.' } });
  await api('/api/device/messages', { bearer: t1, body: { source: 'sms', from: 'JD-AIRTEL', text: 'Your bill of Rs 499 is due on 5 Dec.' } });
  await sleep(700);
  await click('.tab[data-source=whatsapp]'); await sleep(300);
  check(await ev(`document.querySelectorAll('#list .msg').length`) === 1 && (await text('#list')).includes('Zomato'), 'WhatsApp tab shows only WhatsApp');
  await click('.tab[data-source=sms]'); await sleep(300);
  check(!(await text('#list')).includes('Zomato') && (await text('#list')).includes('AIRTEL'), 'SMS tab shows only SMS');
  await click('.tab[data-source=""]');
  await ev(`(() => { const s = document.querySelector('#search'); s.value = 'airtel'; s.dispatchEvent(new Event('input')); })()`); await sleep(300);
  check(await ev(`document.querySelectorAll('#list .msg').length`) === 1, 'search filters messages');
  await ev(`(() => { const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input')); })()`);
  await ev(`(() => { const c = document.querySelector('#only-mine'); c.checked = true; c.dispatchEvent(new Event('change')); })()`); await sleep(300);
  check(await ev(`document.querySelectorAll('#list .msg').length`) === 1, '"Only mine" shows only my code');
  await ev(`(() => { const c = document.querySelector('#only-mine'); c.checked = false; c.dispatchEvent(new Event('change')); })()`);

  // Messages from Phone 2 must not show on Phone 1's page
  await api('/api/device/messages', { bearer: t2, body: { source: 'sms', from: 'AX-AMAZON', text: '582104 is your Amazon OTP.' } });
  await sleep(600);
  check(!(await text('#list')).includes('582104'), 'Phone 2 messages stay off Phone 1 page');
  check((await text('#phone-head')).length > 0, 'phone page still rendered');

  // Security: message text with HTML must be shown as text, never run
  await api('/api/device/messages', { bearer: t1, body: { source: 'sms', from: '<b>EVIL</b>', text: '<img src=x onerror="document.title=\'HACKED\'"> code 909090' } });
  await sleep(700);
  check(await ev(`document.title`) !== 'HACKED' && await ev(`!document.querySelector('#list img')`), 'HTML in a message is shown as text (no script injection)');
  check((await text('#list')).includes('<img src=x'), 'the raw text is visible to the reader');

  // All phones view shows phone badges
  await ev(`location.hash = '#/all'`); await sleep(600);
  check((await text('#list')).includes('📱 Phone 2') && (await text('#list')).includes('📱 Phone 1'), 'All phones view labels each message with its phone');
  await ev(`location.hash = '#/'`); await sleep(500);
  check((await text('#phone-grid')).includes('582104'), 'home card shows latest code per phone');
  await shot('qa-04-home.png');

  // ---- 6. Phone 2 page: permission warnings ----
  await ev(`location.hash = '#/phone/' + document.querySelectorAll('.phone-card')[1].getAttribute('href').split('/').pop()`); await sleep(600);
  check((await text('#phone-head')).includes('WhatsApp codes won'), 'warns when a phone has WhatsApp access off', (await text('#phone-head')).slice(0, 160));

  // ---- 7. Admin actions that use confirm/prompt ----
  await ev(`location.hash = '#/admin'`); await sleep(800);
  dialogAnswer = 'newpass1';
  await ev(`[...document.querySelectorAll('#admin-users button')].find(b => b.textContent === 'Reset password' && b.closest('.admin-row').innerText.includes('Asha')).click()`);
  await sleep(800);
  check(dialogs.some(d => d.includes('New password for Asha')), 'reset password asks for the new password');
  const ashaLogin = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'asha', password: 'newpass1' }) });
  check(ashaLogin.status === 200, 'Asha can sign in with the reset password');

  // ---- 8. Change own password via dialog ----
  await click('#account'); await sleep(200);
  check(await visible('#account-menu'), 'account menu opens');
  await click('#change-password'); await sleep(300);
  await ev(`(() => { const f = document.querySelector('#password-form'); f.current.value = 'wrong'; f.next.value = 'whatever1'; f.requestSubmit(); })()`); await sleep(600);
  check((await text('#password-error')).includes('Current password is wrong'), 'change password rejects wrong current password');
  await ev(`document.querySelector('#password-dialog').close()`);

  // ---- 9. Mobile layout ----
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.hash = '#/'`); await sleep(600);
  const overflow = await ev(`document.documentElement.scrollWidth > window.innerWidth + 1`);
  check(!overflow, 'no sideways scrolling on a phone-size screen (home)');
  await shot('qa-05-mobile-home.png');
  await click('.phone-card'); await sleep(600);
  check(!(await ev(`document.documentElement.scrollWidth > window.innerWidth + 1`)), 'no sideways scrolling on a phone-size screen (phone page)');
  await shot('qa-06-mobile-phone.png');
  await ev(`location.hash = '#/admin'`); await sleep(700);
  check(!(await ev(`document.documentElement.scrollWidth > window.innerWidth + 1`)), 'no sideways scrolling on a phone-size screen (Manage)');
  await shot('qa-07-mobile-admin.png');
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await ev(`location.hash = '#/'`); await sleep(400);
  await click('.phone-card'); await sleep(500);
  await shot('qa-08-mobile-dark.png');
  await cdp('Emulation.setEmulatedMedia', { features: [] });
  await cdp('Emulation.clearDeviceMetricsOverride');

  // ---- 10. Sign out, sign in as member ----
  await click('#account'); await click('#logout'); await sleep(700);
  check(await visible('#login-form'), 'sign out returns to the login screen');
  await fill('#login-form', { username: 'asha', password: 'newpass1' }); await sleep(1200);
  check(await visible('#main') && !(await visible('#login-form')), 'member signs in');
  check(!(await visible('#admin-link')), 'member does not see ⚙ Manage');
  await ev(`location.hash = '#/admin'`); await sleep(600);
  check(!(await visible('#view-admin')), 'member typing #/admin is sent back to phones');
  await ev(`location.hash = '#/'`); await sleep(400);
  await ev(`location.hash = '#/phone/' + document.querySelector('.phone-card').getAttribute('href').split('/').pop()`); await sleep(600);
  check((await text('#list')).includes('For Admin'), 'member sees the code is "For Admin"');
  check(!(await ev(`[...document.querySelectorAll('.msg button')].some(b => b.textContent === 'Not mine')`)), 'member gets no "Not mine" button on someone else\'s code');
  dialogs.length = 0;
  await ev(`[...document.querySelectorAll('.msg')].find(m => m.innerText.includes('For Admin')).querySelector('.otp').click()`); await sleep(500);
  check(dialogs.some(d => d.includes('requested by Admin')), 'copying someone else\'s code asks for confirmation');

  // ---- 11. Proxy holds the live stream back (like a Cloudflare quick tunnel): polling takes over ----
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs', { urls: ['*/api/stream*'] });
  await cdp('Page.reload'); await sleep(1500);
  await ev(`location.hash = '#/all'`); await sleep(300);
  const sentAt = Date.now();
  await api('/api/device/messages', { bearer: t2, body: { source: 'whatsapp', from: 'Blinkit', text: 'Your Blinkit OTP is 271828' } });
  const arrived = await waitFor(async () => (await text('#list')).includes('271828'), 8000);
  check(arrived, 'with the live stream blocked, a new code still appears (polling fallback)', arrived ? `${Date.now() - sentAt} ms` : 'not shown after 8 s');
  check(await ev(`document.querySelector('#status').classList.contains('live')`), 'status dot stays green while polling');
  check((await ev(`document.querySelector('#status').title`)).includes('every 3 s'), 'status dot explains it is checking every 3 s');
  await cdp('Network.setBlockedURLs', { urls: [] });

  // ---- 12. Reload keeps you signed in, and the page survives a server restart of the stream ----
  await cdp('Page.reload'); await sleep(1500);
  check(await visible('#view-phone') || await visible('#view-phones'), 'reload keeps the member signed in');
  check(await ev(`document.querySelector('#status').classList.contains('live')`), 'live-connection dot is green');

  console.log(results.join('\n'));
  console.log(`\n${results.filter(r => r.startsWith('PASS')).length} passed, ${results.filter(r => r.startsWith('FAIL')).length} failed`);
  // The two 400s come from the deliberate duplicate-username and wrong-password checks above.
  const unexpected = errors.filter(e => !/400 \(Bad Request\).*(api\/admin\/users|api\/me\/password)/.test(e));
  console.log('unexpected browser errors:', unexpected.length ? '\n' + unexpected.join('\n') : 'none');
  console.log('screenshots:', OUT);
  ws.close();
  cleanup();
  setTimeout(() => process.exit(results.some(r => r.startsWith('FAIL')) || unexpected.length ? 1 : 0), 700);
})().catch(e => {
  console.log(results.join('\n'));
  console.error('QA SCRIPT ERROR', e);
  cleanup();
  setTimeout(() => process.exit(1), 700);
});
