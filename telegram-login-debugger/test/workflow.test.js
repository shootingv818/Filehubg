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
  const client = { invoke: async (request) => {
    events.push(request.className);
    if (events.length === 1) return initial;
    if (events.length === 2) return resent;
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const logger = { info: () => {}, warn: () => {}, error: () => {} };
  let waited = 0;
  const clock = { time: Date.now() };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32), logger,
    prompt: { code: async () => '12345' },
    now: () => clock.time,
    wait: async (ms) => { waited = ms; clock.time += ms; },
  });
  const state = await flow.sendInitialCode(phone);
  assert.deepEqual(events, ['auth.SendCode', 'auth.ResendCode', 'auth.SignIn']);
  assert.equal(waited, 1000);
  assert.equal(state.sent.type, 'sms');
});

test('app بدون next_type به جای توقف کد را با همان hash ورود می‌کند', async () => {
  const requests = [];
  const prompts = [];
  const client = { invoke: async (request) => {
    requests.push(request);
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 4 }));
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { code: async (options) => { prompts.push(options); return '۱۲-۳۴'; } },
  });
  const state = await flow.sendInitialCode(phone);
  assert.equal(requests.length, 2);
  assert.ok(requests[1] instanceof Api.auth.SignIn);
  assert.equal(requests[1].phoneCode, '1234');
  assert.equal(requests[1].phoneCodeHash, hash);
  assert.equal(prompts[0].length, 4);
  assert.equal(prompts[0].timeoutMs, 240000);
  assert.equal(state.completed, true);
});

test('کد نامعتبر پرامپت را باز نگه می‌دارد', async () => {
  let signIns = 0;
  let prompts = 0;
  const client = { invoke: async (request) => {
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    signIns += 1;
    if (signIns === 1) throw Object.assign(new Error('bad code'), { errorMessage: 'PHONE_CODE_INVALID' });
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { code: async () => { prompts += 1; return '12345'; } },
  });
  await flow.sendInitialCode(phone);
  assert.equal(prompts, 2);
  assert.equal(signIns, 2);
});

test('کد منقضی فقط یک sendCode جدید می‌سازد', async () => {
  let sends = 0;
  const client = { invoke: async (request) => {
    if (request instanceof Api.auth.SendCode) {
      sends += 1;
      return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    }
    if (sends === 1) throw Object.assign(new Error('expired'), { errorMessage: 'PHONE_CODE_EXPIRED' });
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { code: async () => '12345' },
  });
  await flow.sendInitialCode(phone);
  assert.equal(sends, 2);
});

test('SESSION_PASSWORD_NEEDED به SRP کتابخانه می‌رود', async () => {
  let srpCalls = 0;
  const client = {
    invoke: async (request) => {
      if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
      throw Object.assign(new Error('2FA'), { errorMessage: 'SESSION_PASSWORD_NEEDED' });
    },
    signInWithPassword: async (credentials, options) => {
      srpCalls += 1;
      assert.equal(credentials.apiId, 1);
      assert.equal(await options.password('hint'), 'secret');
      return new Api.User({ id: 1, firstName: 'Test' });
    },
  };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { code: async () => '12345', password: async () => 'secret' },
  });
  await flow.sendInitialCode(phone);
  assert.equal(srpCalls, 1);
});

