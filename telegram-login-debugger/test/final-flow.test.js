import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Api } from 'teleproto';
import { LoginDebugger } from '../src/workflow.js';
import { Cooldown, replacementEmail, selectProfile, sendCodeRequest } from '../src/config.js';

const phone = '+989303071163';
const email = 'private@example.com';
function sent(type, hash = 'server-hash') { return new Api.auth.SentCode({ type, phoneCodeHash: hash }); }
function sms() { return sent(new Api.auth.SentCodeTypeSms({ length: 5 })); }
function app() { return sent(new Api.auth.SentCodeTypeApp({ length: 5 })); }
function setup() { return sent(new Api.auth.SentCodeTypeSetUpEmailRequired({ appleSigninAllowed: false, googleSigninAllowed: false })); }
function verified(next = sms()) { return new Api.account.EmailVerifiedLogin({ sentCode: next }); }
function error(code, extra = {}) { return Object.assign(new Error(code), { errorMessage: code, code: 400, ...extra }); }
function authResult(hash = null) { const value = new Api.auth.Authorization({ user: new Api.User({ id: 1 }) }); if (hash !== null) value.hash = BigInt(hash); return value; }
function harness(invoke, options = {}) {
  const requests = [], logs = [], prompts = [];
  const client = { invoke, session: { dcId: 2 }, connected: true, disconnect: async () => { client.connected = false; } };
  const flow = new LoginDebugger({ client, apiId: 6, apiHash: 'eb06d4abfb49dc3eeb1aeb98ae0f581e', loginEmail: email, emailDomain: 'example.net', promptTimeoutMs: 240000, wait: async (ms) => logs.push({ step: 'wait', ms }), now: () => 0, logger: { info: (step, data) => logs.push({ step, data }), warn: (step, data) => logs.push({ step, data }), error: (step, data) => logs.push({ step, data }) }, prompt: { code: async (arg) => { prompts.push(arg); return '12345'; }, emailCode: async (arg) => { prompts.push(arg); return '123456'; }, confirmResetSessions: async () => true, ...options.prompt }, ...options });
  return { flow, requests, logs, prompts, client };
}
function standardInvoke(requests) {
  return async (request) => {
    requests.push(request);
    if (request instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (request instanceof Api.auth.SendCode) return sms();
    if (request instanceof Api.auth.SignIn) return authResult(123);
    if (request instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
    throw new Error(`unexpected ${request.className}`);
  };
}

test('official-profile Android/Desktop با apiId و hash جفت و serializer معتبر', async () => {
  const android = selectProfile(['--official-profile=android'], {});
  const desktop = selectProfile(['--official-profile=desktop'], {});
  assert.equal(android.profile.apiId, 6);
  assert.equal(android.profile.apiHash, 'eb06d4abfb49dc3eeb1aeb98ae0f581e');
  assert.equal(desktop.profile.apiId, 2040);
  assert.equal(desktop.profile.apiHash, 'b18441a1ff607e10a989891a5462e627');
  assert.equal(android.profile.deviceModel, 'Samsung SM-G991B');
  assert.equal(desktop.profile.systemVersion, 'Windows 10');
  const { BinaryReader } = await import('teleproto/extensions/index.js');
  for (const variant of [1, 2]) {
    const decoded = new BinaryReader(sendCodeRequest(phone, 6, android.profile.apiHash, variant).getBytes()).tgReadObject();
    assert.equal(decoded.settings.allowAppHash, false);
    assert.equal(decoded.settings.allowFlashcall, variant === 2);
    assert.equal(decoded.settings.currentNumber, variant === 2);
  }
});

test('has_email قبل از sendCode متوقف می‌شود', async () => {
  const h = harness(async (r) => { h.requests.push(r); return new Api.account.Password({ hasPassword: true, loginEmailPattern: 'p•••@example.com' }); });
  const result = await h.flow.sendInitialCode(phone);
  assert.equal(result.stopped, true);
  assert.equal(h.requests.length, 1);
  assert.ok(h.logs.some((x) => x.step.startsWith('has_email')));
});

test('AUTH_KEY_UNREGISTERED در getPassword مانع sendCode نیست و hash واقعی پاسخ ادامه می‌دهد', async () => {
  for (const code of ['AUTH_KEY_UNREGISTERED', 'UNAUTHORIZED']) {
    const h = harness(async (r) => {
      h.requests.push(r);
      if (r instanceof Api.account.GetPassword) throw error(code, { code: 401 });
      if (r instanceof Api.auth.SendCode) return sms();
      if (r instanceof Api.auth.SignIn) return authResult(123);
      if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
    });
    const result = await h.flow.sendInitialCode(phone);
    assert.equal(result.user.id, 1);
    assert.deepEqual(h.requests.map((r) => r.className), ['account.GetPassword', 'auth.SendCode', 'auth.SignIn', 'account.ChangeAuthorizationSettings']);
    assert.equal(h.prompts[0].channel, 'sms');
    assert.ok(h.logs.some((entry) => entry.data?.passwordProbe === 'unauthorized'));
  }
});

test('SetUpEmailRequired: verifyEmail سپس sms، طول از type.length و changeAuthorizationSettings با hash واقعی', async () => {
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return setup();
    if (r instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    if (r instanceof Api.account.VerifyEmail) return verified(sms());
    if (r instanceof Api.auth.SignIn) return authResult(987654321);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
    throw new Error(`unexpected ${r.className}`);
  });
  const result = await h.flow.sendInitialCode(phone);
  assert.equal(result.user.id, 1);
  assert.deepEqual(h.requests.map((r) => r.className), ['account.GetPassword', 'auth.SendCode', 'account.SendVerifyEmailCode', 'account.VerifyEmail', 'auth.SignIn', 'account.ChangeAuthorizationSettings']);
  assert.equal(h.requests.at(-1).hash, 987654321n);
  assert.equal(h.prompts[1].length, 5);
  assert.equal(h.prompts[1].channel, 'sms');
});

test('app بدون RPC میانی مستقیم به sendVerifyEmailCode می‌رود و hash همان پاسخ است', async () => {
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return app();
    if (r instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    if (r instanceof Api.account.VerifyEmail) return verified(sms());
    if (r instanceof Api.auth.SignIn) return authResult(123);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  });
  await h.flow.sendInitialCode(phone);
  const emailRequest = h.requests.find((r) => r instanceof Api.account.SendVerifyEmailCode);
  assert.equal(emailRequest.purpose.phoneCodeHash, 'server-hash');
  assert.ok(emailRequest.purpose instanceof Api.EmailVerifyPurposeLoginSetup);
  assert.equal(h.requests.findIndex((r) => r instanceof Api.auth.SendCode) + 1, h.requests.findIndex((r) => r instanceof Api.account.SendVerifyEmailCode));
});

