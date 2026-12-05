import { Api } from 'teleproto';
import { constructorName, decideNextAction, describeError, normalizeCode, safeSentCode } from './protocol.js';
import { errorDetails, fingerprint, rpcObject } from './logger.js';

export function hashFingerprint(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return fingerprint(value);
}

export function createLoginState(phone) {
  return { phone, phoneCodeHash: null, sent: null, responseCount: 0, completed: false, appEmailHandled: false };
}

export function updateLoginState(state, response, now = Date.now()) {
  if (!response.phoneCodeHash) throw new Error('تلگرام phone_code_hash نفرستاد؛ ادامه امن نیست.');
  const sent = safeSentCode(response, now);
  if (sent.result === 'sent_code') {
    if (!sent.type || sent.type === 'unknown') throw new Error('نوع sentCode ناشناخته است؛ phone_code_hash را مصرف نمی‌کنیم.');
    state.phoneCodeHash = response.phoneCodeHash;
    state.sent = sent;
    state.responseCount += 1;
  }
  return sent;
}

export function requireHash(state) {
  if (state.completed) throw new Error('این جریان دیگر فعال نیست؛ hash قابل‌استفاده دوباره نیست.');
  if (!state.phoneCodeHash) throw new Error('phone_code_hash موجود نیست؛ ابتدا auth.sendCode لازم است.');
  return state.phoneCodeHash;
}

export function assertSmsResendAllowed(state, now = Date.now()) {
  const hash = requireHash(state);
  if (state.sent?.nextType !== 'sms') throw new Error('تلگرام next_type=sms نداده؛ resend مجاز نیست.');
  const notBefore = state.sent.resendNotBefore ? Date.parse(state.sent.resendNotBefore) : 0;
  if (now < notBefore) throw new Error(`مهلت timeout تمام نشده؛ ${Math.ceil((notBefore - now) / 1000)} ثانیه صبر کنید.`);
  return hash;
}

export function createRequests(state) {
  return {
    purpose: () => new Api.EmailVerifyPurposeLoginSetup({ phoneNumber: state.phone, phoneCodeHash: requireHash(state) }),
    emailCode: (email) => new Api.account.SendVerifyEmailCode({ email, purpose: createRequests(state).purpose() }),
    resetLoginEmail: () => new Api.auth.ResetLoginEmail({ phoneNumber: state.phone, phoneCodeHash: requireHash(state) }),
    verifyEmailSetup: (code) => new Api.account.VerifyEmail({
      purpose: createRequests(state).purpose(),
      verification: new Api.EmailVerificationCode({ code: normalizeCode(code) }),
    }),
    verifyEmail: (code) => new Api.auth.SignIn({
      phoneNumber: state.phone,
      phoneCodeHash: requireHash(state),
      emailVerification: new Api.EmailVerificationCode({ code: normalizeCode(code) }),
    }),
    signIn: (code) => new Api.auth.SignIn({ phoneNumber: state.phone, phoneCodeHash: requireHash(state), phoneCode: normalizeCode(code) }),
    resend: (now = Date.now()) => new Api.auth.ResendCode({ phoneNumber: state.phone, phoneCodeHash: assertSmsResendAllowed(state, now) }),
  };
}

function validateCode(value, length) {
  const code = normalizeCode(value);
  if (!Number.isInteger(length) || length < 1) throw new Error('تلگرام طول معتبر برای کد نداده؛ کد ارسال نمی‌شود.');
  if (!new RegExp(`^\\d{${length}}$`).test(code)) throw new Error(`کد باید دقیقاً ${length} رقم باشد؛ خط تیره و فاصله مجازند.`);
  return code;
}

export function authorizationFrom(result) {
  if (result instanceof Api.auth.Authorization) return result;
  if (result instanceof Api.User) return result;
  if (result instanceof Api.auth.AuthorizationSignUpRequired) {
    const error = new Error('این شماره حساب ثبت‌شده ندارد؛ ابزار حساب جدید نمی‌سازد.');
    error.code = 'SIGN_UP_REQUIRED';
    throw error;
  }
  throw new Error(`نوع نتیجه ورود پشتیبانی نمی‌شود: ${constructorName(result)}`);
}

export class LoginDebugger {
  constructor({ client, apiId, apiHash, logger, prompt, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, onAction = () => {}, appEmailEnabled = true, probeInvalidCode = false, resetLoginEmail = false }) {
    Object.assign(this, { client, apiId, apiHash, logger, prompt, wait, now, onAction, appEmailEnabled, probeInvalidCode, resetLoginEmail });
    this.logRpc = (data) => (logger.rpc ? logger.rpc(data) : logger.info('RPC', data));
    this.promptTimeoutMs = 240_000;
    this.maxCodeAttempts = 5;
    this.maxRestarts = 1;
    this.rpcSequence = 0;
  }

  context() {
    const authKey = this.client.session?.authKey;
    return { dcId: this.client.session?.dcId ?? null, authKeyFingerprint: authKey ? fingerprint(authKey.getKey()) : null };
  }

