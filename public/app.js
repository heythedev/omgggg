'use strict';

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];
let messages = [];
let waits = [];
let phones = [];
let me = null;
let stream = null;
let installPrompt = null;
let view = 'phones';
let currentPhoneId = null; // null on the "all phones" page
let source = '';

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('login required'); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter(c => c != null && c !== false));
  return node;
}

// ---------- screens ----------

function showLogin() {
  stream?.close();
  stream = null;
  me = null;
  $('#main').hidden = true;
  $('#login').hidden = false;
}

async function showMain() {
  $('#login').hidden = true;
  $('#main').hidden = false;
  $('#me').textContent = me.name;
  $('#admin-link').hidden = me.role !== 'admin';
  // Inside the Android app there's nothing to download.
  $('#get-android').hidden = navigator.userAgent.includes('; wv)');
  $('#notify').hidden = !('Notification' in window) || Notification.permission !== 'default';
  await refresh();
  route();
  connect();
}

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const form = new FormData(e.target);
  $('#login-error').textContent = '';
  try {
    me = await post('/api/login', { username: form.get('username'), password: form.get('password') });
    e.target.reset();
    showMain();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#account').addEventListener('click', e => {
  e.stopPropagation();
  $('#account-menu').hidden = !$('#account-menu').hidden;
});
document.addEventListener('click', () => { $('#account-menu').hidden = true; });

$('#logout').addEventListener('click', async () => {
  await post('/api/logout').catch(() => {});
  showLogin();
});

$('#change-password').addEventListener('click', () => {
  $('#password-error').textContent = '';
  $('#password-form').reset();
  $('#password-dialog').showModal();
});
$('#password-cancel').addEventListener('click', () => $('#password-dialog').close());
$('#password-form').addEventListener('submit', async e => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    await post('/api/me/password', { current: form.get('current'), next: form.get('next') });
    $('#password-dialog').close();
    toast('Password changed');
  } catch (err) {
    $('#password-error').textContent = err.message;
  }
});

// ---------- routing: #/ (phones), #/phone/<id>, #/all, #/admin ----------

function route() {
  if (!me) return;
  const [, page, id] = location.hash.split('/');
  view = page === 'phone' || page === 'all' ? 'phone' : page === 'admin' && me.role === 'admin' ? 'admin' : 'phones';
  currentPhoneId = page === 'phone' ? id : null;
  if (page === 'phone' && !phones.some(p => p.id === id)) { location.hash = '#/'; return; }

  $('#view-phones').hidden = view !== 'phones';
  $('#view-phone').hidden = view !== 'phone';
  $('#view-admin').hidden = view !== 'admin';
  $('#back').hidden = view === 'phones';
  window.scrollTo(0, 0);
  renderAll();
  if (view === 'admin') loadAdmin();
}
window.addEventListener('hashchange', route);
$('#back').addEventListener('click', () => { location.hash = '#/'; });

function renderAll() {
  if (view === 'phones') renderPhones();
  if (view === 'phone') { renderPhoneHead(); render(); renderWaits(); }
  if (view === 'admin') renderAdminPhones();
}

// ---------- data ----------

async function refresh() {
  applySync(await api('/api/sync'), false);
}

// Live updates normally arrive over the event stream. Some proxies (e.g. Cloudflare quick tunnels) hold
// that stream back, so whenever it hasn't delivered anything recently we poll /api/sync every 3 seconds.
let syncVersion = 0;
let streamSeen = 0;
const streamWorking = () => Date.now() - streamSeen < 45e3;

function applySync(data, announce) {
  syncVersion = data.v;
  if (!data.messages) return;
  const known = new Set(messages.map(m => m.id));
  const fresh = announce ? data.messages.filter(m => !known.has(m.id)) : [];
  messages = data.messages;
  waits = data.waits;
  phones = data.phones;
  renderAll();
  if (fresh.length && view === 'phone') render(fresh[0].id);
  fresh.slice(0, 3).forEach(alertNewMessage);
}

