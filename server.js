'use strict';
// OTP Inbox — company phones forward their SMS and WhatsApp messages here, and the team reads them live.
// Zero dependencies: needs only Node.js 20.12+.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}

const PORT = Number(process.env.PORT) || 3000;
const WEBHOOK_KEY = process.env.WEBHOOK_KEY || '';
const RETENTION_HOURS = Number(process.env.RETENTION_HOURS) || 24;
const SESSION_DAYS = Number(process.env.SESSION_DAYS) || 30;
const WAIT_MINUTES = Number(process.env.WAIT_MINUTES) || 5;
const SECURE_COOKIE = process.env.SECURE_COOKIE !== 'false';
const PAIR_MINUTES = 30;

const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- persistence ----------

function loadJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8')); } catch { return fallback; }
}

const saveTimers = {};
function saveJson(name, value) {
  clearTimeout(saveTimers[name]);
  saveTimers[name] = setTimeout(() => {
    const file = path.join(DATA_DIR, name);
    fs.writeFile(file + '.tmp', JSON.stringify(value), err => {
      if (!err) fs.rename(file + '.tmp', file, () => {});
    });
  }, 200);
}

let messages = loadJson('messages.json', []);
let users = loadJson('users.json', []);
let phones = loadJson('phones.json', []);
const sessions = new Map(Object.entries(loadJson('sessions.json', {})).filter(([, s]) => s.userId));
const saveMessages = () => saveJson('messages.json', messages);
const saveUsers = () => saveJson('users.json', users);
const savePhones = () => saveJson('phones.json', phones);
const saveSessions = () => saveJson('sessions.json', Object.fromEntries(sessions));

// People who said "I'm requesting a code now". The next OTP that arrives is assigned to the
// most specific matching request, so simultaneous codes don't get mixed up.
let waits = [];

function prune() {
  const cutoff = Date.now() - RETENTION_HOURS * 3600e3;
  const before = messages.length;
  messages = messages.filter(m => m.receivedAt >= cutoff);
  if (messages.length !== before) { saveMessages(); broadcast('reset', null); }

  const waitCount = waits.length;
  waits = waits.filter(w => w.expires > Date.now());
  if (waits.length !== waitCount) broadcast('waits', waits);

  let changed = false;
  for (const [token, s] of sessions) if (s.expires < Date.now()) { sessions.delete(token); changed = true; }
  if (changed) saveSessions();
}
setInterval(prune, 15e3).unref();

// ---------- users ----------

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(String(password), salt, 32).toString('hex') };
}

function checkPassword(user, password) {
  const hash = crypto.scryptSync(String(password), user.salt, 32);
  return crypto.timingSafeEqual(hash, Buffer.from(user.hash, 'hex'));
}

const publicUser = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, createdAt: u.createdAt });

function createUser({ username, name, password, role }) {
  const user = {
    id: crypto.randomUUID(),
    username: String(username).trim().toLowerCase(),
    name: String(name || username).trim().slice(0, 40),
    role: role === 'admin' ? 'admin' : 'member',
    createdAt: Date.now(),
    ...hashPassword(password),
  };
  users.push(user);
  saveUsers();
  return user;
}

// First start: create the admin account from .env (or a random password printed to the console).
if (!users.length) {
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
  createUser({ username: process.env.ADMIN_USERNAME || 'admin', name: 'Admin', password, role: 'admin' });
  console.log(`Created admin account "${users[0].username}"` +
    (process.env.ADMIN_PASSWORD ? ' (password from ADMIN_PASSWORD)' : ` with password: ${password}`));
}

function endSessionsOf(userId) {
  for (const [token, s] of sessions) if (s.userId === userId) sessions.delete(token);
  saveSessions();
  for (const res of streams) if (res.userId === userId) res.end();
}

// ---------- phones ----------