  async rpc(method, request) {
    const id = ++this.rpcSequence;
    const startedAt = new Date().toISOString();
    const started = performance.now();
    const before = this.context();
    this.logRpc({ event: 'request', id, method, startedAt, ...before, request: rpcObject(request) });
    try {
      const response = await this.client.invoke(request);
      this.logRpc({ event: 'response', id, method, startedAt, endedAt: new Date().toISOString(), durationMs: performance.now() - started, dcBefore: before.dcId, dcAfter: this.client.session?.dcId ?? null, authKeyBefore: before.authKeyFingerprint, authKeyAfter: this.context().authKeyFingerprint, response: rpcObject(response) });
      return response;
    } catch (error) {
      this.logRpc({ event: 'error', id, method, startedAt, endedAt: new Date().toISOString(), durationMs: performance.now() - started, dcBefore: before.dcId, dcAfter: this.client.session?.dcId ?? null, authKeyBefore: before.authKeyFingerprint, authKeyAfter: this.context().authKeyFingerprint, error: errorDetails(error) });
      throw error;
    }
  }

  async sendInitialCode(phone) {
    const state = createLoginState(phone);
    await this.start(state);
    return state;
  }

  async start(state) {
    const response = await this.rpc('auth.sendCode', new Api.auth.SendCode({ phoneNumber: state.phone, apiId: this.apiId, apiHash: this.apiHash, settings: new Api.CodeSettings({}) }));
    return this.handleResponse(state, response);
  }

  async handleResponse(state, response) {
    if (response instanceof Api.auth.SentCodeSuccess) {
      state.completed = true;
      return authorizationFrom(response.authorization);
    }
    const sent = updateLoginState(state, response, this.now());
    this.logger.info('sentCode مستقیم از تلگرام', { responseClass: constructorName(response), response: rpcObject(response), decision: decideNextAction(sent) });
    const decision = decideNextAction(sent);
    await this.onAction(decision, sent, state);
    if (['stop', 'payment', 'sms_sent', 'finish'].includes(decision.action)) return sent;
    if (['wait', 'resend_sms'].includes(decision.action)) return this.resend(state);
    if (decision.action === 'setup_email') return this.setupEmail(state);
    if (decision.action === 'email_code') return this.emailSignIn(state);
    if (decision.action === 'manual_code' && sent.type === 'app' && this.appEmailEnabled && !state.appEmailHandled) {
      state.appEmailHandled = true;
      return this.appEmailSetup(state);
    }
    if (decision.action === 'manual_code') return this.manualSignIn(state);
    return sent;
  }

  async resend(state) {
    const waitMs = Math.max(0, (state.sent?.resendNotBefore ? Date.parse(state.sent.resendNotBefore) : 0) - this.now());
    if (waitMs > 0) await this.wait(waitMs);
    return this.handleResponse(state, await this.rpc('auth.resendCode', createRequests(state).resend(this.now())));
  }

  newSentCode(state, label = 'auth.sendCode') {
    return this.rpc(label, new Api.auth.SendCode({ phoneNumber: state.phone, apiId: this.apiId, apiHash: this.apiHash, settings: new Api.CodeSettings({}) }));
  }

