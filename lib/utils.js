'use strict';

const crypto = require('crypto');
const path = require('path');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';

function createCode(len = 8) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return out;
}

function fixName(name) {
  if (!name) return 'file';
  let clean = String(name).replace(/\\/g, '/').split('/').pop();
  clean = clean.replace(/\u200c/g, ' ').replace(/\s+/g, ' ').trim();
  return clean || 'file';
}

function extFrom(name) {
  const ext = path.extname(name).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);
  return ext.length > 1 ? '.' + ext : '';
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '۰ بایت';
  const units = ['بایت', 'کیلوبایت', 'مگابایت', 'گیگابایت'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

function isInlineMime(mime) {
  const m = (mime || '').toLowerCase();
  return /^(image|video|audio)\//.test(m) || m.includes('pdf');
}

module.exports = { createCode, fixName, extFrom, formatBytes, isInlineMime };