// The phone app checks in every ~15 minutes, but Android may delay that when the phone is idle.
const ONLINE_MS = 40 * 60e3;
const publicPhone = p => ({
  id: p.id,
  name: p.name,
  numbers: p.numbers || '',
  paired: Boolean(p.tokenHash),
  legacy: Boolean(p.legacy),
  lastSeen: p.lastSeen || 0,
  online: Boolean(p.lastSeen && Date.now() - p.lastSeen < ONLINE_MS),
  status: p.status || null,
});
const broadcastPhones = () => broadcast('phones', phones.map(publicPhone));

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newPairCode(phone) {
  const code = Array.from({ length: 8 }, () => PAIR_ALPHABET[crypto.randomInt(PAIR_ALPHABET.length)]).join('');
  phone.pairCode = code;
  phone.pairExpires = Date.now() + PAIR_MINUTES * 60e3;
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function phoneFromToken(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const h = sha256(token);
  return phones.find(p => p.tokenHash && safeEqual(p.tokenHash, h)) || null;
}

// ---------- messages ----------

const normalize = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// A request matches when its phone and service (if given) match the message. The most specific request wins
// (phone + service > one of them > neither); ties go to whoever asked first.
function assignToWaiter(msg) {
  if (!msg.otp) return;
  const hay = normalize(msg.from + ' ' + msg.text);
  const specificity = w => (w.phoneId ? 1 : 0) + (w.service ? 1 : 0);
  const [wait] = waits
    .filter(w => w.expires > Date.now() &&
      (!w.phoneId || w.phoneId === msg.phoneId) &&
      (!w.service || hay.includes(normalize(w.service))))
    .sort((a, b) => specificity(b) - specificity(a) || a.since - b.since);
  if (!wait) return;
  msg.assignedTo = wait.name;
  msg.assignedToId = wait.userId;
  waits = waits.filter(w => w !== wait);
  broadcast('waits', waits);
}

const SOURCES = { sms: 'SMS', whatsapp: 'WhatsApp', whatsapp_business: 'WhatsApp Business' };

function addMessage(phone, raw) {
  const text = String(raw.text || '').trim().slice(0, 2000);
  if (!text) return null;
  const source = SOURCES[raw.source] ? raw.source : 'sms';
  const from = String(raw.from || '').trim().slice(0, 80) || 'Unknown';
  // Android can post the same notification more than once; drop repeats within 2 minutes.
  const dup = messages.find(m => m.phoneId === phone.id && m.source === source && m.from === from &&
    m.text === text && Date.now() - m.receivedAt < 120e3);
  if (dup) return null;

  const msg = {
    id: crypto.randomUUID(),
    phoneId: phone.id,
    source,
    sim: String(raw.sim ?? '').match(/\d+/)?.[0] || '',
    from,
    text,
    otp: extractOtp(text),
    receivedAt: Date.now(),
    assignedTo: null,
    assignedToId: null,
    usedBy: null,
    usedAt: null,
  };
  assignToWaiter(msg);
  messages.unshift(msg);
  messages.length = Math.min(messages.length, 3000);
  saveMessages();
  broadcast('sms', msg);
  console.log(`[${phone.name}] ${SOURCES[source]} from ${from}${msg.otp ? ' (OTP detected)' : ''}` +
    `${msg.assignedTo ? ` -> ${msg.assignedTo}` : ''}`);
  return msg;
}

function touchPhone(phone, status) {
  const wasOnline = publicPhone(phone).online;
  phone.lastSeen = Date.now();
  if (status) phone.status = status;
  savePhones();
  if (!wasOnline || status) broadcastPhones();
}

// ---------- helpers ----------

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Picks the most likely one-time code: 4–8 digits (or "123-456"), closest to a keyword like "OTP"/"code".
// Only messages mentioning such a keyword count. Amounts ("Rs 5000"), years and card endings ("XX1234")
// are pushed down or skipped.
function extractOtp(text) {
  const kw = text.search(/otp|code|pin\b|verif|passcode|password|token|one[- ]?time|कोड|ओटीपी|код|رمز/i);
  const found = [...text.matchAll(/(?<![\dA-Za-z]|\d[.,])(\d{3}[- ]\d{3}|\d{4,8})(?!\d|[.,]\d)/g)].map(m => {
    const code = m[1].replace(/\D/g, '');
    const before = text.slice(Math.max(0, m.index - 5), m.index);
    let score = kw >= 0 ? Math.abs(m.index - kw) : 0;
    if (/(rs\.?|inr|usd|\$|₹|€|£|aed|sar)\s*$/i.test(before)) score += 1000;
    if (/^(19|20)\d\d$/.test(code)) score += 500;
    if (code.length !== 6) score += 20;
    return { code, score };
  });
  if (kw < 0 || !found.length) return null;
  found.sort((a, b) => a.score - b.score);
  return found[0].code;
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseBody(raw, contentType = '') {
  if (contentType.includes('application/json')) {
    try { return JSON.parse(raw) || {}; } catch { return {}; }
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  try { return JSON.parse(raw) || {}; } catch { return { text: raw }; }
}

const readJson = async (req, limit) => parseBody(await readBody(req, limit), 'application/json');

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function getUser(req) {
  const s = sessions.get(parseCookies(req).sid);
  if (!s || s.expires < Date.now()) return null;
  return users.find(u => u.id === s.userId) || null;
}

function clientIp(req) {
  return (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .toString().split(',')[0].trim();
}

const attempts = new Map();
function tooManyAttempts(key) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < now) { attempts.set(key, { count: 1, reset: now + 15 * 60e3 }); return false; }
  return ++a.count > 10;
}

// ---------- live updates (Server-Sent Events) ----------

const streams = new Set();
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of streams) res.write(payload);
}
setInterval(() => { for (const res of streams) res.write(': ping\n\n'); }, 25e3).unref();