function setLive(ok, how) {
  $('#status').classList.toggle('live', ok);
  $('#status').title = ok ? `Live (${how})` : 'Reconnecting…';
}

setInterval(async () => {
  if (!me || streamWorking()) return;
  try {
    applySync(await api(`/api/sync?v=${syncVersion}`), true);
    setLive(true, 'checking every 3 s');
  } catch {
    setLive(false);
  }
}, 3000);

function connect() {
  stream?.close();
  stream = new EventSource('/api/stream');
  const seen = () => { streamSeen = Date.now(); setLive(true, 'instant'); };
  stream.onopen = () => { refresh().catch(() => {}); };
  stream.onerror = () => {
    streamSeen = 0;
    // A 401 closes the stream for good; check whether we were signed out.
    if (stream.readyState === EventSource.CLOSED) api('/api/me').then(connect, () => {});
  };
  for (const ev of ['hello', 'ping', 'sms', 'update', 'phones', 'waits', 'reset']) stream.addEventListener(ev, seen);
  stream.addEventListener('sms', e => {
    const msg = JSON.parse(e.data);
    if (messages.some(m => m.id === msg.id)) return;
    messages.unshift(msg);
    if (view === 'phone') render(msg.id); else renderAll();
    alertNewMessage(msg);
  });
  stream.addEventListener('update', e => {
    const msg = JSON.parse(e.data);
    const i = messages.findIndex(m => m.id === msg.id);
    if (i >= 0) { messages[i] = msg; renderAll(); }
  });
  stream.addEventListener('phones', e => { phones = JSON.parse(e.data); renderAll(); });
  stream.addEventListener('waits', e => { waits = JSON.parse(e.data); if (view === 'phone') renderWaits(); else renderAll(); });
  stream.addEventListener('reset', () => refresh().catch(() => {}));
}

// ---------- helpers ----------

function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleString();
}

function clock(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const phoneById = id => phones.find(p => p.id === id);
const isMine = m => m.assignedToId === me?.id;

// Same phone always gets the same colour so people can tell phones apart at a glance.
function phoneColor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `line-${h % 6}`;
}

function phoneChip(id) {
  const p = phoneById(id);
  return el('span', { class: `chip line ${phoneColor(id)}`, title: p?.numbers || '' }, `📱 ${p?.name || 'Removed phone'}`);
}

function sourceChip(m) {
  const wa = m.source !== 'sms';
  return el('span', { class: `chip source ${wa ? 'wa' : 'sms'}` }, wa ? 'WhatsApp' : 'SMS');
}

// ---------- home: phone cards ----------