test('دو ترکیب sendCode فقط با flag و cooldown اجرا می‌شوند', async () => {
  const h = harness(standardInvoke(undefined), { sendCodeVariants: true });
  h.flow.client.invoke = async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return app();
    if (r instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    if (r instanceof Api.account.VerifyEmail) return verified(sms());
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  };
  await h.flow.sendInitialCode(phone);
  const sends = h.requests.filter((r) => r instanceof Api.auth.SendCode);
  assert.equal(sends.length, 2);
  assert.equal(sends[0].settings.allowAppHash, false);
  assert.equal(sends[1].settings.allowFlashcall, true);
  assert.equal(sends[1].settings.currentNumber, true);
  assert.ok(h.logs.some((x) => x.step === 'wait' && x.ms === 300000));
});

test('PHONE_HASH_EXPIRED فقط ایمیل دامنه‌ای را یک بار عوض می‌کند و retry بی‌نهایت ندارد', async () => {
  let emailCount = 0;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return app();
    if (r instanceof Api.account.SendVerifyEmailCode) { emailCount++; if (emailCount === 1) throw error('PHONE_HASH_EXPIRED'); return new Api.account.SentEmailCode({ emailPattern: 't•••@example.net', length: 6 }); }
    if (r instanceof Api.account.VerifyEmail) return verified(sms());
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  });
  await h.flow.sendInitialCode(phone);
  const emails = h.requests.filter((r) => r instanceof Api.account.SendVerifyEmailCode);
  assert.equal(emails.length, 2);
  assert.equal(emails[1].email, replacementEmail(phone, 'example.net'));
  assert.equal(h.requests.filter((r) => r instanceof Api.auth.SendCode).length, 1);
  assert.ok(h.logs.every((x) => !JSON.stringify(x).includes(email)));
});

