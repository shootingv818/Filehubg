'use strict';

const code = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
const $ = (selector) => document.querySelector(selector);
function fa(value) { return Number(value || 0).toLocaleString('fa-IR'); }
function bytes(value) {
  if (!value) return '۰ بایت';
  const units = ['بایت', 'کیلوبایت', 'مگابایت', 'گیگابایت'];
  const i = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** i).toLocaleString('fa-IR', { maximumFractionDigits: 1 })} ${units[i]}`;
}
function visitorId() {
  try {
    let id = localStorage.getItem('fh_visitor');
    if (!id) { id = crypto.randomUUID(); localStorage.setItem('fh_visitor', id); }
    return id;
  } catch { return 'ذخیره‌سازی مرورگر غیرفعال'; }
}
async function sendContext() {
  // Values that are not exposed by the browser stay unavailable; no fingerprint bypass.
  const data = {
    visitorId: visitorId(),
    screen: `${screen.width} × ${screen.height} @${window.devicePixelRatio || 1}x`,
    viewport: `${innerWidth} × ${innerHeight}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'نامشخص',
    platformDetail: navigator.userAgentData?.platform || navigator.platform || 'نامشخص',
    cores: navigator.hardwareConcurrency || 'در دسترس نیست',
    memory: navigator.deviceMemory ? `${navigator.deviceMemory} GB (تقریبی)` : 'در دسترس نیست',
    touch: navigator.maxTouchPoints || 0,
    connection: navigator.connection?.downlink ? `${navigator.connection.downlink} Mbps` : 'در دسترس نیست'
  };
  try {
    await fetch('/api/files/' + encodeURIComponent(code) + '/context', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
  } catch { /* Download remains usable when analytics is blocked. */ }
}
async function init() {
  if (!code) return;
  await sendContext();
  try {
    const response = await fetch('/api/files/' + encodeURIComponent(code), { cache: 'no-store' });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error);
    const file = data.file;
    document.title = file.name + ' | FileHub';
    $('#fileName').textContent = file.name;
    $('#fileMeta').textContent = bytes(file.size);
    $('#fileType').textContent = (file.name.split('.').pop() || 'فایل').toUpperCase();
    $('#fileDate').textContent = new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium' }).format(new Date(file.createdAt));
    $('#fileInfo').hidden = false;
    $('#downloadButton').href = file.directUrl;
    $('#downloadButton').hidden = false;
    if (/^(image\/(?!svg)|video\/|audio\/)/.test(file.mime) || file.mime === 'application/pdf') {
      $('#viewButton').href = '/api/view/' + encodeURIComponent(code);
      $('#viewButton').hidden = false;
    }
  } catch {
    $('#downloadCard').classList.add('error');
    $('#fileName').textContent = 'فایل در دسترس نیست';
    $('#fileMeta').textContent = 'لینک اشتباه است، غیرفعال شده یا فایل حذف شده است.';
  }
}
init();
