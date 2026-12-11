// Clinic QR self check-in: patient scans, fills details, gets a token for today's queue.
const express = require('express');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { Doctor, Patient, Visit } = require('./models');

const PORT = Number(process.env.PORT) || 5000;
const BASE = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const CLINIC_NAME = process.env.CLINIC_NAME || 'Our Clinic';
const router = express.Router();

const route = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => res.status(400).json({ error: e.message }));
const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const code = p => `${p}-${Date.now().toString().slice(-8)}-${Math.floor(Math.random() * 90 + 10)}`;
const isId = v => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
const sameName = (a, b) => String(a).trim().replace(/\s+/g, ' ').toLowerCase() === String(b).trim().replace(/\s+/g, ' ').toLowerCase();
function normPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

async function aheadOf(visit) {
  const f = { visitDate: { $gte: dayStart() }, status: { $in: ['Waiting', 'In Consultation'] }, tokenNumber: { $lt: visit.tokenNumber } };
  if (visit.doctor) f.doctor = visit.doctor;
  return Visit.countDocuments(f);
}
async function tokenView(visit, patient, doctor) {
  return {
    visitKey: visit.checkinKey,
    token: visit.tokenNumber,
    status: visit.status,
    today: new Date(visit.visitDate) >= dayStart(),
    ahead: visit.status === 'Waiting' || visit.status === 'In Consultation' ? await aheadOf(visit) : 0,
    doctor: doctor ? { name: doctor.name, specialization: doctor.specialization || '' } : null,
    patient: { name: patient.name, phone: patient.phone, age: patient.age, gender: patient.gender }
  };
}

/* admin: the QR image (deterministic from BASE_URL, so nothing to store) */
router.get('/qr', route(async (_, res) => {
  const url = `${BASE}/clinics/register`;
  const png = await QRCode.toBuffer(url, { width: 640, margin: 2 });
  res.json({ url, image: `data:image/png;base64,${png.toString('base64')}`, local: /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(url) });
}));

/* patient page: clinic name + doctors to pick from */
router.get('/public/info', route(async (_, res) => {
  const doctors = await Doctor.find({ active: true }).sort('name').select('name specialization').lean();
  res.json({ clinicName: CLINIC_NAME, doctors: doctors.map(d => ({ _id: d._id, name: d.name, specialization: d.specialization || '' })) });
}));

/* patient scans and checks in -> patient record + token */
router.post('/public/checkin', route(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Please enter your full name' });
  const phone = normPhone(b.phone);
  if (!/^\d{10,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid mobile number (10 digits)' });
  let age;
  if (b.age !== undefined && String(b.age).trim() !== '') {
    age = Number(b.age);
    if (!Number.isInteger(age) || age < 0 || age > 120) return res.status(400).json({ error: 'Age must be a whole number between 0 and 120' });
  }
  const gender = ['Male', 'Female', 'Other'].includes(b.gender) ? b.gender : null;
  if (!gender) return res.status(400).json({ error: 'Please select gender' });
  const complaint = String(b.complaint || '').trim().slice(0, 500);

  let doctor = null;
  if (b.doctorId) {
    if (!isId(String(b.doctorId))) return res.status(400).json({ error: 'Invalid doctor' });
    doctor = await Doctor.findById(b.doctorId);
    if (!doctor || !doctor.active) return res.status(400).json({ error: 'This doctor is not available' });
  }

  // same phone + same name = same patient (family members can share one phone)
  const candidates = await Patient.find({ phone });
  let patient = candidates.find(p => sameName(p.name, name));
  if (!patient) patient = await Patient.create({ patientCode: code('CLP'), name, phone, gender, ...(age != null ? { age } : {}) });

  // already waiting today with this doctor -> give the same token back, no duplicate
  const open = await Visit.findOne({ patient: patient._id, doctor: doctor ? doctor._id : null, visitDate: { $gte: dayStart() }, status: { $in: ['Waiting', 'In Consultation'] } });
  if (open) {
    if (!open.checkinKey) { open.checkinKey = crypto.randomBytes(16).toString('hex'); await open.save(); }
    return res.json({ existing: true, ...(await tokenView(open, patient, doctor)) });
  }

  const last = await Visit.findOne({ visitDate: { $gte: dayStart() }, doctor: doctor ? doctor._id : null }).sort({ tokenNumber: -1 });
  const visit = await Visit.create({
    visitCode: code('VIS'),
    patient: patient._id,
    doctor: doctor ? doctor._id : undefined,
    tokenNumber: (last ? last.tokenNumber : 0) + 1,
    initialAssessment: complaint ? `${complaint} (via QR)` : 'Checked in via QR',
    checkinKey: crypto.randomBytes(16).toString('hex')
  });
  res.status(201).json({ existing: false, ...(await tokenView(visit, patient, doctor)) });
}));

/* live token status for the patient's phone */
router.get('/public/token/:key', route(async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.key)) return res.status(404).json({ error: 'Token not found' });
  const visit = await Visit.findOne({ checkinKey: req.params.key });
  if (!visit) return res.status(404).json({ error: 'Token not found' });
  const [patient, doctor] = await Promise.all([Patient.findById(visit.patient), visit.doctor ? Doctor.findById(visit.doctor) : null]);
  res.json(await tokenView(visit, patient, doctor));
}));

module.exports = router;