test('emailVerifiedLogin.sentCode خالی یک sendCode تازه می‌سازد، نه signIn با کد خالی', async () => {
  let sendCount = 0;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return sendCount++ === 0 ? setup() : sms();
    if (r instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    if (r instanceof Api.account.VerifyEmail) return new Api.account.EmailVerifiedLogin({});
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  });
  await h.flow.sendInitialCode(phone);
  assert.equal(h.requests.filter((r) => r instanceof Api.auth.SendCode).length, 2);
  assert.ok(h.requests.some((r) => r instanceof Api.auth.SignIn));
});

test('SESSION_PASSWORD_NEEDED وضعیت ۲FA و توقف دارد، نه SRP', async () => {
  const h = harness(async (r) => { h.requests.push(r); if (r instanceof Api.account.GetPassword) return new Api.account.Password({}); if (r instanceof Api.auth.SendCode) return sms(); if (r instanceof Api.auth.SignIn) throw error('SESSION_PASSWORD_NEEDED'); });
  const result = await h.flow.sendInitialCode(phone);
  assert.equal(result.stoppedReason, '2FA');
  assert.equal(result.completed, false);
  assert.equal(h.requests.at(-1).className, 'auth.SignIn');
});

test('FLOOD_WAIT و TASK_ALREADY_EXISTS هرکدام فقط یک صبر کنترل‌شده دارند', async () => {
  let count = 0;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return app();
    if (r instanceof Api.account.SendVerifyEmailCode) { if (count++ === 0) throw error('TASK_ALREADY_EXISTS'); return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 }); }
    if (r instanceof Api.account.VerifyEmail) return verified(sms());
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  });
  await h.flow.sendInitialCode(phone);
  assert.equal(h.logs.filter((x) => x.step === 'wait' && x.ms === 30000).length, 1);
  assert.equal(h.requests.filter((r) => r instanceof Api.account.SendVerifyEmailCode).length, 2);
});

test('SEND_CODE_UNAVAILABLE به manual_code می‌رود و تست تشخیصی بعد از تلاش اصلی است', async () => {
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return app();
    if (r instanceof Api.account.SendVerifyEmailCode) throw error('SEND_CODE_UNAVAILABLE');
    if (r instanceof Api.auth.SignIn) { if (r.phoneCode === '00000') throw error('PHONE_CODE_INVALID'); return authResult(1); }
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  }, { probeInvalidCode: true });
  await h.flow.sendInitialCode(phone);
  assert.equal(h.requests[3].phoneCode, '00000');
  assert.equal(h.requests[4].phoneCode, '12345');
  assert.equal(h.prompts[0].channel, 'manual_code');
});

test('payment نتیجه معتبر و توقف است؛ reset در unauthorized مستقیم manual می‌شود', async () => {
  const h = harness(async (r) => { h.requests.push(r); if (r instanceof Api.account.GetPassword) return new Api.account.Password({}); if (r instanceof Api.auth.SendCode) return sent(new Api.auth.SentCodeTypePaymentRequired({ storeProduct: 'x', phoneCodeHash: 'server-hash' })); });
  const result = await h.flow.sendInitialCode(phone);
  assert.equal(result.stopped, true);
  assert.equal(h.prompts.length, 0);
  const u = harness(async (r) => { u.requests.push(r); if (r instanceof Api.account.GetAuthorizations) throw error('AUTH_KEY_UNREGISTERED'); if (r instanceof Api.auth.SignIn) return authResult(1); }, { resetSessions: true, createFreshClient: async () => u.client });
  const stopped = await u.flow.sendInitialCode(phone);
  assert.equal(stopped.stoppedReason, 'manual_code_required');
  assert.equal(stopped.completed, false);
  assert.equal(u.requests.some((r) => r instanceof Api.auth.SignIn), false);
});

