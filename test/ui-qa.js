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

  // Helpers for the in-app dialogs (the app never uses the browser's confirm/prompt).
  const modalOpen = () => ev(`document.querySelector('#modal').open`);
  const modalText = () => text('#modal');
  const fillModal = values => fill('#modal form', values);
  const closeModal = () => ev(`document.querySelector('#modal').open && [...document.querySelectorAll('#modal .modal-foot .btn')].find(b => /Close|Cancel|Done/.test(b.textContent))?.click()`);
  const codeText = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '')`);

  // ---- 1. Sign-in screen ----
  await cdp('Page.navigate', { url: BASE }); await sleep(1200);
  check(await visible('#login-form'), 'login screen shows when signed out');
  await click('#reveal');
  check(await ev(`document.querySelector('#login-form').elements.password.type`) === 'text', 'eye button shows the password');
  await click('#reveal');
  check(await ev(`document.querySelector('#login-form').elements.password.type`) === 'password', 'eye button hides it again');
  await click('#login-submit'); await sleep(200);
  check((await text('#login-error')).includes('Enter your username'), 'signing in with empty fields explains what is missing');
  await fill('#login-form', { username: 'admin', password: 'wrong' });
  check(await waitFor(async () => (await text('#login-error')).includes('Wrong username or password')), 'wrong password shows an error', await text('#login-error'));
  await fill('#login-form', { username: 'Admin', password: ` ${ADMINPW} ` });
  check(await waitFor(() => visible('#view-phones')), 'admin signs in (case/space tolerant) and lands on the overview');
  check((await text('#greeting')).includes('Admin'), 'overview greets the user by name', await text('#greeting'));
  check((await text('#phone-grid')).includes('in ⚙ Manage'), 'empty state explains how to add phones', (await text('#phone-grid')).slice(0, 80));
  check(await visible('#admin-link'), 'admin sees Manage in the sidebar');
  await ev(`document.querySelector('.empty a.btn').click()`); await sleep(400);
  check(await visible('#view-admin'), 'empty state button "Add your first phone" opens Manage');
  await ev(`location.hash = '#/'`); await sleep(400);
  await shot('qa-01-empty-home.png');

  // ---- 2. Manage: add phones (pairing dialog) and a member ----
  await click('#admin-link'); await sleep(700);
  check(await visible('#view-admin'), 'Manage page opens');
  await click('#add-phone-btn'); await sleep(300);
  check(await modalOpen(), '"Add phone" opens a dialog');
  await fillModal({ name: 'Phone 1', numbers: '+91 98765 11111 / +91 98765 11112' });
  check(await waitFor(async () => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test((await text('#modal .pair-code')).trim())), 'adding a phone shows a pairing code');
  const code1 = (await text('#modal .pair-code')).trim();
  check((await modalText()).includes(BASE.replace('http://', '')) || (await modalText()).includes(BASE), 'pairing dialog shows the server address');
  check((await modalText()).includes('This is a company phone') && (await modalText()).includes('otp-inbox-company.apk'), 'pairing dialog explains the in-app steps');
  check((await modalText()).includes('Waiting for the phone to connect'), 'pairing dialog shows it is waiting for the phone');
  await shot('qa-02-pair-code.png');
  await closeModal(); await sleep(300);
  await click('#add-phone-btn'); await sleep(300);
  await fillModal({ name: 'Phone 2', numbers: '+91 90000 22222' });
  await waitFor(async () => (await text('#modal .pair-code')).trim().length === 9);
  const code2 = (await text('#modal .pair-code')).trim();

  // ---- 3. Phones connect (simulated Android app) ----
  const t1 = (await api('/api/device/pair', { body: { code: code1, model: 'Samsung Galaxy A15' } })).token;
  let t2 = (await api('/api/device/pair', { body: { code: code2, model: 'Redmi 13' } })).token;
  check(!!t1 && !!t2, 'both phones pair with the codes shown on screen');
  await api('/api/device/heartbeat', { bearer: t1, body: { battery: 76, sms: true, notifications: true, model: 'Samsung Galaxy A15' } });
  await api('/api/device/heartbeat', { bearer: t2, body: { battery: 18, sms: true, notifications: false, model: 'Redmi 13' } });
  check(await waitFor(async () => (await modalText()).includes('Phone 2 is connected')), 'pairing dialog turns into a confirmation when the phone connects', (await modalText()).slice(0, 80));
  await closeModal(); await sleep(300);
  const phonesText = await text('#admin-phones');
  check(phonesText.includes('Paired') && phonesText.includes('Samsung Galaxy A15'), 'Manage page updates live when a phone pairs', phonesText.slice(0, 120));
  check((await text('#phone-nav')).includes('Phone 1') && (await text('#phone-nav')).includes('Phone 2'), 'sidebar lists the phones');

  await click('[data-admin-tab=team]'); await sleep(300);
  check(await visible('#admin-users'), 'Team tab shows the team');
  await click('#add-user-btn'); await sleep(300);
  await fillModal({ name: 'Asha Rao', username: 'asha', password: 'asha123', role: 'member' });
  check(await waitFor(async () => (await text('#admin-users')).includes('Asha Rao')), 'new member appears in the team list');
  await click('#add-user-btn'); await sleep(300);
  await fillModal({ name: 'Dup', username: 'asha', password: 'xxxxxx', role: 'member' });
  check(await waitFor(async () => (await text('#modal .form-error')).includes('taken')), 'duplicate username shows a clear message inside the dialog', await text('#modal .form-error'));
  check(await modalOpen(), 'dialog stays open so the admin can fix the username');
  await closeModal(); await sleep(300);

  // ---- 4. Overview ----
  await ev(`location.hash = '#/'`); await sleep(600);
  const grid = await text('#phone-grid');
  check(grid.includes('Phone 1') && grid.includes('Phone 2') && grid.includes('All messages'), 'overview shows both phones + All messages');
  check(grid.includes('+91 98765 11111'), 'phone numbers shown on cards');
  check((grid.match(/online/gi) || []).length >= 2, 'both phones show online');
  check((await text('#stats')).includes('2/2'), 'stats show 2/2 phones online', await text('#stats'));

  // ---- 5. Phone page, "I need a code", live delivery ----
  await click('.phone-card'); await sleep(600);
  check((await text('#phone-head')).includes('Phone 1') && (await text('#phone-head')).includes('76%'), 'phone page shows name + battery');
  check((await text('#phone-head')).includes('WhatsApp on'), 'phone page shows permission health');
  await ev(`document.querySelector('#service').value = 'HDFC'`); await click('#wait-form button[type=submit]');
  check(await waitFor(async () => (await text('#waits')).includes('You are waiting for HDFC')), 'waiting banner shows', await text('#waits'));
  await api('/api/device/messages', { bearer: t1, body: { source: 'sms', sim: '2', from: 'VM-HDFCBK', text: 'Rs 5000 debited. OTP for NetBanking login is 739215. Valid for 5 mins.' } });
  check(await waitFor(async () => (await codeText('#list')).includes('739215')), 'new SMS appears instantly without refreshing');
  check((await text('.msg')).includes('This code is for you'), 'code is marked "for you"');
  check((await text('.msg')).includes('SIM 2'), 'SIM slot badge shown');
  check((await codeText('.msg .otp .code')) === '739215', 'the code is pulled out of the message', await codeText('.msg .otp .code'));
  check((await text('#toast')).includes('Your code from VM-HDFCBK'), 'toast announces your code', await text('#toast'));
  check(!(await text('#waits')).includes('HDFC'), 'waiting banner clears once the code arrives');
  check((await text('#phone-nav')).match(/Phone 1\s*\n?.*\n?1/) !== null || (await ev(`!!document.querySelector('#phone-nav .badge')`)), 'sidebar badge shows a code is waiting for you');
  await shot('qa-03-code-for-you.png');

  await click('.msg .otp');
  check(await waitFor(async () => (await text('.msg')).includes('Copied by Admin')), '"Copied by" shows after tapping the code', await text('.msg .msg-foot'));
  check((await text('#toast')).includes('Code 739215 copied'), 'copy confirms with a toast', await text('#toast'));
  check((await text('.msg .otp')).includes('Copied'), 'the copy button changes to "Copied"');

  // WhatsApp + tabs + search
  await api('/api/device/messages', { bearer: t1, body: { source: 'whatsapp', from: 'Zomato', text: 'Your Zomato login code is 6619. It expires in 10 minutes.' } });
  await api('/api/device/messages', { bearer: t1, body: { source: 'sms', from: 'JD-AIRTEL', text: 'Your bill of Rs 499 is due on 5 Dec.' } });
  await sleep(700);
  check((await text('.tab[data-source=whatsapp]')).includes('1') && (await text('.tab[data-source=sms]')).includes('2'), 'tabs show message counts');
  await click('.tab[data-source=whatsapp]'); await sleep(300);
  check(await ev(`document.querySelectorAll('#list .msg').length`) === 1 && (await text('#list')).includes('Zomato'), 'WhatsApp tab shows only WhatsApp');
  await click('.tab[data-source=sms]'); await sleep(300);
  check(!(await text('#list')).includes('Zomato') && (await text('#list')).includes('AIRTEL'), 'SMS tab shows only SMS');
  await click('.tab[data-source=""]');
  await ev(`(() => { const s = document.querySelector('#search'); s.value = 'airtel'; s.dispatchEvent(new Event('input')); })()`); await sleep(300);
  check(await ev(`document.querySelectorAll('#list .msg').length`) === 1, 'search filters messages');
  await ev(`(() => { const s = document.querySelector('#search'); s.value = 'zzzz'; s.dispatchEvent(new Event('input')); })()`); await sleep(200);
  check((await text('#empty')).includes('No messages match'), 'empty search explains why nothing is shown');
  await ev(`(() => { const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input')); })()`);
  await ev(`(() => { const c = document.querySelector('#only-mine'); c.checked = true; c.dispatchEvent(new Event('change')); })()`); await sleep(300);
  check(await ev(`document.querySelectorAll('#list .msg').length`) === 1, '"Only mine" shows only my code');
  await ev(`(() => { const c = document.querySelector('#only-mine'); c.checked = false; c.dispatchEvent(new Event('change')); })()`);

  // Messages from Phone 2 must not show on Phone 1's page
  await api('/api/device/messages', { bearer: t2, body: { source: 'sms', from: 'AX-AMAZON', text: '582104 is your Amazon OTP.' } });
  await sleep(600);
  check(!(await codeText('#list')).includes('582104'), 'Phone 2 messages stay off Phone 1 page');

  // Security: message text with HTML must be shown as text, never run
  await api('/api/device/messages', { bearer: t1, body: { source: 'sms', from: '<b>EVIL</b>', text: '<img src=x onerror="document.title=\'HACKED\'"> code 909090' } });
  await sleep(700);
  check(await ev(`document.title`) !== 'HACKED' && await ev(`!document.querySelector('#list img')`), 'HTML in a message is shown as text (no script injection)');
  check((await text('#list')).includes('<img src=x'), 'the raw text is visible to the reader');

  // All messages view shows phone badges
  await ev(`location.hash = '#/all'`); await sleep(600);
  check((await text('#list')).includes('Phone 2') && (await text('#list')).includes('Phone 1'), 'All messages view labels each message with its phone');
  await ev(`location.hash = '#/'`); await sleep(500);
  check((await codeText('#phone-grid')).includes('582104'), 'overview card shows the latest code per phone');
  await shot('qa-04-home.png');

  // ---- 6. Phone 2 page: permission + battery warnings ----
  await ev(`location.hash = '#/phone/' + document.querySelectorAll('.phone-card')[1].getAttribute('href').split('/').pop()`); await sleep(600);
  check((await text('#phone-head')).includes('WhatsApp codes won'), 'warns when a phone has WhatsApp access off', (await text('#phone-head')).slice(0, 160));
  check((await text('#phone-head')).includes('WhatsApp off'), 'health chip shows WhatsApp off');

  // ---- 7. Manage actions use in-app dialogs ----
  await ev(`location.hash = '#/admin'`); await sleep(700);
  await click('[data-admin-tab=team]'); await sleep(300);
  await ev(`[...document.querySelectorAll('#admin-users button')].find(b => b.textContent.includes('Reset password') && b.closest('.admin-row').innerText.includes('Asha')).click()`);
  await sleep(300);
  check((await modalText()).includes('Reset Asha Rao'), 'reset password opens a dialog');
  await fillModal({ password: 'newpass1' });
  check(await waitFor(async () => !(await modalOpen())), 'dialog closes after saving');
  const ashaLogin = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'asha', password: 'newpass1' }) });
  check(ashaLogin.status === 200, 'Asha can sign in with the reset password');
  await click('[data-admin-tab=phones]'); await sleep(300);
  await ev(`[...document.querySelectorAll('#admin-phones button')].find(b => b.textContent.includes('Delete')).click()`); await sleep(300);
  check((await modalText()).includes('Delete Phone 1?'), 'delete asks for confirmation in a dialog');
  await closeModal(); await sleep(300);
  check((await text('#admin-phones')).includes('Phone 1'), 'cancelling delete keeps the phone');

  // ---- 8. Change own password ----
  await click('#account'); await sleep(200);
  check(await visible('#account-menu'), 'account menu opens');
  await click('#change-password'); await sleep(300);
  await fillModal({ current: 'wrong', next: 'whatever1' });
  check(await waitFor(async () => (await text('#modal .form-error')).includes('Current password is wrong')), 'change password rejects a wrong current password');
  await closeModal(); await sleep(200);

  // ---- 8b. Every remaining button, one by one ----
  const key = async k => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 });
  };
  const clickBtn = (scope, label) => ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button, ' + scope + ' a')})].find(b => b.textContent.trim().includes(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`);
  const rowBtn = (list, rowText, label) => ev(`(() => { const row = [...document.querySelectorAll(${JSON.stringify(list + ' .admin-row')})].find(r => r.innerText.includes(${JSON.stringify(rowText)})); const b = row && [...row.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`);

  // Account menu → "Manage phones & team"
  await ev(`location.hash = '#/'`); await sleep(400);
  await click('#account'); await sleep(150);
  await click('#admin-menu-link'); await sleep(500);
  check(await visible('#view-admin'), 'account menu → "Manage phones & team" opens Manage');
  check(await ev(`document.querySelector('#get-android').getAttribute('href')`) === '/otp-inbox.apk', 'account menu → "Get the Android app" points to the app download');

  // Dialog closing: Cancel, Escape, clicking outside
  await click('[data-admin-tab=phones]'); await sleep(200);
  await click('#add-phone-btn'); await sleep(250);
  await clickBtn('#modal', 'Cancel'); await sleep(250);
  check(!(await modalOpen()), 'dialog Cancel button closes it');
  await click('#add-phone-btn'); await sleep(250);
  await key('Escape'); await sleep(300);
  check(!(await modalOpen()), 'Escape key closes a dialog');
  await click('#add-phone-btn'); await sleep(250);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: 8, y: 8, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: 8, button: 'left', clickCount: 1 });
  await sleep(300);
  check(!(await modalOpen()), 'clicking outside a dialog closes it');

  // Edit phone
  check(await rowBtn('#admin-phones', 'Phone 2', 'Edit'), 'Edit button exists on each phone');
  await sleep(250);
  await fillModal({ name: 'Phone 2 Sales', numbers: '+91 90000 22222' });
  check(await waitFor(async () => (await text('#admin-phones')).includes('Phone 2 Sales')), 'Edit saves the new phone name');
  check(await waitFor(async () => (await text('#phone-nav')).includes('Phone 2 Sales')), 'sidebar shows the renamed phone straight away');

  // Re-pair: confirm → new code → copy buttons → old device disconnected → new device connects
  await rowBtn('#admin-phones', 'Phone 2 Sales', 'Re-pair'); await sleep(250);
  check((await modalText()).includes('Re-pair Phone 2 Sales?'), 'Re-pair asks for confirmation first');
  await ev(`document.querySelector('#modal form').requestSubmit()`);
  check(await waitFor(async () => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test((await text('#modal .pair-code')).trim())), 'Re-pair shows a new pairing code');
  const code2b = (await text('#modal .pair-code')).trim();
  await ev(`[...document.querySelectorAll('#modal .copybox button')][0].click()`); await sleep(250);
  check((await text('#toast')).includes('Address copied'), 'pairing dialog: Copy server address button works');
  await ev(`[...document.querySelectorAll('#modal .copybox button')][1].click()`); await sleep(250);
  check((await text('#toast')).includes('Code copied'), 'pairing dialog: Copy code button works');
  check((await fetch(BASE + '/api/device/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + t2 }, body: '{}' })).status === 401, 'Re-pair disconnects the old device');
  t2 = (await api('/api/device/pair', { body: { code: code2b, model: 'Redmi 13' } })).token;
  await api('/api/device/heartbeat', { bearer: t2, body: { battery: 18, sms: true, notifications: false, model: 'Redmi 13' } });
  check(await waitFor(async () => (await modalText()).includes('is connected')), 'the re-paired phone connects again');
  await closeModal(); await sleep(250);

  // Delete phone: add a temporary one, delete it
  await click('#add-phone-btn'); await sleep(250);
  await fillModal({ name: 'Temp phone', numbers: '' });
  await waitFor(async () => (await text('#modal .pair-code')).trim().length === 9);
  await closeModal(); await sleep(300);
  await rowBtn('#admin-phones', 'Temp phone', 'Delete'); await sleep(250);
  await ev(`document.querySelector('#modal form').requestSubmit()`);
  check(await waitFor(async () => !(await text('#admin-phones')).includes('Temp phone')), 'Delete (confirmed) removes the phone');

  // Team: generate password, make admin / member, delete
  await click('[data-admin-tab=team]'); await sleep(250);
  await click('#add-user-btn'); await sleep(250);
  await clickBtn('#modal', 'Generate'); await sleep(100);
  const generated = await ev(`document.querySelector('#modal input[name=password]').value`);
  check(/^[a-z2-9]{5}-[a-z2-9]{5}$/.test(generated), '"Generate" fills in a strong password', generated);
  await fillModal({ name: 'Temp Person', username: 'temp.person', role: 'member' });
  check(await waitFor(async () => (await text('#admin-users')).includes('Temp Person')), 'member with a generated password is added');
  check((await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'temp.person', password: generated }) })).status === 200, 'they can sign in with the generated password');
  await rowBtn('#admin-users', 'Temp Person', 'Make admin');
  check(await waitFor(async () => (await ev(`[...document.querySelectorAll('#admin-users .admin-row')].find(r => r.innerText.includes('Temp Person'))?.innerText || ''`)).includes('Admin')), '"Make admin" promotes the member');
  await rowBtn('#admin-users', 'Temp Person', 'Make member');
  check(await waitFor(async () => (await ev(`[...document.querySelectorAll('#admin-users .admin-row')].find(r => r.innerText.includes('Temp Person'))?.innerText || ''`)).includes('Member')), '"Make member" demotes them again');
  await rowBtn('#admin-users', 'Temp Person', 'Delete'); await sleep(250);
  check((await modalText()).includes('Delete Temp Person'), 'Delete member asks for confirmation');
  await ev(`document.querySelector('#modal form').requestSubmit()`);
  check(await waitFor(async () => !(await text('#admin-users')).includes('Temp Person')), 'Delete (confirmed) removes the member');
  check(!(await ev(`[...document.querySelectorAll('#admin-users .admin-row')].find(r => r.innerText.includes('(you)'))?.innerText.includes('Delete')`)), 'you cannot delete or demote yourself (no buttons shown)');

  // Sidebar navigation
  await click('.nav-item[data-nav=home]'); await sleep(400);
  check(await visible('#view-phones'), 'sidebar → Overview');
  await click('.nav-item[data-nav=all]'); await sleep(400);
  check(await visible('#view-phone') && (await text('#phone-head')).includes('All messages'), 'sidebar → All messages');
  await click('#phone-nav .nav-phone'); await sleep(400);
  check((await text('#phone-head')).includes('Phone 1'), 'sidebar → a phone opens that phone');
  check(await ev(`document.querySelector('#phone-nav .nav-phone').classList.contains('active')`), 'the open phone is highlighted in the sidebar');

  // Phone page buttons: Cancel request, Copy text, Not mine
  await ev(`document.querySelector('#service').value = 'Paytm'`); await click('#wait-form button[type=submit]');
  await waitFor(async () => (await text('#waits')).includes('Paytm'));
  await clickBtn('#waits', 'Cancel');
  check(await waitFor(async () => !(await text('#waits')).includes('Paytm')), 'Cancel removes my request');
  await clickBtn('#list .msg', 'Copy text'); await sleep(250);
  check((await text('#toast')).includes('Message copied'), '"Copy text" copies the whole message');
  await ev(`document.querySelector('#service').value = 'Paytm'`); await click('#wait-form button[type=submit]');
  await waitFor(async () => (await text('#waits')).includes('Paytm'));
  await api('/api/device/messages', { bearer: t1, body: { source: 'sms', from: 'VM-PAYTM', text: 'Your Paytm OTP is 414141' } });
  check(await waitFor(async () => (await text('#list')).includes('This code is for you')), 'code arrives marked for me');
  await ev(`[...document.querySelectorAll('.msg')].find(m => m.innerText.includes('PAYTM')).querySelector('.owner button').click()`);
  check(await waitFor(async () => !(await ev(`[...document.querySelectorAll('.msg')].find(m => m.innerText.includes('PAYTM'))?.innerText || ''`)).includes('This code is for you')), '"Not mine" removes my name from the code');

  // Overview cards
  await ev(`location.hash = '#/'`); await sleep(400);
  await ev(`document.querySelector('.phone-card.all').click()`); await sleep(400);
  check(await visible('#view-phone') && (await text('#phone-head')).includes('All messages'), 'overview → "All messages" card opens the combined list');

  // Desktop alerts button
  await cdp('Browser.grantPermissions', { permissions: ['notifications'], origin: BASE }).catch(() => {});
  await ev(`document.querySelector('#notify').hidden = false`);
  await click('#notify'); await sleep(400);
  check((await text('#toast')).includes('Desktop alerts are on'), 'bell button turns on desktop alerts');

  // ---- 9. Mobile layout ----
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.hash = '#/'`); await sleep(600);
  check(!(await ev(`document.documentElement.scrollWidth > window.innerWidth + 1`)), 'no sideways scrolling on a phone-size screen (overview)');
  check(!(await visible('.sidebar')), 'sidebar is hidden on phones');
  await shot('qa-05-mobile-home.png');
  await click('.phone-card'); await sleep(600);
  check(!(await ev(`document.documentElement.scrollWidth > window.innerWidth + 1`)), 'no sideways scrolling on a phone-size screen (phone page)');
  check(await visible('#back'), 'back button shows on phones');
  await click('#back'); await sleep(400);
  check(await visible('#view-phones'), 'back button returns to the overview');
  await click('.phone-card'); await sleep(400);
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
  await fill('#login-form', { username: 'asha', password: 'newpass1' });
  check(await waitFor(async () => await visible('#main') && !(await visible('#login-form'))), 'member signs in');
  check(!(await visible('#admin-link')), 'member does not see Manage');
  await ev(`location.hash = '#/admin'`); await sleep(600);
  check(!(await visible('#view-admin')), 'member typing #/admin is sent back to the overview');
  await ev(`location.hash = '#/'`); await sleep(400);
  await ev(`location.hash = '#/phone/' + document.querySelector('.phone-card').getAttribute('href').split('/').pop()`); await sleep(600);
  check((await text('#list')).includes('Requested by Admin'), 'member sees the code was requested by Admin');
  check(!(await ev(`[...document.querySelectorAll('.msg button')].some(b => b.textContent === 'Not mine')`)), 'member gets no "Not mine" button on someone else\'s code');
  await ev(`[...document.querySelectorAll('.msg')].find(m => m.innerText.includes('Requested by Admin')).querySelector('.otp').click()`); await sleep(400);
  check((await modalText()).includes('requested by Admin'), 'copying someone else\'s code asks for confirmation in a dialog');
  await closeModal(); await sleep(200);

  // ---- 11. Proxy holds the live stream back (like a Cloudflare quick tunnel): polling takes over ----
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs', { urls: ['*/api/stream*'] });
  await cdp('Page.reload'); await sleep(1500);
  await ev(`location.hash = '#/all'`); await sleep(300);
  const sentAt = Date.now();
  await api('/api/device/messages', { bearer: t2, body: { source: 'whatsapp', from: 'Blinkit', text: 'Your Blinkit OTP is 271828' } });
  const arrived = await waitFor(async () => (await codeText('#list')).includes('271828'), 8000);
  check(arrived, 'with the live stream blocked, a new code still appears (polling fallback)', arrived ? `${Date.now() - sentAt} ms` : 'not shown after 8 s');
  check(await ev(`document.querySelector('#status').classList.contains('live')`), 'live indicator stays green while polling');
  check((await ev(`document.querySelector('#status').title`)).includes('every 3 s'), 'live indicator explains it is checking every 3 s');
  await cdp('Network.setBlockedURLs', { urls: [] });

  // ---- 12. Reload keeps you signed in ----
  await cdp('Page.reload'); await sleep(1500);
  check(await visible('#view-phone') || await visible('#view-phones'), 'reload keeps the member signed in');
  check(await ev(`document.querySelector('#status').classList.contains('live')`), 'live indicator is green');
  check(dialogs.length === 0, 'the app never used the browser\'s own pop-ups (they break inside the Android app)', dialogs.join(' | '));

  // ---- 13. Inside the Android app (WebView with the native bridge) ----
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.OtpInboxAndroid = {
    calls: [], openPhoneSetup() { this.calls.push('setup'); }, changeServer() { this.calls.push('server'); },
    reload() { this.calls.push('reload'); }, phoneName() { return 'Phone 1'; } };` });
  await cdp('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-A155F Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36' });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.reload'); await sleep(1500);
  await click('#account'); await sleep(200);
  check(await visible('#phone-setup') && (await text('#phone-setup')).includes('This phone: Phone 1'), 'Android app: account menu shows "This phone: Phone 1"');
  check(await visible('#change-server'), 'Android app: account menu offers "Change server address"');
  check(!(await visible('#get-android')), 'Android app: no "Get the Android app" link (already installed)');
  await shot('qa-09-android-menu.png');
  await click('#phone-setup'); await sleep(100);
  await click('#account'); await click('#change-server'); await sleep(100);
  check(JSON.stringify(await ev(`window.OtpInboxAndroid.calls`)) === '["setup","server"]', 'Android app: both menu items call into the app');
  await cdp('Emulation.clearDeviceMetricsOverride');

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