  appEmailSetup(state) {
    let refreshedHash = false;
    let floodWaits = 0;
    let emailAttempts = 0;
    let resetDone = false;
    const run = async () => {
      try {
        if (this.resetLoginEmail && !resetDone) {
          resetDone = true;
          const passwordInfo = await this.rpc('account.getPassword:loginEmailDetection', new Api.account.GetPassword());
          const loginEmailPattern = passwordInfo.loginEmailPattern || null;
          this.logger.info('وضعیت login email از account.Password', { hasLoginEmail: Boolean(loginEmailPattern), loginEmailPattern });
          if (loginEmailPattern) {
            const reset = await this.rpc('auth.resetLoginEmail', createRequests(state).resetLoginEmail());
            updateLoginState(state, reset, this.now());
            const fresh = await this.newSentCode(state, 'auth.sendCode:resetLoginEmail');
            updateLoginState(state, fresh, this.now());
            this.logger.info('resetLoginEmail و sendCode تازه کامل شد', { response: rpcObject(fresh) });
          }
        }
        if (emailAttempts >= 3) {
          this.logger.warn('سه آدرس ایمیل پذیرفته نشد؛ به کد دستی می‌رود', { fallback: 'manual_code' });
          return this.manualSignIn(state);
        }
        emailAttempts += 1;
        const email = await this.prompt.email();
        const request = createRequests(state).emailCode(email);
        const requestId = request.constructor?.CONSTRUCTOR_ID?.toString(16);
        const purposeId = request.purpose?.constructor?.CONSTRUCTOR_ID?.toString(16);
        const bytes = request.getBytes();
        this.logger.info('TL واقعی SendVerifyEmailCode', {
          requestConstructorId: requestId,
          expectedRequestConstructorId: Api.account.SendVerifyEmailCode.CONSTRUCTOR_ID.toString(16),
          purposeConstructorId: purposeId,
          expectedPurposeConstructorId: Api.EmailVerifyPurposeLoginSetup.CONSTRUCTOR_ID.toString(16),
          purposeIsCorrectInstance: request.purpose instanceof Api.EmailVerifyPurposeLoginSetup,
          constructorIdsMatch: requestId === '98e037bb' && purposeId === '4345be73',
          requestJson: JSON.stringify(rpcObject(request)),
          serializedBytes: bytes.byteLength,
          serializedSha256: fingerprint(bytes),
        });
        const sentEmail = await this.rpc('account.sendVerifyEmailCode', request);
        if (!Number.isInteger(sentEmail.length)) throw new Error('طول کد ایمیل در پاسخ تلگرام موجود نیست.');
        const code = await this.prompt.emailCode({ channel: 'email_setup', length: sentEmail.length, timeoutMs: this.promptTimeoutMs });
        const verified = await this.rpc('account.verifyEmail', createRequests(state).verifyEmailSetup(validateCode(code, sentEmail.length)));
        if (!(verified instanceof Api.account.EmailVerifiedLogin)) throw new Error(`پاسخ account.verifyEmail از نوع emailVerifiedLogin نبود: ${constructorName(verified)}`);
        this.logger.info('emailVerifiedLogin کامل', { response: rpcObject(verified) });
        return await this.handleResponse(state, verified.sentCode);
      } catch (error) {
        const code = error.errorMessage || '';
        if (code === 'EMAIL_INVALID') {
          this.logger.warn('ایمیل رد شد؛ آدرس دیگری بگیرید', describeError(error));
          return run();
        }
        if (code === 'PHONE_HASH_EXPIRED' && !refreshedHash) {
          refreshedHash = true;
          this.logger.warn('hash منقضی گزارش شد؛ فقط یک sendCode تازه، بدون retry روی همان hash', describeError(error));
          const fresh = await this.newSentCode(state, 'auth.sendCode:PHONE_HASH_EXPIRED');
          updateLoginState(state, fresh, this.now());
          return run();
        }
        const flood = code.match(/^FLOOD_WAIT_(\d+)$/)?.[1] || error.seconds;
        if (flood && floodWaits < 1) {
          floodWaits += 1;
          this.logger.warn('FLOOD_WAIT؛ صبر و سپس یک تلاش تازه', { seconds: Number(flood) });
          await this.wait(Number(flood) * 1000);
          return run();
        }
        if (code === 'SESSION_PASSWORD_NEEDED') return this.signInWithPassword(state);
        this.logger.warn('ایمیل ناموفق؛ به کد دستی می‌رود', { fallback: 'manual_code', ...describeError(error) });
        return this.manualSignIn(state);
      }
    };
    return run();
  }

  async setupEmail(state) {
    const email = await this.prompt.email();
    const requests = createRequests(state);
    const result = await this.rpc('account.sendVerifyEmailCode', requests.emailCode(email));
    const code = await this.prompt.emailCode({ channel: 'email_setup', length: result.length, timeoutMs: this.promptTimeoutMs });
    const authorization = authorizationFrom(await this.rpc('auth.signIn:emailVerification', requests.verifyEmail(validateCode(code, result.length))));
    state.completed = true;
    return authorization;
  }

  async signInWithPassword(state) {
    const authorization = await this.client.signInWithPassword({ apiId: this.apiId, apiHash: this.apiHash }, { password: this.prompt.password, onError: async () => true });
    state.completed = true;
    return authorization;
  }

  async emailSignIn(state) { return this.signInLoop(state, 'email_code'); }
  async manualSignIn(state) { return this.signInLoop(state, state.sent?.type || 'app'); }

  async signInLoop(state, channel) {
    if (this.probeInvalidCode && channel !== 'email_code') {
      try {
        await this.rpc('auth.signIn:DIAGNOSTIC_INVALID_CODE', createRequests(state).signIn('0'.repeat(state.sent.codeLength)));
      } catch (error) {
        this.logger.warn('نتیجه تست تشخیصی کد غلط', errorDetails(error));
      }
    }
    let restarts = 0;
    while (true) {
      for (let attempt = 1; attempt <= this.maxCodeAttempts; attempt += 1) {
        const length = state.sent?.codeLength;
        try {
          const code = await this.prompt.code({ channel, length, timeoutMs: this.promptTimeoutMs, attempt });
          const request = channel === 'email_code' ? createRequests(state).verifyEmail(validateCode(code, length)) : createRequests(state).signIn(validateCode(code, length));
          const authorization = authorizationFrom(await this.rpc(channel === 'email_code' ? 'auth.signIn:emailVerification' : 'auth.signIn', request));
          state.completed = true;
          return authorization;
        } catch (error) {
          const codeName = error.errorMessage;
          if (codeName === 'PHONE_CODE_INVALID' || codeName === 'EMAIL_CODE_INVALID') {
            this.logger.warn('کد رد شد؛ پرامپت باز می‌ماند', { attempt, channel, ...describeError(error) });
            continue;
          }
          if (codeName === 'SESSION_PASSWORD_NEEDED') return this.signInWithPassword(state);
          if (codeName === 'PHONE_CODE_EXPIRED' && restarts < this.maxRestarts) {
            restarts += 1;
            await this.start(state);
            if (state.completed) return state.sent;
            break;
          }
          throw error;
        }
      }
    }
  }
}
