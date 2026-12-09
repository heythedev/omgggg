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
let currentPhoneId = null; // null on the "all messages" page
let source = '';
let adminTab = 'phones';
let adminUsers = [];
// Inside the Android app, the native side exposes a small bridge (company phone setup etc.).
const android = window.OtpInboxAndroid || null;

// ---------- icons (inline SVG, 24x24 stroke) ----------

const ICONS = {
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
  sms: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
  whatsapp: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  settings: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  battery: '<rect x="2" y="7" width="16" height="10" rx="2"/><path d="M22 11v2M6 11v2"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 3.1a4 4 0 0 1 0 7.8M22 21a7 7 0 0 0-5-6.7"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M9.9 4.2A10 10 0 0 1 12 4c6.5 0 10 8 10 8a17 17 0 0 1-2.2 3.2M6.6 6.6A17 17 0 0 0 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.4-1.6M2 2l20 20M14.1 14.1a3 3 0 0 1-4.2-4.2"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  wifi: '<path d="M5 12.6a10 10 0 0 1 14 0M8.5 16.1a5 5 0 0 1 7 0M2 8.8a15 15 0 0 1 20 0M12 20h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  dice: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 8h.01M16 8h.01M12 12h.01M8 16h.01M16 16h.01"/>',
};

function ic(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

// Static markup uses <span data-icon="name"> placeholders.
function hydrateIcons(root = document) {
  for (const n of root.querySelectorAll('[data-icon]')) {
    if (n.querySelector(':scope > svg.icon')) continue;
    if (n.tagName === 'SPAN' && !n.className && !n.textContent.trim()) n.replaceWith(ic(n.dataset.icon));
    else n.prepend(ic(n.dataset.icon));
  }
}

// ---------- tiny DOM + API helpers ----------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style') for (const [p, val] of Object.entries(v)) node.style.setProperty(p, val);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter(c => c != null && c !== false));
  return node;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('login required'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}
const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) });

// ---------- formatting ----------

function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}
const clock = ts => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// "739215" -> [739][215]; shown with a visual gap but copied without one.
function codeGroups(code) {
  const n = code.length;
  const sizes = n === 6 ? [3, 3] : n === 8 ? [4, 4] : n === 7 ? [3, 4] : [n];
  let i = 0;
  return sizes.map(size => el('span', {}, code.slice(i, (i += size))));
}

const AVATAR_COLORS = ['#2563eb', '#7c3aed', '#db2777', '#ea580c', '#0d9488', '#16a34a', '#0891b2', '#4f46e5', '#b45309', '#be123c'];
function hash(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}
function initials(name) {
  // Indian SMS headers look like "VM-HDFCBK": use the part after the prefix.
  const clean = String(name || '?').replace(/^[A-Z]{2}-(?=[A-Z0-9])/, '').trim();
  if (/^[+\d\s()-]+$/.test(clean)) return '#';
  const words = clean.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : clean.slice(0, 2);
  return letters.toUpperCase();
}
const avatar = (name, cls = '') =>
  el('span', { class: `avatar ${cls}`, style: { '--av': AVATAR_COLORS[hash(name) % AVATAR_COLORS.length] }, 'aria-hidden': 'true' }, initials(name));

const phoneById = id => phones.find(p => p.id === id);
const isMine = m => m.assignedToId === me?.id;
const isFresh = m => Date.now() - m.receivedAt < 10 * 60e3;
const phoneColor = id => {
  const i = phones.findIndex(p => p.id === id);
  return `line-${(i >= 0 ? i : hash(id)) % 6}`;
};

function phoneChip(id) {
  const p = phoneById(id);
  return el('span', { class: `chip line ${phoneColor(id)}`, title: p?.numbers || '' }, ic('phone'), p?.name || 'Removed phone');
}
function sourceChip(m) {
  const wa = m.source !== 'sms';
  return el('span', { class: `chip ${wa ? 'wa' : 'sms'}` }, ic(wa ? 'whatsapp' : 'sms'), wa ? (m.source === 'whatsapp_business' ? 'WhatsApp Business' : 'WhatsApp') : 'SMS');
}

// ---------- toast ----------

