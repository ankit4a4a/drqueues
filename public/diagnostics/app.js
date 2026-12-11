const $ = s => document.querySelector(s);
let meta = { categories: [], genders: [], linkDays: 30 };
let tests = [];
let editingTestId = null;

async function api(url, opts = {}) {
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(d.error || 'Request failed');
  return d;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function fillOptions(sel, items, first) {
  sel.replaceChildren();
  if (first) sel.add(new Option(first, ''));
  items.forEach(i => sel.add(new Option(i, i)));
}
function debounce(fn, ms = 300) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
const fmt = d => new Date(d).toLocaleString();
let toastTimer;
function toast(msg, isErr) {
  const t = $('#toastBox');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 3500);
}
const alertErr = x => toast(x.message || String(x), true);

/* ---------- center ---------- */
async function loadCenter() {
  const c = await api('/api/diagnostics/center');
  const form = $('#centerForm');
  if (c) {
    ['name', 'registrationNumber', 'phone', 'email', 'address'].forEach(k => { form.elements[k].value = c[k] || ''; });
    $('#centerTitle').textContent = c.name;
    $('#centerHint').textContent = 'Saved in the database. Edit and save to update.';
  } else {
    $('#centerHint').textContent = 'No center registered yet. Fill in the details and save.';
  }
}
$('#centerForm').onsubmit = async e => {
  e.preventDefault();
  const msg = $('#centerMsg');
  try {
    const c = await api('/api/diagnostics/center', jsonOpts('PUT', Object.fromEntries(new FormData(e.target))));
    $('#centerTitle').textContent = c.name;
    $('#centerHint').textContent = 'Saved in the database. Edit and save to update.';
    msg.className = 'msg ok';
    msg.textContent = 'Center profile saved.';
  } catch (x) {
    msg.className = 'msg bad';
    msg.textContent = x.message;
  }
};

/* ---------- stats ---------- */
async function loadStats() {
  const s = await api('/api/diagnostics/stats');
  $('#patientCount').textContent = s.patients;
  $('#qrPatientCount').textContent = s.qrPatients;
  $('#reportCount').textContent = s.reports;
  $('#testCount').textContent = s.activeTests;
}

/* ---------- tests ---------- */
async function loadTests() {
  tests = await api('/api/diagnostics/tests');
  renderTests();
  const sel = $('#testSelect');
  const keep = sel.value;
  sel.replaceChildren(new Option('Select report type / test', ''));
  tests.filter(t => t.active).forEach(t => sel.add(new Option(`${t.name} · ${t.category}`, t._id)));
  sel.value = keep;
}
function renderTests() {
  const list = $('#testList');
  list.replaceChildren();
  if (!tests.length) list.append(h('p', 'empty', 'No tests added yet.'));
  tests.forEach(t => {
    if (t._id === editingTestId) return list.append(editRow(t));
    const row = h('div', `row${t.active ? '' : ' off'}`);
    const label = h('div');
    const top = h('div', 't', t.name);
    top.append(' ', h('span', 'chip', t.category), t.active ? '' : ' · inactive');
    label.append(top);
    if (t.description) label.append(h('div', 's', t.description));
    const actions = h('div'); actions.style.cssText = 'display:flex;gap:14px;flex-shrink:0';
    const edit = h('button', 'lnk', 'Edit');
    edit.onclick = () => { editingTestId = t._id; renderTests(); };
    const toggle = h('button', t.active ? 'lnk red' : 'lnk', t.active ? 'Deactivate' : 'Activate');
    toggle.onclick = async () => {
      try { await api(`/api/diagnostics/tests/${t._id}`, jsonOpts('PATCH', { active: !t.active })); await loadTests(); loadStats(); }
      catch (x) { alertErr(x); }
    };
    actions.append(edit, toggle);
    row.append(label, actions);
    list.append(row);
  });
}
function editRow(t) {
  const row = h('div', 'row'); row.style.cssText = 'display:grid;gap:8px;background:#fff7ed;border-color:#fed7aa';
  const name = h('input'); name.value = t.name;
  const cat = h('select'); fillOptions(cat, meta.categories); cat.value = t.category;
  const desc = h('input'); desc.value = t.description || ''; desc.placeholder = 'Description';
  const bar = h('div'); bar.style.cssText = 'display:flex;gap:14px;align-items:center';
  const save = h('button', 'primary', 'Save');
  const cancel = h('button', 'lnk', 'Cancel');
  save.onclick = async () => {
    try {
      await api(`/api/diagnostics/tests/${t._id}`, jsonOpts('PATCH', { name: name.value, category: cat.value, description: desc.value }));
      editingTestId = null;
      await loadTests();
    } catch (x) { alertErr(x); }
  };
  cancel.onclick = () => { editingTestId = null; renderTests(); };
  bar.append(save, cancel);
  row.append(name, cat, desc, bar);
  return row;
}
$('#testForm').onsubmit = async e => {
  e.preventDefault();
  try {
    await api('/api/diagnostics/tests', jsonOpts('POST', Object.fromEntries(new FormData(e.target))));
    e.target.reset();
    await loadTests();
    loadStats();
  } catch (x) { alertErr(x); }
};

