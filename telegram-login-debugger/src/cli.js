#!/usr/bin/env node
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import loggerModule from 'teleproto/extensions/Logger.js';
import { SafeLogger } from './logger.js';
import { describeError, normalizeCode, normalizeEmail, normalizePhone } from './protocol.js';
import { LoginDebugger } from './workflow.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env'), quiet: true });
const runtimeDir = path.join(root, '.runtime');
fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
const logger = new SafeLogger(path.join(root, 'logs'));
const { LogLevel } = loggerModule;

function mutedOutput(destination) {
  const stream = new Writable({
    write(chunk, encoding, callback) {
      if (!stream.muted) destination.write(chunk, encoding);
      callback();
    },
  });
  return stream;
}

const output = mutedOutput(process.stdout);
const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
let client;

async function secret(question) {
  output.muted = true;
  try {
    process.stdout.write(question);
    return await rl.question('');
  } finally {
    output.muted = false;
    process.stdout.write('\n');
  }
}

async function codePrompt({ channel, length, timeoutMs }) {
  const label = channel === 'app' ? 'کد پیام سرویس داخل تلگرام' : channel === 'sms' ? 'کد SMS' : 'کد ایمیل';
  if (!Number.isInteger(length)) throw new Error('طول کد در پاسخ تلگرام موجود نیست.');
  let timer;
  try {
    return await Promise.race([
      secret(`${label} — ${length} رقم، حداکثر ${Math.round(timeoutMs / 1000)} ثانیه: `).then(normalizeCode),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('مهلت ۲۴۰ ثانیه‌ای ورود کد تمام شد.')), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function config(apiIdInput, apiHashInput) {
  const apiId = Number(apiIdInput || process.env.TELEGRAM_API_ID);
  const apiHash = String(apiHashInput || process.env.TELEGRAM_API_HASH || '').trim();
  if (!Number.isSafeInteger(apiId) || apiId <= 0) throw new Error('TELEGRAM_API_ID باید عدد صحیح مثبت باشد.');
  if (!/^[a-f\d]{32}$/i.test(apiHash)) throw new Error('TELEGRAM_API_HASH باید ۳۲ کاراکتر hex باشد.');
  return { apiId, apiHash };
}

async function main() {
  console.log('عیب‌یاب ورود رسمی تلگرام — فقط برای حساب و شماره خودتان');
  console.log('هیچ تضمینی برای SMS وجود ندارد؛ تلگرام کانال را انتخاب می‌کند.');
  console.log('کدها و hash در لاگ ذخیره نمی‌شوند. برای خروج Ctrl+C بزنید.\n');
  console.log(`گزارش امن این اجرا: ${logger.file}\n`);

  const apiIdInput = process.env.TELEGRAM_API_ID || await rl.question('API ID حساب خودتان: ');
  const apiHashInput = process.env.TELEGRAM_API_HASH || await secret('API HASH (ورودی پنهان): ');
  const { apiId, apiHash } = config(apiIdInput, apiHashInput);
  const phone = normalizePhone(await rl.question('شماره بین‌المللی (مثل +989121234567): '));

  const sessionName = process.env.TELEGRAM_SESSION_FILE || 'telegram.session';
  if (!/^[a-zA-Z0-9._-]+$/.test(sessionName) || sessionName.includes('..')) throw new Error('نام session معتبر نیست.');
  const sessionPath = path.join(runtimeDir, sessionName);
  let saved = '';
  if (fs.existsSync(sessionPath)) {
    saved = fs.readFileSync(sessionPath, { encoding: 'utf8', mode: 0o600 }).trim();
    fs.chmodSync(sessionPath, 0o600);
  }
  const stringSession = new StringSession(saved);
  client = new TelegramClient(stringSession, apiId, apiHash, {
    connectionRetries: 3,
    timeout: 20,
    retryDelay: 2,
    autoReconnect: false,
    useWSS: false,
    deviceModel: 'Telegram Login Debugger',
    appVersion: '1.0.0',
    systemLangCode: 'fa',
    langCode: 'fa',
  });
  client.setLogLevel(LogLevel.ERROR);
  await client.connect();
  logger.info('اتصال', { connected: true });

  if (await client.checkAuthorization()) {
    logger.info('پایان', { message: 'این session از قبل وارد شده؛ برای جلوگیری از کد اضافه درخواستی ارسال نشد. برای تست تازه TELEGRAM_SESSION_FILE جدید انتخاب کنید.' });
    return;
  }

  const saveSession = async () => {
    const serialized = client.session.save();
    fs.writeFileSync(sessionPath, serialized, { encoding: 'utf8', mode: 0o600 });
  };
  const flow = new LoginDebugger({
    client,
    apiId,
    apiHash,
    logger,
    prompt: {
      email: () => rl.question('ایمیل خودتان: ').then(normalizeEmail),
      emailCode: codePrompt,
      code: codePrompt,
      password: () => secret('رمز دو مرحله‌ای تلگرام (پنهان): '),
    },
    onAction: saveSession,
    appEmailEnabled: !process.argv.includes('--no-app-email') && process.env.TELEGRAM_APP_EMAIL !== 'false',
  });
  await flow.sendInitialCode(phone);
  await saveSession();
}

try {
  await main();
} catch (error) {
  const safe = describeError(error);
  logger.error('پایان با خطا', { code: safe.code, message: safe.message });
  process.exitCode = 1;
} finally {
  rl.close();
  if (client) {
    try { await client.disconnect(); } catch { /* لاگ خطای disconnect ممکن است session افشا کند. */ }
  }
  console.log(`\nجزئیات امن: ${logger.file}`);
}