test('reset نشست‌های غیرجاری و سپس current، client تازه و ادامه sendCode', async () => {
  let freshCreated = false;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetAuthorizations) return new Api.account.Authorizations({ authorizationTtlDays: 365, authorizations: [new Api.Authorization({ hash: 2n, deviceModel: 'current', platform: 'x', systemVersion: 'x', apiId: 6, appName: 'x', appVersion: 'x', dateCreated: 1, dateActive: 1, ip: 'x', country: 'x', region: 'x', current: true }), new Api.Authorization({ hash: 1n, deviceModel: 'other', platform: 'x', systemVersion: 'x', apiId: 6, appName: 'x', appVersion: 'x', dateCreated: 1, dateActive: 1, ip: 'x', country: 'x', region: 'x' })] });
    if (r instanceof Api.account.ResetAuthorization) return { className: 'BoolTrue' };
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return sms();
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  }, { resetSessions: true, createFreshClient: async () => { freshCreated = true; return h.client; } });
  await h.flow.sendInitialCode(phone);
  assert.equal(freshCreated, true);
  assert.deepEqual(h.requests.filter((r) => r instanceof Api.account.ResetAuthorization).map((r) => r.hash), [1n, 2n]);
  assert.ok(h.requests.some((r) => r instanceof Api.auth.SendCode));
});

test('call و missedCall طول کد و prompt شماره تماس‌گیرنده را حفظ می‌کنند', async () => {
  for (const type of [new Api.auth.SentCodeTypeCall({ length: 5 }), new Api.auth.SentCodeTypeMissedCall({ prefix: '989', length: 4 })]) {
    const h = harness(async (r) => { h.requests.push(r); if (r instanceof Api.account.GetPassword) return new Api.account.Password({}); if (r instanceof Api.auth.SendCode) return sent(type); if (r instanceof Api.auth.SignIn) return authResult(1); if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' }; }, { prompt: { code: async (arg) => { h.prompts.push(arg); return '1'.repeat(arg.length); } } });
    await h.flow.sendInitialCode(phone);
    assert.equal(h.prompts[0].channel, type instanceof Api.auth.SentCodeTypeCall ? 'call' : 'missed_call');
    assert.equal(h.prompts[0].length, type.length);
  }
});

test('EMAIL_NOT_ALLOWED ایمیل دامنه‌ای بعدی را بدون تکرار همان ورودی امتحان می‌کند', async () => {
  let count = 0;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) return app();
    if (r instanceof Api.account.SendVerifyEmailCode) { if (count++ === 0) throw error('EMAIL_NOT_ALLOWED'); return new Api.account.SentEmailCode({ emailPattern: 't•••@example.net', length: 6 }); }
    if (r instanceof Api.account.VerifyEmail) return verified(sms());
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  });
  await h.flow.sendInitialCode(phone);
  assert.equal(h.requests.filter((r) => r instanceof Api.account.SendVerifyEmailCode).length, 2);
});

test('FLOOD_WAIT روی sendCode همان درخواست را پس از صبر دوباره می‌سازد', async () => {
  let count = 0;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) return new Api.account.Password({});
    if (r instanceof Api.auth.SendCode) { if (count++ === 0) throw error('FLOOD_WAIT_7', { seconds: 7 }); return sms(); }
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  });
  await h.flow.sendInitialCode(phone);
  assert.ok(h.logs.some((x) => x.step === 'wait' && x.ms === 7000));
  assert.equal(h.requests.filter((r) => r instanceof Api.auth.SendCode).length, 2);
});

test('RECAPTCHA_CHECK_signup به‌صورت recaptcha_required ثبت و متوقف می‌شود، نه تلاش مجدد', async () => {
  let sendCodeCount = 0;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) throw error('AUTH_KEY_UNREGISTERED');
    if (r instanceof Api.auth.SendCode) { sendCodeCount += 1; throw error('RECAPTCHA_CHECK_signup__6LdcRsEqAAAAAHUaNCc1GUe47g5jKlOzbJJiyIZt'); }
    if (r instanceof Api.auth.SignIn) return authResult(1);
  });
  const result = await h.flow.sendInitialCode(phone);
  assert.equal(result.stoppedReason, 'recaptcha_required');
  assert.equal(sendCodeCount, 1);
  assert.equal(h.requests.some((r) => r instanceof Api.auth.SignIn), false);
  assert.ok(h.logs.some((x) => x.step.includes('کپچا')));
});