/* ---------- patients ---------- */
async function loadPatientList() {
  const q = $('#listSearch').value.trim();
  const { items, total } = await api(`/api/diagnostics/patients?limit=50&q=${encodeURIComponent(q)}`);
  const list = $('#patientList');
  list.replaceChildren();
  $('#patientTotal').textContent = total > items.length ? `Showing ${items.length} of ${total}. Use search to narrow down.` : `${total} patient(s)`;
  items.forEach(p => {
    const row = h('div', 'row');
    const info = h('div');
    info.append(h('div', 't', p.name), h('div', 's', `${p.mobile}${p.age != null ? ` · ${p.age}y` : ''}${p.gender && p.gender !== 'Not specified' ? ` · ${p.gender}` : ''}`));
    row.append(info);
    if (p.qrSource) row.append(h('span', 'badge', '▦ via QR'));
    list.append(row);
  });
}
async function loadUploadPatients() {
  const q = $('#patientSearch').value.trim();
  const { items } = await api(`/api/diagnostics/patients?limit=50&q=${encodeURIComponent(q)}`);
  const sel = $('#patientSelect');
  const keep = sel.value;
  sel.replaceChildren(new Option(items.length ? 'Select patient' : 'No patient found', ''));
  items.forEach(p => sel.add(new Option(`${p.name} · ${p.mobile}`, p._id)));
  if (items.some(p => p._id === keep)) sel.value = keep;
}
$('#listSearch').oninput = debounce(() => loadPatientList().catch(x => alertErr(x)));
$('#patientSearch').oninput = debounce(() => loadUploadPatients().catch(x => alertErr(x)));
$('#patientForm').onsubmit = async e => {
  e.preventDefault();
  try {
    await api('/api/diagnostics/patients', jsonOpts('POST', Object.fromEntries(new FormData(e.target))));
    e.target.reset();
    await Promise.all([loadPatientList(), loadUploadPatients(), loadStats()]);
  } catch (x) { alertErr(x); }
};

/* ---------- upload ---------- */
$('#reportForm').onsubmit = async e => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const msg = $('#reportMessage');
  msg.className = 'msg';
  if (!fd.get('testId') && !String(fd.get('testName')).trim()) { msg.textContent = 'Select a test or enter a report name.'; return; }
  const file = fd.get('report');
  if (file && file.size > 15 * 1024 * 1024) { msg.textContent = 'File exceeds the 15 MB limit.'; return; }
  const btn = $('#uploadBtn');
  btn.disabled = true;
  msg.textContent = 'Uploading…';
  try {
    const j = await api('/api/diagnostics/reports', { method: 'POST', body: fd });
    msg.replaceChildren(document.createTextNode('Report saved. Patient link: '));
    const a = h('a', 'lnk', j.shareUrl); a.style.wordBreak = 'break-all';
    a.href = j.shareUrl; a.target = '_blank';
    toast('Report uploaded ✓');
    msg.append(a, document.createElement('br'),
      document.createTextNode(`Link valid until ${fmt(j.report.expiresAt)}. Notification: ${notifyText(j.notification.status)}${j.notification.detail ? ` (${j.notification.detail})` : ''}`));
    e.target.reset();
    loadUploadPatients();
    loadReports();
    loadStats();
  } catch (x) {
    msg.className = 'msg bad';
    msg.textContent = x.message;
  } finally {
    btn.disabled = false;
  }
};
function notifyText(s) {
  return ({
    sent: 'sent to patient device',
    no_subscription: 'not sent (patient has not enabled notifications)',
    failed: 'failed',
    push_disabled: 'not available',
    pending: 'pending'
  })[s] || s;
}