let toastTimer;
function toast(text, opts = {}) {
  if (typeof opts === 'number') opts = { ms: opts };
  const { kind = 'info', ms = 2200 } = opts;
  const t = $('#toast');
  t.className = `toast ${kind}`;
  $('#toast .ti').replaceChildren(ic({ success: 'check', error: 'alert', code: 'star', info: 'info' }[kind] || 'info'));
  $('#toast .tt').textContent = text;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------- modal (replaces the browser's confirm/prompt) ----------

const modal = $('#modal');

function openModal({ icon, tone = '', title, text, body = [], submit, submitKind = '', cancel = 'Cancel', onSubmit, onClose }) {
  const error = el('p', { class: 'form-error', role: 'alert' });
  const submitBtn = submit ? el('button', { type: 'submit', class: `btn ${submitKind}` }, submit) : null;
  const bodyBox = el('div', { class: 'modal-body' }, ...body);
  const form = el('form', { class: 'modal-form' },
    el('div', { class: 'modal-head' },
      icon ? el('span', { class: `mi ${tone}` }, ic(icon)) : null,
      el('div', {}, el('h2', {}, title), text ? el('p', {}, text) : null)),
    body.length ? bodyBox : null,
    error,
    el('div', { class: 'modal-foot' },
      cancel ? el('button', { type: 'button', class: 'btn secondary', onclick: () => close(false) }, cancel) : null,
      submitBtn));

  let settled = false;
  let resolve;
  const done = new Promise(r => { resolve = r; });
  function close(result) {
    if (settled) return;
    settled = true;
    modal.onclose = null;
    if (modal.open) modal.close();
    resolve(result);
    onClose?.(result);
  }
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!onSubmit) return close(true);
    error.textContent = '';
    if (submitBtn) submitBtn.disabled = true;
    try {
      const result = await onSubmit(new FormData(form), { form, error });
      if (result !== false) close(result ?? true);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
  modal.replaceChildren(form);
  // The close event fires asynchronously, so a previous dialog's close can arrive after this one opened.
  modal.onclose = () => { if (!modal.open) close(false); };
  modal.onclick = e => { if (e.target === modal) close(false); };
  modal.showModal();
  form.querySelector('input:not([type=hidden])')?.focus();
  return { close, done, form, body: bodyBox, setTitle: t => { form.querySelector('h2').textContent = t; } };
}

const confirmBox = opts => openModal({ submit: 'Confirm', ...opts }).done;

const field = (label, inputEl, hint) => el('label', { class: 'field' }, el('span', {}, label), inputEl, hint ? el('span', { class: 'muted small' }, hint) : null);
const input = attrs => el('input', { class: 'input', autocomplete: 'off', ...attrs });

function randomPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const s = [...bytes].map(b => alphabet[b % alphabet.length]).join('');
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
function passwordField(name, label) {
  const inp = input({ name, required: true, minlength: '6', placeholder: '6+ characters', autocapitalize: 'off', spellcheck: 'false' });
  const gen = el('button', { type: 'button', class: 'btn secondary sm', onclick: () => { inp.value = randomPassword(); inp.focus(); } }, ic('dice'), 'Generate');
  return el('label', { class: 'field' }, el('span', {}, label), el('div', { class: 'request-row' }, inp, gen));
}

// ---------- screens ----------

function showLogin() {
  stream?.close();
  stream = null;
  me = null;
  if (modal.open) modal.close();
  $('#main').hidden = true;
  $('#login').hidden = false;
  document.title = 'Sign in · OTP Inbox';
}

async function showMain() {
  $('#login').hidden = true;
  $('#main').hidden = false;
  $('#me').textContent = me.name;
  $('#me-avatar').replaceWith(Object.assign(avatar(me.name, 'sm'), { id: 'me-avatar' }));
  $('#menu-avatar').replaceWith(Object.assign(avatar(me.name), { id: 'menu-avatar' }));
  $('#menu-name').textContent = me.name;
  $('#menu-role').textContent = `@${me.username} · ${me.role === 'admin' ? 'Admin' : 'Member'}`;
  $('#admin-link').hidden = $('#admin-menu-link').hidden = me.role !== 'admin';
  $('.sidebar-foot').hidden = me.role !== 'admin';
  // In the Android app the app is already installed; it offers company-phone setup instead.
  $('#get-android').hidden = Boolean(android) || navigator.userAgent.includes('; wv)');
  $('#phone-setup').hidden = $('#change-server').hidden = $('#app-update').hidden = !android;
  if (android?.appVersion) $('#app-update-label').textContent = `Check for updates (v${android.appVersion()})`;
  const thisPhone = android?.phoneName?.() || '';
  $('#phone-setup-label').textContent = thisPhone ? `This phone: ${thisPhone}` : 'Company phone setup';
  $('#notify').hidden = !('Notification' in window) || Notification.permission !== 'default';
  document.title = 'OTP Inbox';
  await refresh();
  route();
  connect();
}

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const form = new FormData(e.target);
  const btn = $('#login-submit');
  $('#login-error').textContent = '';
  if (!form.get('username') || !form.get('password')) {
    $('#login-error').textContent = 'Enter your username and password.';
    return;
  }
  btn.disabled = true;
  btn.replaceChildren(el('span', { class: 'spinner' }), 'Signing in…');
  try {
    me = await post('/api/login', { username: form.get('username'), password: form.get('password') });
    e.target.reset();
    showMain();
  } catch (err) {
    $('#login-error').textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.replaceChildren('Sign in');
  }
});