test('app -> email setup -> emailVerifiedLogin(sms) با hash جدید ادامه می‌یابد', async () => {
  const requests = [];
  const prompts = [];
  const freshHash = 'fresh-hash-from-email-verified-login';
  const client = { invoke: async (request) => {
    requests.push(request);
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    if (request instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    if (request instanceof Api.account.VerifyEmail) return new Api.account.EmailVerifiedLogin({
      sentCode: new Api.auth.SentCode({ type: new Api.auth.SentCodeTypeSms({ length: 4 }), phoneCodeHash: freshHash }),
    });
    if (request instanceof Api.auth.SignIn) return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
    throw new Error(`درخواست غیرمنتظره: ${request.className}`);
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: {
      email: async () => 'person@example.com',
      emailCode: async (options) => { prompts.push(options); return '۱۲-۳۴۵۶'; },
      code: async (options) => { prompts.push(options); return '۱۲-۳۴'; },
    },
  });
  const state = await flow.sendInitialCode(phone);
  assert.ok(requests[1] instanceof Api.account.SendVerifyEmailCode);
  assert.equal(requests[1].purpose.phoneCodeHash, hash);
  assert.ok(requests[2] instanceof Api.account.VerifyEmail);
  assert.equal(requests[2].purpose.phoneCodeHash, hash);
  assert.equal(requests[2].verification.code, '123456');
  assert.ok(requests[3] instanceof Api.auth.SignIn);
  assert.equal(requests[3].phoneCodeHash, freshHash);
  assert.equal(requests[3].phoneCode, '1234');
  assert.equal(state.sent.type, 'sms');
  assert.equal(state.completed, true);
  assert.deepEqual(prompts.map((item) => item.length), [6, 4]);
  assert.equal(JSON.stringify(requests.map((item) => item.className)).includes('auth.ResendCode'), false);
});

test('خطای sendVerifyEmailCode لاگ امن می‌شود و app به manual_code برمی‌گردد', async () => {
  const logs = [];
  let manualPrompts = 0;
  const client = { invoke: async (request) => {
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    if (request instanceof Api.account.SendVerifyEmailCode) throw Object.assign(new Error('not allowed'), { errorMessage: 'EMAIL_NOT_ALLOWED' });
    if (request instanceof Api.auth.SignIn) return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
    throw new Error(`درخواست غیرمنتظره: ${request.className}`);
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: () => {}, warn: (step, data) => logs.push({ step, data }), error: () => {} },
    prompt: {
      email: async () => 'person@example.com',
      code: async (options) => { manualPrompts += 1; assert.equal(options.channel, 'app'); return '12345'; },
    },
  });
  await flow.sendInitialCode(phone);
  assert.equal(manualPrompts, 1);
  assert.ok(logs.some((entry) => entry.step.includes('ایمیل ناموفق') && entry.data.code === 'EMAIL_NOT_ALLOWED'));
});

test('appEmailEnabled=false شاخه ایمیل را کاملاً حذف می‌کند', async () => {
  const methods = [];
  const client = { invoke: async (request) => {
    methods.push(request.className);
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { code: async () => '12345' },
    appEmailEnabled: false,
  });
  await flow.sendInitialCode(phone);
  assert.deepEqual(methods, ['auth.SendCode', 'auth.SignIn']);
});

test('تست کد غلط اختیاری، خطا را می‌بلعد و جریان واقعی را ادامه می‌دهد', async () => {
  const methods = [];
  const client = { invoke: async (request) => {
    methods.push(request.className);
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    if (request.phoneCode === '00000') throw Object.assign(new Error('bad'), { errorMessage: 'PHONE_CODE_INVALID' });
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { rpc: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    prompt: { code: async () => '12345' }, probeInvalidCode: true,
  });
  await flow.sendInitialCode(phone);
  assert.deepEqual(methods, ['auth.SendCode', 'auth.SignIn', 'auth.SignIn']);
});

test('wrapper تمام اطلاعات خطای RPC را بدون hash کامل ثبت می‌کند', async () => {
  const events = [];
  const error = Object.assign(new Error('RPC failed'), {
    errorMessage: 'PHONE_HASH_EXPIRED', code: 400, seconds: 1,
    rpcError: { code: 400, errorMessage: 'PHONE_HASH_EXPIRED' },
  });
  const flow = new LoginDebugger({
    client: { session: { dcId: 4, authKey: { getKey: () => Buffer.alloc(256, 1) } }, invoke: async () => { throw error; } },
    apiId: 1, apiHash: 'a'.repeat(32), prompt: {},
    logger: { rpc: (value) => events.push(value), info: () => {}, warn: () => {}, error: () => {} },
  });
  const state = createLoginState(phone);
  updateLoginState(state, response(new Api.auth.SentCodeTypeApp({ length: 5 })));
  await assert.rejects(flow.rpc('account.sendVerifyEmailCode', createRequests(state).purpose()), /RPC failed/);
  assert.equal(events[0].event, 'request');
  assert.equal(events[0].dcId, 4);
  assert.equal(events[0].request.phoneCodeHash.type, 'string');
  assert.equal(events[0].request.phoneCodeHash.length, hash.length);
  assert.equal(events[1].error.constructorName, 'Error');
  assert.equal(events[1].error.errorMessage, 'PHONE_HASH_EXPIRED');
  assert.equal(events[1].error.rpcError.code, 400);
  assert.match(events[1].error.stack, /RPC failed/);
  assert.equal(JSON.stringify(events).includes(hash), false);
});

test('لاگ TL شامل آی‌دی request و purpose و instanceof درست است', async () => {
  const logs = [];
  const client = { invoke: async (request) => {
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    if (request instanceof Api.account.SendVerifyEmailCode) throw Object.assign(new Error('bad hash'), { errorMessage: 'PHONE_HASH_EXPIRED' });
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32),
    logger: { info: (step, data) => logs.push({ step, data }), warn: () => {}, error: () => {} },
    prompt: { email: async () => 'person@example.com', code: async () => '12345' },
  });
  await flow.sendInitialCode(phone);
  const diagnostic = logs.find((entry) => entry.step === 'TL واقعی SendVerifyEmailCode');
  assert.equal(diagnostic.data.requestConstructorId, '98e037bb');
  assert.equal(diagnostic.data.purposeConstructorId, '4345be73');
  assert.equal(diagnostic.data.purposeIsCorrectInstance, true);
  assert.equal(diagnostic.data.constructorIdsMatch, true);
});