test('RECAPTCHA_CHECK با CAPTCHA_KEY و capsolver توکن را با InvokeWithReCaptcha مصرف می‌کند و CAPTCHA_KEY لاگ نمی‌شود', async () => {
  let sendCodeCount = 0;
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) throw error('AUTH_KEY_UNREGISTERED');
    if (r instanceof Api.auth.SendCode) {
      sendCodeCount += 1;
      if (sendCodeCount === 1) throw error('RECAPTCHA_CHECK_signup__6LdcRsEqAAAAAHUaNCc1GUe47g5jKlOzbJJiyIZt');
      return sms();
    }
    if (r instanceof Api.auth.SignIn) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  }, {
    captchaProvider: 'capsolver', captchaKey: 'CAPSOLVER_SECRET_123',
    wait: async (ms) => { h.logs.push({ step: 'wait', ms }); },
  });
  h.flow.fetchImpl = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    if (String(url).includes('createTask')) return { ok: true, json: async () => ({ errorId: 0, taskId: 'task-1' }) };
    if (String(url).includes('getTaskResult')) return { ok: true, json: async () => ({ status: 'ready', solution: { gRecaptchaResponse: 'RECAPTCHA_TOKEN_VALUE' } }) };
    return { ok: false, json: async () => ({}) };
  };
  await h.flow.sendInitialCode(phone);
  const wrapped = h.requests.find((r) => r instanceof Api.InvokeWithReCaptcha);
  assert.ok(wrapped);
  assert.equal(wrapped.token, 'RECAPTCHA_TOKEN_VALUE');
  assert.ok(wrapped.query instanceof Api.auth.SendCode);
  assert.equal(h.requests.filter((r) => r instanceof Api.auth.SendCode).length, 1);
  assert.equal(h.requests.filter((r) => r instanceof Api.InvokeWithReCaptcha).length, 1);
  assert.equal(JSON.stringify(h.logs).includes('CAPSOLVER_SECRET_123'), false);
  assert.ok(h.logs.some((x) => x.step.includes('کپچا حل شد')));
});

test('RECAPTCHA_CHECK بدون CAPTCHA_KEY مسیر قبلی را نگه می‌دارد', async () => {
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) throw error('AUTH_KEY_UNREGISTERED');
    if (r instanceof Api.auth.SendCode) throw error('RECAPTCHA_CHECK_signup__sitekey123');
  });
  const result = await h.flow.sendInitialCode(phone);
  assert.equal(result.stoppedReason, 'recaptcha_required');
  assert.equal(h.requests.some((r) => r instanceof Api.InvokeWithReCaptcha), false);
});

test('signUp بعد از auth.AuthorizationSignUpRequired با نام کامل', async () => {
  const h = harness(async (r) => {
    h.requests.push(r);
    if (r instanceof Api.account.GetPassword) throw error('AUTH_KEY_UNREGISTERED');
    if (r instanceof Api.auth.SendCode) return sms();
    if (r instanceof Api.auth.SignIn) return new Api.auth.AuthorizationSignUpRequired({});
    if (r instanceof Api.auth.SignUp) return authResult(1);
    if (r instanceof Api.account.ChangeAuthorizationSettings) return { className: 'BoolTrue' };
  }, { prompt: { code: async (arg) => { h.prompts.push(arg); return '12345'; }, firstName: async () => 'Ali', lastName: async () => 'Reza' } });
  const result = await h.flow.sendInitialCode(phone);
  assert.equal(result.user.id, 1);
  const signUp = h.requests.find((r) => r instanceof Api.auth.SignUp);
  assert.equal(signUp.firstName, 'Ali');
  assert.equal(signUp.lastName, 'Reza');
});

test('cooldown بر اساس fingerprint شماره و timestamp کار می‌کند', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-cooldown-'));
  let now = 1000;
  const cooldown = new Cooldown(dir, 300000, () => now);
  assert.equal(cooldown.check(phone), false);
  cooldown.mark(phone);
  assert.equal(cooldown.check(phone), true);
  now += 300001;
  assert.equal(new Cooldown(dir, 300000, () => now).check(phone), false);
  assert.equal(fs.readFileSync(cooldown.file(phone), 'utf8').includes(phone), false);
  fs.rmSync(dir, { recursive: true });
});