$('#reveal').addEventListener('click', () => {
  const pw = $('#login-form').elements.password;
  const show = pw.type === 'password';
  pw.type = show ? 'text' : 'password';
  $('#reveal').replaceChildren(ic(show ? 'eye-off' : 'eye'));
  $('#reveal').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

$('#account').addEventListener('click', e => {
  e.stopPropagation();
  $('#account-menu').hidden = !$('#account-menu').hidden;
});
document.addEventListener('click', e => { if (!e.target.closest('#account-menu')) $('#account-menu').hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#account-menu').hidden = true; });

$('#logout').addEventListener('click', async () => {
  $('#account-menu').hidden = true;
  await post('/api/logout').catch(() => {});
  location.hash = '#/';
  showLogin();
});

$('#phone-setup').addEventListener('click', () => {
  $('#account-menu').hidden = true;
  android?.openPhoneSetup();
});

$('#app-update').addEventListener('click', () => {
  $('#account-menu').hidden = true;
  android?.checkForUpdate?.();
});

$('#change-server').addEventListener('click', () => {
  $('#account-menu').hidden = true;
  android?.changeServer();
});

$('#change-password').addEventListener('click', () => {
  $('#account-menu').hidden = true;
  openModal({
    icon: 'key', title: 'Change your password', text: 'You stay signed in on this device.',
    body: [
      field('Current password', input({ name: 'current', type: 'password', required: true, autocomplete: 'current-password' })),
      field('New password', input({ name: 'next', type: 'password', required: true, minlength: '6', autocomplete: 'new-password' }), 'At least 6 characters.'),
    ],
    submit: 'Save password',
    onSubmit: async f => {
      await post('/api/me/password', { current: f.get('current'), next: f.get('next') });
      toast('Password changed', { kind: 'success' });
    },
  });
});

window.addEventListener('scroll', () => $('#topbar').classList.toggle('scrolled', window.scrollY > 4), { passive: true });

// ---------- routing: #/ (overview), #/phone/<id>, #/all, #/admin ----------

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
  if (!me) return;
  renderNav();
  if (view === 'phones') renderOverview();
  if (view === 'phone') { renderPhoneHead(); render(); renderWaits(); }
  if (view === 'admin') { renderAdminPhones(); updatePairModal(); }
  else updatePairModal();
}

// ---------- data + live updates ----------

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
  const pill = $('#status');
  pill.classList.toggle('live', ok);
  pill.title = ok ? `Live (${how})` : 'Reconnecting…';
  pill.querySelector('.label').textContent = ok ? 'Live' : 'Offline';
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
    renderAll();
    if (view === 'phone') render(msg.id);
    alertNewMessage(msg);
  });
  stream.addEventListener('update', e => {
    const msg = JSON.parse(e.data);
    const i = messages.findIndex(m => m.id === msg.id);
    if (i >= 0) { messages[i] = msg; renderAll(); }
  });
  stream.addEventListener('phones', e => { phones = JSON.parse(e.data); renderAll(); });
  stream.addEventListener('waits', e => { waits = JSON.parse(e.data); renderAll(); });
  stream.addEventListener('reset', () => refresh().catch(() => {}));
}

// ---------- sidebar ----------

function renderNav() {
  const unseenForMe = id => messages.filter(m => m.phoneId === id && isMine(m) && !m.usedBy && isFresh(m)).length;
  $('#phone-nav').replaceChildren(...(phones.length ? phones.map(p => {
    const forMe = unseenForMe(p.id);
    return el('a', { class: `nav-item nav-phone ${phoneColor(p.id)}${view === 'phone' && currentPhoneId === p.id ? ' active' : ''}`, href: `#/phone/${p.id}` },
      el('span', { class: 'phone-avatar sm' }, ic('phone')),
      el('span', { class: 'grow' }, el('span', { class: 'name' }, p.name), el('span', { class: 'num' }, p.numbers || (p.online ? 'Online' : 'Offline'))),
      forMe ? el('span', { class: 'badge', title: `${forMe} code(s) for you` }, String(forMe)) : el('span', { class: `dot ${p.online ? 'on' : 'off'}`, title: p.online ? 'Online' : 'Offline' }));
  }) : [el('div', { class: 'nav-empty' }, 'No phones yet')]));
  $('#nav-all-count').textContent = messages.length || '';
  for (const a of $$('.nav-item[data-nav]')) {
    const nav = a.dataset.nav;
    a.classList.toggle('active', (nav === 'home' && view === 'phones') || (nav === 'all' && view === 'phone' && !currentPhoneId) || (nav === 'admin' && view === 'admin'));
  }
}

// ---------- overview ----------

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function stat(iconName, tone, value, label) {
  return el('div', { class: 'card stat' }, el('span', { class: `si ${tone}` }, ic(iconName)), el('div', {}, el('strong', {}, String(value)), el('span', {}, label)));
}