test('فقط loginEmailPattern واقعی resetLoginEmail و سپس sendCode و ایمیل را اجرا می‌کند', { timeout: 3000 }, async () => {
  const requests = [];
  const logs = [];
  const freshHash = 'hash-after-login-email-reset';
  const client = { invoke: async (request) => {
    requests.push(request);
    if (request instanceof Api.auth.SendCode) return new Api.auth.SentCode({ type: new Api.auth.SentCodeTypeApp({ length: 5 }), phoneCodeHash: requests.filter((item) => item instanceof Api.auth.ResetLoginEmail).length ? freshHash : hash });
    if (request instanceof Api.account.GetPassword) return new Api.account.Password({ loginEmailPattern: 'l•••@example.com' });
    if (request instanceof Api.auth.ResetLoginEmail) return new Api.auth.SentCode({ type: new Api.auth.SentCodeTypeApp({ length: 5 }), phoneCodeHash: freshHash });
    if (request instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    if (request instanceof Api.account.VerifyEmail) return new Api.account.EmailVerifiedLogin({ sentCode: new Api.auth.SentCode({ type: new Api.auth.SentCodeTypeApp({ length: 5 }), phoneCodeHash: freshHash }) });
    if (request instanceof Api.auth.SignIn) return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
    throw new Error(`unexpected: ${request.className}`);
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32), resetLoginEmail: true,
    logger: { info: (step, data) => logs.push({ step, data }), warn: () => {}, error: () => {} },
    prompt: { email: async () => 'person@example.com', emailCode: async () => '123456', code: async () => '12345' },
  });
  await flow.sendInitialCode(phone);
  const reset = requests.find((request) => request instanceof Api.auth.ResetLoginEmail);
  assert.equal(reset.phoneCodeHash, hash);
  const emailRequest = requests.find((request) => request instanceof Api.account.SendVerifyEmailCode);
  assert.equal(emailRequest.purpose.phoneCodeHash, freshHash);
  assert.ok(logs.some((entry) => entry.step.includes('resetLoginEmail و sendCode تازه کامل شد')));
});

test('خطای resetLoginEmail به manual_code می‌رود و sendVerifyEmailCode تکرار نمی‌شود', async () => {
  const methods = [];
  const client = { invoke: async (request) => {
    methods.push(request.className);
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
    if (request instanceof Api.account.GetPassword) return new Api.account.Password({ loginEmailPattern: 'l•••@example.com' });
    if (request instanceof Api.auth.ResetLoginEmail) throw Object.assign(new Error('denied'), { errorMessage: 'RESET_NOT_ALLOWED' });
    if (request instanceof Api.auth.SignIn) return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
    throw new Error(`unexpected: ${request.className}`);
  } };
  const flow = new LoginDebugger({
    client, apiId: 1, apiHash: 'a'.repeat(32), resetLoginEmail: true,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { email: async () => { throw new Error('email prompt must not run'); }, code: async () => '12345' },
  });
  await flow.sendInitialCode(phone);
  assert.equal(methods.filter((name) => name === 'account.SendVerifyEmailCode').length, 0);
  assert.equal(methods.at(-1), 'auth.SignIn');
});

test('EMAIL_INVALID آدرس دیگر می‌گیرد و طول کد مستقیم از type.length خوانده می‌شود', async () => {
  const requests = [];
  const flow = new LoginDebugger({
    client: { invoke: async (request) => {
      requests.push(request);
      if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
      if (request instanceof Api.account.SendVerifyEmailCode) {
        if (requests.filter((item) => item instanceof Api.account.SendVerifyEmailCode).length === 1) throw Object.assign(new Error('bad email'), { errorMessage: 'EMAIL_INVALID' });
        return new Api.account.SentEmailCode({ emailPattern: 'n•••@example.com', length: 7 });
      }
      if (request instanceof Api.account.VerifyEmail) return new Api.account.EmailVerifiedLogin({ sentCode: new Api.auth.SentCode({ type: new Api.auth.SentCodeTypeApp({ length: 5 }), phoneCodeHash: hash }) });
      return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
    } },
    apiId: 1, apiHash: 'a'.repeat(32), logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { email: async () => `person${requests.length}@example.com`, emailCode: async (options) => { assert.equal(options.length, 7); return '1234567'; }, code: async () => '12345' },
  });
  await flow.sendInitialCode(phone);
  assert.equal(requests.filter((item) => item instanceof Api.account.SendVerifyEmailCode).length, 2);
  assert.equal(requests.find((item) => item instanceof Api.account.VerifyEmail).verification.code.length, 7);
});

