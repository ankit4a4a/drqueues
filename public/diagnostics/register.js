const $ = s => document.querySelector(s);
const KEY = 'dc_patient_token';
let token = null;
let currentPatient = null;
let center = { name: '', address: '', phone: '' };

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
async function api(url, opts = {}) {
  const { noAuth, ...rest } = opts;
  const headers = Object.assign({}, rest.headers || {});
  if (token && !noAuth) headers['x-patient-token'] = token;
  const r = await fetch(url, Object.assign({}, rest, { headers }));
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = Error(d.error || 'Request failed'); e.status = r.status; throw e; }
  return d;
}
const getToken = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
const setToken = t => { try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch (e) { /* storage blocked */ } };

/* ---------- popups ---------- */
const show = (el) => { el.classList.remove('hidden'); document.body.style.overflow = 'hidden'; };
const hide = (el) => { el.classList.add('hidden'); if ($('#formModal').classList.contains('hidden') && $('#doneModal').classList.contains('hidden')) document.body.style.overflow = ''; };

function openForm() {
  clearErrors();
  $('#formStatus').textContent = '';
  show($('#formModal'));
  setTimeout(() => { const i = $('#registerForm [name=name]'); if (i) i.focus({ preventScroll: true }); }, 350);
}
function closeForm() {
  hide($('#formModal'));
  if (!currentPatient) $('#openForm').classList.remove('hidden');
}
$('#openForm').onclick = openForm;
$('#closeForm').onclick = closeForm;
$('#formModal').addEventListener('click', e => { if (e.target.id === 'formModal') closeForm(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeForm(); } });

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = $('#confetti');
  const colors = ['#7c3aed', '#ec4899', '#f59e0b', '#10b981', '#0ea5e9', '#f43f5e'];
  for (let i = 0; i < 46; i++) {
    const p = document.createElement('i');
    p.style.left = Math.random() * 100 + '%';
    p.style.background = colors[i % colors.length];
    p.style.animationDuration = 1.8 + Math.random() * 1.8 + 's';
    p.style.animationDelay = Math.random() * 0.5 + 's';
    box.append(p);
  }
  setTimeout(() => box.replaceChildren(), 4500);
}
function openDone(patient, existing) {
  $('#doneTitle').textContent = existing ? 'Welcome back!' : 'Check-in complete';
  $('#doneName').textContent = patient.name;
  const card = $('#doneCard');
  card.replaceChildren();
  const row = (k, v) => { const d = h('div'); d.append(h('span', '', k), h('b', '', v)); card.append(d); };
  row('Mobile', patient.mobile);
  if (patient.age != null) row('Age', `${patient.age} yrs`);
  if (patient.gender && patient.gender !== 'Not specified') row('Gender', patient.gender);
  $('#doneMsg').textContent = existing
    ? 'You were already registered. Your reports are ready to view below.'
    : 'Please tell reception your name and mobile number. Your reports will appear here as soon as they are uploaded.';
  show($('#doneModal'));
  if (!existing) confetti();
}
$('#doneBtn').onclick = () => { hide($('#doneModal')); window.scrollTo({ top: 0, behavior: 'smooth' }); };

/* ---------- page state ---------- */
function paintCenter() {
  const name = center.name || 'Diagnostic Center';
  $('#centerName').textContent = name;
  const fc = document.querySelector('#formCenter'); if (fc) fc.textContent = center.name ? `at ${center.name}` : '';
  document.title = center.name ? `${center.name} · Patient check-in` : 'Patient check-in';
  const meta = [center.address, center.phone && `📞 ${center.phone}`].filter(Boolean).join('  ·  ');
  $('#centerMeta').textContent = meta;
}
function showPortal(patient, welcome) {
  currentPatient = patient;
  $('#openForm').classList.add('hidden');
  $('#portal').classList.remove('hidden');
  $('#hello').textContent = `Hello, ${patient.name.split(' ')[0]} 👋`;
  $('#welcomeMsg').textContent = welcome || 'Your reports will appear below as soon as the center uploads them.';
  loadReports();
  setupNotify();
}
function showGuest() {
  currentPatient = null;
  $('#portal').classList.add('hidden');
  $('#hello').textContent = 'Welcome 👋';
  $('#welcomeMsg').textContent = 'Check in once to see your reports on this phone.';
}