function renderOverview() {
  $('#greeting').textContent = `${greeting()}, ${me.name.split(' ')[0]}`;
  const online = phones.filter(p => p.online).length;
  const codes = messages.filter(m => m.otp).length;
  const forMe = messages.filter(m => isMine(m) && !m.usedBy && isFresh(m)).length;
  $('#overview-sub').textContent = phones.length ? 'Pick a phone to see its SMS and WhatsApp codes.' : 'Let\'s connect your first company phone.';
  $('#stats').replaceChildren(
    stat('phone', 'green', `${online}/${phones.length}`, 'phones online'),
    stat('key', '', codes, 'codes in 24 h'),
    stat('star', 'amber', forMe, 'waiting for you'),
  );
  $('#stats').hidden = !phones.length;

  const cards = phones.map(p => {
    const mine = messages.filter(m => m.phoneId === p.id);
    const latest = mine.find(m => m.otp);
    const forMeHere = mine.filter(m => isMine(m) && !m.usedBy && isFresh(m)).length;
    const waiting = waits.filter(w => w.phoneId === p.id).length;
    const st = p.status || {};
    return el('a', { class: `card phone-card ${phoneColor(p.id)}`, href: `#/phone/${p.id}` },
      el('div', { class: 'pc-top' },
        el('span', { class: 'phone-avatar' }, ic('phone')),
        el('div', { class: 'grow' }, el('div', { class: 'pc-name' }, p.name), el('div', { class: 'pc-num' }, p.numbers || 'No number added')),
        forMeHere ? el('span', { class: 'chip brand' }, ic('star'), `${forMeHere} for you`)
          : el('span', { class: `chip ${p.online ? 'ok' : ''}` }, el('span', { class: `dot ${p.online ? 'on' : 'off'}` }), p.online ? 'Online' : 'Offline')),
      latest
        ? el('div', { class: 'pc-latest' },
            el('span', { class: 'code' }, ...codeGroups(latest.otp)),
            el('div', { class: 'meta' }, el('strong', {}, latest.from), `${latest.source === 'sms' ? 'SMS' : 'WhatsApp'} · ${timeAgo(latest.receivedAt)}`))
        : el('div', { class: 'pc-latest muted small' }, ic('inbox'), 'No codes yet'),
      el('div', { class: 'pc-foot' },
        el('span', {}, `${mine.length} message${mine.length === 1 ? '' : 's'}`),
        waiting ? el('span', {}, `· ${waiting} waiting`) : null,
        st.battery != null ? el('span', {}, `· ${st.battery}% battery`) : null,
        !p.online ? el('span', {}, `· ${p.lastSeen ? `seen ${timeAgo(p.lastSeen)}` : 'never connected'}`) : null,
        el('span', { class: 'open' }, 'Open', ic('chevron-right'))),
    );
  });

  const allCard = phones.length > 1 ? el('a', { class: 'card phone-card all', href: '#/all' },
    el('div', { class: 'pc-top' },
      el('span', { class: 'phone-avatar line-0' }, ic('inbox')),
      el('div', { class: 'grow' }, el('div', { class: 'pc-name' }, 'All messages'), el('div', { class: 'pc-num' }, `${messages.length} from ${phones.length} phones`))),
    el('div', { class: 'pc-foot' }, el('span', {}, 'Every phone in one list'), el('span', { class: 'open' }, 'Open', ic('chevron-right')))) : null;

  const empty = !phones.length ? el('div', { class: 'empty grid-span' },
    el('span', { class: 'ei' }, ic('phone')),
    el('h3', {}, 'No company phones yet'),
    el('p', {}, me.role === 'admin'
      ? 'Add a phone in ⚙ Manage, then install the OTP Inbox app on it with the pairing code. Its codes will show up here.'
      : 'Your admin hasn\'t connected any company phones yet. They\'ll appear here as soon as they do.'),
    me.role === 'admin' ? el('a', { class: 'btn', href: '#/admin' }, ic('plus'), 'Add your first phone') : null) : null;

  $('#phone-grid').replaceChildren(...cards, allCard || '', empty || '');
}

// ---------- one phone ----------

// Versions before 2.0 used the SMS broadcast, which many phones (e.g. Xiaomi) block.
const appOutdated = p => /^1./.test(p.status?.appVersion || '');
const lastSeenText = ts => (ts ? timeAgo(ts) : 'not yet');
// Android 15+ replaces codes with this text for apps it doesn't trust, until an admin allows it once.
const hiddenByAndroid = m => /^sensitive notification content hidden$/i.test((m.text || '').trim());
const FIX_COMMAND = 'adb shell appops set com.otpinbox.forwarder RECEIVE_SENSITIVE_NOTIFICATIONS allow';
function codesHidden(p) {
  if (p.status?.smsDirect) return false; // the company app reads SMS directly, so nothing is hidden
  const v = p.status?.codesVisible;
  if (typeof v === 'boolean') return !v;
  const lastSms = messages.find(m => m.phoneId === p.id && m.source === 'sms' && m.from !== 'OTP Inbox test');
  return Boolean(lastSms && hiddenByAndroid(lastSms));
}

function healthChips(p) {
  const st = p.status || {};
  const chips = [el('span', { class: `chip ${p.online ? 'ok' : 'bad'}` }, el('span', { class: `dot ${p.online ? 'on' : 'off'}` }),
    p.online ? 'Online' : p.lastSeen ? `Offline · seen ${timeAgo(p.lastSeen)}` : 'Never connected')];
  if (st.battery != null) chips.push(el('span', { class: `chip ${st.battery < 20 ? 'warn' : ''}` }, ic('battery'), `${st.battery}%`));
  if (p.paired) {
    chips.push(el('span', { class: `chip ${st.sms === false ? 'bad' : 'ok'}` }, ic('sms'), st.sms === false ? 'SMS off' : 'SMS on'));
    chips.push(el('span', { class: `chip ${st.notifications === false ? 'bad' : 'ok'}` }, ic('whatsapp'), st.notifications === false ? 'WhatsApp off' : 'WhatsApp on'));
  }
  if (st.model) chips.push(el('span', { class: 'chip' }, ic('phone'), st.model));
  if (st.appVersion) chips.push(el('span', { class: `chip ${appOutdated(p) ? 'bad' : ''}` }, `App ${st.appVersion}`));
  return chips;
}

