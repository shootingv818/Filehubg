import { createHash } from 'node:crypto';
import { Api } from 'teleproto';
import { constructorName, decideNextAction, describeError, normalizeCode, safeSentCode } from './protocol.js';

export function hashFingerprint(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16);
}

export function createLoginState(phone) {
  return { phone, phoneCodeHash: null, sent: null, responseCount: 0, completed: false };
}

export function updateLoginState(state, response, now = Date.now()) {
  if (!response.phoneCodeHash) throw new Error('تلگرام phone_code_hash نفرستاد؛ ادامه امن نیست.');
  const sent = safeSentCode(response, now);
  if (sent.result === 'sent_code') {
    if (!sent.type || sent.type === 'unknown') throw new Error('نوع sentCode ناشناخته است؛ phone_code_hash را مصرف نمی‌کنیم.');
    state.phoneCodeHash = response.phoneCodeHash;
    state.hashFingerprint = hashFingerprint(response.phoneCodeHash);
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
    verifyEmailSetup: (code) => new Api.account.VerifyEmail({
      purpose: createRequests(state).purpose(),
      verification: new Api.EmailVerificationCode({ code: normalizeCode(code) }),
    }),
    verifyEmail: (code) => new Api.auth.SignIn({
      phoneNumber: state.phone,
      phoneCodeHash: requireHash(state),
      emailVerification: new Api.EmailVerificationCode({ code: normalizeCode(code) }),
    }),
    signIn: (code) => new Api.auth.SignIn({
      phoneNumber: state.phone,
      phoneCodeHash: requireHash(state),
      phoneCode: normalizeCode(code),
    }),
    resend: (now = Date.now()) => new Api.auth.ResendCode({
      phoneNumber: state.phone,
      phoneCodeHash: assertSmsResendAllowed(state, now),
    }),
  };
}

function validateCode(value, length) {
  const code = normalizeCode(value);
  if (!Number.isInteger(length) || length < 1) throw new Error('تلگرام طول معتبر برای کد نداده؛ کد ارسال نمی‌شود.');
  if (!new RegExp(`^\\d{${length}}$`).test(code)) {
    throw new Error(`کد باید دقیقاً ${length} رقم باشد؛ خط تیره و فاصله مجازند.`);
  }
  return code;
}

export function authorizationFrom(result) {
  if (result instanceof Api.auth.Authorization) return result;
  if (result instanceof Api.auth.AuthorizationSignUpRequired) {
    const error = new Error('این شماره حساب ثبت‌شده ندارد؛ ابزار حساب جدید نمی‌سازد.');
    error.code = 'SIGN_UP_REQUIRED';
    throw error;
  }
  throw new Error(`نوع نتیجه ورود پشتیبانی نمی‌شود: ${constructorName(result)}`);
}

export class LoginDebugger {
  constructor({ client, apiId, apiHash, logger, prompt, wait = defaultWait, now = Date.now, onAction = () => {}, appEmailEnabled = true }) {
    this.client = client;
    this.apiId = apiId;
    this.apiHash = apiHash;
    this.logger = logger;
    this.prompt = prompt;
    this.wait = wait;
    this.now = now;
    this.onAction = onAction;
    this.appEmailEnabled = appEmailEnabled;
    this.promptTimeoutMs = 240_000;
    this.maxCodeAttempts = 5;
    this.maxRestarts = 1;
    this.maxHashRefreshes = 1;
    this.clientId = (globalThis.crypto?.randomUUID?.() || `${process.pid}-${Date.now()}-${Math.random()}`).slice(0, 36);
  }

  async sendInitialCode(phone) {
    const state = createLoginState(phone);
    await this.start(state);
    return state;
  }

  async start(state) {
    this.logger.info('auth.sendCode', { request: 'auth.SendCode', restart: state.responseCount > 0, clientId: this.clientId, phoneLength: state.phone.length });
    const request = new Api.auth.SendCode({
      phoneNumber: state.phone,
      apiId: this.apiId,
      apiHash: this.apiHash,
      settings: new Api.CodeSettings({}),
    });
    this.logger.info('اثر هویتی sendCode', this.identityTrace(state, request));
    const response = await this.client.invoke(request);
    return this.handleResponse(state, response);
  }

