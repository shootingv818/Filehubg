import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { Logger as TeleprotoLogger } from 'teleproto/extensions/Logger.js';
import { errorDetails, SafeLogger } from './logger.js';
import { normalizeCode, normalizeEmail, normalizePhone } from './protocol.js';
import { LoginDebugger } from './workflow.js';
import { connectionLog, Cooldown, selectProfile } from './config.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(root, '..');
dotenv.config({ path: path.join(project, '.env'), quiet: true });
const runtime = path.join(project, '.runtime');
fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
const sessionName = (process.env.TELEGRAM_SESSION_FILE || 'login.session').replace(/[^a-zA-Z0-9._-]/g, '');
const sessionPath = path.join(runtime, sessionName);
const logger = new SafeLogger(path.join(project, 'logs'));
TeleprotoLogger.prototype.debug = () => {};
let client;
let flow;
process.on('uncaughtException', (error) => { logger.error('uncaughtException', errorDetails(error)); process.exitCode = 1; });
process.on('unhandledRejection', (reason) => { logger.error('unhandledRejection', errorDetails(reason)); process.exitCode = 1; });
process.on('SIGINT', async () => { try { await client?.disconnect(); await flow?.client.disconnect(); } finally { process.exit(130); } });

function mutedOutput(destination) {
  return new Writable({ write(chunk, encoding, callback) { if (!destination.muted) destination.write(chunk, encoding); callback(); } });
}
async function secret(question) {
  const output = mutedOutput(process.stdout);
  const hidden = readline.createInterface({ input: process.stdin, output, terminal: true });
  try { output.muted = true; process.stdout.write(question); const answer = await hidden.question(''); process.stdout.write('\n'); return answer; }
  finally { hidden.close(); }
}
async function codePrompt({ channel, length, timeoutMs }) {
  const labels = { sms: 'کد SMS', email_code: 'کد ایمیل', manual_code: 'کد داخل تلگرام', call: 'رقم‌های آخر شماره‌ی تماس‌گیرنده', missed_call: 'رقم‌های آخر شماره‌ی تماس‌گیرنده', email: 'کد ایمیل', resend_code: 'کد جدید' };
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('مهلت ورود کد تمام شد.')), timeoutMs); });
  try { return normalizeCode(await Promise.race([readline.createInterface({ input: process.stdin, output: process.stdout }).question(`${labels[channel] || 'کد'} — ${length || '?'} رقم، ${Math.round(timeoutMs / 1000)} ثانیه: `).finally(function () { this.close(); }), timeout])); }
  finally { clearTimeout(timer); }
}

async function main() {
  const { profile, officialProfile, loginEmail, emailDomain, sendCodeVariants, cooldownMs } = selectProfile(process.argv.slice(2), process.env);
  const apiId = profile.apiId;
  const apiHash = profile.apiHash;
  const resetSessions = process.argv.includes('--reset-sessions');
  let saved = '';
  try { saved = fs.readFileSync(sessionPath, 'utf8').trim(); } catch {}
  client = new TelegramClient(new StringSession(saved), apiId, apiHash, {
    deviceModel: profile.deviceModel, systemVersion: profile.systemVersion, appVersion: profile.appVersion,
    langCode: profile.langCode, systemLangCode: profile.systemLangCode,
    useWSS: true, autoReconnect: false, requestRetries: 2, timeout: 20, connectionRetries: 3,
  });
  client.setLogLevel('none');
  logger.info('پیکربندی واقعی initConnection', connectionLog(profile, officialProfile));
  await client.connect();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let password;
  const saveSession = async () => {
    const temporary = `${sessionPath}.new`;
    fs.writeFileSync(temporary, flow?.client.session.save() || client.session.save(), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, sessionPath);
  };
  flow = new LoginDebugger({
    client, apiId, apiHash, logger, promptTimeoutMs: 240000,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now,
    onAction: saveSession,
    appEmailEnabled: process.env.TELEGRAM_APP_EMAIL !== 'false',
    sendCodeVariants,
    probeInvalidCode: process.argv.includes('--probe-invalid-code'),
    resetSessions,
    loginEmail: loginEmail ? normalizeEmail(loginEmail) : '',
    emailDomain,
    captchaProvider: process.env.CAPTCHA_PROVIDER || '',
    captchaKey: process.env.CAPTCHA_KEY || '',
    cooldown: new Cooldown(path.join(runtime, 'cooldown'), cooldownMs),
    previousAuthorizationHash: null,
    createFreshClient: async () => {
      const fresh = new TelegramClient(new StringSession(''), apiId, apiHash, {
        deviceModel: profile.deviceModel, systemVersion: profile.systemVersion, appVersion: profile.appVersion,
        langCode: profile.langCode, systemLangCode: profile.systemLangCode,
        useWSS: true, autoReconnect: false, requestRetries: 2, timeout: 20, connectionRetries: 3,
      });
      fresh.setLogLevel('none');
      await fresh.connect();
      return fresh;
    },
    prompt: {
      code: codePrompt, emailCode: codePrompt,
      email: async () => normalizeEmail(loginEmail || await rl.question('ایمیل: ')),
      confirmResetSessions: async () => (await rl.question('برای باطل‌کردن همه نشست‌ها دقیقاً RESET ALL SESSIONS تایپ کنید: ')).trim() === 'RESET ALL SESSIONS',
      password: async () => { password = await secret('رمز دو مرحله‌ای تلگرام (پنهان): '); return password; },
      firstName: async () => rl.question('نام کوچک برای ثبت‌نام: '),
      lastName: async () => rl.question('نام خانوادگی برای ثبت‌نام: '),
    },
  });
  try {
    if (resetSessions) {
      logger.warn('این استراتژی همه نشست‌ها از جمله current را باطل می‌کند؛ مالک اکانت باید در همه دستگاه‌ها دوباره وارد شود.');
      if (!await client.checkAuthorization()) logger.warn('session واردشده نیست؛ reset بدون getAuthorizations به manual_code می‌رود.');
    } else if (await client.checkAuthorization()) {
      logger.info('پایان', { message: 'این session از قبل وارد شده؛ کدی ارسال نشد.' });
      return;
    }
    const phone = normalizePhone(await rl.question('شماره اکانت با کد کشور: '));
    const result = await flow.sendInitialCode(phone);
    if (result?.completed) await saveSession();
  } finally { rl.close(); }
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  try { await main(); }
  catch (error) { logger.error('پایان با خطا', errorDetails(error)); process.exitCode = 1; }
  finally {
    for (const active of new Set([client, flow?.client].filter(Boolean))) {
      try { await active.disconnect(); } catch (error) { logger.error('خطای disconnect', errorDetails(error)); process.exitCode = 1; }
    }
    logger.info('مسیر گزارش‌ها', { file: logger.file, rpcFile: logger.rpcFile });
  }
}
