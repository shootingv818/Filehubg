'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const MAX_LOGS = 3000;
let db = { files: {}, logs: [], totals: { uploads: 0, clicks: 0, bytes: 0 } };
let queue = Promise.resolve();

function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      db.files = parsed.files || {};
      db.logs = Array.isArray(parsed.logs) ? parsed.logs : [];
      db.totals = Object.assign({ uploads: 0, clicks: 0, bytes: 0 }, parsed.totals);
    }
  } catch (e) { console.error('store load error:', e.message); }
}
function persist() {
  queue = queue.then(() => new Promise((resolve) => {
    const tmp = STORE_PATH + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), 'utf8', (err) => {
      if (err) { console.error('store write error:', err.message); return resolve(); }
      fs.rename(tmp, STORE_PATH, (err2) => {
        if (err2) console.error('store rename error:', err2.message);
        resolve();
      });
    });
  })).catch((e) => console.error('persist error:', e.message));
  return queue;
}
function statusOf(f) {
  if (f.disabled) return 'غیرفعال';
  if (f.expiresAt && new Date(f.expiresAt).getTime() <= Date.now()) return 'منقضی شده';
  return 'فعال';
}
function publicFile(f) {
  const today = dayKey();
  return {
    code: f.code, name: f.originalName, size: f.size, mime: f.mime,
    createdAt: f.createdAt, updatedAt: f.updatedAt || f.createdAt,
    expiresAt: f.expiresAt || null, status: statusOf(f), clicks: f.clicks || 0,
    clicksToday: (f.byDay && f.byDay[today]) || 0,
    url: '/d/' + f.code, directUrl: '/api/download/' + f.code
  };
}
function chartData() {
  const labels = [], uploads = [], clicks = [];
  for (let i = 13; i >= 0; i--) {
    const date = new Date();
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - i);
    const key = dayKey(date);
    labels.push(new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric' }).format(date));
    uploads.push(Object.values(db.files).filter((f) => dayKey(new Date(f.createdAt)) === key).length);
    clicks.push(db.logs.filter((l) => l.fileCode && dayKey(new Date(l.createdAt)) === key).length);
  }
  return { labels, uploads, clicks };
}

const store = {
  addFile(rec) {
    db.files[rec.code] = {
      code: rec.code, originalName: rec.originalName, storedName: rec.storedName,
      size: rec.size, mime: rec.mime, createdAt: new Date().toISOString(),
      expiresAt: rec.expiresAt || null, disabled: false, clicks: 0, byDay: {},
      deleteToken: rec.deleteToken
    };
    db.totals.uploads += 1;
    db.totals.bytes += rec.size || 0;
    persist();
    return db.files[rec.code];
  },
  getFile(code) { return db.files[code] || null; },
  getPublic(code) { const f = this.getFile(code); return f ? publicFile(f) : null; },
  getAvailable(code) {
    const f = this.getFile(code);
    return f && statusOf(f) === 'فعال' ? f : null;
  },
  addLog(code, event, visitor, extra = {}) {
    const log = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      fileCode: code || null, fileName: extra.fileName || null,
      event, result: extra.result || 'موفق', status: extra.status || 200,
      createdAt: new Date().toISOString(), ...visitor
    };
    db.logs.unshift(log);
    if (db.logs.length > MAX_LOGS) db.logs.length = MAX_LOGS;
    if (code && db.files[code] && log.result === 'موفق') {
      const f = db.files[code];
      f.clicks = (f.clicks || 0) + 1;
      const day = dayKey();
      f.byDay = f.byDay || {};
      f.byDay[day] = (f.byDay[day] || 0) + 1;
      db.totals.clicks += 1;
    }
    persist();
    return log.id;
  },
  enrichLog(id, code, context) {
    const log = db.logs.find((l) => l.id === id && l.fileCode === code && !l.enriched);
    if (!log) return;
    const allowed = ['visitorId', 'screen', 'viewport', 'timezone', 'platformDetail', 'cores', 'memory', 'touch', 'connection'];
    allowed.forEach((key) => {
      if (context[key] != null) log[key] = String(context[key]).slice(0, 150);
    });
    log.enriched = true;
    persist();
  },
  setStatus(code, disabled) {
    const f = db.files[code];
    if (!f) return null;
    f.disabled = !!disabled;
    f.updatedAt = new Date().toISOString();
    persist();
    return publicFile(f);
  },
  removeFile(code) {
    if (!db.files[code]) return;
    db.totals.bytes = Math.max(0, db.totals.bytes - (db.files[code].size || 0));
    delete db.files[code];
    persist();
  },
  recentFiles(limit = 100) {
    return Object.values(db.files).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit).map(publicFile);
  },
  recentLogs({ limit = 100, code = '', event = '' } = {}) {
    return db.logs.filter((l) => (!code || l.fileCode === code) && (!event || l.event === event))
      .slice(0, Math.min(Number(limit) || 100, 500));
  },
  clearLogs() { db.logs = []; persist(); },
  stats() {
    const files = Object.values(db.files);
    const successful = db.logs.filter((l) => l.fileCode && l.result === 'موفق');
    const views = successful.filter((l) => l.event === 'مشاهده لینک').length;
    const downloads = successful.filter((l) => l.event === 'دانلود').length;
    const devices = {}, browsers = {};
    db.logs.forEach((l) => {
      devices[l.deviceType || 'نامشخص'] = (devices[l.deviceType || 'نامشخص'] || 0) + 1;
      browsers[l.browser || 'نامشخص'] = (browsers[l.browser || 'نامشخص'] || 0) + 1;
    });
    return {
      activeLinks: files.filter((f) => statusOf(f) === 'فعال').length,
      totalFiles: files.length, totalUploads: db.totals.uploads,
      totalBytes: db.totals.bytes, views, downloads, totalClicks: successful.length,
      todayLogs: db.logs.filter((l) => dayKey(new Date(l.createdAt)) === dayKey()).length,
      downloadRate: views ? +((downloads / views) * 100).toFixed(1) : 0,
      devices, browsers, chart: chartData()
    };
  }
};

load();
module.exports = { store, dayKey };