function renderPhones() {
  const fresh = m => Date.now() - m.receivedAt < 10 * 60e3;
  const cards = phones.map(p => {
    const mine = messages.filter(m => m.phoneId === p.id);
    const latestCode = mine.find(m => m.otp);
    const forMe = mine.filter(m => isMine(m) && !m.usedBy && fresh(m)).length;
    const waiting = waits.filter(w => w.phoneId === p.id).length;
    return el('a', { class: `card phone-card ${phoneColor(p.id)}-edge`, href: `#/phone/${p.id}` },
      el('div', { class: 'phone-top' },
        el('span', { class: `dot ${p.online ? 'on' : 'off'}`, title: p.online ? 'Online' : 'Offline' }),
        el('strong', { class: 'phone-name' }, p.name),
        forMe ? el('span', { class: 'badge' }, `${forMe} for you`) : null),
      el('div', { class: 'muted phone-num' }, p.numbers || 'No number added'),
      latestCode
        ? el('div', { class: 'phone-latest' },
            el('span', { class: 'mini-code' }, latestCode.otp),
            el('span', { class: 'muted' }, ` ${latestCode.source === 'sms' ? 'SMS' : 'WhatsApp'} · ${latestCode.from} · ${timeAgo(latestCode.receivedAt)}`))
        : el('div', { class: 'muted phone-latest' }, 'No codes yet'),
      el('div', { class: 'muted small-text' },
        `${mine.length} message${mine.length === 1 ? '' : 's'}`,
        waiting ? ` · ${waiting} waiting` : '',
        ` · ${p.online ? 'online' : p.lastSeen ? `last seen ${timeAgo(p.lastSeen)}` : 'never connected'}`),
    );
  });

  const all = el('a', { class: 'card phone-card all-card', href: '#/all' },
    el('div', { class: 'phone-top' }, el('strong', { class: 'phone-name' }, 'All phones')),
    el('div', { class: 'muted' }, `${messages.length} messages from ${phones.length} phone${phones.length === 1 ? '' : 's'}`));

  const empty = !phones.length
    ? el('div', { class: 'card empty-card' }, me.role === 'admin'
        ? el('span', {}, 'No phones yet. ', el('a', { href: '#/admin' }, 'Add your first phone'), ' in ⚙ Manage.')
        : 'No phones yet. Ask your admin to add the company phones.')
    : null;

  $('#phone-grid').replaceChildren(...cards, phones.length > 1 ? all : '', empty || '');
}

// ---------- one phone ----------

function renderPhoneHead() {
  const p = phoneById(currentPhoneId);
  if (!p) {
    $('#phone-head').replaceChildren(el('h2', {}, 'All phones'));
    return;
  }
  const st = p.status || {};
  const warnings = [];
  if (p.paired && st.sms === false) warnings.push('SMS permission is off on this phone');
  if (p.paired && st.notifications === false) warnings.push('Notification access is off, so WhatsApp codes won\'t arrive');
  if (!p.online) warnings.push(p.lastSeen ? `Phone last seen ${timeAgo(p.lastSeen)}. Check it's on and has internet.` : 'This phone has never connected');
  $('#phone-head').replaceChildren(
    el('div', { class: 'phone-title' },
      el('span', { class: `dot ${p.online ? 'on' : 'off'}` }),
      el('h2', {}, p.name),
      st.battery != null ? el('span', { class: 'muted' }, `🔋 ${st.battery}%`) : null),
    el('div', { class: 'muted' }, p.numbers || ''),
    ...warnings.map(w => el('div', { class: 'warn-line' }, '⚠ ', w)),
  );
}

$$('.tab').forEach(t => t.addEventListener('click', () => {
  source = t.dataset.source;
  $$('.tab').forEach(x => x.classList.toggle('active', x === t));
  render();
}));
$('#search').addEventListener('input', () => render());
$('#only-mine').addEventListener('change', () => render());

function render(highlightId) {
  if (view !== 'phone') return;
  const q = $('#search').value.trim().toLowerCase();
  const onlyMine = $('#only-mine').checked;
  const here = messages.filter(m => !currentPhoneId || m.phoneId === currentPhoneId);
  const shown = here.filter(m =>
    (!source || (source === 'sms' ? m.source === 'sms' : m.source !== 'sms')) &&
    (!q || m.from.toLowerCase().includes(q) || m.text.toLowerCase().includes(q)) &&
    (!onlyMine || isMine(m) || m.usedById === me?.id));
  $('#empty').hidden = shown.length > 0;
  $('#list').replaceChildren(...shown.map(m => card(m, m.id === highlightId)));

  const senders = [...new Set(here.map(m => m.from).filter(f => f !== 'Unknown'))].slice(0, 20);
  $('#services').replaceChildren(...senders.map(s => el('option', { value: s })));
}

