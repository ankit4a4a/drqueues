const mongoose = require('mongoose');
const { Schema } = mongoose;

const CATEGORIES = ['Blood Test', 'CT Scan', 'MRI', 'X-Ray', 'Ultrasound', 'ECG', 'Other'];
const GENDERS = ['Male', 'Female', 'Other', 'Not specified'];

const CenterSchema = new Schema({
  name: { type: String, required: true, trim: true },
  address: { type: String, default: '' },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  registrationNumber: { type: String, default: '' }
}, { timestamps: true });

const TestSchema = new Schema({
  name: { type: String, required: true, trim: true },
  nameKey: { type: String, required: true },
  category: { type: String, required: true, enum: CATEGORIES },
  description: { type: String, default: '' },
  active: { type: Boolean, default: true }
}, { timestamps: true });
TestSchema.index({ nameKey: 1, category: 1 }, { unique: true });

const PatientSchema = new Schema({
  name: { type: String, required: true, trim: true },
  mobile: { type: String, required: true, trim: true, unique: true },
  age: { type: Number, min: 0, max: 120 },
  gender: { type: String, enum: GENDERS, default: 'Not specified' },
  qrSource: { type: Boolean, default: false },
  qrRegisteredAt: { type: Date },
  lastQrCheckinAt: { type: Date },
  accessToken: { type: String, unique: true, sparse: true }
}, { timestamps: true });

const ReportSchema = new Schema({
  patient: { type: Schema.Types.ObjectId, ref: 'DiagnosticPatient', required: true, index: true },
  test: { type: Schema.Types.ObjectId, ref: 'DiagnosticTest' },
  testName: { type: String, required: true },
  fileName: { type: String, required: true },
  storedName: { type: String, required: true },
  mimeType: { type: String, required: true },
  size: { type: Number },
  shareToken: { type: String, required: true, unique: true },
  expiresAt: { type: Date },
  notifyStatus: { type: String, enum: ['pending', 'sent', 'no_subscription', 'failed', 'push_disabled'], default: 'pending' },
  notifyDetail: { type: String, default: '' },
  uploadedBy: { type: String, default: 'Center Admin' }
}, { timestamps: true });

const PushSubSchema = new Schema({
  patient: { type: Schema.Types.ObjectId, ref: 'DiagnosticPatient', required: true, index: true },
  endpoint: { type: String, required: true, unique: true },
  keys: { p256dh: String, auth: String }
}, { timestamps: true });

const SettingSchema = new Schema({
  key: { type: String, required: true, unique: true },
  value: { type: Schema.Types.Mixed }
}, { timestamps: true });

module.exports = {
  Center: mongoose.model('DiagnosticCenter', CenterSchema),
  Test: mongoose.model('DiagnosticTest', TestSchema),
  Patient: mongoose.model('DiagnosticPatient', PatientSchema),
  Report: mongoose.model('DiagnosticReport', ReportSchema),
  PushSub: mongoose.model('DiagnosticPushSub', PushSubSchema),
  Setting: mongoose.model('DiagnosticSetting', SettingSchema),
  CATEGORIES,
  GENDERS
};
