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
import { errorDetails, SafeLogger } from './logger.js';
import { normalizeCode, normalizeEmail, normalizePhone } from './protocol.js';
import { LAYER } from 'teleproto/tl';
import { LoginDebugger } from './workflow.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env'), quiet: true });
const runtimeDir = path.join(root, '.runtime');
fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
const logger = new SafeLogger(path.join(root, 'logs'));
const { LogLevel } = loggerModule;

function mutedOutput(destination) {
  const stream = new Writable({ write(chunk, encoding, callback) { if (!stream.muted) destination.write(chunk, encoding); callback(); } });
  return stream;
}
const output = mutedOutput(process.stdout);
const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
let client;

process.on('uncaughtException', (error) => {
  logger.error('uncaughtException', errorDetails(error));
  process.exitCode = 1;
});
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection', errorDetails(reason));
  process.exitCode = 1;
});

async function secret(question) {
  output.muted = true;
  try { process.stdout.write(question); return await rl.question(''); }
  finally { output.muted = false; process.stdout.write('\n'); }
}

async function codePrompt({ channel, length, timeoutMs }) {
  const label = channel === 'app' ? 'کد داخل تلگرام' : channel === 'sms' ? 'کد SMS' : 'کد ایمیل';
  if (!Number.isInteger(length)) throw new Error('طول کد در پاسخ تلگرام موجود نیست.');
  let timer;
  try {
    return await Promise.race([
      secret(`${label} — ${length} رقم، ${Math.round(timeoutMs / 1000)} ثانیه: `).then(normalizeCode),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('مهلت ورود کد تمام شد.')), timeoutMs); timer.unref(); }),
    ]);
  } finally { clearTimeout(timer); }
}

function config(apiIdInput, apiHashInput) {
  const apiId = Number(apiIdInput || process.env.TELEGRAM_API_ID);
  const apiHash = String(apiIdInput && apiHashInput ? apiHashInput : process.env.TELEGRAM_API_HASH || '').trim();
  if (!Number.isSafeInteger(apiId) || apiId <= 0) throw new Error('TELEGRAM_API_ID باید عدد صحیح مثبت باشد.');
  if (!/^[a-f\d]{32}$/i.test(apiHash)) throw new Error('TELEGRAM_API_HASH باید ۳۲ کاراکتر hex باشد.');
  return { apiId, apiHash };
}

async function main() {
  console.log(`گزارش کلی: ${logger.file}\nگزارش RPC: ${logger.rpcFile}\n`);
  const apiIdInput = process.env.TELEGRAM_API_ID || await rl.question('API ID حساب خودتان: ');
  const apiHashInput = process.env.TELEGRAM_API_HASH || await secret('API HASH (پنهان): ');
  const { apiId, apiHash } = config(apiIdInput, apiHashInput);
  const phone = normalizePhone(await rl.question('شماره بین‌المللی (مثل +989121234567): '));
  const sessionName = process.env.TELEGRAM_SESSION_FILE || 'telegram.session';
  if (!/^[a-zA-Z0-9._-]+$/.test(sessionName) || sessionName.includes('..')) throw new Error('نام session معتبر نیست.');
  const sessionPath = path.join(runtimeDir, sessionName);
  const saved = fs.existsSync(sessionPath) ? fs.readFileSync(sessionPath, { encoding: 'utf8', mode: 0o600 }).trim() : '';
  if (saved) fs.chmodSync(sessionPath, 0o600);
  client = new TelegramClient(new StringSession(saved), apiId, apiHash, {
    connectionRetries: 3, timeout: 20, retryDelay: 2, autoReconnect: false, useWSS: false,
    deviceModel: 'Telegram Login Debugger', appVersion: '1.0.0', systemLangCode: 'fa', langCode: 'fa',
  });
  client.setLogLevel(LogLevel.ERROR);
  logger.info('تنظیمات initConnection تلگرام', {
    apiId, layer: LAYER,
    deviceModel: 'Telegram Login Debugger', systemVersion: client.systemVersion, appVersion: client.appVersion,
    langCode: 'fa', systemLangCode: 'fa', platform: process.platform,
  });
  await client.connect();
  logger.info('اتصال', { connected: true, dcId: client.session.dcId });
  if (await client.checkAuthorization()) {
    logger.info('پایان', { message: 'این session از قبل وارد شده؛ کدی ارسال نشد.' });
    return;
  }
  const saveSession = async () => fs.writeFileSync(sessionPath, client.session.save(), { encoding: 'utf8', mode: 0o600 });
  const flow = new LoginDebugger({
    client, apiId, apiHash, logger,
    prompt: {
      email: () => rl.question('ایمیل خودتان (فقط یک‌بار پرسیده می‌شود): ').then(normalizeEmail),
      emailCode: codePrompt, code: codePrompt,
      password: () => secret('رمز دو مرحله‌ای تلگرام (پنهان): '),
    },
    onAction: saveSession,
    appEmailEnabled: !process.argv.includes('--no-app-email') && process.env.TELEGRAM_APP_EMAIL !== 'false',
    probeInvalidCode: process.argv.includes('--probe-invalid-code'),
    resetLoginEmail: process.argv.includes('--reset-login-email'),
  });
  await flow.sendInitialCode(phone);
  await saveSession();
}

try { await main(); }
catch (error) { logger.error('پایان با خطا', errorDetails(error)); process.exitCode = 1; }
finally {
  rl.close();
  if (client) {
    try { await client.disconnect(); }
    catch (error) { logger.error('خطای disconnect', errorDetails(error)); process.exitCode = 1; }
  }
  console.log(`\nگزارش کلی: ${logger.file}\nگزارش RPC: ${logger.rpcFile}`);
}