function card(m, isNew) {
  const fresh = Date.now() - m.receivedAt < 10 * 60e3;
  const mine = isMine(m);
  return el('article', { class: `card msg${isNew ? ' new' : ''}${fresh ? '' : ' old'}${mine ? ' mine' : ''}` },
    m.assignedTo
      ? el('div', { class: `owner${mine ? ' you' : ''}` },
          mine ? '★ This code is for you' : `For ${m.assignedTo}`,
          mine ? el('button', { class: 'ghost small', onclick: () => post(`/api/messages/${m.id}/unassign`).catch(err => toast(err.message)) }, 'Not mine') : null)
      : null,
    el('div', { class: 'meta' },
      el('span', { class: 'from', title: 'Sender' }, m.from),
      sourceChip(m),
      currentPhoneId ? null : phoneChip(m.phoneId),
      m.sim ? el('span', { class: 'chip' }, `SIM ${m.sim}`) : null,
      el('time', { datetime: new Date(m.receivedAt).toISOString(), title: new Date(m.receivedAt).toLocaleString() },
        `${clock(m.receivedAt)} · ${timeAgo(m.receivedAt)}`),
    ),
    m.otp
      ? el('button', { class: 'otp', title: 'Copy code', onclick: () => copyCode(m) },
          el('span', { class: 'code' }, m.otp), el('span', { class: 'hint' }, 'Tap to copy'))
      : null,
    el('p', { class: 'text' }, m.text),
    el('div', { class: 'foot' },
      m.usedBy
        ? el('span', { class: 'used' }, `✓ Copied by ${m.usedBy} · ${timeAgo(m.usedAt)}`)
        : el('span', { class: 'muted' }, 'Not used yet'),
      el('button', { class: 'ghost small', onclick: () => copyText(m.text) }, 'Copy full text'),
    ),
  );
}

setInterval(() => { if (!$('#main').hidden) renderAll(); }, 30e3);

// ---------- "I need a code" requests ----------

$('#wait-form').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const { wait, ahead } = await post('/api/waits', { service: $('#service').value, phoneId: currentPhoneId || '' });
    $('#service').value = '';
    const where = wait.phoneId ? ` on ${phoneById(wait.phoneId)?.name}` : '';
    toast(ahead.length
      ? `${ahead.join(', ')} asked first. Their code arrives first, so wait a moment before requesting yours.`
      : `Go ahead and request it. The next ${wait.service ? wait.service + ' ' : ''}code${where} will be marked for you.`, 5000);
  } catch (err) {
    toast(err.message);
  }
});

function renderWaits() {
  if (view !== 'phone') return;
  const live = waits.filter(w => w.expires > Date.now() &&
    (!currentPhoneId || !w.phoneId || w.phoneId === currentPhoneId));
  $('#waits').replaceChildren(...live.map(w => {
    const mine = w.userId === me?.id;
    const secs = Math.floor((Date.now() - w.since) / 1000);
    return el('div', { class: `wait${mine ? ' mine' : ''}` },
      el('span', { class: 'pulse' }),
      el('span', {}, el('strong', {}, mine ? 'You' : w.name), ` ${mine ? 'are' : 'is'} waiting for `,
        el('strong', {}, w.service || 'any code'), ' on ', w.phoneId ? phoneChip(w.phoneId) : el('strong', {}, 'any phone')),
      el('span', { class: 'muted' }, `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`),
      mine ? el('button', { type: 'button', class: 'ghost small', onclick: () => post(`/api/waits/${w.id}/cancel`).catch(err => toast(err.message)) }, 'Cancel') : null,
    );
  }));
}

setInterval(() => { if (view === 'phone' && waits.length) renderWaits(); }, 1000);

// ---------- admin ----------

async function loadAdmin() {
  try {
    renderAdminUsers(await api('/api/admin/users'));
  } catch (err) {
    toast(err.message);
  }
}

