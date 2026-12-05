'use strict';

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const cookieParser = require('cookie-parser');
const { createCode, fixName, extFrom } = require('./lib/utils');
const { parseVisitor } = require('./lib/analytics');
const { store } = require('./lib/store');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const PANEL_KEY = process.env.PANEL_KEY || '';
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.disable('x-powered-by');
app.use('/api', express.json({ limit: '16kb' }));
app.use(cookieParser());
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

// Never trust spoofable browser-detail headers sent directly to API endpoints.
app.use((req, res, next) => {
  for (const header of ['x-visitor-id', 'x-client-screen', 'x-client-viewport', 'x-client-timezone', 'x-client-platform', 'x-client-cores', 'x-client-memory', 'x-client-touch']) {
    delete req.headers[header];
  }
  next();
});

function privatePanel(req, res, next) {
  if (!PANEL_KEY) return next();
  const supplied = req.get('x-panel-key') || req.query.key;
  if (supplied !== PANEL_KEY) return res.status(401).json({ ok: false, error: 'کلید ورود به پنل صحیح نیست', authRequired: true });
  next();
}

// یک کاربر با یک مرورگر، هر رویداد را در یک بازه کوتاه فقط یک بار ثبت می‌کند.
const DEDUP_WINDOW_MS = 5 * 60 * 1000;
function shouldCount(req, res, kind, code) {
  const cookieName = 'fh_' + kind + '_' + code;
  if (req.cookies && req.cookies[cookieName] === '1') return false;
  res.cookie(cookieName, '1', { httpOnly: true, sameSite: 'lax', maxAge: DEDUP_WINDOW_MS, path: '/' });
  return true;
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get(['/manage.html', '/manage'], (req, res) => res.redirect('/#files'));
app.use(express.static(path.join(__dirname, 'public')));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, createCode(8) + extFrom(fixName(file.originalname)))
});
const upload = multer({ storage, limits: { fileSize: 500 * 1024 * 1024, files: 1 } });

app.post('/api/upload', privatePanel, (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ ok: false, error: err.code === 'LIMIT_FILE_SIZE' ? 'حجم فایل بیشتر از ۵۰۰ مگابایت است' : 'خطا در دریافت فایل' });
    if (!req.file) return res.status(400).json({ ok: false, error: 'فایلی انتخاب نشده است' });
    const code = path.parse(req.file.filename).name;
    const rec = store.addFile({
      code, originalName: fixName(req.file.originalname), storedName: req.file.filename,
      size: req.file.size, mime: req.file.mimetype || 'application/octet-stream',
      expiresAt: req.body.expiresAt || null, deleteToken: createCode(16)
    });
    store.addLog(code, 'آپلود', parseVisitor(req), { fileName: rec.originalName, result: 'موفق', status: 201 });
    res.status(201).json({ ok: true, file: store.getPublic(code), deleteToken: rec.deleteToken });
  });
});

app.get('/api/stats', privatePanel, (req, res) => {
  res.json({ ok: true, files: store.recentFiles(), stats: store.stats(), authRequired: !!PANEL_KEY });
});

app.get('/api/logs', privatePanel, (req, res) => {
  res.json({ ok: true, logs: store.recentLogs({ limit: req.query.limit, code: req.query.code, event: req.query.event }) });
});
app.delete('/api/logs', privatePanel, (req, res) => { store.clearLogs(); res.json({ ok: true }); });

app.patch('/api/files/:code', privatePanel, (req, res) => {
  const file = store.setStatus(req.params.code, !!req.body?.disabled);
  if (!file) return res.status(404).json({ ok: false, error: 'فایل یافت نشد' });
  res.json({ ok: true, file });
});

app.delete('/api/files/:code', privatePanel, (req, res) => {
  const file = store.getFile(req.params.code);
  if (!file) return res.status(404).json({ ok: false, error: 'فایل یافت نشد' });
  const fullPath = path.join(UPLOAD_DIR, file.storedName);
  store.removeFile(file.code);
  fs.unlink(fullPath, () => {});
  res.json({ ok: true });
});

// A public download landing page. Only actual navigations are logged, not assets/API polling.
app.get('/d/:code', (req, res) => {
  const file = store.getFile(req.params.code);
  const available = store.getAvailable(req.params.code);
  res.setHeader('Accept-CH', 'Sec-CH-UA, Sec-CH-UA-Mobile, Sec-CH-UA-Platform, Sec-CH-UA-Model, Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version');
  res.setHeader('Cache-Control', 'no-store');
  let logId = null;
  if (shouldCount(req, res, 'visit', req.params.code)) {
    logId = store.addLog(available ? file.code : null, 'مشاهده لینک', parseVisitor(req), {
      fileName: file?.originalName, result: available ? 'موفق' : 'ناموفق', status: available ? 200 : 404
    });
  }
  if (logId) res.cookie('fh_log', logId, { httpOnly: true, sameSite: 'lax', maxAge: 10 * 60 * 1000, path: '/' });
  if (!available) return res.status(404).sendFile(path.join(__dirname, 'public', 'download.html'));
  res.sendFile(path.join(__dirname, 'public', 'download.html'));
});

app.get('/api/files/:code', (req, res) => {
  const file = store.getPublic(req.params.code);
  if (!file || file.status !== 'فعال') return res.status(404).json({ ok: false, error: 'فایل در دسترس نیست' });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, file });
});

// Optional browser details that User-Agent alone cannot reliably provide.
app.post('/api/files/:code/context', (req, res) => {
  const origin = req.get('origin');
  if (origin && origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ ok: false });
  const allowed = ['visitorId', 'screen', 'viewport', 'timezone', 'platformDetail', 'cores', 'memory', 'touch', 'connection'];
  const context = {};
  allowed.forEach((key) => { if (req.body?.[key] != null) context[key] = String(req.body[key]).slice(0, 150); });
  store.enrichLog(req.cookies.fh_log, req.params.code, context);
  res.json({ ok: true });
});

function sendFile(req, res, inline) {
  const file = store.getAvailable(req.params.code);
  if (!file) return res.status(404).send('فایل در دسترس نیست');
  const fullPath = path.join(UPLOAD_DIR, file.storedName);
  if (!fs.existsSync(fullPath)) return res.status(410).send('فایل روی دیسک وجود ندارد');
  const kind = inline ? 'view' : 'download';
  if (shouldCount(req, res, kind, file.code)) {
    store.addLog(file.code, inline ? 'مشاهده فایل' : 'دانلود', parseVisitor(req), { fileName: file.originalName });
  }
  if (inline) {
    // SVG/HTML are forced to download to avoid active content running on this origin.
    const safeInline = /^(image\/(?!svg)|video\/|audio\/)/.test(file.mime) || file.mime === 'application/pdf';
    if (!safeInline) return res.download(fullPath, file.originalName);
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    fs.createReadStream(fullPath).pipe(res);
  } else res.download(fullPath, file.originalName);
}
app.get('/api/download/:code', (req, res) => sendFile(req, res, false));
app.get('/api/view/:code', (req, res) => sendFile(req, res, true));

app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'مسیر API یافت نشد' }));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ ok: false, error: 'خطای داخلی سرور' }); });
app.listen(PORT, HOST, () => console.log(`FileHub running at http://${HOST}:${PORT}${PANEL_KEY ? ' (protected panel)' : ''}`));
