const $ = s => document.querySelector(s);
const KEY = 'cl_token_key';
const API = '/api/clinics';
let key = null;
let hasToken = false;
let info = { clinicName: 'Our Clinic', doctors: [] };
let timer = null;

function h(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
async function api(url, opts) {
  const r = await fetch(API + url, opts);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = Error(d.error || 'Request failed'); e.status = r.status; throw e; }
  return d;
}
const getKey = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
const setKey = k => { try { k ? localStorage.setItem(KEY, k) : localStorage.removeItem(KEY); } catch (e) { /* storage blocked */ } };

/* ---------- popups ---------- */
const show = el => { el.classList.remove('hidden'); document.body.style.overflow = 'hidden'; };
const hide = el => { el.classList.add('hidden'); if ($('#formModal').classList.contains('hidden') && $('#doneModal').classList.contains('hidden')) document.body.style.overflow = ''; };
function clearErrors() {
  const f = $('#checkinForm');
  f.querySelectorAll('.err').forEach(e => { e.textContent = ''; });
  f.querySelectorAll('.bad').forEach(i => i.classList.remove('bad'));
}
function openForm() { clearErrors(); $('#formStatus').textContent = ''; show($('#formModal')); setTimeout(() => { const i = $('#checkinForm [name=name]'); if (i) i.focus({ preventScroll: true }); }, 350); }
function closeForm() { hide($('#formModal')); if (!hasToken) $('#openForm').classList.remove('hidden'); }
$('#openForm').onclick = openForm;
$('#closeForm').onclick = closeForm;
$('#formModal').addEventListener('click', e => { if (e.target.id === 'formModal') closeForm(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeForm(); });

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = $('#confetti');
  const colors = ['#0d9488', '#10b981', '#0ea5e9', '#f59e0b', '#ec4899', '#6366f1'];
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

/* ---------- token card ---------- */
function aheadText(t) {
  if (t.status === 'In Consultation') return "It's your turn — please go in 🎉";
  if (t.status === 'Completed') return 'Consultation completed';
  if (t.status === 'Cancelled') return 'This token was cancelled';
  if (t.ahead === 0) return "You are next! 🙌";
  return `${t.ahead} patient${t.ahead === 1 ? '' : 's'} ahead of you`;
}
function paintToken(t) {
  hasToken = true;
  $('#openForm').classList.add('hidden');
  $('#tokenCard').classList.remove('hidden');
  $('#hello').textContent = `Hello, ${t.patient.name.split(' ')[0]} 👋`;
  $('#welcomeMsg').textContent = 'You are in today\'s queue. Track your turn below.';
  $('#tokNum').textContent = t.token;
  const st = $('#tokStatus');
  st.textContent = t.status;
  st.className = 'pill' + (t.status === 'Waiting' ? ' wait' : t.status === 'Completed' ? ' done' : t.status === 'In Consultation' ? ' now' : '');
  $('#tokAhead').textContent = aheadText(t);
  $('#tokDoctor').textContent = t.doctor ? `Doctor: ${t.doctor.name}${t.doctor.specialization ? ' · ' + t.doctor.specialization : ''}` : 'Doctor: first available';
  $('#tokPatient').textContent = t.patient.name;
}
async function loadToken() {
  if (!key) return;
  try { paintToken(await api(`/public/token/${key}`)); }
  catch (x) { if (x.status === 404) { key = null; setKey(null); startOver(); } }
}
function startOver() {
  hasToken = false;
  $('#tokenCard').classList.add('hidden');
  $('#hello').textContent = 'Welcome 👋';
  $('#welcomeMsg').textContent = "Check in from your phone and get your token for today's queue.";
  openForm();
}
$('#refreshBtn').onclick = loadToken;
$('#anotherBtn').onclick = openForm;
$('#doneBtn').onclick = () => { hide($('#doneModal')); window.scrollTo({ top: 0, behavior: 'smooth' }); };
clearInterval(timer);
timer = setInterval(() => { if (key && hasToken && !document.hidden) loadToken(); }, 15000);
document.addEventListener('visibilitychange', () => { if (key && hasToken && !document.hidden) loadToken(); });

/* ---------- form ---------- */
const form = $('#checkinForm');
function fieldError(name, msg) {
  const e = form.querySelector(`.err[data-for="${name}"]`);
  const i = form.elements[name];
  if (e) e.textContent = msg;
  if (i && i.classList) i.classList.add('bad');
}
const normPhone = raw => { let d = String(raw || '').replace(/\D/g, ''); if (d.length === 12 && d.startsWith('91')) d = d.slice(2); if (d.length === 11 && d.startsWith('0')) d = d.slice(1); return d; };
function validate(data) {
  clearErrors();
  let ok = true;
  if (String(data.name || '').trim().length < 2) { fieldError('name', 'Please enter your full name'); ok = false; }
  if (!/^\d{10,15}$/.test(normPhone(data.phone))) { fieldError('phone', 'Enter a valid mobile number (10 digits)'); ok = false; }
  if (String(data.age || '').trim() !== '') { const a = Number(data.age); if (!Number.isInteger(a) || a < 0 || a > 120) { fieldError('age', 'Age must be 0–120'); ok = false; } }
  if (!data.gender) { const e = form.querySelector('.err[data-for="gender"]'); if (e) e.textContent = 'Please select gender'; ok = false; }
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
  const status = $('#formStatus'), btn = $('#submitBtn');
  const data = Object.fromEntries(new FormData(form));
  if (!validate(data)) { status.className = 'status bad'; status.textContent = 'Please fix the highlighted fields.'; return; }
  btn.disabled = true; status.className = 'status'; status.textContent = 'Getting your token…';
  try {
    const t = await api('/public/checkin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    key = t.visitKey; setKey(key);
    form.reset(); status.textContent = '';
    hide($('#formModal'));
    paintToken(t);
    $('#doneTitle').textContent = t.existing ? 'You already have a token' : 'You are checked in';
    $('#doneName').textContent = t.patient.name;
    $('#doneToken').textContent = t.token;
    $('#doneInfo').textContent = `${aheadText(t)}${t.doctor ? ' · ' + t.doctor.name : ''}. Please wait for your number to be called.`;
    show($('#doneModal'));
    if (!t.existing) confetti();
  } catch (x) {
    status.className = 'status bad'; status.textContent = x.message;
  } finally { btn.disabled = false; }
};

/* ---------- start ---------- */
(async () => {
  try {
    info = await api('/public/info');
    $('#clinicName').textContent = info.clinicName;
    $('#formClinic').textContent = `at ${info.clinicName}`;
    document.title = `${info.clinicName} · Check-in`;
    const sel = $('#doctorSel');
    info.doctors.forEach(d => sel.add(new Option(`${d.name}${d.specialization ? ' · ' + d.specialization : ''}`, d._id)));
  } catch (x) { /* page still works without doctor list */ }
  key = getKey();
  if (!key) { openForm(); return; }
  try {
    const t = await api(`/public/token/${key}`);
    if (!t.today || t.status === 'Completed' || t.status === 'Cancelled') { key = null; setKey(null); openForm(); return; }
    paintToken(t);
  } catch (x) { key = null; setKey(null); openForm(); }
})();