function renderAdminPhones() {
  $('#admin-phones').replaceChildren(...phones.map(p => el('div', { class: 'card admin-row' },
    el('div', { class: 'admin-main' },
      el('div', {}, el('span', { class: `dot ${p.online ? 'on' : 'off'}` }), ' ', el('strong', {}, p.name), ' ',
        el('span', { class: 'muted' }, p.numbers)),
      el('div', { class: 'muted small-text' },
        p.paired ? `Paired${p.status?.model ? ` · ${p.status.model}` : ''}` : p.legacy ? 'Connected with a forwarder app' : 'Not paired yet',
        ' · ', p.lastSeen ? `last seen ${timeAgo(p.lastSeen)}` : 'never connected')),
    el('div', { class: 'admin-actions' },
      el('button', { class: 'ghost small', onclick: () => editPhone(p) }, 'Edit'),
      el('button', { class: 'ghost small', onclick: () => pairPhone(p) }, p.paired ? 'Re-pair' : 'Pairing code'),
      el('button', { class: 'ghost small danger', onclick: () => deletePhone(p) }, 'Delete')),
  )));

  // The pairing box turns into a confirmation as soon as that phone connects.
  const waiting = pairingPhoneId && phoneById(pairingPhoneId);
  if (waiting?.paired) {
    pairingPhoneId = null;
    $('#pair-box').replaceChildren(
      el('strong', {}, `✓ ${waiting.name} is connected`),
      el('p', { class: 'muted small-text' }, 'Its SMS and WhatsApp codes now appear on its page. Check that the app\'s checklist is all green on the phone.'),
      el('button', { class: 'ghost small', onclick: () => { $('#pair-box').hidden = true; } }, 'Done'),
    );
  }
}

let pairingPhoneId = null;

function showPairCode(phone, code, minutes) {
  pairingPhoneId = phone.id;
  const box = $('#pair-box');
  box.hidden = false;
  box.replaceChildren(
    el('strong', {}, `Connect "${phone.name}"`),
    el('ol', {},
      el('li', {}, 'On that phone, install the OTP Inbox app: ', el('a', { href: '/otp-inbox.apk' }, `${location.origin}/otp-inbox.apk`)),
      el('li', {}, 'Open it and enter the server address below.'),
      el('li', {}, 'Tap ⋮ (top right) → ', el('strong', {}, 'Company phone setup'), ', enter the pairing code and tap Connect.'),
    ),
    el('div', { class: 'pair-fields' },
      el('div', {}, el('span', { class: 'muted' }, 'Server'), el('code', {}, location.origin)),
      el('div', {}, el('span', { class: 'muted' }, 'Pairing code'), el('code', { class: 'pair-code' }, code))),
    el('p', { class: 'muted small-text' }, `The code works once and expires in ${minutes} minutes. This box updates when the phone connects.`),
    el('button', { class: 'ghost small', onclick: () => { box.hidden = true; pairingPhoneId = null; } }, 'Close'),
  );
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

$('#add-phone').addEventListener('submit', async e => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    const { phone, pairCode, pairMinutes } = await post('/api/admin/phones', { name: form.get('name'), numbers: form.get('numbers') });
    e.target.reset();
    showPairCode(phone, pairCode, pairMinutes);
  } catch (err) { toast(err.message); }
});

async function editPhone(p) {
  const name = prompt('Phone name', p.name);
  if (name == null) return;
  const numbers = prompt('Number(s) on this phone', p.numbers);
  if (numbers == null) return;
  await post(`/api/admin/phones/${p.id}`, { name, numbers }).catch(err => toast(err.message));
}

async function pairPhone(p) {
  if (p.paired && !confirm(`Re-pairing disconnects the device currently connected as "${p.name}". Continue?`)) return;
  try {
    const { phone, pairCode, pairMinutes } = await post(`/api/admin/phones/${p.id}/pair`);
    showPairCode(phone, pairCode, pairMinutes);
  } catch (err) { toast(err.message); }
}

async function deletePhone(p) {
  if (!confirm(`Delete "${p.name}" and all its messages?`)) return;
  await post(`/api/admin/phones/${p.id}/delete`).catch(err => toast(err.message));
}