function renderPhoneHead() {
  const p = phoneById(currentPhoneId);
  if (!p) {
    $('#phone-head').replaceChildren(el('div', { class: 'phone-hero' },
      el('span', { class: 'phone-avatar line-0' }, ic('inbox')),
      el('div', { class: 'grow' }, el('h1', {}, 'All messages'), el('div', { class: 'nums' }, `${messages.length} messages from ${phones.length} phone${phones.length === 1 ? '' : 's'}`))));
    $('#wait-hint').textContent = 'Tell the team first. The next code from that service, on any phone, is marked as yours.';
    return;
  }
  $('#wait-hint').textContent = `Tell the team first. The next code from that service on ${p.name} is marked as yours, so nobody uses it by mistake.`;
  const st = p.status || {};
  const warnings = [];
  if (p.paired && st.sms === false) warnings.push('SMS permission is off on this phone, so SMS codes won\'t arrive.');
  if (p.paired && st.notifications === false) warnings.push('Notification access is off, so WhatsApp codes won\'t arrive. Turn it on in the app on the phone.');
  if (!p.online) warnings.push(p.lastSeen ? `This phone was last seen ${timeAgo(p.lastSeen)}. Check it's switched on and has internet.` : 'This phone has never connected. Pair it from ⚙ Manage.');
  if (st.battery != null && st.battery < 15) warnings.push(`Battery is at ${st.battery}%. Please put the phone on charge.`);
  if (p.paired && codesHidden(p)) warnings.push(`Android is hiding codes from the app on this phone ("Sensitive notification content hidden"). Fix: install the company app on it from ${location.host}/otp-inbox-company.apk and tap Allow next to "Read SMS codes". Or once, from a computer with USB debugging on: double-click fix-phones.bat (or run ${FIX_COMMAND}).`);
  if (appOutdated(p)) warnings.push(`This phone runs an old version of the app (${st.appVersion}) that can't read SMS on many phones. Uninstall it and install the latest app from ${location.host}/otp-inbox.apk, then pair again.`);
  $('#phone-head').replaceChildren(
    el('div', { class: `phone-hero ${phoneColor(p.id)}` },
      el('span', { class: 'phone-avatar' }, ic('phone')),
      el('div', { class: 'grow' }, el('h1', {}, p.name), el('div', { class: 'nums' }, p.numbers || 'No number added'),
        p.paired ? el('div', { class: 'nums small' }, `Last SMS forwarded: ${lastSeenText(p.lastSmsAt)} · last WhatsApp: ${lastSeenText(p.lastWhatsAppAt)}`) : null),
      el('div', { class: 'health' }, ...healthChips(p))),
    warnings.length ? el('div', { class: 'alerts' }, ...warnings.map(w => el('div', { class: 'alert' }, ic('alert'), el('span', {}, w)))) : '',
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
  for (const n of $$('.tab .n')) {
    const s = n.dataset.count;
    n.textContent = here.filter(m => !s || (s === 'sms' ? m.source === 'sms' : m.source !== 'sms')).length || '';
  }
  const shown = here.filter(m =>
    (!source || (source === 'sms' ? m.source === 'sms' : m.source !== 'sms')) &&
    (!q || m.from.toLowerCase().includes(q) || m.text.toLowerCase().includes(q)) &&
    (!onlyMine || isMine(m) || m.usedById === me?.id));
  $('#empty').hidden = shown.length > 0;
  $('#empty-text').textContent = here.length
    ? 'No messages match these filters.'
    : 'No messages yet. New SMS and WhatsApp codes appear here instantly.';
  $('#list').replaceChildren(...shown.map(m => card(m, m.id === highlightId)));

  const senders = [...new Set(here.map(m => m.from).filter(f => f !== 'Unknown'))].slice(0, 20);
  $('#services').replaceChildren(...senders.map(s => el('option', { value: s })));
}

// Remembers which codes were just copied, so the "Copied" state survives re-renders.
const justCopied = new Map();
const wasJustCopied = id => Date.now() - (justCopied.get(id) || 0) < 3000;

function card(m, isNew) {
  const mine = isMine(m);
  const copied = wasJustCopied(m.id);
  const stale = m.otp && !isFresh(m);
  return el('article', { class: `card msg${isNew ? ' new' : ''}${isFresh(m) ? '' : ' old'}${mine ? ' mine' : ''}` },
    m.assignedTo
      ? el('div', { class: `owner${mine ? ' you' : ''}` },
          ic(mine ? 'star' : 'user'),
          mine ? 'This code is for you' : `Requested by ${m.assignedTo}`,
          mine ? el('button', { class: 'btn secondary sm', onclick: () => post(`/api/messages/${m.id}/unassign`).catch(err => toast(err.message, { kind: 'error' })) }, 'Not mine') : null)
      : null,
    el('div', { class: 'msg-body' },
      el('div', { class: 'msg-head' },
        avatar(m.from),
        el('div', { class: 'grow' },
          el('div', { class: 'msg-from', title: m.from }, m.from),
          el('div', { class: 'msg-tags' },
            sourceChip(m),
            currentPhoneId ? null : phoneChip(m.phoneId),
            m.sim ? el('span', { class: 'chip' }, `SIM ${m.sim}`) : null)),
        el('div', { class: 'msg-time', title: new Date(m.receivedAt).toLocaleString() },
          el('strong', {}, clock(m.receivedAt)), timeAgo(m.receivedAt))),
      m.otp
        ? el('button', { class: `otp${stale ? ' stale' : ''}${copied ? ' copied' : ''}`, title: 'Copy code', 'aria-label': `Copy code ${m.otp}`, onclick: e => copyCode(m, e.currentTarget) },
            el('span', { class: 'code' }, ...codeGroups(m.otp)),
            el('span', { class: 'copy' }, ic(copied ? 'check' : 'copy'), el('span', { class: 'label' }, copied ? 'Copied' : 'Copy')))
        : null,
      stale ? el('div', { class: 'stale-note' }, ic('clock'), 'Received over 10 minutes ago, so this code may have expired.') : null,
      el('p', { class: 'msg-text' }, m.text),
      hiddenByAndroid(m) ? el('div', { class: 'stale-note' }, ic('alert'), `Android hid this message from the app. Open ${phoneById(m.phoneId)?.name || 'the phone'} for the one-time fix.`) : null,
      el('div', { class: 'msg-foot' },
        m.usedBy
          ? el('span', { class: 'used' }, ic('check'), `Copied by ${m.usedBy} · ${timeAgo(m.usedAt)}`)
          : el('span', { class: 'muted' }, m.otp ? 'Not used yet' : ''),
        el('button', { class: 'btn ghost sm', onclick: () => copyText(m.text, 'Message copied') }, ic('copy'), 'Copy text'))),
  );
}

setInterval(() => { if (!$('#main').hidden && !modal.open) renderAll(); }, 30e3);

// ---------- "I need a code" ----------

$('#wait-form').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const { wait, ahead } = await post('/api/waits', { service: $('#service').value, phoneId: currentPhoneId || '' });
    $('#service').value = '';
    const where = wait.phoneId ? ` on ${phoneById(wait.phoneId)?.name}` : '';
    if (ahead.length) {
      toast(`${ahead.join(', ')} asked first. Wait for their code before requesting yours.`, { kind: 'info', ms: 5500 });
    } else {
      toast(`Go ahead and request it. The next ${wait.service ? wait.service + ' ' : ''}code${where} is yours.`, { kind: 'success', ms: 4500 });
    }
  } catch (err) {
    toast(err.message, { kind: 'error' });
  }
});

