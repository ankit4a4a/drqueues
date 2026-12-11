// Runtime test using an in-memory DB stand-in. Run: MODE=db node test/run.js  |  MODE=cloud node test/run.js
const fs = require('fs'), os = require('os'), path = require('path');
const MODE = process.env.MODE || 'db';
process.env.PORT = '5077';
process.env.BASE_URL = 'http://localhost:5077';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
process.env.MONGODB_URI = 'mongodb://mock';

let destroyed = [], uploaded = 0;
if (MODE === 'cloud') {
  process.env.CLOUDINARY_URL = 'cloudinary://k:s@demo';
  const { Writable } = require('stream');
  const c = require('cloudinary');
  c.v2.uploader.upload_stream = (opts, cb) => { const w = new Writable({ write(_, __, n) { n(); }, final(n) { uploaded++; cb(null, { secure_url: `https://res.cloudinary.com/demo/image/upload/${opts.public_id}.png`, public_id: `${opts.folder}/${opts.public_id}` }); n(); } }); return w; };
  c.v2.uploader.destroy = async id => { destroyed.push(id); };
}
const db = require('./mockdb');
const webpush = require('web-push');
let pushBehavior = 'ok';
webpush.sendNotification = async (sub) => {
  if (pushBehavior === 'ok') return { statusCode: 201 };
  throw Object.assign(new Error('push error'), { statusCode: pushBehavior === 'gone' ? 410 : 500 });
};
const { app } = require('../server');

let pass = 0, fail = 0;
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  <-- ' + extra}`); };
const B = 'http://localhost:5077';
const J = (method, url, body, headers = {}) => fetch(B + url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ s: r.status, j: await r.json().catch(() => null), r }));
const upload = async (fields, name, buf, type) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => v !== undefined && fd.append(k, v));
  if (buf) fd.append('report', new Blob([buf], { type }), name);
  const r = await fetch(B + '/api/diagnostics/reports', { method: 'POST', body: fd });
  return { s: r.status, j: await r.json().catch(() => null) };
};
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 65)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 2)]);

