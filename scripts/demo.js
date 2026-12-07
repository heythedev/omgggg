'use strict';
// Demo mode: runs OTP Inbox on its own port with throwaway data — four company phones, an admin and two
// team members — and simulated phones that keep sending SMS / WhatsApp codes. Your real data is untouched.
// Run with: npm run demo   (then open http://localhost:3100)

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = Number(process.env.DEMO_PORT) || 3100;
const BASE = `http://localhost:${PORT}`;
const EVERY_MS = Number(process.env.DEMO_EVERY_MS) || 20000;
const ACCOUNTS = [
  { name: 'Admin', username: 'admin', password: 'demo-admin', role: 'admin' },
  { name: 'Asha Rao', username: 'asha', password: 'demo-asha', role: 'member' },
  { name: 'Bilal Khan', username: 'bilal', password: 'demo-bilal', role: 'member' },
];
const PHONES = [
  { name: 'Sales phone', numbers: '+91 98765 11111 / +91 98765 11112', model: 'Samsung Galaxy A15', battery: 82, sms: true, notifications: true, sims: ['1', '2'] },
  { name: 'Accounts phone', numbers: '+91 90000 22222', model: 'Redmi 13', battery: 47, sms: true, notifications: false, sims: ['1'] },
  { name: 'Support phone', numbers: '+91 99887 76655', model: 'Moto G54', battery: 11, sms: true, notifications: true, sims: ['1'] },
  { name: 'Delivery phone', numbers: '+91 91234 56789', model: 'Nokia G42', offline: true },
];
const SERVICES = [
  ['VM-HDFCBK', 'sms', c => `OTP for NetBanking login is ${c}. Valid for 5 mins. Do not share it with anyone.`],
  ['AX-AMAZON', 'sms', c => `${c} is your Amazon OTP. Do not share it with anyone.`],
  ['VK-FLPKRT', 'sms', c => `${c} is the OTP for your Flipkart login. Valid for 10 minutes.`],
  ['JM-ICICIB', 'sms', c => `Dear Customer, ${c} is your OTP for the transaction of Rs 2,499.00. Valid for 3 mins.`],
  ['G-Google', 'sms', c => `G-${c} is your Google verification code.`],
  ['Swiggy', 'whatsapp', c => `${c} is your Swiggy verification code.`],
  ['Zomato', 'whatsapp', c => `Your Zomato login code is ${c.slice(0, 4)}. It expires in 10 minutes.`],
  ['Blinkit', 'whatsapp_business', c => `Your Blinkit OTP is ${c}. Do not share it.`],
  ['JD-AIRTEL', 'sms', () => 'Your bill of Rs 499 is due on 15 Dec. Pay via the Airtel Thanks app.'],
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = (body, headers = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const pick = list => list[Math.floor(Math.random() * list.length)];
const code = () => String(Math.floor(100000 + Math.random() * 900000));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'otp-inbox-demo-'));
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, SECURE_COOKIE: 'false', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: ACCOUNTS[0].password },
    stdio: 'inherit',
  });
  const stop = () => { server.kill(); try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {} process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await sleep(100); } }

  const login = async (u, p) => (await fetch(BASE + '/api/login', json({ username: u, password: p }))).headers.get('set-cookie').split(';')[0];
  const admin = await login('admin', ACCOUNTS[0].password);
  for (const a of ACCOUNTS.slice(1)) await fetch(BASE + '/api/admin/users', json(a, { cookie: admin }));
  const cookies = { admin, asha: await login('asha', 'demo-asha'), bilal: await login('bilal', 'demo-bilal') };

  const phones = [];
  for (const p of PHONES) {
    const r = await (await fetch(BASE + '/api/admin/phones', json({ name: p.name, numbers: p.numbers }, { cookie: admin }))).json();
    const device = { ...p, id: r.phone.id };
    if (!p.offline) {
      device.token = (await (await fetch(BASE + '/api/device/pair', json({ code: r.pairCode, model: p.model }))).json()).token;
    }
    phones.push(device);
  }
  const online = phones.filter(p => p.token);
  const heartbeat = p => fetch(BASE + '/api/device/heartbeat', json({ battery: p.battery, sms: p.sms, notifications: p.notifications, model: p.model, appVersion: '1.2' }, { authorization: 'Bearer ' + p.token }));
  const send = (p, [from, source, text], c = code()) => fetch(BASE + '/api/device/messages',
    json({ source: p.notifications === false && source !== 'sms' ? 'sms' : source, from, text: text(c), sim: pick(p.sims) }, { authorization: 'Bearer ' + p.token }));
  await Promise.all(online.map(heartbeat));

  // A realistic starting state: some history, a code for each member, and someone waiting.
  for (const s of SERVICES) await send(pick(online), s);
  await fetch(BASE + '/api/waits', json({ service: 'HDFC', phoneId: phones[0].id }, { cookie: cookies.admin }));
  await send(phones[0], SERVICES[0]);
  await fetch(BASE + '/api/waits', json({ service: 'Amazon', phoneId: phones[1].id }, { cookie: cookies.asha }));
  await send(phones[1], SERVICES[1]);
  await fetch(BASE + '/api/waits', json({ service: 'Flipkart', phoneId: phones[0].id }, { cookie: cookies.bilal }));

  console.log(`\nOTP Inbox demo is running: ${BASE}`);
  for (const a of ACCOUNTS) console.log(`  ${a.role.padEnd(6)}  ${a.username.padEnd(6)}  password: ${a.password}`);
  console.log(`Simulated phones send a new message every ${EVERY_MS / 1000} s. Press Ctrl+C to stop.\n`);

  setInterval(() => online.forEach(heartbeat), 5 * 60e3).unref();
  setInterval(() => send(pick(online), pick(SERVICES)).catch(() => {}), EVERY_MS);
})().catch(err => { console.error(err); process.exit(1); });
