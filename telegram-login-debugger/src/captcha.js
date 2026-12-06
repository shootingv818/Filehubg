import { createHash } from 'node:crypto';

export function parseRecaptchaError(error) {
  const message = String(error?.errorMessage || error?.message || '');
  const match = message.match(/^RECAPTCHA_CHECK_(.+?)__(.+)$/);
  if (!match) return null;
  return { action: match[1], sitekey: match[2] };
}

export function maskCaptchaToken(token) {
  const value = String(token || '');
  if (value.length <= 10) return '[توکن ماسک‌شده]';
  const fingerprint = createHash('sha256').update(value).digest('hex').slice(0, 12);
  return `${value.slice(0, 6)}…${value.slice(-6)}:${fingerprint}`;
}

function jsonResponse(response) {
  return response.json();
}

async function capsolverCreate(fetchImpl, key, sitekey) {
  const response = await fetchImpl('https://api.capsolver.com/createTask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientKey: key, task: { type: 'ReCaptchaV2TaskProxyLess', websiteURL: 'https://t.me/', websiteKey: sitekey } }),
  });
  const data = await jsonResponse(response);
  if (data?.errorId !== 0) throw new Error(`capsolver createTask: ${data?.errorCode || data?.errorDescription || 'unknown'}`);
  if (!data?.taskId) throw new Error('capsolver createTask بدون taskId.');
  return data.taskId;
}

async function capsolverPoll(fetchImpl, key, taskId) {
  const response = await fetchImpl('https://api.capsolver.com/getTaskResult', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientKey: key, taskId }),
  });
  const data = await jsonResponse(response);
  if (data?.status === 'ready') return data.solution?.gRecaptchaResponse || null;
  if (data?.status === 'failed') throw new Error(`capsolver وضعیت failed: ${data?.errorCode || data?.errorDescription || 'unknown'}`);
  return null;
}

async function twoCaptchaCreate(fetchImpl, key, sitekey) {
  const body = new URLSearchParams({ key, method: 'userrecaptcha', googlekey: sitekey, pageurl: 'https://t.me/' });
  const response = await fetchImpl('https://2captcha.com/in.php', { method: 'POST', body });
  const text = (await response.text()).trim();
  if (!/^OK\|/.test(text)) throw new Error(`2captcha in.php: ${text}`);
  return text.split('|')[1];
}

async function twoCaptchaPoll(fetchImpl, key, id) {
  const url = new URL('https://2captcha.com/res.php');
  url.searchParams.set('key', key);
  url.searchParams.set('action', 'get');
  url.searchParams.set('id', id);
  const text = (await (await fetchImpl(url)).text()).trim();
  if (/^OK\|/.test(text)) return text.slice(3);
  if (text === 'CAPCHA_NOT_READY') return null;
  throw new Error(`2captcha res.php: ${text}`);
}

async function solveOnce({ provider, key, sitekey, fetchImpl, wait, timeoutMs, pollMs }) {
  const taskId = provider === '2captcha'
    ? await twoCaptchaCreate(fetchImpl, key, sitekey)
    : await capsolverCreate(fetchImpl, key, sitekey);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const token = provider === '2captcha'
      ? await twoCaptchaPoll(fetchImpl, key, taskId)
      : await capsolverPoll(fetchImpl, key, taskId);
    if (token) return token;
    await wait(pollMs);
  }
  return null;
}

export async function solveCaptcha({ provider, key, sitekey, fetchImpl = globalThis.fetch?.bind(globalThis), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = 120000, pollMs = 5000 }) {
  if (!fetchImpl) throw new Error('fetch برای سرویس کپچا در دسترس نیست.');
  const normalized = String(provider || '').toLowerCase();
  if (!['capsolver', '2captcha'].includes(normalized)) throw new Error('CAPTCHA_PROVIDER فقط capsolver یا 2captcha است.');
  if (!key) throw new Error('CAPTCHA_KEY تنظیم نشده است.');
  if (!sitekey) throw new Error('sitekey کپچا موجود نیست.');
  const startedAt = Date.now();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await solveOnce({ provider: normalized, key, sitekey, fetchImpl, wait, timeoutMs, pollMs });
    if (token) return { token, durationMs: Date.now() - startedAt, attempts: attempt + 1 };
  }
  throw new Error('حل کپچا در بازه زمانی مجاز انجام نشد؛ یک createTask اضافه هم امتحان شد.');
}