function renderWaits() {
  if (view !== 'phone') return;
  const live = waits.filter(w => w.expires > Date.now() &&
    (!currentPhoneId || !w.phoneId || w.phoneId === currentPhoneId));
  $('#waits').replaceChildren(...live.map(w => {
    const mine = w.userId === me?.id;
    const secs = Math.floor((Date.now() - w.since) / 1000);
    const left = Math.max(0, (w.expires - Date.now()) / (w.expires - w.since));
    return el('div', { class: `wait${mine ? ' mine' : ''}` },
      el('span', { class: 'pulse' }),
      el('span', { class: 'grow' }, el('strong', {}, mine ? 'You' : w.name), ` ${mine ? 'are' : 'is'} waiting for `,
        el('strong', {}, w.service || 'any code'), ' on ', w.phoneId ? phoneChip(w.phoneId) : el('strong', {}, 'any phone')),
      el('span', { class: 'timer', title: 'Time waiting' }, `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`),
      mine || me.role === 'admin'
        ? el('button', { type: 'button', class: 'btn ghost sm', onclick: () => post(`/api/waits/${w.id}/cancel`).catch(err => toast(err.message, { kind: 'error' })) }, ic('x'), 'Cancel')
        : null,
      el('span', { class: 'bar', style: { width: `${left * 100}%` } }),
    );
  }));
}

setInterval(() => { if (view === 'phone' && waits.length) renderWaits(); }, 1000);

// ---------- manage ----------

$$('[data-admin-tab]').forEach(b => b.addEventListener('click', () => {
  adminTab = b.dataset.adminTab;
  $$('[data-admin-tab]').forEach(x => x.classList.toggle('active', x === b));
  $('#admin-phones-panel').hidden = adminTab !== 'phones';
  $('#admin-team-panel').hidden = adminTab !== 'team';
}));

async function loadAdmin() {
  try {
    adminUsers = await api('/api/admin/users');
    renderAdminUsers();
  } catch (err) {
    toast(err.message, { kind: 'error' });
  }
}

function renderAdminPhones() {
  $('#admin-phones').replaceChildren(...(phones.length ? phones.map(p => {
    const st = p.status || {};
    const state = p.paired ? el('span', { class: 'chip ok' }, ic('check'), 'Paired')
      : p.legacy ? el('span', { class: 'chip' }, 'Forwarder app')
      : el('span', { class: 'chip warn' }, 'Not connected');
    return el('div', { class: `card admin-row ${phoneColor(p.id)}` },
      el('span', { class: 'phone-avatar' }, ic('phone')),
      el('div', { class: 'grow' },
        el('div', { class: 'title' }, p.name, state, el('span', { class: `dot ${p.online ? 'on' : 'off'}`, title: p.online ? 'Online' : 'Offline' })),
        el('div', { class: 'sub' },
          p.numbers || 'No number',
          st.model ? ` · ${st.model}` : '',
          st.appVersion ? ` · app ${st.appVersion}${appOutdated(p) ? ' (outdated)' : ''}` : '',
          p.paired ? ` · last SMS ${lastSeenText(p.lastSmsAt)}` : '',
          ` · ${p.lastSeen ? `last seen ${timeAgo(p.lastSeen)}` : 'never connected'}`)),
      el('div', { class: 'admin-actions' },
        el('button', { class: 'btn ghost sm', onclick: () => editPhone(p) }, ic('edit'), 'Edit'),
        el('button', { class: 'btn ghost sm', onclick: () => pairPhone(p) }, ic('refresh'), p.paired ? 'Re-pair' : 'Pairing code'),
        el('button', { class: 'btn danger-ghost sm', onclick: () => deletePhone(p) }, ic('trash'), 'Delete')),
    );
  }) : [el('div', { class: 'empty' }, el('span', { class: 'ei' }, ic('phone')), el('h3', {}, 'No phones yet'),
    el('p', {}, 'Add each company phone that receives OTPs. You\'ll get a one-time pairing code to connect it.'))]));
}

