'use strict';
// End-to-end tests: each suite starts a real server on a free port with its own temporary data folder.
// Run with: npm test

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');

const ADMIN_PASSWORD = 'admin-pass-123';
const WEBHOOK_KEY = 'test-webhook-key-0123456789';

function freePort() {
  return new Promise(resolve => {
    const srv = net.createServer().listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(env = {}, seed = {}, existingDir = null) {
  const dataDir = existingDir || fs.mkdtempSync(path.join(os.tmpdir(), 'otp-inbox-test-'));
  for (const [file, content] of Object.entries(seed)) fs.writeFileSync(path.join(dataDir, file), JSON.stringify(content));
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD,
      WEBHOOK_KEY,
      SECURE_COOKIE: 'false',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  proc.stdout.on('data', d => { output += d; });
  proc.stderr.on('data', d => { output += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(base + '/'); break; } catch { await new Promise(r => setTimeout(r, 50)); }
  }
  return {
    base,
    dataDir,
    output: () => output,
    async stop({ keepData = false } = {}) {
      proc.kill();
      await new Promise(r => proc.once('exit', r));
      if (!keepData) fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function client(base) {
  const req = async (p, { body, cookie, bearer, method, headers = {}, raw } = {}) => {
    const h = { ...headers };
    if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
    if (cookie) h.cookie = cookie;
    if (bearer) h.authorization = 'Bearer ' + bearer;
    const res = await fetch(base + p, {
      method: method || (body !== undefined ? 'POST' : 'GET'),
      headers: h,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const login = async (username, password) => {
    const r = await req('/api/login', { body: { username, password } });
    return r.status === 200 ? r.cookie : null;
  };
  return { req, login };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Saves are batched and written asynchronously; wait until a data file satisfies a condition.
async function waitForFile(file, ok = () => true, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const data = JSON.parse(fs.readFileSync(file, 'utf8')); if (ok(data)) return data; } catch {}
    await sleep(50);
  }
  throw new Error(`${path.basename(file)} was not saved as expected`);
}

// ---------------------------------------------------------------------------------------------

describe('accounts and sign-in', () => {
  let s, req, login, admin;
  before(async () => {
    s = await startServer();
    ({ req, login } = client(s.base));
    admin = await login('admin', ADMIN_PASSWORD);
  });
  after(() => s.stop());

  test('first start creates the admin account from .env, password stored hashed', async () => {
    assert.ok(admin, 'admin can sign in');
    const users = await waitForFile(path.join(s.dataDir, 'users.json'));
    assert.equal(users.length, 1);
    assert.equal(users[0].role, 'admin');
    assert.ok(!JSON.stringify(users).includes(ADMIN_PASSWORD), 'plain password must not be stored');
  });

  test('wrong password and unknown user both give the same error', async () => {
    const a = await req('/api/login', { body: { username: 'admin', password: 'nope' } });
    const b = await req('/api/login', { body: { username: 'ghost', password: 'nope' } });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.data.error, b.data.error);
  });

  test('username is case-insensitive and stray spaces around the password are ignored', async () => {
    assert.ok(await login('  ADMIN ', `  ${ADMIN_PASSWORD} `));
  });

  test('session cookie is HttpOnly + SameSite=Strict', async () => {
    const r = await req('/api/login', { body: { username: 'admin', password: ADMIN_PASSWORD } });
    const cookie = r.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
  });

  test('everything except login needs a session', async () => {
    for (const p of ['/api/me', '/api/messages', '/api/phones', '/api/waits', '/api/admin/users']) {
      assert.equal((await req(p)).status, 401, p);
    }
  });

  test('POSTs from a browser must be JSON (blocks cross-site form posts)', async () => {
    const r = await req('/api/logout', { cookie: admin, body: 'x=1', raw: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 415);
  });

  test('admin creates members; validation of username and password', async () => {
    const ok = await req('/api/admin/users', { cookie: admin, body: { name: 'Asha', username: 'Asha', password: 'asha123' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.username, 'asha');
    assert.equal(ok.data.role, 'member');
    assert.equal((await req('/api/admin/users', { cookie: admin, body: { name: 'X', username: 'asha', password: 'xxxxxx' } })).status, 400, 'duplicate');
    assert.equal((await req('/api/admin/users', { cookie: admin, body: { name: 'X', username: 'a b', password: 'xxxxxx' } })).status, 400, 'bad username');
    assert.equal((await req('/api/admin/users', { cookie: admin, body: { name: 'X', username: 'xx', password: '123' } })).status, 400, 'short password');
  });

  test('members cannot use any admin endpoint', async () => {
    const asha = await login('asha', 'asha123');
    assert.equal((await req('/api/admin/users', { cookie: asha })).status, 403);
    assert.equal((await req('/api/admin/users', { cookie: asha, body: { username: 'evil', password: 'evil123' } })).status, 403);
    assert.equal((await req('/api/admin/phones', { cookie: asha, body: { name: 'x' } })).status, 403);
  });

  test('changing own password requires the current one', async () => {
    const asha = await login('asha', 'asha123');
    assert.equal((await req('/api/me/password', { cookie: asha, body: { current: 'wrong', next: 'asha456' } })).status, 400);
    assert.equal((await req('/api/me/password', { cookie: asha, body: { current: 'asha123', next: 'asha456' } })).status, 200);
    assert.equal(await login('asha', 'asha123'), null);
    assert.ok(await login('asha', 'asha456'));
  });

  test('admin password reset signs the member out everywhere', async () => {
    const asha = await login('asha', 'asha456');
    const id = (await req('/api/me', { cookie: asha })).data.id;
    assert.equal((await req(`/api/admin/users/${id}`, { cookie: admin, body: { password: 'reset999' } })).status, 200);
    assert.equal((await req('/api/me', { cookie: asha })).status, 401);
    assert.ok(await login('asha', 'reset999'));
  });

  test('last admin cannot be demoted, admins cannot delete themselves', async () => {
    const me = (await req('/api/me', { cookie: admin })).data;
    assert.equal((await req(`/api/admin/users/${me.id}`, { cookie: admin, body: { role: 'member' } })).status, 400);
    assert.equal((await req(`/api/admin/users/${me.id}/delete`, { cookie: admin, body: {} })).status, 400);
  });

  test('deleting a member signs them out', async () => {
    const asha = await login('asha', 'reset999');
    const id = (await req('/api/me', { cookie: asha })).data.id;
    assert.equal((await req(`/api/admin/users/${id}/delete`, { cookie: admin, body: {} })).status, 200);
    assert.equal((await req('/api/me', { cookie: asha })).status, 401);
    assert.equal(await login('asha', 'reset999'), null);
  });

  test('logout ends the session', async () => {
    const c = await login('admin', ADMIN_PASSWORD);
    await req('/api/logout', { cookie: c, body: {} });
    assert.equal((await req('/api/me', { cookie: c })).status, 401);
  });
});

// ---------------------------------------------------------------------------------------------

describe('company phones, pairing and messages', () => {
  let s, req, login, admin, asha, bilal, phone1, phone2, t1, t2;
  before(async () => {
    s = await startServer();
    ({ req, login } = client(s.base));
    admin = await login('admin', ADMIN_PASSWORD);
    await req('/api/admin/users', { cookie: admin, body: { name: 'Asha', username: 'asha', password: 'asha123' } });
    await req('/api/admin/users', { cookie: admin, body: { name: 'Bilal', username: 'bilal', password: 'bilal123' } });
    asha = await login('asha', 'asha123');
    bilal = await login('bilal', 'bilal123');
  });
  after(() => s.stop());

  test('admin adds phones and gets a one-time pairing code', async () => {
    const r1 = await req('/api/admin/phones', { cookie: admin, body: { name: 'Phone 1', numbers: '+91 98765 11111' } });
    const r2 = await req('/api/admin/phones', { cookie: admin, body: { name: 'Phone 2', numbers: '+91 98765 22222' } });
    assert.match(r1.data.pairCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    phone1 = r1.data.phone;
    phone2 = r2.data.phone;
    assert.equal((await req('/api/admin/phones', { cookie: admin, body: { name: '  ' } })).status, 400, 'name required');

    const p1 = await req('/api/device/pair', { body: { code: r1.data.pairCode.toLowerCase().replace('-', ' '), model: 'Samsung A15' } });
    assert.equal(p1.status, 200, 'code is case/spacing tolerant');
    assert.equal(p1.data.token.length, 64);
    t1 = p1.data.token;
    assert.equal((await req('/api/device/pair', { body: { code: r1.data.pairCode } })).status, 401, 'code works once');
    t2 = (await req('/api/device/pair', { body: { code: r2.data.pairCode, model: 'Redmi 13' } })).data.token;
  });

  test('pairing token is never exposed to browsers', async () => {
    const phones = (await req('/api/phones', { cookie: asha })).data;
    const json = JSON.stringify(phones);
    assert.ok(!json.includes('tokenHash') && !json.includes('pairCode') && !json.includes(t1));
  });

  test('wrong or missing device token is rejected', async () => {
    assert.equal((await req('/api/device/messages', { body: { text: 'x' } })).status, 401);
    assert.equal((await req('/api/device/messages', { bearer: 'f'.repeat(64), body: { text: 'x' } })).status, 401);
  });

  test('heartbeat marks the phone online with battery and permission status', async () => {
    await req('/api/device/heartbeat', { bearer: t1, body: { battery: 81, sms: true, notifications: false, model: 'Samsung A15', appVersion: '1.0' } });
    const p = (await req('/api/phones', { cookie: asha })).data.find(x => x.id === phone1.id);
    assert.equal(p.online, true);
    assert.equal(p.status.battery, 81);
    assert.equal(p.status.notifications, false);
    assert.equal(p.paired, true);
  });

  test('SMS and WhatsApp messages are stored per phone with SIM and code', async () => {
    const r = await req('/api/device/messages', {
      bearer: t1,
      body: {
        messages: [
          { source: 'sms', sim: 'sim2', from: 'VM-HDFCBK', text: 'Rs 5000 debited. OTP for NetBanking is 302918. Valid 5 mins.' },
          { source: 'whatsapp', from: 'Swiggy', text: '845120 is your Swiggy verification code.' },
          { source: 'whatsapp_business', from: 'Acme', text: 'Hello from Acme' },
          { source: 'bogus', from: 'X', text: 'Unknown source becomes SMS' },
          { source: 'sms', from: 'Y', text: '   ' },
        ],
      },
    });
    assert.equal(r.data.accepted, 4, 'blank message skipped');
    const msgs = (await req('/api/messages', { cookie: asha })).data;
    const hdfc = msgs.find(m => m.from === 'VM-HDFCBK');
    assert.equal(hdfc.otp, '302918');
    assert.equal(hdfc.sim, '2');
    assert.equal(hdfc.phoneId, phone1.id);
    assert.equal(msgs.find(m => m.from === 'Swiggy').source, 'whatsapp');
    assert.equal(msgs.find(m => m.from === 'Acme').otp, null);
    assert.equal(msgs.find(m => m.from === 'X').source, 'sms');
  });

  test('the same message posted twice within 2 minutes is stored once', async () => {
    const body = { source: 'sms', from: 'DUP', text: 'Your OTP is 111222' };
    assert.equal((await req('/api/device/messages', { bearer: t1, body })).data.accepted, 1);
    assert.equal((await req('/api/device/messages', { bearer: t1, body })).data.accepted, 0);
    assert.equal((await req('/api/device/messages', { bearer: t2, body })).data.accepted, 1, 'different phone is not a duplicate');
  });

  test('very long text is cut to 2000 characters; one request accepts at most 200 messages', async () => {
    await req('/api/device/messages', { bearer: t2, body: { from: 'LONG', text: 'a'.repeat(5000) } });
    const long = (await req('/api/messages', { cookie: asha })).data.find(m => m.from === 'LONG');
    assert.equal(long.text.length, 2000);
    const many = Array.from({ length: 250 }, (_, i) => ({ from: 'BULK', text: `bulk ${i}` }));
    assert.equal((await req('/api/device/messages', { bearer: t2, body: { messages: many } })).data.accepted, 200);
  });

  test('oversized or malformed requests get a clear error, not a crash', async () => {
    const huge = await req('/api/device/messages', { bearer: t2, body: { text: 'x'.repeat(400 * 1024) } });
    assert.equal(huge.status, 413);
    const bad = await req('/api/device/messages', { bearer: t2, body: '{not json', raw: true });
    assert.equal(bad.status, 200);
    assert.equal(bad.data.accepted, 0);
    assert.equal((await req('/api/me', { cookie: asha })).status, 200, 'server still up');
  });

  test('"I need a code": different phones never conflict, codes go to the right person', async () => {
    await req('/api/waits', { cookie: asha, body: { service: 'HDFC', phoneId: phone1.id } });
    const w = await req('/api/waits', { cookie: bilal, body: { service: '', phoneId: phone2.id } });
    assert.deepEqual(w.data.ahead, []);
    await req('/api/device/messages', { bearer: t2, body: { source: 'whatsapp', from: 'Zomato', text: 'Your Zomato login code is 6619.' } });
    await req('/api/device/messages', { bearer: t1, body: { source: 'sms', from: 'VM-HDFCBK', text: 'OTP for NetBanking is 777888.' } });
    const msgs = (await req('/api/messages', { cookie: asha })).data;
    assert.equal(msgs.find(m => m.otp === '6619').assignedTo, 'Bilal');
    assert.equal(msgs.find(m => m.otp === '777888').assignedTo, 'Asha');
    assert.equal((await req('/api/waits', { cookie: asha })).data.length, 0, 'fulfilled requests are removed');
  });

  test('"I need a code": same phone + service warns who asked first, and first asker gets the first code', async () => {
    await req('/api/waits', { cookie: asha, body: { service: 'Amazon', phoneId: phone1.id } });
    const second = await req('/api/waits', { cookie: bilal, body: { service: 'amazon', phoneId: phone1.id } });
    assert.deepEqual(second.data.ahead, ['Asha']);
    await req('/api/device/messages', { bearer: t1, body: { from: 'AX-AMAZON', text: '100001 is your Amazon OTP' } });
    await req('/api/device/messages', { bearer: t1, body: { from: 'AX-AMAZON', text: '100002 is your Amazon OTP' } });
    const msgs = (await req('/api/messages', { cookie: asha })).data;
    assert.equal(msgs.find(m => m.otp === '100001').assignedTo, 'Asha');
    assert.equal(msgs.find(m => m.otp === '100002').assignedTo, 'Bilal');
  });

  test('messages without a code never use up someone\'s request', async () => {
    await req('/api/waits', { cookie: asha, body: { phoneId: phone1.id } });
    await req('/api/device/messages', { bearer: t1, body: { from: 'JD-AIRTEL', text: 'Your bill of Rs 499 is due on 5 Dec.' } });
    assert.equal((await req('/api/waits', { cookie: asha })).data.length, 1);
  });

  test('only the person waiting (or an admin) can cancel a request', async () => {
    const wait = (await req('/api/waits', { cookie: asha })).data.find(w => w.name === 'Asha');
    assert.equal((await req(`/api/waits/${wait.id}/cancel`, { cookie: bilal, body: {} })).status, 403);
    assert.equal((await req(`/api/waits/${wait.id}/cancel`, { cookie: asha, body: {} })).status, 200);
    assert.equal((await req('/api/waits', { cookie: asha })).data.length, 0);
  });

  test('copying a code records who used it; only the assignee (or admin) can say "Not mine"', async () => {
    const msg = (await req('/api/messages', { cookie: asha })).data.find(m => m.otp === '777888');
    assert.equal((await req(`/api/messages/${msg.id}/use`, { cookie: bilal, body: {} })).data.usedBy, 'Bilal');
    assert.equal((await req(`/api/messages/${msg.id}/use`, { cookie: asha, body: {} })).data.usedBy, 'Bilal', 'first copier is kept');
    assert.equal((await req(`/api/messages/${msg.id}/unassign`, { cookie: bilal, body: {} })).status, 403);
    assert.equal((await req(`/api/messages/${msg.id}/unassign`, { cookie: asha, body: {} })).data.assignedTo, null);
  });

  test('editing a phone and re-pairing it disconnects the old device', async () => {
    assert.equal((await req(`/api/admin/phones/${phone2.id}`, { cookie: admin, body: { name: 'Sales phone', numbers: '+91 90000 00000' } })).data.name, 'Sales phone');
    const re = await req(`/api/admin/phones/${phone2.id}/pair`, { cookie: admin, body: {} });
    assert.equal((await req('/api/device/heartbeat', { bearer: t2, body: {} })).status, 401);
    t2 = (await req('/api/device/pair', { body: { code: re.data.pairCode } })).data.token;
    assert.equal((await req('/api/device/heartbeat', { bearer: t2, body: {} })).status, 200);
  });

  test('deleting a phone removes its messages and revokes its token', async () => {
    assert.equal((await req(`/api/admin/phones/${phone2.id}/delete`, { cookie: admin, body: {} })).status, 200);
    const msgs = (await req('/api/messages', { cookie: asha })).data;
    assert.ok(!msgs.some(m => m.phoneId === phone2.id));
    assert.equal((await req('/api/device/messages', { bearer: t2, body: { text: 'x' } })).status, 401);
  });

  test('old "SMS to URL" forwarders still work and create their phone automatically', async () => {
    const bad = await req('/api/sms?key=wrong', { body: { text: 'x' } });
    assert.equal(bad.status, 401);
    const form = await req(`/api/sms?key=${WEBHOOK_KEY}&phone=Old%20Phone`, {
      body: 'from=AX-AMAZON&message=123456%20is%20your%20Amazon%20OTP&sim=sim1', raw: true,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    assert.equal(form.status, 200);
    const phones = (await req('/api/phones', { cookie: asha })).data;
    const old = phones.find(p => p.name === 'Old Phone');
    assert.ok(old && old.legacy);
    const msg = (await req('/api/messages', { cookie: asha })).data.find(m => m.phoneId === old.id);
    assert.equal(msg.otp, '123456');
    assert.equal(msg.sim, '1');
  });

  test('polling fallback: /api/sync is tiny when nothing changed and complete after a change', async () => {
    const full = await req('/api/sync', { cookie: asha });
    assert.ok(Array.isArray(full.data.messages) && Array.isArray(full.data.phones) && Array.isArray(full.data.waits));
    const same = await req(`/api/sync?v=${full.data.v}`, { cookie: asha });
    assert.deepEqual(same.data, { v: full.data.v });
    await req('/api/device/messages', { bearer: t1, body: { from: 'SYNC', text: 'Your code is 313131' } });
    const changed = await req(`/api/sync?v=${full.data.v}`, { cookie: asha });
    assert.ok(changed.data.v > full.data.v);
    assert.ok(changed.data.messages.some(m => m.otp === '313131'));
    assert.ok(!JSON.stringify(changed.data.phones).includes('tokenHash'));
    assert.equal((await req('/api/sync')).status, 401, 'needs a session');
  });

  test('live updates: new messages, phone changes and requests are pushed to open browsers', async () => {
    const controller = new AbortController();
    const res = await fetch(s.base + '/api/stream', { headers: { cookie: asha }, signal: controller.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const reader = res.body.getReader();
    let text = '';
    const reading = (async () => {
      try { for (;;) { const { value, done } = await reader.read(); if (done) break; text += Buffer.from(value).toString(); } } catch {}
    })();
    await sleep(100);
    await req('/api/device/messages', { bearer: t1, body: { from: 'LIVE', text: 'Your code is 424242' } });
    await req('/api/waits', { cookie: bilal, body: { service: 'live' } });
    await req('/api/admin/phones', { cookie: admin, body: { name: 'Phone 3' } });
    await sleep(200);
    controller.abort();
    await reading;
    assert.match(text, /^retry: 3000\n\nevent: hello\n/, 'stream announces itself straight away');
    assert.match(text, /event: sms\ndata: .*424242/);
    assert.match(text, /event: waits/);
    assert.match(text, /event: phones\ndata: .*Phone 3/);
  });
});

// ---------------------------------------------------------------------------------------------

describe('OTP detection', () => {
  let s, req, token;
  const cases = [
    ['Your OTP for login is 482913. Valid 10 min.', '482913'],
    ['Rs 5000 debited. Your OTP for login is 482913. Valid 10 min.', '482913'],
    ['G-771204 is your Google verification code.', '771204'],
    ['Your verification code: 123-456', '123456'],
    ['Use 4821 as your PIN. Ref year 2026.', '4821'],
    ['Card XX1234 OTP 556677', '556677'],
    ['INR 12,500.00 spent on card XX1234. Not you? Call 18001234567', null],
    ['Hello, meeting at 5pm', null],
    ['आपका ओटीपी 918273 है', '918273'],
    ['Your Zomato login code is 6619. It expires in 10 minutes.', '6619'],
  ];
  before(async () => {
    s = await startServer();
    ({ req } = client(s.base));
    const admin = await client(s.base).login('admin', ADMIN_PASSWORD);
    const code = (await req('/api/admin/phones', { cookie: admin, body: { name: 'P' } })).data.pairCode;
    token = (await req('/api/device/pair', { body: { code } })).data.token;
    await req('/api/device/messages', { bearer: token, body: { messages: cases.map(([text], i) => ({ from: `S${i}`, text })) } });
    s.cookie = admin;
  });
  after(() => s.stop());

  for (const [i, [text, expected]] of cases.entries()) {
    test(`"${text}" → ${expected}`, async () => {
      const msg = (await req('/api/messages', { cookie: s.cookie })).data.find(m => m.from === `S${i}`);
      assert.equal(msg.otp, expected);
    });
  }
});

// ---------------------------------------------------------------------------------------------

describe('security and housekeeping', () => {
  let s, req;
  before(async () => {
    const old = Date.now() - 48 * 3600e3;
    s = await startServer({}, {
      'messages.json': [
        { id: 'old', phoneId: 'p', source: 'sms', from: 'OLD', text: 'old', otp: null, receivedAt: old },
        { id: 'new', phoneId: 'p', source: 'sms', from: 'NEW', text: 'new', otp: null, receivedAt: Date.now() },
      ],
    });
    ({ req } = client(s.base));
  });
  after(() => s.stop());

  test('messages older than the retention time are deleted on start', async () => {
    const admin = await client(s.base).login('admin', ADMIN_PASSWORD);
    const msgs = (await req('/api/messages', { cookie: admin })).data;
    assert.deepEqual(msgs.map(m => m.id), ['new']);
  });

  test('data files, .env and server code are not downloadable', async () => {
    for (const p of ['/../.env', '/..%2f.env', '/data/users.json', '/../data/users.json', '/%2e%2e/server.js', '/server.js', '/.env']) {
      const r = await fetch(s.base + p);
      const body = await r.text();
      assert.ok(r.status === 404 || r.status === 403 || r.status === 400, `${p} → ${r.status}`);
      assert.ok(!body.includes(ADMIN_PASSWORD) && !body.includes('WEBHOOK_KEY'), p);
    }
  });

  test('security headers are set', async () => {
    const r = await fetch(s.base + '/');
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });

  test('the app page, icons, manifest and service worker are served', async () => {
    for (const p of ['/', '/app.js', '/style.css', '/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png', '/icon.svg']) {
      assert.equal((await fetch(s.base + p)).status, 200, p);
    }
  });

  test('behind a local proxy (cloudflared), each real visitor IP has its own limit', async () => {
    for (let i = 0; i < 10; i++) {
      await req('/api/login', { body: { username: 'admin', password: 'wrong' }, headers: { 'CF-Connecting-IP': '203.0.113.9' } });
    }
    const blocked = await req('/api/login', { body: { username: 'admin', password: ADMIN_PASSWORD }, headers: { 'CF-Connecting-IP': '203.0.113.9' } });
    const other = await req('/api/login', { body: { username: 'admin', password: ADMIN_PASSWORD }, headers: { 'CF-Connecting-IP': '198.51.100.7' } });
    assert.equal(blocked.status, 429);
    assert.equal(other.status, 200);
  });
});

describe('server exposed directly to the internet', () => {
  let s, req;
  before(async () => {
    s = await startServer({ TRUST_PROXY: 'false' });
    ({ req } = client(s.base));
  });
  after(() => s.stop());

  test('a forged X-Forwarded-For / CF-Connecting-IP header cannot dodge the login limit', async () => {
    let last;
    for (let i = 0; i < 12; i++) {
      last = await req('/api/login', {
        body: { username: 'admin', password: 'wrong' },
        headers: { 'X-Forwarded-For': `10.0.0.${i}`, 'CF-Connecting-IP': `10.0.1.${i}` },
      });
    }
    assert.equal(last.status, 429);
  });
});

describe('login limit', () => {
  let s, req;
  before(async () => {
    s = await startServer();
    ({ req } = client(s.base));
  });
  after(() => s.stop());

  test('successful sign-ins never count: a whole office can sign in from one connection', async () => {
    for (let i = 0; i < 25; i++) assert.equal((await req('/api/login', { body: { username: 'admin', password: ADMIN_PASSWORD } })).status, 200);
  });

  test('11th wrong attempt in 15 minutes is blocked, even with the right password', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await req('/api/login', { body: { username: 'admin', password: 'x' } })).status, 401);
    assert.equal((await req('/api/login', { body: { username: 'admin', password: ADMIN_PASSWORD } })).status, 429);
  });

  test('wrong pairing codes are limited too', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await req('/api/device/pair', { body: { code: 'AAAA-AAAA' } })).status, 401);
    assert.equal((await req('/api/device/pair', { body: { code: 'AAAA-AAAA' } })).status, 429);
  });
});

// ---------------------------------------------------------------------------------------------

describe('cloud hosting without a disk (Render free plan + Upstash)', () => {
  let upstash, store, url;
  before(async () => {
    store = new Map();
    upstash = http.createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer test-token') { res.writeHead(401); return res.end('{}'); }
      const [, cmd, key] = req.url.split('/');
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (cmd === 'get') return res.end(JSON.stringify({ result: store.get(decodeURIComponent(key)) ?? null }));
        if (cmd === 'set') { store.set(decodeURIComponent(key), body); return res.end('{"result":"OK"}'); }
        res.end('{"result":null}');
      });
    }).listen(0);
    await new Promise(r => upstash.once('listening', r));
    url = `http://127.0.0.1:${upstash.address().port}`;
  });
  after(() => upstash.close());

  test('accounts and phone pairings survive a restart with an empty disk', async () => {
    const env = { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: 'test-token' };
    let s = await startServer(env);
    let { req, login } = client(s.base);
    const admin = await login('admin', ADMIN_PASSWORD);
    await req('/api/admin/users', { cookie: admin, body: { name: 'Asha', username: 'asha', password: 'asha123' } });
    const code = (await req('/api/admin/phones', { cookie: admin, body: { name: 'Cloud phone' } })).data.pairCode;
    const token = (await req('/api/device/pair', { body: { code } })).data.token;
    await sleep(600); // let the batched saves reach Upstash
    assert.ok(store.has('otpinbox:users.json') && store.has('otpinbox:phones.json'), 'data was written to Upstash');
    await s.stop(); // also deletes the data folder, like a Render restart

    s = await startServer(env);
    ({ req, login } = client(s.base));
    assert.ok(await login('asha', 'asha123'), 'member can still sign in');
    assert.equal((await req('/api/device/heartbeat', { bearer: token, body: {} })).status, 200, 'phone is still paired');
    const phones = (await req('/api/phones', { cookie: await login('admin', ADMIN_PASSWORD) })).data;
    assert.ok(phones.some(p => p.name === 'Cloud phone'));
    assert.match(s.output(), /data: Upstash/);
    await s.stop();
  });

  test('health check and app download work without signing in', async () => {
    const s = await startServer();
    assert.deepEqual(await (await fetch(s.base + '/api/health')).json(), { ok: true });
    const apk = await fetch(s.base + '/otp-inbox.apk', { redirect: 'manual' });
    assert.ok(apk.status === 200 || (apk.status === 302 && apk.headers.get('location').includes('/releases/latest/download/otp-inbox.apk')));
    const company = await fetch(s.base + '/otp-inbox-company.apk', { redirect: 'manual' });
    assert.equal(company.status, 302);
    assert.ok(company.headers.get('location').endsWith('/releases/latest/download/otp-inbox-company.apk'));
    await s.stop();
  });
});

describe('staying signed in', () => {
  test('using the app renews an old session, so active people are never signed out', async () => {
    let s1 = await startServer();
    const { login } = client(s1.base);
    const cookie = await login('admin', ADMIN_PASSWORD);
    const token = cookie.split('=')[1];
    const file = path.join(s1.dataDir, 'sessions.json');
    await waitForFile(file, data => token in data);
    const fresh = await client(s1.base).req('/api/me', { cookie });
    assert.equal(fresh.headers.get('set-cookie'), null, 'a fresh session is not re-issued on every request');

    // Make the session 20 days old, then restart on the same data.
    const sessions = JSON.parse(fs.readFileSync(file, 'utf8'));
    sessions[token].expires = Date.now() + 10 * 86400e3;
    const dir = s1.dataDir;
    await s1.stop({ keepData: true });
    fs.writeFileSync(file, JSON.stringify(sessions));

    const s2 = await startServer({}, {}, dir);
    const r = await client(s2.base).req('/api/me', { cookie });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie') || '', /Max-Age=2592000/, 'cookie is renewed for another 30 days');
    await waitForFile(file, data => data[token]?.expires > Date.now() + 29 * 86400e3);
    await s2.stop();
  });
});