function renderAdminUsers(users) {
  $('#admin-users').replaceChildren(...users.map(u => el('div', { class: 'card admin-row' },
    el('div', { class: 'admin-main' },
      el('div', {}, el('strong', {}, u.name), ' ', el('span', { class: 'muted' }, `@${u.username}`), ' ',
        u.role === 'admin' ? el('span', { class: 'chip' }, 'Admin') : null,
        u.id === me.id ? el('span', { class: 'muted small-text' }, ' (you)') : null)),
    el('div', { class: 'admin-actions' },
      el('button', { class: 'ghost small', onclick: () => resetPassword(u) }, 'Reset password'),
      u.id !== me.id
        ? el('button', { class: 'ghost small', onclick: () => setRole(u, u.role === 'admin' ? 'member' : 'admin') },
            u.role === 'admin' ? 'Make member' : 'Make admin')
        : null,
      u.id !== me.id ? el('button', { class: 'ghost small danger', onclick: () => deleteUser(u) }, 'Delete') : null),
  )));
}

$('#add-user').addEventListener('submit', async e => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    const user = await post('/api/admin/users', Object.fromEntries(form));
    e.target.reset();
    toast(`Added ${user.name}. They sign in as "${user.username}".`, 4000);
    loadAdmin();
  } catch (err) { toast(err.message); }
});

async function resetPassword(u) {
  const password = prompt(`New password for ${u.name} (6+ characters)`);
  if (!password) return;
  try {
    await post(`/api/admin/users/${u.id}`, { password });
    toast(`Password changed for ${u.name}`);
  } catch (err) { toast(err.message); }
}

async function setRole(u, role) {
  try { await post(`/api/admin/users/${u.id}`, { role }); loadAdmin(); } catch (err) { toast(err.message); }
}

async function deleteUser(u) {
  if (!confirm(`Delete ${u.name}'s account? They will be signed out everywhere.`)) return;
  try { await post(`/api/admin/users/${u.id}/delete`); loadAdmin(); } catch (err) { toast(err.message); }
}

// ---------- actions ----------

async function copyCode(m) {
  if (m.assignedTo && !isMine(m) &&
      !confirm(`This code was requested by ${m.assignedTo}. Copy it anyway?`)) return;
  await copyText(m.otp, `Code ${m.otp} copied`);
  post(`/api/messages/${m.id}/use`).catch(() => {});
}

async function copyText(text, note = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = el('textarea', {}, text);
    document.body.append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
  toast(note);
}

let toastTimer;
function toast(text, ms = 1800) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------- alerts ----------

function beep() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch {}
}

function alertNewMessage(m) {
  // Codes someone else requested don't need to interrupt you.
  if (m.assignedToId && !isMine(m)) return;
  const mine = isMine(m);
  const phone = phoneById(m.phoneId)?.name || '';
  beep();
  if (mine) toast(`Your code from ${m.from} (${phone}): ${m.otp}`, 4000);
  if (document.hidden) {
    document.title = m.otp ? `(${m.otp}) OTP Inbox` : '(new) OTP Inbox';
  }
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    const n = new Notification(m.otp ? `${mine ? 'Your code' : 'Code'} ${m.otp} · ${m.from}` : `Message from ${m.from}`, {
      body: `${phone}: ${m.text}`.slice(0, 180),
      icon: '/icon-192.png',
      tag: m.id,
    });
    n.onclick = () => { window.focus(); location.hash = `#/phone/${m.phoneId}`; n.close(); };
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) document.title = 'OTP Inbox';
});

$('#notify').addEventListener('click', async () => {
  const result = await Notification.requestPermission();
  $('#notify').hidden = result !== 'default';
  if (result === 'granted') toast('Desktop alerts enabled');
});

// ---------- install as app ----------

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  $('#install').hidden = false;
});
$('#install').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('#install').hidden = true;
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ---------- start ----------

api('/api/me').then(user => { me = user; showMain(); }, () => {});