// Pairing: a modal with the code that turns into a success message the moment the phone connects.
let pairing = null;

function showPairCode(phone, code, minutes) {
  const serverBox = el('div', { class: 'copybox' }, el('code', {}, location.origin),
    el('button', { type: 'button', class: 'btn secondary sm', onclick: () => copyText(location.origin, 'Address copied') }, ic('copy'), 'Copy'));
  const codeBox = el('div', { class: 'copybox big' }, el('code', { class: 'pair-code' }, code),
    el('button', { type: 'button', class: 'btn secondary sm', onclick: () => copyText(code.replace('-', ''), 'Code copied') }, ic('copy'), 'Copy'));
  const m = openModal({
    icon: 'phone', title: `Connect “${phone.name}”`,
    text: `Do this on the company phone itself. The code works once and expires in ${minutes} minutes.`,
    body: [
      el('ol', { class: 'steps' },
        el('li', {}, el('span', {}, 'Install the company-phone app from ', el('a', { href: '/otp-inbox-company.apk' }, `${location.host}/otp-inbox-company.apk`))),
        el('li', {}, el('span', {}, 'Open it, tap ', el('strong', {}, 'This is a company phone'), ', enter the pairing code and tap Connect.')),
        el('li', {}, 'Turn on everything in the checklist that follows.')),
      el('div', { class: 'kv' }, el('span', {}, 'Server address'), serverBox),
      el('div', { class: 'kv' }, el('span', {}, 'Pairing code'), codeBox),
      el('div', { class: 'pair-wait' }, el('span', { class: 'spinner' }), 'Waiting for the phone to connect…'),
    ],
    cancel: 'Close',
    onClose: () => { pairing = null; },
  });
  pairing = { phoneId: phone.id, modal: m };
}

function updatePairModal() {
  if (!pairing) return;
  const p = phoneById(pairing.phoneId);
  if (!p?.paired) return;
  const { modal: m } = pairing;
  pairing = null;
  m.setTitle(`${p.name} is connected`);
  m.form.querySelector('.modal-head p').textContent = 'Its SMS and WhatsApp codes will now appear on its page.';
  m.form.querySelector('.modal-head .mi').className = 'mi ok';
  m.form.querySelector('.modal-head .mi').replaceChildren(ic('check'));
  m.body.replaceChildren(el('div', { class: 'pair-done' },
    el('span', { class: 'big-check' }, ic('check')),
    el('strong', { id: 'pair-done-text' }, `✓ ${p.name} is connected`),
    el('p', { class: 'muted small' }, 'On the phone, make sure every item in the app\'s checklist is green.')));
  m.form.querySelector('.modal-foot .btn').textContent = 'Done';
}

$('#add-phone-btn').addEventListener('click', () => {
  openModal({
    icon: 'plus', title: 'Add a company phone', text: 'Name it the way your team talks about it.',
    body: [
      field('Name', input({ name: 'name', required: true, maxlength: '40', placeholder: 'e.g. Sales phone' })),
      field('Number(s)', input({ name: 'numbers', maxlength: '80', placeholder: 'e.g. +91 98765 43210 / +91 90000 11111' }), 'Add both numbers for a dual-SIM phone.'),
    ],
    submit: 'Add phone',
    onSubmit: async f => {
      const { phone, pairCode, pairMinutes } = await post('/api/admin/phones', { name: f.get('name'), numbers: f.get('numbers') });
      setTimeout(() => showPairCode(phone, pairCode, pairMinutes));
    },
  });
});

function editPhone(p) {
  openModal({
    icon: 'edit', title: `Edit ${p.name}`,
    body: [
      field('Name', input({ name: 'name', required: true, maxlength: '40', value: p.name })),
      field('Number(s)', input({ name: 'numbers', maxlength: '80', value: p.numbers })),
    ],
    submit: 'Save changes',
    onSubmit: async f => {
      await post(`/api/admin/phones/${p.id}`, { name: f.get('name'), numbers: f.get('numbers') });
      toast('Phone updated', { kind: 'success' });
    },
  });
}

