'use strict';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const state = { files: [], logs: [], panelKey: sessionStorage.getItem('fh_panel_key') || '' };
// جزئیات هر بازدید به‌صورت خلاصه و مرتب در مودال نمایش داده می‌شود.

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fa(value) { return Number(value || 0).toLocaleString('fa-IR'); }
function icon(name) { return `<svg><use href="/icons.svg#i-${name}"/></svg>`; }
function formatBytes(bytes) {
  if (!bytes) return '۰ بایت';
  const units = ['بایت', 'کیلوبایت', 'مگابایت', 'گیگابایت'];
  const i = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toLocaleString('fa-IR', { maximumFractionDigits: 1 })} ${units[i]}`;
}
function dateTime(value) {
  return new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('#toast').classList.remove('show'), 2700);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const input = document.createElement('textarea');
    input.value = text; document.body.append(input); input.select(); document.execCommand('copy'); input.remove();
  }
  toast('لینک کپی شد');
}
function headers(json = false) {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(state.panelKey ? { 'x-panel-key': state.panelKey } : {}) };
}
async function api(url, options = {}) {
  options.headers = { ...headers(options.method === 'POST' || options.method === 'PATCH'), ...options.headers };
  const response = await fetch(url, options);
  const data = await response.json();
  if (response.status === 401 && data.authRequired) {
    $('#authDialog').showModal();
    throw new Error(data.error);
  }
  if (!response.ok) throw new Error(data.error || 'خطا در ارتباط با سرور');
  return data;
}

function drawChart(id, values, color) {
  const canvas = $(id);
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, rect.width * ratio);
  canvas.height = Math.max(1, rect.height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  const w = rect.width, h = rect.height, max = Math.max(...values, 1);
  const points = values.map((value, i) => [i / (values.length - 1) * w, h - 8 - (value / max) * (h - 19)]);
  const gradient = ctx.createLinearGradient(0, 0, 0, h);
  gradient.addColorStop(0, color + '45'); gradient.addColorStop(1, color + '00');
  ctx.beginPath(); ctx.moveTo(points[0][0], h); points.forEach((p) => ctx.lineTo(...p)); ctx.lineTo(w, h); ctx.closePath(); ctx.fillStyle = gradient; ctx.fill();
  ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.shadowColor = color; ctx.shadowBlur = 9; ctx.stroke();
}
function statusClass(status) { return status === 'فعال' ? 'active' : status === 'منقضی شده' ? 'expired' : 'disabled'; }

function renderFiles() {
  $('#filesBody').innerHTML = state.files.length ? state.files.map((f) => `
    <tr>
      <td><span class="status ${statusClass(f.status)}">${esc(f.status)}</span></td>
      <td>${fa(f.clicks)}</td>
      <td><a class="file-link" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(location.host + f.url)}</a></td>
      <td class="file-name" title="${esc(f.name)}">${esc(f.name)}</td>
      <td class="file-date">${dateTime(f.createdAt)}</td>
      <td><div class="row-actions"><button data-copy="${esc(f.url)}" title="کپی لینک">${icon('copy')} کپی</button><button data-logs="${esc(f.code)}" title="مشاهده لاگ">${icon('eye')}</button><button data-toggle="${esc(f.code)}" data-disabled="${f.status === 'غیرفعال'}" title="تغییر وضعیت">${f.status === 'غیرفعال' ? 'فعال‌سازی' : 'غیرفعال'}</button><button class="delete" data-delete="${esc(f.code)}" title="حذف فایل">${icon('trash')}</button></div></td>
    </tr>`).join('') : '<tr><td colspan="6" class="empty">هنوز فایلی آپلود نشده است؛ اولین فایل خود را انتخاب کنید.</td></tr>';

  $$('[data-copy]').forEach((button) => button.addEventListener('click', () => copyText(location.origin + button.dataset.copy)));
  $$('[data-logs]').forEach((button) => button.addEventListener('click', () => {
    $('#fileFilter').value = button.dataset.logs;
    loadLogs(); location.hash = '#logs';
  }));
  $$('[data-toggle]').forEach((button) => button.addEventListener('click', async () => {
    try { await api('/api/files/' + button.dataset.toggle, { method: 'PATCH', body: JSON.stringify({ disabled: button.dataset.disabled !== 'true' }) }); await loadDashboard(); toast('وضعیت لینک تغییر کرد'); }
    catch (e) { toast(e.message); }
  }));
  $$('[data-delete]').forEach((button) => button.addEventListener('click', async () => {
    if (!confirm('فایل و لینک آن برای همیشه حذف شود؟')) return;
    try { await api('/api/files/' + button.dataset.delete, { method: 'DELETE' }); await loadDashboard(); toast('فایل حذف شد'); }
    catch (e) { toast(e.message); }
  }));

  const current = $('#fileFilter').value;
  $('#fileFilter').innerHTML = '<option value="">همه فایل‌ها</option>' + state.files.map((f) => `<option value="${esc(f.code)}">${esc(f.name)}</option>`).join('');
  $('#fileFilter').value = current;
}

function deviceShort(log) {
  if (!log.deviceType || log.deviceType === 'دسکتاپ') return 'رایانه / دسکتاپ';
  return `${log.deviceType} · ${log.deviceModel || 'مدل نامشخص'}`;
}
function renderLogs() {
  $('#logCount').textContent = fa(state.logs.length);
  $('#logsBody').innerHTML = state.logs.length ? state.logs.map((log) => `
    <tr data-log="${esc(log.id)}" tabindex="0">
      <td class="file-date">${dateTime(log.createdAt)}</td>
      <td>${esc(log.event)}</td>
      <td class="file-name">${esc(log.fileName || '—')}</td>
      <td>${icon('mobile')} ${esc(deviceShort(log))}</td>
      <td><span class="mono">${esc(log.ip)}</span></td>
    </tr>`).join('') : '<tr><td colspan="5" class="empty">با این فیلتر رویدادی پیدا نشد.</td></tr>';
  $$('[data-log]').forEach((row) => {
    const open = () => showLog(row.dataset.log);
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
}
function visitRow(label, value) {
  const v = String(value || '').trim();
  if (!v || /^(دریافت نشده|ارسال نشده|نامشخص|در دسترس نیست|اعلام نشده|نامشخص)$/.test(v)) return '';
  return `<div><dt>${label}</dt><dd dir="auto">${esc(v)}</dd></div>`;
}
function showLog(id) {
  const log = state.logs.find((l) => l.id === id);
  if (!log) return;
  $('#logDetails').innerHTML = `
    <div class="visit-card">
      <div class="visit-head">
        <span class="visit-icon">${icon('mobile')}</span>
        <div class="visit-title"><b>${esc(log.deviceType || 'دستگاه نامشخص')}</b><small>${esc(log.deviceModel || '')}</small></div>
        <span class="event-pill">${esc(log.event)}</span>
      </div>
      <dl class="visit-grid">
        ${visitRow('مرورگر', log.browserLabel)}
        ${visitRow('سیستم‌عامل', log.osLabel)}
        ${visitRow('فایل', log.fileName)}
        ${visitRow('زمان', dateTime(log.createdAt))}
        ${visitRow('آی‌پی', log.ip)}
        ${visitRow('رزولوشن صفحه', log.screen)}
        ${visitRow('اندازه پنجره', log.viewport)}
        ${visitRow('منطقه زمانی', log.timezone)}
        ${visitRow('نتیجه', log.result)}
      </dl>
    </div>`;
  $('#logDialog').showModal();
}
async function loadLogs() {
  try {
    const params = new URLSearchParams({ limit: '200', code: $('#fileFilter').value, event: $('#eventFilter').value });
    const data = await api('/api/logs?' + params);
    state.logs = data.logs; renderLogs();
  } catch (e) { if (e.message !== 'کلید ورود به پنل صحیح نیست') toast(e.message); }
}
async function loadDashboard() {
  try {
    const data = await api('/api/stats');
    state.files = data.files;
    $('#activeLinks').textContent = fa(data.stats.activeLinks);
    $('#totalFiles').textContent = fa(data.stats.totalFiles);
    $('#downloadRate').textContent = data.stats.downloadRate.toLocaleString('fa-IR') + '٪';
    $('#todayLogs').textContent = fa(data.stats.todayLogs);
    renderFiles();
    requestAnimationFrame(() => {
      try {
        drawChart('#clickChart', data.stats.chart.clicks, '#a361ff');
        drawChart('#uploadChart', data.stats.chart.uploads, '#3aa8ff');
      } catch (e) { /* canvas may be hidden on first render */ }
    });
    await loadLogs();
  } catch (e) { if (e.message !== 'کلید ورود به پنل صحیح نیست') toast(e.message); }
}
function uploadFile(file) {
  if (!file) return;
  const form = new FormData(); form.append('file', file);
  const xhr = new XMLHttpRequest();
  $('#progress').hidden = false; $('#uploadResult').hidden = true;
  $('#progressName').textContent = file.name; $('#progressBar').style.width = '0%';
  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    const percent = Math.round(event.loaded / event.total * 100);
    $('#progressBar').style.width = percent + '%'; $('#progressText').textContent = fa(percent) + '٪';
  };
  xhr.onload = async () => {
    $('#progress').hidden = true; $('#fileInput').value = '';
    try {
      const data = JSON.parse(xhr.responseText);
      if (!data.ok) throw new Error(data.error);
      const fullUrl = location.origin + data.file.url;
      $('#resultLink').textContent = fullUrl; $('#resultLink').href = fullUrl;
      $('#copyResult').onclick = () => copyText(fullUrl);
      $('#uploadResult').hidden = false;
      toast('آپلود کامل شد'); await loadDashboard();
    } catch (e) { toast(e.message || 'آپلود ناموفق بود'); }
  };
  xhr.onerror = () => { $('#progress').hidden = true; toast('ارتباط با سرور قطع شد'); };
  xhr.open('POST', '/api/upload');
  if (state.panelKey) xhr.setRequestHeader('x-panel-key', state.panelKey);
  xhr.send(form);
}

$('#pickBtn').addEventListener('click', () => $('#fileInput').click());
$('#dropZone').addEventListener('click', (e) => { if (!e.target.closest('button')) $('#fileInput').click(); });
$('#dropZone').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') $('#fileInput').click(); });
$('#fileInput').addEventListener('change', (e) => uploadFile(e.target.files[0]));
['dragenter', 'dragover'].forEach((name) => $('#dropZone').addEventListener(name, (e) => { e.preventDefault(); $('#dropZone').classList.add('drag'); }));
['dragleave', 'drop'].forEach((name) => $('#dropZone').addEventListener(name, (e) => { e.preventDefault(); $('#dropZone').classList.remove('drag'); }));
$('#dropZone').addEventListener('drop', (e) => uploadFile(e.dataTransfer.files[0]));
$('#closeResult').addEventListener('click', () => { $('#uploadResult').hidden = true; });
$('#goLogs').addEventListener('click', () => { location.hash = '#logs'; $('#logs').scrollIntoView({ behavior: 'smooth' }); });
$('#refreshLogs').addEventListener('click', async () => { await loadDashboard(); toast('اطلاعات به‌روز شد'); });
$('#eventFilter').addEventListener('change', loadLogs); $('#fileFilter').addEventListener('change', loadLogs);
$('#closeDialog').addEventListener('click', () => $('#logDialog').close());
$('#logDialog').addEventListener('click', (e) => { if (e.target === $('#logDialog')) $('#logDialog').close(); });
$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault(); state.panelKey = $('#panelKey').value;
  sessionStorage.setItem('fh_panel_key', state.panelKey);
  $('#authDialog').close(); await loadDashboard();
});
$$('.nav-item').forEach((link) => link.addEventListener('click', () => {
  $$('.nav-item').forEach((l) => l.classList.remove('active')); link.classList.add('active');
}));
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(loadDashboard, 300); });
loadDashboard();
setInterval(loadLogs, 30000);
