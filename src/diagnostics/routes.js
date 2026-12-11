const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const QRCode = require('qrcode');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const webpush = require('web-push');
const { Center, Test, Patient, Report, PushSub, Setting, CATEGORIES, GENDERS } = require('./models');

/* ---------- config ---------- */
const PORT = Number(process.env.PORT) || 5000;
const MOUNT = '/diagnostics';
const BASE = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const LINK_DAYS = Math.max(1, Number(process.env.REPORT_LINK_DAYS) || 30);
const DAY = 86400000;
const MAX_FILE = 15 * 1024 * 1024;
const uploadRoot = path.resolve(process.env.UPLOAD_DIR || 'private-uploads/reports');
fs.mkdirSync(uploadRoot, { recursive: true });

let cloudinary = null;
if (process.env.CLOUDINARY_URL) {
  cloudinary = require('cloudinary').v2;
} else if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) {
  cloudinary = require('cloudinary').v2;
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true
  });
}

/* ---------- helpers ---------- */
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const isId = v => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
const escRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const newToken = () => crypto.randomBytes(24).toString('hex');
const sameName = (a, b) => String(a).trim().replace(/\s+/g, ' ').toLowerCase() === String(b).trim().replace(/\s+/g, ' ').toLowerCase();

function normMobile(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

function parsePatient(b) {
  const name = String(b.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 100) return { error: 'Enter the full name (2-100 characters)' };
  const mobile = normMobile(b.mobile);
  if (!/^\d{10,15}$/.test(mobile)) return { error: 'Enter a valid mobile number (10-15 digits)' };
  let age;
  if (b.age !== undefined && b.age !== null && String(b.age).trim() !== '') {
    age = Number(b.age);
    if (!Number.isInteger(age) || age < 0 || age > 120) return { error: 'Age must be a whole number between 0 and 120' };
  }
  const gender = b.gender ? String(b.gender) : 'Not specified';
  if (!GENDERS.includes(gender)) return { error: 'Invalid gender value' };
  return { name, mobile, age, gender };
}

const publicPatient = p => ({ _id: p._id, name: p.name, mobile: p.mobile, age: p.age, gender: p.gender, qrSource: !!p.qrSource });
const expiryOf = r => (r.expiresAt ? new Date(r.expiresAt) : new Date(new Date(r.createdAt).getTime() + LINK_DAYS * DAY));
const unlinkQuiet = p => (p ? fs.promises.unlink(p).catch(() => {}) : Promise.resolve());

/* ---------- file content sniffing ---------- */
async function sniff(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(8);
    const { bytesRead } = await fh.read(buf, 0, 8, 0);
    const b = buf.subarray(0, bytesRead);
    if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: '.pdf' };
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
    if (b.length >= 8 && b.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png' };
    return null;
  } finally {
    await fh.close();
  }
}