  async handleResponse(state, response) {
    if (response instanceof Api.auth.SentCodeSuccess) {
      state.completed = true;
      return authorizationFrom(response.authorization);
    }
    const sent = updateLoginState(state, response, this.now());
    this.logger.info('پاسخ auth.sendCode', { attempt: state.responseCount, ...sent });
    const decision = decideNextAction(sent);
    this.logger.info('تصمیم جریان', { action: decision.action, reason: decision.reason });
    await this.onAction(decision, sent, state);
    if (['stop', 'payment', 'sms_sent', 'finish'].includes(decision.action)) return sent;
    if (['wait', 'resend_sms'].includes(decision.action)) return this.resend(state);
    if (decision.action === 'setup_email') return this.setupEmail(state);
    if (decision.action === 'email_code') return this.emailSignIn(state);
    if (decision.action === 'manual_code' && sent.type === 'app' && this.appEmailEnabled) return this.appEmailSetup(state);
    if (decision.action === 'manual_code') return this.manualSignIn(state);
    return sent;
  }

  async resend(state) {
    const notBefore = state.sent?.resendNotBefore ? Date.parse(state.sent.resendNotBefore) : 0;
    const waitMs = Math.max(0, notBefore - this.now());
    if (waitMs > 0) {
      this.logger.info('انتظار timeout سرور', { milliseconds: waitMs });
      await this.wait(waitMs);
    }
    this.logger.info('auth.resendCode', { request: 'auth.ResendCode', allowedBy: 'next_type=sms' });
    const response = await this.client.invoke(createRequests(state).resend(this.now()));
    return this.handleResponse(state, response);
  }

  identityTrace(state, request) {
    return {
      clientId: this.clientId,
      phoneLength: state.phone.length,
      phoneMatches: (request.purpose?.phoneNumber || request.phoneNumber) === state.phone,
      hashFingerprint: state.hashFingerprint,
      hashLength: state.phoneCodeHash?.length || 0,
      requestHashFingerprint: hashFingerprint(request.purpose?.phoneCodeHash || request.phoneCodeHash),
    };
  }

  async refreshForEmail(state) {
    this.logger.warn('PHONE_HASH_EXPIRED؛ یک sendCode تازه برای همان شاخه ایمیل', { strategy: 'app_email', clientId: this.clientId, oldHashFingerprint: state.hashFingerprint });
    this.logger.info('auth.sendCode', { request: 'auth.SendCode', hashRefresh: true, clientId: this.clientId, phoneLength: state.phone.length });
    const request = new Api.auth.SendCode({
      phoneNumber: state.phone, apiId: this.apiId, apiHash: this.apiHash, settings: new Api.CodeSettings({}),
    });
    this.logger.info('اثر هویتی sendCode', this.identityTrace(state, request));
    const response = await this.client.invoke(request);
    const sent = updateLoginState(state, response, this.now());
    this.logger.info('پاسخ sendCode تازه برای ایمیل', { attempt: state.responseCount, ...sent, hashFingerprint: state.hashFingerprint });
    if (sent.type !== 'app') {
      this.logger.warn('sendCode تازه دیگر app نیست؛ به پردازش همان پاسخ سرور می‌رود', { type: sent.type });
      return this.handleResponse(state, response);
    }
    return null;
  }

  async appEmailSetup(state, hashRefreshes = 0) {
    const requests = createRequests(state);
    try {
      this.logger.info('شاخه app -> راه‌اندازی ایمیل', { strategy: 'app_email', request: 'account.sendVerifyEmailCode' });
      const email = await this.prompt.email();
      const request = requests.emailCode(email);
      this.logger.info('اثر هویتی sendVerifyEmailCode', this.identityTrace(state, request));
      const sentEmail = await this.client.invoke(request);
      const codeLength = sentEmail.length;
      if (!Number.isInteger(codeLength)) throw new Error('طول کد ایمیل در پاسخ تلگرام موجود نیست.');
      this.logger.info('کد راه‌اندازی ایمیل ارسال شد', { strategy: 'app_email', emailPattern: sentEmail.emailPattern, codeLength });
      const code = await this.prompt.emailCode({ length: codeLength, timeoutMs: this.promptTimeoutMs });
      this.logger.info('تأیید راه‌اندازی ایمیل', { strategy: 'app_email', request: 'account.verifyEmail', codeLength });
      const verified = await this.client.invoke(requests.verifyEmailSetup(validateCode(code, codeLength)));
      if (!(verified instanceof Api.account.EmailVerifiedLogin)) {
        throw new Error(`پاسخ account.verifyEmail از نوع emailVerifiedLogin نبود: ${constructorName(verified)}`);
      }
      this.logger.info('پاسخ emailVerifiedLogin دریافت شد', { strategy: 'app_email', result: 'emailVerifiedLogin' });
      return await this.handleResponse(state, verified.sentCode);
    } catch (error) {
      if (error.errorMessage === 'PHONE_HASH_EXPIRED' && hashRefreshes < this.maxHashRefreshes) {
        const result = await this.refreshForEmail(state);
        if (result !== null) return result;
        return this.appEmailSetup(state, hashRefreshes + 1);
      }
      this.logger.warn('شاخه ایمیل app ناموفق؛ بازگشت به کد داخل تلگرام', { strategy: 'app_email', ...describeError(error) });
      return this.manualSignIn(state);
    }
  }