// ---------- phone-side endpoints ----------

async function handleDevice(req, res, p) {
  if (p === '/api/device/pair' && req.method === 'POST') {
    if (tooManyAttempts('pair:' + clientIp(req))) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
    const body = await readJson(req, 4096);
    const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const phone = phones.find(ph => ph.pairCode && ph.pairExpires > Date.now() && safeEqual(ph.pairCode, code));
    if (!phone) return send(res, 401, { error: 'Pairing code is wrong or expired. Ask your admin for a new one.' });
    const token = crypto.randomBytes(32).toString('hex');
    phone.tokenHash = sha256(token);
    phone.pairCode = null;
    phone.pairExpires = 0;
    touchPhone(phone, { model: String(body.model || '').slice(0, 60) });
    console.log(`[${phone.name}] paired (${body.model || 'unknown device'})`);
    return send(res, 200, { token, phone: publicPhone(phone) });
  }

  const phone = phoneFromToken(req);
  if (!phone) return send(res, 401, { error: 'This phone is not paired (or was unpaired by an admin).' });

  if (p === '/api/device/messages' && req.method === 'POST') {
    const body = await readJson(req);
    const list = Array.isArray(body.messages) ? body.messages : [body];
    const accepted = list.slice(0, 200).map(m => addMessage(phone, m)).filter(Boolean).length;
    touchPhone(phone);
    return send(res, 200, { ok: true, accepted });
  }

  if (p === '/api/device/heartbeat' && req.method === 'POST') {
    const body = await readJson(req, 4096);
    touchPhone(phone, {
      model: String(body.model || phone.status?.model || '').slice(0, 60),
      battery: Number.isFinite(body.battery) ? body.battery : null,
      sms: Boolean(body.sms),
      notifications: Boolean(body.notifications),
      appVersion: String(body.appVersion || '').slice(0, 20),
    });
    return send(res, 200, { ok: true, phone: publicPhone(phone) });
  }

  send(res, 404, { error: 'not found' });
}

// Older setup: generic "SMS to URL" forwarder apps post here with the shared WEBHOOK_KEY and &phone=Name.
async function handleWebhook(req, res, url) {
  if (!WEBHOOK_KEY) return send(res, 404, { error: 'not found' });
  const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const key = url.searchParams.get('key') || req.headers['x-webhook-key'] || auth;
  if (!key || !safeEqual(key, WEBHOOK_KEY)) return send(res, 401, { error: 'bad key' });

  const body = parseBody(await readBody(req), req.headers['content-type']);
  const pick = (...names) => {
    for (const n of names) if (body[n] != null && String(body[n]).trim()) return String(body[n]).trim();
    return '';
  };
  const text = pick('text', 'message', 'body', 'content', 'msg', 'sms');
  if (!text) return send(res, 400, { error: 'no message text' });

  const name = String(url.searchParams.get('phone') || req.headers['x-phone-name'] || 'Phone').trim().slice(0, 40);
  let phone = phones.find(ph => ph.name.toLowerCase() === name.toLowerCase());
  if (!phone) {
    phone = { id: crypto.randomUUID(), name, numbers: '', legacy: true, createdAt: Date.now() };
    phones.push(phone);
  }
  touchPhone(phone);
  addMessage(phone, {
    source: url.searchParams.get('source') || 'sms',
    from: pick('from', 'sender', 'phone', 'number', 'originatingAddress', 'address', 'title'),
    text,
    sim: pick('sim', 'simSlot'),
  });
  send(res, 200, { ok: true });
}

// ---------- browser endpoints ----------