/* ---------- registration form ---------- */
const form = $('#registerForm');
function clearErrors() {
  form.querySelectorAll('.err').forEach(e => { e.textContent = ''; });
  form.querySelectorAll('input.bad').forEach(i => i.classList.remove('bad'));
}
function fieldError(name, msg) {
  const e = form.querySelector(`.err[data-for="${name}"]`);
  const i = form.elements[name];
  if (e) e.textContent = msg;
  if (i && i.classList) i.classList.add('bad');
}
function normMobile(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}
function validate(data) {
  clearErrors();
  let ok = true;
  const name = String(data.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) { fieldError('name', 'Please enter your full name'); ok = false; }
  if (!/^\d{10,15}$/.test(normMobile(data.mobile))) { fieldError('mobile', 'Enter a valid mobile number (10 digits)'); ok = false; }
  if (String(data.age || '').trim() !== '') {
    const a = Number(data.age);
    if (!Number.isInteger(a) || a < 0 || a > 120) { fieldError('age', 'Age must be 0–120'); ok = false; }
  }
  return ok;
}
form.addEventListener('input', e => {
  if (e.target.classList && e.target.classList.contains('bad')) {
    e.target.classList.remove('bad');
    const m = form.querySelector(`.err[data-for="${e.target.name}"]`);
    if (m) m.textContent = '';
  }
});
form.onsubmit = async e => {
  e.preventDefault();
  const status = $('#formStatus');
  const btn = $('#submitBtn');
  const data = Object.fromEntries(new FormData(form));
  if (!validate(data)) { status.className = 'status bad'; status.textContent = 'Please fix the highlighted fields.'; return; }
  btn.disabled = true;
  status.className = 'status';
  status.textContent = 'Submitting…';
  try {
    const d = await api('/api/diagnostics/checkin', { method: 'POST', noAuth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    token = d.accessToken;
    setToken(token);
    form.reset();
    status.textContent = '';
    hide($('#formModal'));
    showPortal(d.patient, d.existing ? 'Welcome back. You were already registered.' : 'Registration complete. Your reports will appear here.');
    openDone(d.patient, !!d.existing);
  } catch (x) {
    status.className = 'status bad';
    status.textContent = x.message;
  } finally {
    btn.disabled = false;
  }
};
$('#switchBtn').onclick = () => openForm();

/* ---------- reports ---------- */
const iconFor = n => {
  n = String(n || '').toLowerCase();
  if (/blood|cbc|sugar|lipid|thyroid|urine|hba1c/.test(n)) return '🩸';
  if (/x-?ray/.test(n)) return '🦴';
  if (/ct|mri|scan/.test(n)) return '🧲';
  if (/ultra|usg|sono/.test(n)) return '📡';
  if (/ecg|ekg|heart/.test(n)) return '💓';
  return '📄';
};
async function loadReports() {
  const box = $('#reports');
  try {
    const list = await api('/api/diagnostics/me/reports');
    box.replaceChildren();
    if (!list.length) {
      const e = h('div', 'emptyrep');
      e.append(h('div', '', '🧪'), document.createTextNode('No reports yet. We will notify you when one is ready.'));
      box.append(e);
    }
    list.forEach(r => {
      const row = h('div', 'rep' + (r.expired ? ' exp' : ''));
      row.append(h('div', 'di', iconFor(r.testName)));
      const mid = h('div'); mid.style.flex = '1'; mid.style.minWidth = '0';
      mid.append(h('div', 'tt', r.testName), h('div', 'ss', `Uploaded ${new Date(r.createdAt).toLocaleDateString()}`));
      if (r.expired) {
        mid.append(h('div', 'warn', 'Link expired. Please contact the center.'));
        row.append(mid);
      } else {
        mid.append(h('div', 'ss', `Available until ${new Date(r.expiresAt).toLocaleDateString()}`));
        const a = h('a', 'btn', 'View');
        a.href = r.link;
        row.append(mid, a);
      }
      box.append(row);
    });
  } catch (x) {
    if (x.status === 401) { token = null; setToken(null); showGuest(); openForm(); return; }
    box.replaceChildren(h('p', 'emptyrep', x.message));
  }
}
$('#refreshBtn').onclick = loadReports;
setInterval(() => { if (token && currentPatient && !document.hidden) loadReports(); }, 30000);
document.addEventListener('visibilitychange', () => { if (token && currentPatient && !document.hidden) loadReports(); });

/* ---------- web push ---------- */
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64ToU8(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}
async function subscribePush() {
  const k = await api('/api/diagnostics/push/key');
  if (!k.enabled) throw Error('Notifications are not available on this server.');
  const reg = await navigator.serviceWorker.register('/diagnostics/sw.js');
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(k.publicKey) });
  await api('/api/diagnostics/me/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
}
async function setupNotify() {
  const box = $('#notifyBox'), text = $('#notifyText'), btn = $('#notifyBtn');
  box.classList.remove('hidden');
  btn.classList.add('hidden');
  if (!pushSupported) {
    text.textContent = isIos && !isStandalone
      ? 'To get notifications on iPhone: tap Share, choose "Add to Home Screen", then open the app from your home screen. You can still see your reports on this page.'
      : 'Notifications are not supported in this browser. You can still see your reports on this page.';
    return;
  }
  if (Notification.permission === 'granted') {
    try { await subscribePush(); text.textContent = 'Notifications are on. You will be alerted when a report is ready.'; }
    catch (x) { text.textContent = `Could not enable notifications: ${x.message}`; }
  } else if (Notification.permission === 'denied') {
    text.textContent = 'Notifications are blocked in your browser settings. You can still check this page for reports.';
  } else {
    text.textContent = 'Get an alert on this phone when your report is ready.';
    btn.classList.remove('hidden');
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') { text.textContent = 'Notifications were not allowed. You can still check this page for reports.'; btn.classList.add('hidden'); return; }
        await subscribePush();
        text.textContent = 'Notifications are on. You will be alerted when a report is ready.';
        btn.classList.add('hidden');
      } catch (x) {
        text.textContent = `Could not enable notifications: ${x.message}`;
      } finally { btn.disabled = false; }
    };
  }
}

/* ---------- start ---------- */
(async () => {
  api('/api/diagnostics/public/center', { noAuth: true }).then(c => { center = c; paintCenter(); }).catch(() => paintCenter());
  token = getToken();
  if (!token) { showGuest(); openForm(); return; }
  try {
    const d = await api('/api/diagnostics/me');
    showPortal(d.patient);
  } catch (x) {
    if (x.status === 401) { token = null; setToken(null); }
    showGuest();
    openForm();
  }
})();