async function pairPhone(p) {
  if (p.paired && !(await confirmBox({
    icon: 'refresh', tone: 'danger', title: `Re-pair ${p.name}?`,
    text: 'The device currently connected as this phone will stop forwarding until it is paired again with the new code.',
    submit: 'Re-pair', submitKind: 'danger',
  }))) return;
  try {
    const { phone, pairCode, pairMinutes } = await post(`/api/admin/phones/${p.id}/pair`);
    showPairCode(phone, pairCode, pairMinutes);
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

async function deletePhone(p) {
  if (!(await confirmBox({
    icon: 'trash', tone: 'danger', title: `Delete ${p.name}?`,
    text: 'Its messages are deleted too, and the phone stops forwarding. This can\'t be undone.',
    submit: 'Delete phone', submitKind: 'danger',
  }))) return;
  try {
    await post(`/api/admin/phones/${p.id}/delete`);
    toast(`${p.name} deleted`, { kind: 'success' });
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

function renderAdminUsers() {
  $('#admin-users').replaceChildren(...adminUsers.map(u => el('div', { class: 'card admin-row' },
    avatar(u.name),
    el('div', { class: 'grow' },
      el('div', { class: 'title' }, u.name,
        u.role === 'admin' ? el('span', { class: 'chip brand' }, ic('shield'), 'Admin') : el('span', { class: 'chip' }, 'Member'),
        u.id === me.id ? el('span', { class: 'muted small' }, '(you)') : null),
      el('div', { class: 'sub' }, `@${u.username}`, u.createdAt ? ` · added ${new Date(u.createdAt).toLocaleDateString()}` : '')),
    el('div', { class: 'admin-actions' },
      el('button', { class: 'btn ghost sm', onclick: () => resetPassword(u) }, ic('key'), 'Reset password'),
      u.id !== me.id
        ? el('button', { class: 'btn ghost sm', onclick: () => setRole(u, u.role === 'admin' ? 'member' : 'admin') }, ic('shield'), u.role === 'admin' ? 'Make member' : 'Make admin')
        : null,
      u.id !== me.id ? el('button', { class: 'btn danger-ghost sm', onclick: () => deleteUser(u) }, ic('trash'), 'Delete') : null),
  )));
}

$('#add-user-btn').addEventListener('click', () => {
  openModal({
    icon: 'users', title: 'Add a team member', text: 'They sign in with this username and password. Share them privately.',
    body: [
      field('Full name', input({ name: 'name', required: true, maxlength: '40', placeholder: 'e.g. Asha Rao' })),
      field('Username', input({ name: 'username', required: true, maxlength: '32', placeholder: 'e.g. asha', autocapitalize: 'off', spellcheck: 'false' }), 'Letters, numbers, dots or dashes.'),
      passwordField('password', 'Password'),
      field('Role', el('select', { class: 'input', name: 'role' }, el('option', { value: 'member' }, 'Member: sees codes'), el('option', { value: 'admin' }, 'Admin: also manages phones and team'))),
    ],
    submit: 'Add member',
    onSubmit: async f => {
      const user = await post('/api/admin/users', Object.fromEntries(f));
      toast(`Added ${user.name}. They sign in as “${user.username}”.`, { kind: 'success', ms: 4000 });
      loadAdmin();
    },
  });
});

function resetPassword(u) {
  openModal({
    icon: 'key', title: `Reset ${u.name}'s password`,
    text: u.id === me.id ? 'You stay signed in on this device.' : 'They will be signed out everywhere and need the new password.',
    body: [passwordField('password', 'New password')],
    submit: 'Reset password',
    onSubmit: async f => {
      await post(`/api/admin/users/${u.id}`, { password: f.get('password') });
      toast(`Password changed for ${u.name}`, { kind: 'success' });
    },
  });
}

async function setRole(u, role) {
  try {
    await post(`/api/admin/users/${u.id}`, { role });
    toast(`${u.name} is now ${role === 'admin' ? 'an admin' : 'a member'}`, { kind: 'success' });
    loadAdmin();
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

async function deleteUser(u) {
  if (!(await confirmBox({
    icon: 'trash', tone: 'danger', title: `Delete ${u.name}'s account?`,
    text: 'They are signed out everywhere and can no longer see any codes.',
    submit: 'Delete account', submitKind: 'danger',
  }))) return;
  try {
    await post(`/api/admin/users/${u.id}/delete`);
    toast(`${u.name} removed`, { kind: 'success' });
    loadAdmin();
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

// ---------- copying ----------

async function copyCode(m, button) {
  if (m.assignedTo && !isMine(m) && !(await confirmBox({
    icon: 'alert', title: 'This code isn\'t yours',
    text: `It was requested by ${m.assignedTo}. Copy it anyway?`,
    submit: 'Copy anyway',
  }))) return;
  await copyText(m.otp, `Code ${m.otp} copied`);
  justCopied.set(m.id, Date.now());
  if (button?.isConnected) {
    button.classList.add('copied');
    button.querySelector('.copy').replaceChildren(ic('check'), el('span', { class: 'label' }, 'Copied'));
  }
  setTimeout(() => { justCopied.delete(m.id); if (view === 'phone') render(); }, 3100);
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
  toast(note, { kind: 'success' });
}

// ---------- alerts ----------

function beep() {
  try {
    const ctx = new AudioContext();
    const tone = (freq, at) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.12, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.25);
    };
    tone(880, 0);
    tone(1175, 0.12);
  } catch {}
}

function alertNewMessage(m) {
  // Codes someone else requested don't need to interrupt you.
  if (m.assignedToId && !isMine(m)) return;
  const mine = isMine(m);
  const phone = phoneById(m.phoneId)?.name || '';
  beep();
  if (mine) toast(`Your code from ${m.from} (${phone}): ${m.otp}`, { kind: 'code', ms: 5000 });
  if (document.hidden) document.title = m.otp ? `(${m.otp}) OTP Inbox` : '(new) OTP Inbox';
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
  if (result === 'granted') toast('Desktop alerts are on', { kind: 'success' });
});

// ---------- install as app ----------

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  if (android) return; // already an installed app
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

hydrateIcons();
api('/api/me').then(user => { me = user; showMain(); }, () => { if (!me) showLogin(); });
