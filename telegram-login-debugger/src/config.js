import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Api } from 'teleproto';
import { LAYER } from 'teleproto/tl';

export const OFFICIAL_PROFILES = Object.freeze({
  android: { apiId: 6, apiHash: 'eb06d4abfb49dc3eeb1aeb98ae0f581e', deviceModel: 'Samsung SM-G991B', systemVersion: '14', platform: 'android', appVersion: '10.9.1', langCode: 'en', systemLangCode: 'en-US' },
  desktop: { apiId: 2040, apiHash: 'b18441a1ff607e10a989891a5462e627', deviceModel: 'Desktop', systemVersion: 'Windows 10', platform: 'windows', appVersion: '5.4.1', langCode: 'en', systemLangCode: 'en-US' },
});

export function selectProfile(argv, env) {
  const flag = argv.find((arg) => arg.startsWith('--official-profile='))?.split('=')[1];
  if (flag && !OFFICIAL_PROFILES[flag]) throw new Error('--official-profile فقط android یا desktop است.');
  const profile = OFFICIAL_PROFILES[flag] || {
    apiId: Number(env.TELEGRAM_API_ID), apiHash: env.TELEGRAM_API_HASH || '',
    deviceModel: 'Desktop', systemVersion: 'Windows 10', platform: 'desktop',
    appVersion: '1.0.0', langCode: 'fa', systemLangCode: 'fa-IR',
  };
  if (!Number.isInteger(profile.apiId) || profile.apiId <= 0 || !/^[a-f0-9]{32}$/i.test(profile.apiHash)) throw new Error('API_ID/API_HASH نامعتبر است؛ جفت پروفایل را دست‌کاری نکنید.');
  const minutes = Number(env.TELEGRAM_LOGIN_COOLDOWN_MINUTES || 5);
  return { profile, officialProfile: flag || 'personal', loginEmail: env.TELEGRAM_LOGIN_EMAIL || '', emailDomain: env.TELEGRAM_EMAIL_DOMAIN || '', sendCodeVariants: argv.includes('--send-code-variants'), cooldownMs: Number.isFinite(minutes) && minutes >= 0 ? minutes * 60000 : 300000 };
}

export function replacementEmail(phone, domain) {
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain)) return '';
  return `t${phone.replace(/\D/g, '')}@${domain.toLowerCase()}`;
}

export function deriveAuthorizationHash(authorization, oldHash) {
  if (!authorization || typeof authorization !== 'object') return null;
  if (authorization.hash !== undefined && authorization.hash !== null) return BigInt(authorization.hash);
  if (authorization.authorization?.hash !== undefined) return BigInt(authorization.authorization.hash);
  if (oldHash && authorization.user?.self) return oldHash;
  return null;
}

export class LoginSettings extends Api.CodeSettings {
  constructor(options = {}) {
    super(options);
    Object.assign(this, options);
    this.flags = undefined;
    this._serializedFlags = undefined;
  }

  static getByteLength() { return 4; }

  getBytes() {
    const flags = (this.allowFlashcall ? 1 : 0) | (this.currentNumber ? 2 : 0)
      | (this.allowAppHash ? 16 : 0) | (this.allowMissedCall ? 32 : 0);
    const encodedFlags = Buffer.alloc(4);
    encodedFlags.writeUInt32LE(flags >>> 0);
    return Buffer.concat([Buffer.from([0xbe, 0x41, 0x83, 0xad]), encodedFlags]);
  }
}

export function sendCodeRequest(phone, apiId, apiHash, variant) {
  const settings = variant === 1
    ? new LoginSettings({ allowAppHash: false })
    : new LoginSettings({ allowFlashcall: true, currentNumber: true });
  return new Api.auth.SendCode({ phoneNumber: phone, apiId, apiHash, settings });
}

export function connectionLog(profile, officialProfile) {
  return {
    officialProfile, apiId: profile.apiId, layer: LAYER,
    apiHashSha256: createHash('sha256').update(profile.apiHash).digest('hex').slice(0, 16),
    deviceModel: profile.deviceModel, systemVersion: profile.systemVersion,
    socketPlatformMetadata: profile.platform, appVersion: profile.appVersion,
    langCode: profile.langCode, systemLangCode: profile.systemLangCode,
  };
}

export class Cooldown {
  constructor(directory, milliseconds, now = Date.now) { this.directory = directory; this.milliseconds = milliseconds; this.now = now; this.active = new Set(); }
  file(phone) { return path.join(this.directory, `${createHash('sha256').update(phone).digest('hex').slice(0, 24)}.json`); }
  check(phone) {
    if (this.active.has(phone)) return true;
    if (!this.milliseconds) return false;
    try {
      const last = Number(JSON.parse(fs.readFileSync(this.file(phone), 'utf8')).lastAttempt);
      return Number.isFinite(last) && this.now() - last < this.milliseconds;
    } catch { return false; }
  }
  mark(phone) {
    this.active.add(phone);
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = this.file(phone);
    fs.writeFileSync(file, JSON.stringify({ lastAttempt: this.now() }), { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }
}
