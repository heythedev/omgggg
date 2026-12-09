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

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- persistence ----------
// Data lives in JSON files in DATA_DIR. Hosts without a permanent disk (e.g. Render's free plan) can also
// keep it in an Upstash Redis database: set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.

const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const useRedis = Boolean(REDIS_URL && REDIS_TOKEN);
const redisKey = name => encodeURIComponent(`otpinbox:${name}`);

async function redis(command, body) {
  const res = await fetch(`${REDIS_URL}/${command}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    body,
  });
  if (!res.ok) throw new Error(`Upstash answered ${res.status}`);
  return (await res.json()).result;
}

function loadLocal(name, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8')); } catch { return fallback; }
}

async function loadJson(name, fallback) {
  if (useRedis) {
    const raw = await redis(`get/${redisKey(name)}`);
    if (raw != null) return JSON.parse(raw);
  }
  return loadLocal(name, fallback);
}

// Remote writes for the same file are chained, so an older value can never overwrite a newer one.
const remoteChains = {};
function writeRemote(name, json) {
  if (!useRedis) return Promise.resolve();
  remoteChains[name] = (remoteChains[name] || Promise.resolve())
    .then(() => redis(`set/${redisKey(name)}`, json))
    .catch(err => console.error(`Could not save ${name} to Upstash: ${err.message}`));
  return remoteChains[name];
}

// Writes are batched (200 ms) so a burst of changes costs one write; pending ones are flushed on shutdown.
const saveTimers = {};
const pendingSaves = {};
function saveJson(name, value) {
  clearTimeout(saveTimers[name]);
  pendingSaves[name] = value;
  saveTimers[name] = setTimeout(() => {
    delete pendingSaves[name];
    const json = JSON.stringify(value);
    const file = path.join(DATA_DIR, name);
    fs.writeFile(file + '.tmp', json, err => {
      if (!err) fs.rename(file + '.tmp', file, () => {});
    });
    writeRemote(name, json);
  }, 200);
}

async function flushSaves() {
  for (const [name, value] of Object.entries(pendingSaves)) {
    clearTimeout(saveTimers[name]);
    const json = JSON.stringify(value);
    const file = path.join(DATA_DIR, name);
    fs.writeFileSync(file + '.tmp', json);
    fs.renameSync(file + '.tmp', file);
    writeRemote(name, json);
    delete pendingSaves[name];
  }
  await Promise.all(Object.values(remoteChains));
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { flushSaves().finally(() => process.exit(0)); });
}

let messages = [];
let users = [];
let phones = [];
let sessions = new Map();

async function loadState() {
  messages = await loadJson('messages.json', []);
  users = await loadJson('users.json', []);
  phones = await loadJson('phones.json', []);
  sessions = new Map(Object.entries(await loadJson('sessions.json', {})).filter(([, x]) => x.userId));
}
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
function ensureAdmin() {
  if (users.length) return;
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
  lastSmsAt: p.lastSmsAt || 0,
  lastWhatsAppAt: p.lastWhatsAppAt || 0,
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
  const dup = messages.find(m => m.phoneId === phone.id && m.source === source && m.text === text &&
    (source === 'sms' || m.from === from) && Date.now() - m.receivedAt < 120e3);
  if (dup) return null;
  // When this phone last forwarded a real SMS / WhatsApp message (shown on its page to spot problems).
  if (from !== 'OTP Inbox test') {
    if (source === 'sms') phone.lastSmsAt = Date.now();
    else phone.lastWhatsAppAt = Date.now();
  }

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

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Bodies over the limit are read to the end and thrown away, so the client still gets a proper 413
// instead of a dropped connection. Absurdly large ones (10x) are cut off.
function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit * 10) { req.destroy(); return; }
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => {
      if (size > limit) reject(new HttpError(413, 'Request too large'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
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

const sessionCookie = token => `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}` +
  (SECURE_COOKIE ? '; Secure' : '');

// Sessions slide: anyone who uses the app at least once a month is never signed out.
function getUser(req, res) {
  const token = parseCookies(req).sid;
  const s = sessions.get(token);
  if (!s || s.expires < Date.now()) return null;
  const user = users.find(u => u.id === s.userId) || null;
  if (user && res && s.expires - Date.now() < (SESSION_DAYS - 1) * 86400e3) {
    s.expires = Date.now() + SESSION_DAYS * 86400e3;
    saveSessions();
    res.setHeader('Set-Cookie', sessionCookie(token));
  }
  return user;
}

// Forwarded-for headers are only believed when the connection comes from this machine, i.e. through a
// local proxy such as cloudflared or nginx. Anyone connecting directly could otherwise fake their IP.
// TRUST_PROXY=true/false overrides this.
function clientIp(req) {
  const direct = req.socket.remoteAddress || '';
  const trust = process.env.TRUST_PROXY ? process.env.TRUST_PROXY === 'true'
    : ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(direct);
  if (!trust) return direct;
  // Cloudflare overwrites CF-Connecting-IP itself; in X-Forwarded-For only the last hop (our proxy's) is reliable.
  const forwarded = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop();
  return String(forwarded || direct).trim();
}

// Only failed attempts count, so a whole office signing in from one internet connection is never blocked.
// Limits: 10 failures per account per IP, and 50 per IP across all accounts, within 15 minutes.
const failures = new Map();
const WINDOW_MS = 15 * 60e3;
function failureCount(key) {
  const f = failures.get(key);
  return f && f.reset > Date.now() ? f.count : 0;
}
function recordFailure(key) {
  const f = failures.get(key);
  if (f && f.reset > Date.now()) f.count++;
  else failures.set(key, { count: 1, reset: Date.now() + WINDOW_MS });
}
setInterval(() => { for (const [k, f] of failures) if (f.reset < Date.now()) failures.delete(k); }, 60e3).unref();

// ---------- live updates (Server-Sent Events) ----------

// Some proxies (e.g. Cloudflare quick tunnels) hold streamed responses back entirely, so browsers also poll
// /api/sync with the last `version` they saw. Every change bumps the version; an unchanged poll is tiny.
const streams = new Set();
let version = 1;
function broadcast(event, data) {
  version++;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of streams) res.write(payload);
}
// A named event (not a comment) so the page can tell the stream is really getting through.
setInterval(() => { for (const res of streams) res.write('event: ping\ndata: {}\n\n'); }, 20e3).unref();

// ---------- phone-side endpoints ----------

async function handleDevice(req, res, p) {
  if (p === '/api/device/pair' && req.method === 'POST') {
    const key = 'pair:' + clientIp(req);
    if (failureCount(key) >= 10) return send(res, 429, { error: 'Too many wrong codes. Try again in 15 minutes.' });
    const body = await readJson(req, 4096);
    const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const phone = phones.find(ph => ph.pairCode && ph.pairExpires > Date.now() && safeEqual(ph.pairCode, code));
    if (!phone) {
      recordFailure(key);
      return send(res, 401, { error: 'Pairing code is wrong or expired. Ask your admin for a new one.' });
    }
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
    if (accepted) broadcastPhones(); // updates "last SMS / WhatsApp" on open pages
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
      smsApp: String(body.smsApp || '').slice(0, 80),
      // Android 15+: false while the OS hides codes from the app; null when the app can't tell (or is older).
      codesVisible: typeof body.codesVisible === 'boolean' ? body.codesVisible : null,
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

// Used when the username doesn't exist, so a wrong username takes as long as a wrong password.
const DUMMY_USER = hashPassword(crypto.randomBytes(8).toString('hex'));

async function handleLogin(req, res) {
  const { username, password } = await readJson(req, 4096);
  const name = String(username || '').trim().toLowerCase();
  const ip = clientIp(req);
  // The last key stops brute force from many (or forged) IPs: 30 failures locks that account for 15 minutes.
  const keys = [`login:${ip}`, `login:${ip}:${name}`, `login:any:${name}`];
  if (failureCount(keys[0]) >= 50 || failureCount(keys[1]) >= 10 || failureCount(keys[2]) >= 30) {
    return send(res, 429, { error: 'Too many wrong attempts. Try again in 15 minutes.' });
  }
  const user = users.find(u => u.username === name);
  // Copy-paste often adds stray spaces; they are never part of the password.
  const ok = checkPassword(user || DUMMY_USER, String(password || '').trim());
  if (!user || !password || !ok) {
    keys.forEach(recordFailure);
    return send(res, 401, { error: 'Wrong username or password' });
  }
  failures.delete(keys[1]);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, expires: Date.now() + SESSION_DAYS * 86400e3 });
  saveSessions();
  send(res, 200, publicUser(user), { 'Set-Cookie': sessionCookie(token) });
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

  if (p === '/api/health') return send(res, 200, { ok: true });
  if (p.startsWith('/api/device/')) return handleDevice(req, res, p);
  if (p === '/api/sms' && req.method === 'POST') return handleWebhook(req, res, url);
  if (p === '/api/login' && req.method === 'POST') return handleLogin(req, res);

  // Browser-only endpoints below: require a session and block cross-site form posts.
  const me = getUser(req, res);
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

  if (p === '/api/sync' && req.method === 'GET') {
    if (Number(url.searchParams.get('v')) === version) return send(res, 200, { v: version });
    return send(res, 200, { v: version, messages, waits, phones: phones.map(publicPhone) });
  }

  const action = p.match(/^\/api\/messages\/([\w-]+)\/(use|unassign)$/);
  if (action && req.method === 'POST') {
    const msg = messages.find(m => m.id === action[1]);
    if (!msg) return send(res, 404, { error: 'not found' });
    if (action[2] === 'use' && !msg.usedBy) {
      msg.usedBy = me.name;
      msg.usedById = me.id;
      msg.usedAt = Date.now();
    } else if (action[2] === 'unassign') {
      if (msg.assignedToId && msg.assignedToId !== me.id && me.role !== 'admin') {
        return send(res, 403, { error: `Only ${msg.assignedTo} or an admin can change this` });
      }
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
    const wait = waits.find(w => w.id === cancel[1]);
    if (wait && wait.userId !== me.id && me.role !== 'admin') {
      return send(res, 403, { error: `Only ${wait.name} or an admin can cancel this` });
    }
    waits = waits.filter(w => w !== wait);
    broadcast('waits', waits);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/stream' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      // no-transform stops proxies such as Cloudflare from compressing (and so holding back) the stream.
      'Cache-Control': 'no-store, no-transform',
      'Content-Encoding': 'identity',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write(`retry: 3000\n\nevent: hello\ndata: ${JSON.stringify({ v: version })}\n\n`);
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
    // The APKs aren't in the repo: when one isn't on disk, send phones to the latest GitHub build.
    if (err && (rel === '/otp-inbox.apk' || rel === '/otp-inbox-company.apk')) {
      // otp-inbox-company.apk was a separate build in 2.4; it's the same app again now.
      res.writeHead(302, { Location: process.env.APK_URL || 'https://github.com/heythedev/omgggg/releases/latest/download/otp-inbox.apk' });
      return res.end();
    }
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
    if (err instanceof HttpError) {
      if (!res.headersSent) send(res, err.status, { error: err.message });
      return;
    }
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'server error' });
  }
});

(async () => {
  await loadState();
  ensureAdmin();
  server.listen(PORT, () => {
    prune();
    console.log(`OTP Inbox running on http://localhost:${PORT} (data: ${useRedis ? 'Upstash' : DATA_DIR})`);
  });
})().catch(err => {
  console.error('Could not start:', err.message);
  process.exit(1);
});
