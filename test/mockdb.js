// In-memory stand-in for the Mongoose models. Used ONLY by test/run.js (no MongoDB needed).
const mongoose = require('mongoose');
const path = require('path');
const newId = () => new mongoose.Types.ObjectId().toString();
const clone = o => (o === undefined ? o : JSON.parse(JSON.stringify(o), (k, v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? new Date(v) : v)));

function match(doc, f) {
  return Object.entries(f).every(([k, v]) => {
    if (k === '$or') return v.some(x => match(doc, x));
    const val = doc[k];
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$regex' in v) return new RegExp(v.$regex, v.$options || '').test(String(val ?? ''));
      if ('$in' in v) return v.$in.map(String).includes(String(val));
      return false;
    }
    return String(val) === String(v);
  });
}

function model(name, { unique = [], defaults = {}, compound = null } = {}) {
  const rows = [];
  const dupe = (d, exceptId) => {
    for (const u of unique) if (d[u] != null && rows.some(r => r._id !== exceptId && String(r[u]) === String(d[u]))) return true;
    if (compound && rows.some(r => r._id !== exceptId && compound.every(c => String(r[c]) === String(d[c])))) return true;
    return false;
  };
  const dupErr = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
  class Query {
    constructor(list) { this.list = list; this._sel = null; }
    sort(s) { const [k, d] = Object.entries(s)[0]; this.list.sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * d); return this; }
    limit(n) { this.list = this.list.slice(0, n); return this; }
    select(s) { this._sel = s; return this; }
    lean() { return this; }
    then(res, rej) {
      let out = this.list.map(clone);
      if (this._sel) {
        const s = String(this._sel).split(/\s+/);
        out = out.map(o => {
          if (s.every(x => x.startsWith('-'))) { s.forEach(x => delete o[x.slice(1)]); return o; }
          const keep = { _id: o._id }; s.forEach(x => { keep[x] = o[x]; }); return keep;
        });
      }
      return Promise.resolve(out).then(res, rej);
    }
  }
  class OneQuery {
    constructor(doc) { this.doc = doc; this._sel = null; }
    select(s) { this._sel = s; return this; }
    lean() { return this; }
    then(res, rej) {
      let o = this.doc ? clone(this.doc) : null;
      if (o && this._sel) String(this._sel).split(/\s+/).forEach(x => { if (x.startsWith('-')) delete o[x.slice(1)]; });
      return Promise.resolve(o).then(res, rej);
    }
  }
  return {
    _rows: rows,
    modelName: name,
    init: async () => {},
    async create(d) {
      const doc = Object.assign({}, clone(defaults), clone(d), { _id: newId(), createdAt: new Date(), updatedAt: new Date() });
      Object.keys(doc).forEach(k => doc[k] === undefined && delete doc[k]);
      if (dupe(doc)) throw dupErr();
      rows.push(doc);
      return clone(doc);
    },
    find: f => new Query(rows.filter(r => match(r, f || {}))),
    findOne: f => new OneQuery(rows.find(r => match(r, f || {}))),
    findById: id => new OneQuery(rows.find(r => r._id === String(id))),
    countDocuments: async f => rows.filter(r => match(r, f || {})).length,
    async findByIdAndUpdate(id, u) { return this.findOneAndUpdate({ _id: String(id) }, u); },
    async findOneAndUpdate(f, u, o = {}) {
      let r = rows.find(x => match(x, f));
      if (!r) {
        if (!o.upsert) return null;
        r = Object.assign({}, clone(defaults), clone(f), { _id: newId(), createdAt: new Date() }); rows.push(r);
      }
      const next = Object.assign({}, r, clone(u.$set || {}), { updatedAt: new Date() });
      if (dupe(next, r._id)) throw dupErr();
      Object.assign(r, next);
      return clone(r);
    },
    async deleteOne(f) { const i = rows.findIndex(r => match(r, f)); if (i >= 0) rows.splice(i, 1); }
  };
}

const real = require('../src/diagnostics/models');
const mocks = {
  Center: model('Center'),
  Test: model('Test', { defaults: { active: true }, compound: ['nameKey', 'category'] }),
  Patient: model('Patient', { unique: ['mobile', 'accessToken'], defaults: { gender: 'Not specified', qrSource: false } }),
  Report: model('Report', { unique: ['shareToken'] }),
  PushSub: model('PushSub', { unique: ['endpoint'] }),
  Setting: model('Setting', { unique: ['key'] }),
  CATEGORIES: real.CATEGORIES, GENDERS: real.GENDERS
};
require.cache[path.resolve(__dirname, '../src/diagnostics/models.js')].exports = mocks;
mongoose.connect = async () => mongoose;
module.exports = mocks;
