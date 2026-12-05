import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from 'teleproto';
import { createLoginState, createRequests, requireHash, updateLoginState, assertSmsResendAllowed, LoginDebugger } from '../src/workflow.js';

const hash = 'sensitive-hash';
const phone = '+989121234567';

function response(type, nextType, timeout) {
  return new Api.auth.SentCode({ type, phoneCodeHash: hash, nextType, timeout });
}

test('state جدید hash را درون خود نگه می‌دارد و خروجی لاگ آن را ندارد', () => {
  const state = createLoginState(phone);
  const safe = updateLoginState(state, response(new Api.auth.SentCodeTypeApp({ length: 5 })));
  assert.equal(requireHash(state), hash);
  assert.equal(JSON.stringify(safe).includes(hash), false);
  assert.throws(() => updateLoginState(state, {}), /phone_code_hash/);
});

test('درخواست ایمیل امضای دقیق رسمی دارد', () => {
  const state = createLoginState(phone);
  updateLoginState(state, response(new Api.auth.SentCodeTypeSetUpEmailRequired({})));
  const request = createRequests(state).emailCode('person@example.com');
  assert.ok(request instanceof Api.account.SendVerifyEmailCode);
  assert.ok(request.purpose instanceof Api.EmailVerifyPurposeLoginSetup);
  assert.equal(request.purpose.phoneNumber, phone);
  assert.equal(request.purpose.phoneCodeHash, hash);
});

test('auth.signIn کد ایمیل را در emailVerification می‌فرستد، نه phone_code', () => {
  const state = createLoginState(phone);
  updateLoginState(state, response(new Api.auth.SentCodeTypeEmailCode({ emailPattern: 'p•••@example.com', length: 6 })));
  const request = createRequests(state).verifyEmail('123456');
  assert.ok(request instanceof Api.auth.SignIn);
  assert.ok(request.emailVerification instanceof Api.EmailVerificationCode);
  assert.equal(request.emailVerification.code, '123456');
  assert.equal(request.phoneCode, undefined);
});

test('resend بدون next_type=sms ساخته نمی‌شود', () => {
  const state = createLoginState(phone);
  updateLoginState(state, response(new Api.auth.SentCodeTypeApp({ length: 5 })));
  assert.throws(() => createRequests(state).resend(), /next_type/);
});

test('resend پیش از timeout ساخته نمی‌شود', () => {
  const state = createLoginState(phone);
  const sent = updateLoginState(state, response(new Api.auth.SentCodeTypeApp({ length: 5 }), new Api.auth.CodeTypeSms(), 60));
  const ready = Date.parse(sent.resendNotBefore);
  assert.throws(() => assertSmsResendAllowed(state, ready - 1), /مهلت/);
  assert.equal(assertSmsResendAllowed(state, ready), hash);
  assert.ok(createRequests(state).resend(ready) instanceof Api.auth.ResendCode);
});

test('state تمام‌شده اجازه مصرف دوباره hash نمی‌دهد', () => {
  const state = createLoginState(phone);
  updateLoginState(state, response(new Api.auth.SentCodeTypeApp({ length: 5 })));
  state.completed = true;
  assert.throws(() => requireHash(state), /فعال نیست/);
});

test('جریان app->sms بعد از انتظار فقط یک resend می‌زند', async () => {
  const events = [];
  const initial = response(new Api.auth.SentCodeTypeApp({ length: 5 }), new Api.auth.CodeTypeSms(), 1);
  const resent = response(new Api.auth.SentCodeTypeSms({ length: 5 }));
  const client = { invoke: async (request) => { events.push(request.className); return events.length === 1 ? initial : resent; } };
  const logger = { info: () => {}, error: () => {} };
  let waited = 0;
  const clock = { time: Date.now() };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32), logger, prompt: {},
    now: () => clock.time,
    wait: async (ms) => { waited = ms; clock.time += ms; },
  });
  const state = await flow.sendInitialCode(phone);
  assert.deepEqual(events, ['auth.SendCode', 'auth.ResendCode']);
  assert.equal(waited, 1000);
  assert.equal(state.sent.type, 'sms');
});

test('در ایمیل setup ورودی‌ها به API می‌رسند ولی در logger نوشته نمی‌شوند', async () => {
  const requests = [];
  const logs = [];
  const client = { invoke: async (request) => {
    requests.push(request);
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeSetUpEmailRequired({}));
    if (request instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const logger = { info: (step, data) => logs.push({ step, data }), error: (step, data) => logs.push({ step, data }) };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32), logger,
    prompt: { email: async () => 'person@example.com', emailCode: async () => '123456' },
  });
  await flow.sendInitialCode(phone);
  assert.equal(requests.length, 3);
  assert.ok(requests[2] instanceof Api.auth.SignIn);
  const logsText = JSON.stringify(logs);
  assert.equal(logsText.includes('123456'), false);
  assert.equal(logsText.includes('person@example.com'), false);
});