test('PHONE_HASH_EXPIRED فقط یک sendCode تازه می‌سازد و تکرار دوم به manual می‌رود', async () => {
  const methods = [];
  const flow = new LoginDebugger({
    client: { invoke: async (request) => {
      methods.push(request.className);
      if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
      if (request instanceof Api.account.SendVerifyEmailCode) throw Object.assign(new Error('expired'), { errorMessage: 'PHONE_HASH_EXPIRED' });
      return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
    } },
    apiId: 1, apiHash: 'a'.repeat(32), logger: { info: () => {}, warn: () => {}, error: () => {} },
    prompt: { email: async () => 'person@example.com', code: async () => '12345' },
  });
  await flow.sendInitialCode(phone);
  assert.equal(methods.filter((name) => name === 'auth.SendCode').length, 2);
  assert.equal(methods.filter((name) => name === 'account.SendVerifyEmailCode').length, 2);
  assert.equal(methods.at(-1), 'auth.SignIn');
});

test('FLOOD_WAIT فقط یک صبر دارد و SESSION_PASSWORD_NEEDED به SRP می‌رود', async () => {
  let emailCalls = 0;
  let passwordCalls = 0;
  let waited = 0;
  const flow = new LoginDebugger({
    client: {
      invoke: async (request) => {
        if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
        if (request instanceof Api.account.SendVerifyEmailCode) {
          emailCalls += 1;
          if (emailCalls === 1) throw Object.assign(new Error('flood'), { errorMessage: 'FLOOD_WAIT_2' });
          throw Object.assign(new Error('2fa'), { errorMessage: 'SESSION_PASSWORD_NEEDED' });
        }
        throw new Error(`unexpected: ${request.className}`);
      },
      signInWithPassword: async () => { passwordCalls += 1; return new Api.User({ id: 1 }); },
    },
    apiId: 1, apiHash: 'a'.repeat(32), logger: { info: () => {}, warn: () => {}, error: () => {} },
    wait: async (ms) => { waited = ms; }, prompt: { email: async () => 'person@example.com', password: async () => 'secret' },
  });
  await flow.sendInitialCode(phone);
  assert.equal(waited, 2000);
  assert.equal(passwordCalls, 1);
});

test('SafeLogger واقعی warn خطای ایمیل را ثبت می‌کند و fallback اجرا می‌شود', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { SafeLogger } = await import('../src/logger.js');
  const directory = await mkdtemp(join(tmpdir(), 'telegram-login-log-'));
  const events = [];
  try {
    const logger = new SafeLogger(directory, { consoleOutput: {
      log: (line) => events.push(String(line)), error: (line) => events.push(String(line)),
    } });
    const flow = new LoginDebugger({
      client: { invoke: async (request) => {
        if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeApp({ length: 5 }));
        if (request instanceof Api.account.SendVerifyEmailCode) {
          throw Object.assign(new Error('denied'), { errorMessage: 'EMAIL_NOT_ALLOWED' });
        }
        return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
      } },
      apiId: 1, apiHash: 'a'.repeat(32), logger,
      prompt: { email: async () => 'person@example.com', code: async () => '12345' },
    });
    await flow.sendInitialCode(phone);
    const text = events.join('\n');
    assert.ok(text.includes('EMAIL_NOT_ALLOWED'));
    assert.ok(text.includes('"level": "warn"'));
    assert.ok(!text.includes('this.logger.warn_is_not_a_function'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('در ایمیل setup ورودی‌ها به API می‌رسند ولی در logger نوشته نمی‌شوند', async () => {
  const requests = [];
  const logs = [];
  const client = { invoke: async (request) => {
    requests.push(request);
    if (request instanceof Api.auth.SendCode) return response(new Api.auth.SentCodeTypeSetUpEmailRequired({}));
    if (request instanceof Api.auth.SignIn) return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
    if (request instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: 'p•••@example.com', length: 6 });
    return new Api.auth.Authorization({ user: new Api.User({ id: 1, firstName: 'Test' }) });
  } };
  const logger = { info: (step, data) => logs.push({ step, data }), warn: (step, data) => logs.push({ step, data }), error: (step, data) => logs.push({ step, data }) };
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