async function handleLogin(req, res) {
  if (tooManyAttempts('login:' + clientIp(req))) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
  const { username, password } = await readJson(req, 4096);
  const user = users.find(u => u.username === String(username || '').trim().toLowerCase());
  // Copy-paste often adds stray spaces; they are never part of the password.
  if (!user || !password || !checkPassword(user, String(password).trim())) {
    return send(res, 401, { error: 'Wrong username or password' });
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, expires: Date.now() + SESSION_DAYS * 86400e3 });
  saveSessions();
  const cookie = `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}` +
    (SECURE_COOKIE ? '; Secure' : '');
  send(res, 200, publicUser(user), { 'Set-Cookie': cookie });
}

const USERNAME_RE = /^[a-z0-9._-]{2,32}$/;

async function handleAdmin(req, res, p, me) {
  if (p === '/api/admin/users' && req.method === 'GET') return send(res, 200, users.map(publicUser));

  if (p === '/api/admin/users' && req.method === 'POST') {
    const body = await readJson(req, 4096);
    const username = String(body.username || '').trim().toLowerCase();
    if (!USERNAME_RE.test(username)) return send(res, 400, { error: 'Username: 2–32 letters, numbers, dots or dashes' });
    if (users.some(u => u.username === username)) return send(res, 400, { error: 'That username is taken' });
    if (String(body.password || '').trim().length < 6) return send(res, 400, { error: 'Password must be at least 6 characters' });
    const user = createUser({ username, name: body.name, password: String(body.password).trim(), role: body.role });
    return send(res, 200, publicUser(user));
  }

  const userAction = p.match(/^\/api\/admin\/users\/([\w-]+)(\/delete)?$/);
  if (userAction && req.method === 'POST') {
    const user = users.find(u => u.id === userAction[1]);
    if (!user) return send(res, 404, { error: 'not found' });
    const admins = users.filter(u => u.role === 'admin');
    if (userAction[2]) {
      if (user.id === me.id) return send(res, 400, { error: "You can't delete your own account" });
      users = users.filter(u => u !== user);
      saveUsers();
      endSessionsOf(user.id);
      return send(res, 200, { ok: true });
    }
    const body = await readJson(req, 4096);
    if (body.name != null) user.name = String(body.name).trim().slice(0, 40) || user.name;
    if (body.role != null) {
      const role = body.role === 'admin' ? 'admin' : 'member';
      if (role === 'member' && user.role === 'admin' && admins.length === 1) {
        return send(res, 400, { error: 'There must be at least one admin' });
      }
      user.role = role;
    }
    if (body.password != null) {
      if (String(body.password).trim().length < 6) return send(res, 400, { error: 'Password must be at least 6 characters' });
      Object.assign(user, hashPassword(String(body.password).trim()));
      if (user.id !== me.id) endSessionsOf(user.id);
    }
    saveUsers();
    return send(res, 200, publicUser(user));
  }

  if (p === '/api/admin/phones' && req.method === 'POST') {
    const body = await readJson(req, 4096);
    const name = String(body.name || '').trim().slice(0, 40);
    if (!name) return send(res, 400, { error: 'Give the phone a name' });
    const phone = { id: crypto.randomUUID(), name, numbers: String(body.numbers || '').trim().slice(0, 80), createdAt: Date.now() };
    const pairCode = newPairCode(phone);
    phones.push(phone);
    savePhones();
    broadcastPhones();
    return send(res, 200, { phone: publicPhone(phone), pairCode, pairMinutes: PAIR_MINUTES });
  }

  const phoneAction = p.match(/^\/api\/admin\/phones\/([\w-]+)(\/pair|\/delete)?$/);
  if (phoneAction && req.method === 'POST') {
    const phone = phones.find(ph => ph.id === phoneAction[1]);
    if (!phone) return send(res, 404, { error: 'not found' });
    if (phoneAction[2] === '/delete') {
      phones = phones.filter(ph => ph !== phone);
      messages = messages.filter(m => m.phoneId !== phone.id);
      waits = waits.filter(w => w.phoneId !== phone.id);
      savePhones(); saveMessages();
      broadcastPhones(); broadcast('reset', null);
      return send(res, 200, { ok: true });
    }
    if (phoneAction[2] === '/pair') {
      // A new code also unpairs whatever device was using this phone entry before.
      phone.tokenHash = null;
      phone.legacy = false;
      const pairCode = newPairCode(phone);
      savePhones();
      broadcastPhones();
      return send(res, 200, { phone: publicPhone(phone), pairCode, pairMinutes: PAIR_MINUTES });
    }
    const body = await readJson(req, 4096);
    if (body.name != null) phone.name = String(body.name).trim().slice(0, 40) || phone.name;
    if (body.numbers != null) phone.numbers = String(body.numbers).trim().slice(0, 80);
    savePhones();
    broadcastPhones();
    return send(res, 200, publicPhone(phone));
  }

  send(res, 404, { error: 'not found' });
}