/* ---------- upload ---------- */
const allowedMime = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const upload = multer({
  storage: multer.diskStorage({
    destination: (_, __, cb) => cb(null, uploadRoot),
    filename: (_, __, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(12).toString('hex')}.upload`)
  }),
  limits: { fileSize: MAX_FILE, files: 1 },
  fileFilter: (req, file, cb) => {
    if (allowedMime.has(file.mimetype)) return cb(null, true);
    req.rejectedType = true;
    cb(null, false);
  }
});

/* ---------- web push ---------- */
let vapid = null;
async function initPush() {
  if (vapid) return vapid;
  let keys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else {
    let s = await Setting.findOne({ key: 'vapid' }).lean();
    if (!s) {
      try {
        await Setting.create({ key: 'vapid', value: webpush.generateVAPIDKeys() });
      } catch (e) {
        if (e.code !== 11000) throw e;
      }
      s = await Setting.findOne({ key: 'vapid' }).lean();
    }
    keys = s.value;
  }
  // web-push only accepts an https: URL or a mailto: address as the VAPID subject
  const subject = process.env.VAPID_SUBJECT || (BASE.startsWith('https://') ? BASE : 'mailto:admin@diagnostics.local');
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
  vapid = keys;
  return keys;
}

async function notifyPatient(patientId, report) {
  let keys;
  try {
    keys = await initPush();
  } catch (e) {
    return { status: 'push_disabled', detail: `Push is not available: ${e.message}` };
  }
  if (!keys) return { status: 'push_disabled', detail: 'Push is not available' };
  const subs = await PushSub.find({ patient: patientId }).lean();
  if (!subs.length) return { status: 'no_subscription', detail: 'Patient has not enabled notifications on any device' };
  const payload = JSON.stringify({
    title: 'Your report is ready',
    body: `${report.testName} report is available. Tap to view.`,
    url: `${MOUNT}/my-reports`
  });
  let sent = 0, failed = 0, lastErr = '';
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 86400 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        await PushSub.deleteOne({ _id: s._id });
      } else {
        failed++;
        lastErr = e.statusCode ? `push service returned ${e.statusCode}` : e.message;
      }
    }
  }
  if (sent) return { status: 'sent', detail: `Accepted by the push service for ${sent} device(s)` };
  if (failed) return { status: 'failed', detail: `Notification failed: ${lastErr}` };
  return { status: 'no_subscription', detail: 'Saved subscription had expired and was removed' };
}

/* ---------- QR (saved once, reused until regenerated) ---------- */
async function buildQr() {
  const target = `${BASE}${MOUNT}/register`;
  const png = await QRCode.toBuffer(target, { width: 640, margin: 2 });
  if (cloudinary) {
    const up = await new Promise((resolve, reject) => {
      cloudinary.uploader.upload_stream(
        { folder: 'diagnostics-center', public_id: `center-qr-${Date.now()}`, resource_type: 'image' },
        (err, r) => (err ? reject(err) : resolve(r))
      ).end(png);
    }).catch(e => {
      const err = new Error(`Cloudinary upload failed: ${e.message || e}`);
      err.status = 502;
      throw err;
    });
    return { image: up.secure_url, publicId: up.public_id, targetUrl: target, storage: 'cloudinary' };
  }
  return { image: `data:image/png;base64,${png.toString('base64')}`, publicId: '', targetUrl: target, storage: 'database' };
}

async function saveQr(qr) {
  const old = await Setting.findOne({ key: 'qr' }).lean();
  if (old) await Setting.findOneAndUpdate({ key: 'qr' }, { $set: { value: qr } }, { new: true });
  else await Setting.create({ key: 'qr', value: qr });
  if (old && old.value && old.value.publicId && cloudinary) {
    cloudinary.uploader.destroy(old.value.publicId).catch(e => console.error('Old QR cleanup failed:', e.message || e));
  }
}

const qrView = qr => ({
  url: qr.targetUrl,
  image: qr.image,
  storage: qr.storage,
  stale: qr.targetUrl !== `${BASE}${MOUNT}/register`
});

/* ---------- app ---------- */
const router = express.Router();
router.use(express.json({ limit: '1mb' }));

router.get('/health', (_, res) => res.json({ ok: true, service: 'diagnostics-center', db: mongoose.connection.readyState === 1 }));
router.get('/meta', (_, res) => res.json({ categories: CATEGORIES, genders: GENDERS, linkDays: LINK_DAYS, qrStorage: cloudinary ? 'cloudinary' : 'database' }));

/* --- center --- */
router.get('/center', asyncRoute(async (_, res) => res.json(await Center.findOne().lean())));
router.put('/center', asyncRoute(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Center name is required' });
  const email = String(b.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address' });
  const data = {
    name,
    address: String(b.address || '').trim(),
    phone: String(b.phone || '').trim(),
    email,
    registrationNumber: String(b.registrationNumber || '').trim()
  };
  const existing = await Center.findOne().lean();
  const center = existing
    ? await Center.findByIdAndUpdate(existing._id, { $set: data }, { new: true, runValidators: true })
    : await Center.create(data);
  res.json(center);
}));

/* public (patient-facing) center info: only what a patient needs to see */
router.get('/public/center', asyncRoute(async (_, res) => {
  const c = await Center.findOne().select('name address phone').lean();
  res.json(c ? { name: c.name, address: c.address || '', phone: c.phone || '' } : { name: '', address: '', phone: '' });
}));

/* --- stats --- */
router.get('/stats', asyncRoute(async (_, res) => {
  const [patients, qrPatients, reports, activeTests] = await Promise.all([
    Patient.countDocuments({}),
    Patient.countDocuments({ qrSource: true }),
    Report.countDocuments({}),
    Test.countDocuments({ active: true })
  ]);
  res.json({ patients, qrPatients, reports, activeTests });
}));

/* --- tests --- */
router.get('/tests', asyncRoute(async (_, res) => res.json(await Test.find().sort({ category: 1, name: 1 }).lean())));

async function testDuplicate(nameKey, category, exceptId) {
  const found = await Test.findOne({ nameKey, category }).lean();
  return !!found && String(found._id) !== String(exceptId || '');
}

router.post('/tests', asyncRoute(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim().replace(/\s+/g, ' ');
  const category = String(b.category || '').trim();
  if (!name) return res.status(400).json({ error: 'Test name is required' });
  if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'Choose a valid category' });
  const nameKey = name.toLowerCase();
  if (await testDuplicate(nameKey, category)) return res.status(409).json({ error: `"${name}" already exists in ${category}` });
  res.status(201).json(await Test.create({ name, nameKey, category, description: String(b.description || '').trim(), active: true }));
}));

router.patch('/tests/:id', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid test id' });
  const current = await Test.findById(req.params.id).lean();
  if (!current) return res.status(404).json({ error: 'Test not found' });
  const b = req.body || {};
  const set = {};
  if (b.name !== undefined) {
    const name = String(b.name).trim().replace(/\s+/g, ' ');
    if (!name) return res.status(400).json({ error: 'Test name is required' });
    set.name = name;
    set.nameKey = name.toLowerCase();
  }
  if (b.category !== undefined) {
    if (!CATEGORIES.includes(b.category)) return res.status(400).json({ error: 'Choose a valid category' });
    set.category = b.category;
  }
  if (b.description !== undefined) set.description = String(b.description).trim();
  if (b.active !== undefined) {
    if (typeof b.active !== 'boolean') return res.status(400).json({ error: 'active must be true or false' });
    set.active = b.active;
  }
  if (!Object.keys(set).length) return res.status(400).json({ error: 'Nothing to update' });
  if (await testDuplicate(set.nameKey || current.nameKey, set.category || current.category, current._id)) {
    return res.status(409).json({ error: 'Another test with this name and category already exists' });
  }
  res.json(await Test.findByIdAndUpdate(req.params.id, { $set: set }, { new: true, runValidators: true }));
}));

/* --- patients --- */
async function registerPatient(req, res, viaQr) {
  const p = parsePatient(req.body || {});
  if (p.error) return res.status(400).json({ error: p.error });
  const existing = await Patient.findOne({ mobile: p.mobile });
  if (existing) {
    if (!sameName(existing.name, p.name)) {
      return res.status(409).json({ error: 'This mobile number is already registered under a different name. Please contact reception.' });
    }
    if (!viaQr) return res.status(409).json({ error: `This mobile number is already registered for ${existing.name}` });
    const upd = { lastQrCheckinAt: new Date() };
    if (!existing.qrSource) { upd.qrSource = true; upd.qrRegisteredAt = new Date(); }
    if (!existing.accessToken) upd.accessToken = newToken();
    if (existing.age == null && p.age != null) upd.age = p.age;
    if ((!existing.gender || existing.gender === 'Not specified') && p.gender !== 'Not specified') upd.gender = p.gender;
    const doc = await Patient.findByIdAndUpdate(existing._id, { $set: upd }, { new: true });
    return res.status(200).json({ existing: true, patient: publicPatient(doc), accessToken: doc.accessToken });
  }
  const data = { name: p.name, mobile: p.mobile, gender: p.gender, qrSource: viaQr };
  if (p.age != null) data.age = p.age;
  if (viaQr) {
    data.accessToken = newToken();
    data.qrRegisteredAt = new Date();
    data.lastQrCheckinAt = new Date();
  }
  try {
    const doc = await Patient.create(data);
    res.status(201).json({ existing: false, patient: publicPatient(doc), accessToken: viaQr ? doc.accessToken : undefined });
  } catch (e) {
    if (e.code === 11000) return res.status(409).json({ error: 'This mobile number was just registered. Please try again.' });
    throw e;
  }
}
router.post('/patients', asyncRoute((req, res) => registerPatient(req, res, false)));
router.post('/checkin', asyncRoute((req, res) => registerPatient(req, res, true)));

router.get('/patients', asyncRoute(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  let filter = {};
  if (q) {
    const or = [{ name: { $regex: escRegex(q), $options: 'i' } }, { mobile: { $regex: escRegex(q) } }];
    const digits = normMobile(q);
    if (digits && digits !== q) or.push({ mobile: { $regex: escRegex(digits) } });
    filter = { $or: or };
  }
  const [items, total] = await Promise.all([
    Patient.find(filter).select('-accessToken').sort({ createdAt: -1 }).limit(limit).lean(),
    Patient.countDocuments(filter)
  ]);
  res.json({ items, total });
}));

/* --- QR --- */
router.get('/qr', asyncRoute(async (_, res) => {
  let s = await Setting.findOne({ key: 'qr' }).lean();
  if (!s) {
    const qr = await buildQr();
    await saveQr(qr);
    s = { value: qr };
  }
  res.json(qrView(s.value));
}));
router.post('/qr/regenerate', asyncRoute(async (_, res) => {
  const qr = await buildQr();
  await saveQr(qr);
  res.json(qrView(qr));
}));

/* --- patient portal (device token) --- */
const patientAuth = asyncRoute(async (req, res, next) => {
  const t = String(req.get('x-patient-token') || '');
  if (!/^[a-f0-9]{48}$/.test(t)) return res.status(401).json({ error: 'Not registered on this device' });
  const p = await Patient.findOne({ accessToken: t });
  if (!p) return res.status(401).json({ error: 'Not registered on this device' });
  req.patient = p;
  next();
});

router.get('/me', patientAuth, (req, res) => res.json({ patient: publicPatient(req.patient) }));

router.get('/me/reports', patientAuth, asyncRoute(async (req, res) => {
  const reports = await Report.find({ patient: req.patient._id }).sort({ createdAt: -1 }).limit(100).lean();
  const now = new Date();
  res.json(reports.map(r => {
    const exp = expiryOf(r);
    const expired = exp <= now;
    return { id: r._id, testName: r.testName, createdAt: r.createdAt, expiresAt: exp, expired, link: expired ? null : `${MOUNT}/report/${r.shareToken}` };
  }));
}));

router.get('/push/key', asyncRoute(async (_, res) => {
  try {
    const k = await initPush();
    res.json({ enabled: true, publicKey: k.publicKey });
  } catch (e) {
    res.json({ enabled: false });
  }
}));

router.post('/me/push', patientAuth, asyncRoute(async (req, res) => {
  const sub = (req.body || {}).subscription || {};
  const endpoint = String(sub.endpoint || '');
  if (!/^https:\/\//.test(endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    return res.status(400).json({ error: 'Invalid push subscription' });
  }
  await PushSub.findOneAndUpdate(
    { endpoint },
    { $set: { patient: req.patient._id, endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } } },
    { upsert: true, new: true }
  );
  res.json({ ok: true });
}));

/* --- reports (admin) --- */
router.post('/reports', upload.single('report'), asyncRoute(async (req, res) => {
  const tmp = req.file && req.file.path;
  let finalPath = null;
  const fail = async (code, msg) => {
    await unlinkQuiet(tmp);
    return res.status(code).json({ error: msg });
  };
  try {
    if (!req.file) {
      return res.status(400).json({ error: req.rejectedType ? 'Invalid file type. Only PDF, JPG and PNG are allowed.' : 'Select a PDF, JPG or PNG report (max 15 MB)' });
    }
    const { patientId, testId, testName } = req.body || {};
    if (!isId(patientId)) return fail(400, 'Select a valid patient');
    const patient = await Patient.findById(patientId);
    if (!patient) return fail(404, 'Patient not found');
    let test = null;
    if (testId) {
      if (!isId(testId)) return fail(400, 'Invalid test');
      test = await Test.findById(testId);
      if (!test) return fail(404, 'Test not found');
      if (!test.active) return fail(400, 'This test is deactivated');
    }
    const name = test ? test.name : String(testName || '').trim().slice(0, 120);
    if (!name) return fail(400, 'Select a test or enter a report name');

    const kind = await sniff(tmp);
    if (!kind) return fail(400, 'File content is not a valid PDF, JPG or PNG');
    if (kind.mime !== req.file.mimetype) return fail(400, 'File content does not match its type');

    const storedName = req.file.filename.replace(/\.upload$/, kind.ext);
    finalPath = path.join(uploadRoot, storedName);
    await fs.promises.rename(tmp, finalPath);

    let report;
    try {
      report = await Report.create({
        patient: patient._id,
        test: test ? test._id : undefined,
        testName: name,
        fileName: String(req.file.originalname || `report${kind.ext}`).slice(0, 200),
        storedName,
        mimeType: kind.mime,
        size: req.file.size,
        shareToken: newToken(),
        expiresAt: new Date(Date.now() + LINK_DAYS * DAY),
        notifyStatus: 'pending',
        uploadedBy: 'Center Admin'
      });
    } catch (e) {
      await unlinkQuiet(finalPath);
      throw e;
    }

    let note;
    try {
      note = await notifyPatient(patient._id, report);
    } catch (e) {
      note = { status: 'failed', detail: `Notification error: ${e.message}` };
    }
    await Report.findByIdAndUpdate(report._id, { $set: { notifyStatus: note.status, notifyDetail: note.detail } });
    res.status(201).json({
      report: { _id: report._id, testName: report.testName, expiresAt: report.expiresAt },
      shareUrl: `${BASE}${MOUNT}/report/${report.shareToken}`,
      notification: note
    });
  } catch (e) {
    await unlinkQuiet(tmp);
    await unlinkQuiet(finalPath);
    throw e;
  }
}));

router.get('/reports', asyncRoute(async (_, res) => {
  const reports = await Report.find().sort({ createdAt: -1 }).limit(100).lean();
  const ids = [...new Set(reports.map(r => String(r.patient)))];
  const pats = ids.length ? await Patient.find({ _id: { $in: ids } }).select('name mobile').lean() : [];
  const byId = new Map(pats.map(p => [String(p._id), p]));
  const now = new Date();
  res.json(reports.map(r => {
    const exp = expiryOf(r);
    return {
      _id: r._id,
      testName: r.testName,
      fileName: r.fileName,
      createdAt: r.createdAt,
      expiresAt: exp,
      expired: exp <= now,
      notifyStatus: r.notifyStatus,
      notifyDetail: r.notifyDetail,
      shareToken: r.shareToken,
      patient: byId.get(String(r.patient)) || null
    };
  }));
}));

router.post('/reports/:id/extend', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid report id' });
  const r = await Report.findById(req.params.id).lean();
  if (!r) return res.status(404).json({ error: 'Report not found' });
  const start = Math.max(Date.now(), expiryOf(r).getTime());
  const expiresAt = new Date(start + LINK_DAYS * DAY);
  await Report.findByIdAndUpdate(r._id, { $set: { expiresAt } });
  res.json({ expiresAt });
}));

/* --- public report access --- */
async function loadPublicReport(token, res) {
  if (!/^[a-f0-9]{48}$/.test(token)) { res.status(404).json({ error: 'Report link is invalid' }); return null; }
  const r = await Report.findOne({ shareToken: token }).lean();
  if (!r) { res.status(404).json({ error: 'Report link is invalid' }); return null; }
  if (expiryOf(r) <= new Date()) {
    res.status(410).json({ error: 'This report link has expired. Please contact the diagnostic center.' });
    return null;
  }
  return r;
}
function reportFile(r) {
  const f = path.resolve(uploadRoot, r.storedName);
  return f.startsWith(uploadRoot + path.sep) && fs.existsSync(f) ? f : null;
}
const fileHeaders = (r, disp) => ({
  'Content-Type': r.mimeType,
  'Content-Disposition': `${disp}; filename*=UTF-8''${encodeURIComponent(r.fileName)}`,
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store'
});

router.get('/public/reports/:token', asyncRoute(async (req, res) => {
  const r = await loadPublicReport(req.params.token, res);
  if (!r) return;
  const p = await Patient.findById(r.patient).select('name').lean();
  res.json({
    patientName: p ? p.name : '',
    testName: r.testName,
    fileName: r.fileName,
    mimeType: r.mimeType,
    createdAt: r.createdAt,
    expiresAt: expiryOf(r),
    viewUrl: `/api${MOUNT}/public/reports/${req.params.token}/view`,
    downloadUrl: `/api${MOUNT}/public/reports/${req.params.token}/download`
  });
}));
router.get('/public/reports/:token/view', asyncRoute(async (req, res) => {
  const r = await loadPublicReport(req.params.token, res);
  if (!r) return;
  const f = reportFile(r);
  if (!f) return res.status(404).json({ error: 'Report file not found' });
  res.sendFile(f, { headers: fileHeaders(r, 'inline') });
}));
router.get('/public/reports/:token/download', asyncRoute(async (req, res) => {
  const r = await loadPublicReport(req.params.token, res);
  if (!r) return;
  const f = reportFile(r);
  if (!f) return res.status(404).json({ error: 'Report file not found' });
  res.sendFile(f, { headers: fileHeaders(r, 'attachment') });
}));

/* ---------- errors ---------- */
router.use((req, res) => res.status(404).json({ error: 'Not found' }));
router.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File exceeds 15 MB limit' : err.message });
  }
  if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id or value' });
  if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
  if (err.code === 11000) return res.status(409).json({ error: 'Duplicate record' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
});

/* ---------- exports ---------- */
router.initModels = async () => {
  const models = [Center, Test, Patient, Report, PushSub, Setting];
  const results = await Promise.allSettled(models.map(m => m.init()));
  results.forEach((r, i) => {
    if (r.status === 'rejected') console.warn(`Diagnostics index warning on ${models[i].modelName}: ${r.reason && r.reason.message}`);
  });
};
module.exports = router;