(async () => {
  const srv = app.listen(5077);
  console.log(`=== MODE=${MODE} (in-memory DB stand-in; not a real MongoDB) ===`);

  // suite pages (clinics / hospitals / diagnostics all in one server)
  for (const [u, needle] of [['/', 'Choose a workspace'], ['/clinics/admin', 'Clinic'], ['/hospitals/admin', 'Hospital'], ['/diagnostics/admin', 'Diagnostics'], ['/clinics/styles.css', ''], ['/hospitals/app.js', ''], ['/diagnostics/app.js', ''], ['/diagnostics/sw.js', ''], ['/diagnostics/manifest.webmanifest', '']]) {
    const x = await fetch(B + u); const txt = await x.text(); t(`suite page ${u} -> 200`, x.status === 200 && txt.includes(needle), x.status);
  }
  { const x = await (await fetch(B + '/')).text(); t('home links to all 3 dashboards', ['/clinics/admin', '/hospitals/admin', '/diagnostics/admin'].every(l => x.includes(`href="${l}"`))); }
  { const x = await fetch(B + '/api/health'); const j = await x.json(); t('suite /api/health still works', x.status === 200 && j.success === true); }
  { const x = await fetch(B + '/diagnostics/report/' + 'a'.repeat(48)); t('report page route exists', x.status === 200); }

  // meta/health
  let r = await J('GET', '/api/diagnostics/health'); t('health', r.s === 200 && r.j.ok);
  r = await J('GET', '/api/diagnostics/meta'); t('meta lists 7 categories', r.j.categories.length === 7 && r.j.categories.includes('Ultrasound'));

  // center
  r = await J('GET', '/api/diagnostics/center'); t('center empty -> null (no auto fake center)', r.s === 200 && r.j === null);
  r = await J('PUT', '/api/diagnostics/center', { name: '  ' }); t('center: blank name rejected', r.s === 400);
  r = await J('PUT', '/api/diagnostics/center', { name: 'Care Labs', email: 'bad' }); t('center: bad email rejected', r.s === 400);
  r = await J('PUT', '/api/diagnostics/center', { name: 'Care Labs', phone: '999', address: 'Dehradun' }); t('center: create', r.s === 200 && r.j.name === 'Care Labs');
  r = await J('PUT', '/api/diagnostics/center', { name: 'Care Labs 2', phone: '111' }); t('center: update', r.s === 200 && r.j.name === 'Care Labs 2');
  t('center: still one document', db.Center._rows.length === 1);
  r = await J('GET', '/api/diagnostics/center'); t('center: view saved', r.j.name === 'Care Labs 2' && r.j.phone === '111');

  // QR
  r = await J('GET', '/api/diagnostics/qr'); const qr1 = r.j;
  t('QR generated', r.s === 200 && qr1.image && qr1.url === B + '/diagnostics/register', JSON.stringify(r.j).slice(0, 100));
  t(`QR storage = ${MODE === 'cloud' ? 'cloudinary' : 'database'}`, qr1.storage === (MODE === 'cloud' ? 'cloudinary' : 'database'));
  r = await J('GET', '/api/diagnostics/qr'); t('QR persisted: same image on 2nd load', r.j.image === qr1.image);
  if (MODE === 'cloud') t('QR uploaded to cloudinary only once so far', uploaded === 1, uploaded);
  const reg = await fetch(B + '/diagnostics/register'); t('/register opens (was 404 before)', reg.status === 200 && (await reg.text()).includes('registerForm'));
  { const pc = await J('GET', '/api/diagnostics/public/center'); t('public center info: 200, only name/address/phone (no email or reg. no.)', pc.s === 200 && 'name' in pc.j && !('email' in pc.j) && !('registrationNumber' in pc.j), JSON.stringify(pc.j)); }
  { const x = await (await fetch(B + '/diagnostics/register')).text(); t('register page has check-in popup + success popup', x.includes('id="formModal"') && x.includes('id="doneModal"')); }
  t('/my-reports opens', (await fetch(B + '/diagnostics/my-reports')).status === 200);
  r = await J('POST', '/api/diagnostics/qr/regenerate'); t('QR regenerate works and keeps a single saved QR', r.s === 200 && db.Setting._rows.filter(x => x.key === 'qr').length === 1 && (MODE === 'cloud' ? r.j.image !== qr1.image : r.j.image === qr1.image));
  if (MODE === 'cloud') t('old Cloudinary QR deleted', destroyed.length === 1 && destroyed[0].includes('center-qr-'), JSON.stringify(destroyed));
  r = await J('GET', '/api/diagnostics/qr'); t('regenerated QR is the saved one', MODE === 'cloud' ? r.j.image !== qr1.image : r.j.image.startsWith('data:image/png'));

  // admin patients
  r = await J('POST', '/api/diagnostics/patients', { name: 'A', mobile: '98765' }); t('patient: short name/mobile rejected', r.s === 400);
  r = await J('POST', '/api/diagnostics/patients', { name: 'Ravi Kumar', mobile: 'abc' }); t('patient: bad mobile rejected', r.s === 400);
  r = await J('POST', '/api/diagnostics/patients', { name: 'Ravi Kumar', mobile: '9876543210', age: 200 }); t('patient: age 200 rejected', r.s === 400);
  r = await J('POST', '/api/diagnostics/patients', { name: 'Ravi Kumar', mobile: '9876543210', gender: 'Robot' }); t('patient: bad gender rejected', r.s === 400);
  r = await J('POST', '/api/diagnostics/patients', { name: 'Ravi Kumar', mobile: '+91 98765-43210', age: '34', gender: 'Male' });
  const ravi = r.j && r.j.patient; t('patient: admin register OK (+91 normalised)', r.s === 201 && ravi.mobile === '9876543210' && ravi.age === 34);
  t('patient: admin create returns no access token', r.j.accessToken === undefined);
  r = await J('POST', '/api/diagnostics/patients', { name: 'Ravi Kumar', mobile: '9876543210' }); t('patient: duplicate mobile -> 409', r.s === 409);
  r = await J('POST', '/api/diagnostics/patients', { name: 'Sita Devi', mobile: '9123456780', age: '' }); const sita = r.j.patient; t('patient: empty age allowed', r.s === 201 && sita.age === undefined);
  r = await J('GET', '/api/diagnostics/patients?q=ravi'); t('search by name', r.j.items.length === 1 && r.j.items[0].name === 'Ravi Kumar');
  r = await J('GET', '/api/diagnostics/patients?q=91234'); t('search by mobile', r.j.items.length === 1 && r.j.items[0].name === 'Sita Devi');
  r = await J('GET', '/api/diagnostics/patients?q=(('); t('search with regex chars does not crash', r.s === 200 && r.j.items.length === 0);
  t('patient list never exposes accessToken', r.s === 200 && !JSON.stringify((await J('GET', '/api/diagnostics/patients')).j).includes('accessToken'));

  // QR check-in
  r = await J('POST', '/api/diagnostics/checkin', { name: 'Amit Rana', mobile: '9000000001', age: 29, gender: 'Male' });
  const amit = r.j; t('QR check-in: new patient + token, flagged QR', r.s === 201 && /^[a-f0-9]{48}$/.test(amit.accessToken) && amit.patient.qrSource === true);
  r = await J('POST', '/api/diagnostics/checkin', { name: 'amit  rana', mobile: '90000 00001' }); t('QR check-in again: same patient & token (no duplicate)', r.s === 200 && r.j.existing && r.j.accessToken === amit.accessToken && db.Patient._rows.filter(p => p.mobile === '9000000001').length === 1);
  r = await J('POST', '/api/diagnostics/checkin', { name: 'Someone Else', mobile: '9000000001' }); t('QR check-in: same mobile other name -> 409', r.s === 409);
  r = await J('POST', '/api/diagnostics/checkin', { name: 'Ravi Kumar', mobile: '9876543210' }); const raviTok = r.j.accessToken;
  t('QR check-in of admin-registered patient links to same record & marks QR', r.s === 200 && r.j.existing && !!raviTok && db.Patient._rows.find(p => p.mobile === '9876543210').qrSource === true);
  r = await J('GET', '/api/diagnostics/stats'); t('stats count QR patients', r.j.patients === 3 && r.j.qrPatients === 2, JSON.stringify(r.j));
  r = await J('GET', '/api/diagnostics/me', null, { 'x-patient-token': amit.accessToken }); t('/api/me with token', r.s === 200 && r.j.patient.name === 'Amit Rana');
  r = await J('GET', '/api/diagnostics/me'); t('/api/me without token -> 401', r.s === 401);
  r = await J('GET', '/api/diagnostics/me', null, { 'x-patient-token': 'f'.repeat(48) }); t('/api/me wrong token -> 401', r.s === 401);

  // tests catalogue
  r = await J('POST', '/api/diagnostics/tests', { name: 'CBC', category: 'Blood Test' }); const cbc = r.j; t('test: add', r.s === 201 && cbc.active === true);
  for (const c of ['CT Scan', 'MRI', 'X-Ray', 'Ultrasound', 'ECG', 'Other']) { r = await J('POST', '/api/diagnostics/tests', { name: 'Test ' + c, category: c }); if (r.s !== 201) t('test category ' + c, false, r.j && r.j.error); }
  t('test: all 7 categories accepted', db.Test._rows.length === 7);
  r = await J('POST', '/api/diagnostics/tests', { name: 'x', category: 'Dental' }); t('test: unknown category rejected', r.s === 400);
  r = await J('POST', '/api/diagnostics/tests', { name: ' cbc ', category: 'Blood Test' }); t('test: duplicate (case-insens.) -> 409', r.s === 409);
  r = await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { name: 'CBC Full', description: 'x' }); t('test: edit name/description', r.s === 200 && r.j.name === 'CBC Full' && r.j.nameKey === 'cbc full');
  r = await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { category: 'Dental' }); t('test: edit to bad category rejected', r.s === 400);
  r = await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { name: 'Test MRI', category: 'MRI' }); t('test: edit into duplicate -> 409', r.s === 409);
  r = await J('PATCH', '/api/diagnostics/tests/nope', { active: false }); t('test: invalid id -> 400', r.s === 400);
  r = await J('PATCH', '/api/diagnostics/tests/' + 'a'.repeat(24), { active: false }); t('test: unknown id -> 404', r.s === 404);
  r = await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { active: 'no' }); t('test: non-boolean active rejected', r.s === 400);
  r = await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { active: false }); t('test: deactivate', r.s === 200 && r.j.active === false);
  r = await J('GET', '/api/diagnostics/stats'); t('stats active tests drops', r.j.activeTests === 6);
  r = await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { active: true }); t('test: reactivate', r.s === 200 && r.j.active === true);

  // upload
  const files = () => fs.readdirSync(process.env.UPLOAD_DIR);
  r = await upload({ patientId: ravi._id, testId: cbc._id }, 'a.txt', Buffer.from('hello'), 'text/plain'); t('upload: .txt rejected (400, type message)', r.s === 400 && /Invalid file type/.test(r.j.error), JSON.stringify(r));
  r = await upload({ patientId: ravi._id, testId: cbc._id }, 'evil.png', Buffer.from('<script>alert(1)</script>'), 'image/png'); t('upload: HTML disguised as PNG rejected by content check', r.s === 400 && /not a valid/.test(r.j.error), JSON.stringify(r));
  r = await upload({ patientId: ravi._id, testId: cbc._id }, 'x.pdf', PNG, 'application/pdf'); t('upload: PNG bytes labelled PDF rejected', r.s === 400, JSON.stringify(r));
  r = await upload({ patientId: ravi._id, testId: cbc._id }, 'big.pdf', Buffer.concat([PDF, Buffer.alloc(15 * 1024 * 1024)]), 'application/pdf'); t('upload: >15 MB rejected', r.s === 400 && /15 MB/.test(r.j.error), JSON.stringify(r));
  r = await upload({ patientId: 'zzz', testId: cbc._id }, 'a.pdf', PDF, 'application/pdf'); t('upload: invalid patient id -> 400', r.s === 400);
  r = await upload({ patientId: 'a'.repeat(24), testId: cbc._id }, 'a.pdf', PDF, 'application/pdf'); t('upload: unknown patient -> 404', r.s === 404);
  r = await upload({ patientId: ravi._id, testId: 'zzz' }, 'a.pdf', PDF, 'application/pdf'); t('upload: invalid test id -> 400', r.s === 400);
  r = await upload({ patientId: ravi._id }, 'a.pdf', PDF, 'application/pdf'); t('upload: no test and no name -> 400', r.s === 400);
  r = await upload({ patientId: ravi._id, testId: cbc._id }, undefined, null); t('upload: no file -> 400', r.s === 400);
  await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { active: false });
  r = await upload({ patientId: ravi._id, testId: cbc._id }, 'a.pdf', PDF, 'application/pdf'); t('upload: inactive test rejected', r.s === 400);
  await J('PATCH', '/api/diagnostics/tests/' + cbc._id, { active: true });
  t('no orphan files left after all rejected uploads', files().length === 0, files().join(','));

  // push + successful uploads
  r = await J('GET', '/api/diagnostics/push/key'); t('push: VAPID key generated & stored', r.j.enabled && r.j.publicKey.length > 60);
  const k1 = r.j.publicKey; r = await J('GET', '/api/diagnostics/push/key'); t('push: key stable across calls', r.j.publicKey === k1);
  r = await upload({ patientId: amit.patient._id, testName: 'Lipid profile' }, 'amit.pdf', PDF, 'application/pdf');
  t('upload 1 (PDF, patient has no subscription): saved, notify = no_subscription', r.s === 201 && r.j.notification.status === 'no_subscription', JSON.stringify(r));
  const rep1 = r.j; const tok1 = rep1.shareUrl.split('/').pop();
  t('share token is 48 hex chars', /^[a-f0-9]{48}$/.test(tok1));
  r = await J('POST', '/api/diagnostics/me/push', { subscription: { endpoint: 'http://insecure', keys: { p256dh: 'a', auth: 'b' } } }, { 'x-patient-token': amit.accessToken }); t('push: non-https endpoint rejected', r.s === 400);
  r = await J('POST', '/api/diagnostics/me/push', { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'a', auth: 'b' } } }, { 'x-patient-token': amit.accessToken }); t('push: subscription saved', r.s === 200 && db.PushSub._rows.length === 1);
  r = await J('POST', '/api/diagnostics/me/push', { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'a', auth: 'b' } } }, { 'x-patient-token': amit.accessToken }); t('push: same endpoint not duplicated', db.PushSub._rows.length === 1);
  r = await J('POST', '/api/diagnostics/me/push', { subscription: {} }); t('push: subscribe without token -> 401', r.s === 401);
  r = await upload({ patientId: amit.patient._id, testId: cbc._id }, 'cbc.jpg', JPG, 'image/jpeg'); t('upload 2 (JPG) + push accepted -> notify = sent', r.s === 201 && r.j.notification.status === 'sent', JSON.stringify(r));
  const tok2 = r.j.shareUrl.split('/').pop();
  pushBehavior = 'fail'; r = await upload({ patientId: amit.patient._id, testName: 'X-ray chest' }, 'xr.png', PNG, 'image/png'); t('upload 3 (PNG) + push provider error -> notify = failed (upload still saved)', r.s === 201 && r.j.notification.status === 'failed', JSON.stringify(r));
  pushBehavior = 'gone'; r = await upload({ patientId: amit.patient._id, testName: 'ECG' }, 'e.pdf', PDF, 'application/pdf'); t('upload 4 + subscription gone (410) -> dead subscription removed', r.s === 201 && r.j.notification.status === 'no_subscription' && db.PushSub._rows.length === 0, JSON.stringify(r));
  pushBehavior = 'ok';
  const ravRep = await upload({ patientId: ravi._id, testId: cbc._id }, 'ravi.pdf', Buffer.concat([PDF, Buffer.from('RAVI-ONLY')]), 'application/pdf'); const tokR = ravRep.j.shareUrl.split('/').pop();
  t('stored files = 5, named by random id with detected extension', files().length === 5 && files().every(f => /^\d+-[a-f0-9]{24}\.(pdf|jpg|png)$/.test(f)), files().join(','));

  // public report access
  r = await J('GET', '/api/diagnostics/public/reports/' + tok1); t('public: report metadata', r.s === 200 && r.j.patientName === 'Amit Rana' && r.j.testName === 'Lipid profile');
  let v = await fetch(B + r.j.viewUrl); t('public: view inline, correct type', v.status === 200 && v.headers.get('content-type').startsWith('application/pdf') && v.headers.get('content-disposition').startsWith('inline') && v.headers.get('x-content-type-options') === 'nosniff');
  let d = await fetch(B + r.j.downloadUrl); const body = Buffer.from(await d.arrayBuffer());
  t('public: download is attachment with exact original bytes', d.status === 200 && d.headers.get('content-disposition').startsWith('attachment') && body.equals(PDF));
  v = await fetch(B + `/api/diagnostics/public/reports/${tokR}/download`); const rb = Buffer.from(await v.arrayBuffer()); t("public: Ravi's token gives Ravi's file, not Amit's", rb.toString().includes('RAVI-ONLY') && !body.toString().includes('RAVI-ONLY'));
  r = await J('GET', '/api/diagnostics/public/reports/' + 'f'.repeat(48)); t('public: unknown token -> 404', r.s === 404);
  r = await J('GET', '/api/diagnostics/public/reports/..%2F..%2Fetc%2Fpasswd'); t('public: traversal-style token -> 404', r.s === 404);
  t('public: report page /report/<token> opens', (await fetch(B + '/diagnostics/report/' + tok1)).status === 200);

  // patient portal list
  r = await J('GET', '/api/diagnostics/me/reports', null, { 'x-patient-token': amit.accessToken }); t('portal: Amit sees only his 4 reports', r.s === 200 && r.j.length === 4 && r.j.every(x => x.link && !x.expired), JSON.stringify(r.j).slice(0, 150));
  r = await J('GET', '/api/diagnostics/me/reports', null, { 'x-patient-token': raviTok }); t("portal: Ravi sees only his 1 report", r.j.length === 1 && r.j[0].testName === 'CBC Full');

  // expiry
  const row = db.Report._rows.find(x => x.shareToken === tok1); row.expiresAt = new Date(Date.now() - 1000);
  r = await J('GET', '/api/diagnostics/public/reports/' + tok1); t('expiry: expired link -> 410 with message', r.s === 410 && /expired/.test(r.j.error));
  d = await fetch(B + `/api/diagnostics/public/reports/${tok1}/download`); t('expiry: expired download blocked', d.status === 410);
  r = await J('GET', '/api/diagnostics/me/reports', null, { 'x-patient-token': amit.accessToken }); t('expiry: portal marks it expired, no link', r.j.find(x => x.testName === 'Lipid profile').expired === true && r.j.find(x => x.testName === 'Lipid profile').link === null);
  r = await J('POST', `/api/diagnostics/reports/${row._id}/extend`); t('expiry: admin extend', r.s === 200);
  r = await J('GET', '/api/diagnostics/public/reports/' + tok1); t('expiry: link works again after extend', r.s === 200);
  r = await J('POST', '/api/diagnostics/reports/xyz/extend'); t('extend: invalid id -> 400', r.s === 400);
  r = await J('POST', '/api/diagnostics/reports/' + 'a'.repeat(24) + '/extend'); t('extend: unknown id -> 404', r.s === 404);

  // admin list
  r = await J('GET', '/api/diagnostics/reports'); t('admin list: 5 reports w/ patient + notify status, joined correctly', r.j.length === 5 && r.j.every(x => x.patient && x.notifyStatus) && r.j.some(x => x.notifyStatus === 'sent') && r.j.some(x => x.notifyStatus === 'failed'));
  t('admin list does not expose server file names', !JSON.stringify(r.j).includes('storedName'));
  r = await J('GET', '/api/diagnostics/nope'); t('unknown API route -> JSON 404', r.s === 404 && r.j.error);
  r = await fetch(B + '/api/diagnostics/tests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' }); t('malformed JSON -> 400', r.status === 400);

  console.log(`\nRESULT MODE=${MODE}: ${pass} passed, ${fail} failed`);
  srv.close(); fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH', e); process.exit(2); });