async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p.startsWith('/api/device/')) return handleDevice(req, res, p);
  if (p === '/api/sms' && req.method === 'POST') return handleWebhook(req, res, url);
  if (p === '/api/login' && req.method === 'POST') return handleLogin(req, res);

  // Browser-only endpoints below: require a session and block cross-site form posts.
  const me = getUser(req);
  if (!me) return send(res, 401, { error: 'login required' });
  if (req.method === 'POST' && !(req.headers['content-type'] || '').includes('application/json')) {
    return send(res, 415, { error: 'json required' });
  }

  if (p.startsWith('/api/admin/')) {
    if (me.role !== 'admin') return send(res, 403, { error: 'Admins only' });
    return handleAdmin(req, res, p, me);
  }

  if (p === '/api/me' && req.method === 'GET') {
    return send(res, 200, { ...publicUser(me), retentionHours: RETENTION_HOURS, waitMinutes: WAIT_MINUTES });
  }

  if (p === '/api/me/password' && req.method === 'POST') {
    const body = await readJson(req, 4096);
    if (!checkPassword(me, String(body.current || '').trim())) return send(res, 400, { error: 'Current password is wrong' });
    if (String(body.next || '').trim().length < 6) return send(res, 400, { error: 'New password must be at least 6 characters' });
    Object.assign(me, hashPassword(String(body.next).trim()));
    saveUsers();
    return send(res, 200, { ok: true });
  }

  if (p === '/api/logout' && req.method === 'POST') {
    sessions.delete(parseCookies(req).sid);
    saveSessions();
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
  }

  if (p === '/api/phones' && req.method === 'GET') return send(res, 200, phones.map(publicPhone));
  if (p === '/api/messages' && req.method === 'GET') return send(res, 200, messages);
  if (p === '/api/waits' && req.method === 'GET') return send(res, 200, waits);

  const action = p.match(/^\/api\/messages\/([\w-]+)\/(use|unassign)$/);
  if (action && req.method === 'POST') {
    const msg = messages.find(m => m.id === action[1]);
    if (!msg) return send(res, 404, { error: 'not found' });
    if (action[2] === 'use' && !msg.usedBy) {
      msg.usedBy = me.name;
      msg.usedById = me.id;
      msg.usedAt = Date.now();
    } else if (action[2] === 'unassign') {
      msg.assignedTo = null;
      msg.assignedToId = null;
    }
    saveMessages();
    broadcast('update', msg);
    return send(res, 200, msg);
  }

  if (p === '/api/waits' && req.method === 'POST') {
    const body = await readJson(req, 4096);
    const svc = String(body.service || '').trim().slice(0, 40);
    const phoneId = phones.some(ph => ph.id === body.phoneId) ? body.phoneId : '';
    const overlaps = (a, b, eq) => !a || !b || eq(a, b);
    const sameSvc = (a, b) => normalize(a) === normalize(b);
    const same = (a, b) => a === b;
    // Re-requesting the same thing just restarts your timer.
    waits = waits.filter(w => !(w.userId === me.id && sameSvc(w.service, svc) && w.phoneId === phoneId));
    // Anyone already waiting whose code could be confused with this one.
    const others = waits.filter(w => overlaps(w.service, svc, sameSvc) && overlaps(w.phoneId, phoneId, same));
    const wait = {
      id: crypto.randomUUID(),
      userId: me.id,
      name: me.name,
      service: svc,
      phoneId,
      since: Date.now(),
      expires: Date.now() + WAIT_MINUTES * 60e3,
    };
    waits.push(wait);
    broadcast('waits', waits);
    return send(res, 200, { wait, ahead: others.map(w => w.name) });
  }

  const cancel = p.match(/^\/api\/waits\/([\w-]+)\/cancel$/);
  if (cancel && req.method === 'POST') {
    waits = waits.filter(w => w.id !== cancel[1]);
    broadcast('waits', waits);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/stream' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');
    res.userId = me.id;
    streams.add(res);
    req.on('close', () => streams.delete(res));
    return;
  }

  send(res, 404, { error: 'not found' });
}

// ---------- static files ----------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.apk': 'application/vnd.android.package-archive',
};

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");

  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (req.method === 'GET') serveStatic(req, res, url);
    else send(res, 405, 'method not allowed');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'server error' });
  }
});

server.listen(PORT, () => {
  prune();
  console.log(`OTP Inbox running on http://localhost:${PORT}`);
});