/* ---------- reports ---------- */
async function loadReports() {
  const reports = await api('/api/diagnostics/reports');
  const list = $('#reportsList');
  list.replaceChildren();
  if (!reports.length) list.append(h('p', 'empty', 'No reports uploaded yet.'));
  reports.forEach(r => {
    const row = h('div', 'row'); row.style.cssText = 'flex-direction:column;align-items:flex-start';
    row.append(h('div', 't', `${r.patient ? r.patient.name : 'Patient'} · ${r.testName}`));
    row.append(h('div', 's', `Uploaded ${fmt(r.createdAt)} · ${r.expired ? 'Link expired' : `Link valid until ${fmt(r.expiresAt)}`} · Notification: ${notifyText(r.notifyStatus)}`));
    const bar = h('div'); bar.style.cssText = 'display:flex;gap:16px;margin-top:4px';
    if (!r.expired) {
      const a = h('a', 'lnk', 'Open patient link');
      a.href = `/diagnostics/report/${r.shareToken}`; a.target = '_blank';
      bar.append(a);
    }
    const ext = h('button', 'lnk', `Extend ${meta.linkDays} days`);
    ext.onclick = async () => { try { await api(`/api/diagnostics/reports/${r._id}/extend`, { method: 'POST' }); loadReports(); } catch (x) { alertErr(x); } };
    bar.append(ext);
    row.append(bar);
    list.append(row);
  });
}

/* ---------- QR ---------- */
function showQr(q) {
  $('#qrImage').src = q.image;
  $('#qrUrl').textContent = q.url;
  const note = $('#qrNote');
  note.className = 'hint';
  note.style.color = q.stale ? '#b45309' : '';
  const warn = $('#qrWarn');
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(q.url);
  if (local) {
    warn.style.display = 'block';
    warn.textContent = '⚠ This QR points to localhost. A patient\'s phone cannot open localhost, so scanning will fail. Set BASE_URL in .env to your computer\'s Wi-Fi address (e.g. http://192.168.1.10:5000) or your https domain, restart, then press Regenerate.';
  } else { warn.style.display = 'none'; }
  note.textContent = (q.stale ? 'BASE_URL has changed since this QR was made. Press Regenerate. ' : '') +
    (q.storage === 'cloudinary' ? 'Stored on Cloudinary.' : 'Stored in the database.');
}
$('#regenQr').onclick = async () => {
  if (!confirm('Generate a new QR? Printed copies of the old QR will still open the same page only if the URL is unchanged.')) return;
  try { showQr(await api('/api/diagnostics/qr/regenerate', { method: 'POST' })); } catch (x) { alertErr(x); }
};
$('#printQr').onclick = () => {
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to print the QR.', true);
  const doc = w.document;
  doc.open();
  doc.write('<!doctype html><title>Patient QR</title><body style="font-family:sans-serif;text-align:center"></body>');
  doc.close();
  const img = doc.createElement('img');
  img.style.width = '420px';
  img.onload = () => { w.focus(); w.print(); };
  img.src = $('#qrImage').src;
  const t = doc.createElement('h2');
  t.textContent = 'Scan to register';
  doc.body.append(img, t);
};

/* ---------- init ---------- */
(async () => {
  try {
    meta = await api('/api/diagnostics/meta');
    fillOptions($('#testCategory'), meta.categories);
    fillOptions($('#patientGender'), meta.genders);
    await Promise.all([loadCenter(), loadTests(), loadPatientList(), loadUploadPatients(), loadReports(), loadStats()]);
  } catch (e) { alertErr(e); }
  try { showQr(await api('/api/diagnostics/qr')); } catch (e) { $('#qrNote').textContent = e.message; }
})();

/* ---------- sidebar active link ---------- */
document.querySelectorAll('#sideNav .nav').forEach(a => a.addEventListener('click', () => {
  document.querySelectorAll('#sideNav .nav').forEach(n => n.classList.remove('active'));
  a.classList.add('active');
}));