  async setupEmail(state) {
    const email = await this.prompt.email();
    const requests = createRequests(state);
    this.logger.info('ارسال کد راه‌اندازی ایمیل', { request: 'account.sendVerifyEmailCode', email: 'ماسک‌شده' });
    const result = await this.client.invoke(requests.emailCode(email));
    this.logger.info('کد ایمیل ارسال شد', { emailPattern: result.emailPattern, codeLength: result.length });
    const code = await this.prompt.emailCode({ length: result.length, timeoutMs: this.promptTimeoutMs });
    this.logger.info('auth.signIn با کد ایمیل', { codeLength: result.length });
    const authorization = authorizationFrom(await this.client.invoke(requests.verifyEmail(code)));
    state.completed = true;
    this.logger.info('ورود با ایمیل موفق', { result: 'auth.Authorization' });
    return authorization;
  }

  async emailSignIn(state) {
    return this.signInLoop(state, 'email_code');
  }

  async manualSignIn(state) {
    return this.signInLoop(state, state.sent?.type || 'app');
  }

  async signInLoop(state, channel) {
    let restarts = 0;
    while (true) {
      for (let attempt = 1; attempt <= this.maxCodeAttempts; attempt += 1) {
        const length = state.sent?.codeLength;
        try {
          const code = await this.prompt.code({ channel, length, timeoutMs: this.promptTimeoutMs, attempt });
          this.logger.info('auth.signIn', { channel, codeLength: length, attempt });
          const request = channel === 'email_code'
            ? createRequests(state).verifyEmail(validateCode(code, length))
            : createRequests(state).signIn(validateCode(code, length));
          const authorization = authorizationFrom(await this.client.invoke(request));
          state.completed = true;
          this.logger.info('ورود موفق', { result: 'auth.Authorization', channel });
          return authorization;
        } catch (error) {
          const codeName = error.errorMessage;
          if (codeName === 'PHONE_CODE_INVALID' || codeName === 'EMAIL_CODE_INVALID') {
            this.logger.warn('کد رد شد؛ پرامپت باز می‌ماند', { attempt, channel, code: codeName });
            if (attempt < this.maxCodeAttempts) continue;
          } else if (codeName === 'PHONE_CODE_EXPIRED' && restarts < this.maxRestarts) {
            restarts += 1;
            this.logger.warn('کد منقضی شد؛ یک sendCode جدید', { restart: restarts });
            break;
          } else if (codeName === 'SESSION_PASSWORD_NEEDED') {
            this.logger.info('2FA لازم است؛ شروع SRP', { method: 'client.signInWithPassword' });
            const user = await this.client.signInWithPassword(
              { apiId: this.apiId, apiHash: this.apiHash },
              { password: () => this.prompt.password(), onError: async (error2) => this.onPasswordError(error2) },
            );
            state.completed = true;
            this.logger.info('ورود با 2FA موفق', { result: 'User' });
            return user;
          }
          throw error;
        }
      }
      if (restarts > 0 && restarts <= this.maxRestarts) {
        return this.start(state);
      }
      throw new Error('تعداد تلاش‌های کد نامعتبر تمام شد؛ جریان را بعداً دوباره شروع کنید.');
    }
  }

  async onPasswordError(error) {
    const info = describeError(error);
    this.logger.warn('خطای 2FA', info);
    if (error.errorMessage === 'PASSWORD_HASH_INVALID') return false;
    return true;
  }

  async run(phone) {
    try {
      const result = await this.sendInitialCode(phone);
      if (result instanceof Api.auth.Authorization) return { status: 'authorized', userId: result.user.id?.toString() || 'unknown' };
      if (result?.id && result?.className === 'User') return { status: 'authorized', userId: result.id.toString() };
      return { status: 'needs_input', result: result?.result || 'sent_code' };
    } catch (error) {
      this.logger.error('پایان با خطا', describeError(error));
      throw error;
    }
  }
}

function defaultWait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
