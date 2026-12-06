import { Api } from 'teleproto';
import { decideNextAction, describeError, normalizeCode, safeSentCode } from './protocol.js';
import { errorDetails, fingerprint, rpcObject } from './logger.js';
import { deriveAuthorizationHash, replacementEmail, sendCodeRequest } from './config.js';
import { maskCaptchaToken, parseRecaptchaError, solveCaptcha } from './captcha.js';

export function hashFingerprint(value) { return fingerprint(value); }
export function createLoginState(phone) {
  return { phone, phoneCodeHash: null, sent: null, responseCount: 0, completed: false, stopped: false, appEmailHandled: false, emailEmptyRefreshes: 0 };
}
export function updateLoginState(state, response) {
  if (!(response instanceof Api.auth.SentCode) || !response.phoneCodeHash || !response.type) throw new Error('auth.SentCode معتبر با phoneCodeHash و type لازم است.');
  state.phoneCodeHash = response.phoneCodeHash;
  state.sent = safeSentCode(response);
  state.hashSource = 'auth.sendCode';
  state.responseCount += 1;
  return state;
}
export function requireHash(state) {
  if (!state.phoneCodeHash) throw new Error('phone_code_hash پاسخ sendCode موجود نیست.');
  return state.phoneCodeHash;
}
export function assertSmsResendAllowed(state, now = Date.now()) {
  const hash = requireHash(state);
  if (state.sent?.resendAllowedAt && now < state.sent.resendAllowedAt) throw new Error('مهلت resendCode هنوز تمام نشده است.');
  return new Api.auth.ResendCode({ phoneNumber: state.phone, phoneCodeHash: hash });
}
export function createRequests(state) {
  return {
    purpose: () => new Api.EmailVerifyPurposeLoginSetup({ phoneNumber: state.phone, phoneCodeHash: requireHash(state) }),
    emailCode: (email) => new Api.account.SendVerifyEmailCode({ email, purpose: createRequests(state).purpose() }),
    verifyEmail: (code) => new Api.account.VerifyEmail({ purpose: createRequests(state).purpose(), verification: new Api.EmailVerificationCode({ code }) }),
    signIn: (phoneCode) => new Api.auth.SignIn({ phoneNumber: state.phone, phoneCodeHash: requireHash(state), phoneCode }),
    resetLoginEmail: () => new Api.auth.ResetLoginEmail({ phoneNumber: state.phone, phoneCodeHash: requireHash(state) }),
  };
}
function validateCode(value, length) {
  const code = normalizeCode(value);
  if (length && code.length !== length) throw new Error(`کد باید ${length} رقم باشد.`);
  if (!/^\d+$/.test(code)) throw new Error('کد فقط رقم است.');
  return code;
}
export function authorizationFrom(result) {
  if (result instanceof Api.auth.Authorization) return result;
  if (result instanceof Api.User) return result;
  if (result instanceof Api.auth.AuthorizationSignUpRequired) throw Object.assign(new Error('حساب ثبت‌شده نیست؛ ابزار حساب جدید نمی‌سازد.'), { errorMessage: 'SIGN_UP_REQUIRED' });
  throw new Error(`پاسخ احراز هویت پشتیبانی نمی‌شود: ${result?.className || typeof result}`);
}

export class LoginDebugger {
  constructor(options) {
    const { resetSessions, ...rest } = options;
    Object.assign(this, { appEmailEnabled: true, probeInvalidCode: false, ...rest });
    this.resetSessionsEnabled = Boolean(options.resetSessions);
    this.captchaProvider = options.captchaProvider || '';
    this.captchaKey = options.captchaKey || '';
    this.captchaHandled = new Set();
    this.client = options.client;
    this.logRpc = (data) => (this.logger.rpc ? this.logger.rpc(data) : this.logger.info('RPC', data));
    this.emailCandidates = [this.loginEmail || ''];
    this.emailAttempts = 0;
    this.floodHandled = new Set();
    this.taskHandled = new Set();
  }

  context() {
    const sender = this.client.session?.getDC?.(this.client.session.dcId);
    const key = sender?.authKey?.getKey?.();
    return { dcId: this.client.session?.dcId ?? null, authKeyFingerprint: key ? fingerprint(key) : null };
  }
  async rpc(method, request, client = this.client) {
    const before = this.context();
    const startedAt = new Date().toISOString();
    const started = performance.now();
    const data = { id: this.rpcId = (this.rpcId || 0) + 1, method, startedAt, dcBefore: before.dcId, authKeyBefore: before.authKeyFingerprint, request: rpcObject(request) };
    this.logRpc({ ...data, event: 'request' });
    try {
      const response = await client.invoke(request);
      const after = this.context();
      this.logRpc({ ...data, event: 'response', endedAt: new Date().toISOString(), durationMs: performance.now() - started, dcAfter: after.dcId, authKeyAfter: after.authKeyFingerprint, response: rpcObject(response) });
      return response;
    } catch (error) {
      const after = this.context();
      this.logRpc({ ...data, event: 'error', endedAt: new Date().toISOString(), durationMs: performance.now() - started, dcAfter: after.dcId, authKeyAfter: after.authKeyFingerprint, error: errorDetails(error) });
      if (error?.errorMessage === 'PHONE_MIGRATE') this.logger.warn('PHONE_MIGRATE؛ teleproto مهاجرت را هندل می‌کند', { dcBefore: before.dcId, dcAfter: after.dcId, error: errorDetails(error) });
      throw error;
    }
  }

  async resetSessions(phone) {
    const state = createLoginState(phone);
    if (!this.resetSessionsEnabled) return this.start(state);
    this.logger.warn('این استراتژی همه نشست‌ها از جمله current را باطل می‌کند؛ مالک اکانت باید در همه دستگاه‌ها دوباره وارد شود.');
    try {
      if (this.prompt.confirmResetSessions && !await this.prompt.confirmResetSessions()) {
        this.logger.warn('reset-sessions لغو شد؛ هیچ نشستی باطل نشد.');
        return this.start(state);
      }
      let result = await this.rpc('account.getAuthorizations', new Api.account.GetAuthorizations());
      if (!(result instanceof Api.account.Authorizations)) throw new Error('پاسخ getAuthorizations معتبر نیست.');
      this.logger.info('فهرست کامل نشست‌ها (hash فقط fingerprint)', { authorizations: rpcObject(result) });
      const ordered = [...result.authorizations].sort((a, b) => Number(a.current === true) - Number(b.current === true));
      for (const authorization of ordered) {
        if (!authorization.current && !authorization.hash) continue;
        try {
          await this.rpc(`account.resetAuthorization${authorization.current ? ':current' : ''}`, new Api.account.ResetAuthorization({ hash: authorization.hash }));
        } catch (error) {
          if (error?.errorMessage !== 'AUTH_KEY_UNREGISTERED' && !/invalidated/i.test(error?.message || '')) throw error;
          this.logger.warn('نشست جاری پس از reset باطل شد؛ اتصال تازه لازم است', { error: errorDetails(error) });
        }
      }
      if (typeof this.createFreshClient !== 'function') throw new Error('ساخت client تازه پیکربندی نشده است.');
      await this.client.disconnect();
      this.client = await this.createFreshClient();
      this.logger.info('اتصال با StringSession خالی و auth key تازه برقرار شد', this.context());
      return this.start(state);
    } catch (error) {
      if (error?.errorMessage === 'AUTH_KEY_UNREGISTERED' || error?.errorMessage === 'UNAUTHORIZED' || /AUTH_KEY_UNREGISTERED|UNAUTHORIZED/i.test(error?.message || '')) {
        this.logger.warn('reset-sessions در وضعیت unauthorized؛ مستقیم به manual_code می‌رود', { error: errorDetails(error) });
        if (!this.client.connected && this.createFreshClient) this.client = await this.createFreshClient();
        state.appEmailHandled = true;
        state.stopped = true;
        state.stoppedReason = 'manual_code_required';
        this.logger.warn('manual_code؛ بدون phoneCodeHash معتبر درخواست signIn ارسال نمی‌شود.');
        return state;
      }
      this.logger.error('reset-sessions ناموفق', errorDetails(error));
      throw error;
    }
  }
  async sendInitialCode(phone) {
    const state = createLoginState(phone);
    if (this.cooldown?.check(phone)) throw new Error('cooldown این شماره فعال است؛ چند دقیقه صبر کنید.');
    this.cooldown?.mark(phone);
    return this.resetSessionsEnabled ? this.resetSessions(phone) : this.start(state);
  }

  async start(state) {
    try {
      return await this.prepareAndSend(state);
    } catch (error) {
      if (error?.errorMessage === 'SESSION_PASSWORD_NEEDED') return this.stop2FA(state, error);
      if (error?.errorMessage === 'SEND_CODE_UNAVAILABLE') return this.failedAttempt(state, 'SEND_CODE_UNAVAILABLE');
      if (/^RECAPTCHA_/.test(error?.errorMessage || '') || /RECAPTCHA/i.test(error?.message || '')) {
        state.stopped = true;
        state.stoppedReason = 'recaptcha_required';
        this.logger.warn('کپچا توسط تلگرام خواسته شد و حل نشد؛ جریان متوقف شد.', { ...describeError(error), captchaExhausted: error.captchaExhausted || false, captchaSolveFailed: error.captchaSolveFailed || false });
        return state;
      }
      this.logger.error('getPassword/sendCode ناموفق', errorDetails(error));
      return this.failedAttempt(state, error?.errorMessage || 'start_failed');
    }
  }
  async prepareAndSend(state) {
    try {
      let password = null;
      try {
        password = await this.rpc('account.getPassword', new Api.account.GetPassword());
      } catch (error) {
        if (!['AUTH_KEY_UNREGISTERED', 'UNAUTHORIZED'].includes(error?.errorMessage)) throw error;
        this.logger.warn('getPassword در نشست احرازنشده پاسخ unauthorized داد؛ sendCode مستقل ادامه می‌یابد.', { error: errorDetails(error), passwordProbe: 'unauthorized' });
      }
      if (password) {
        this.logger.info('وضعیت account.getPassword', { hasPassword: Boolean(password.hasPassword), loginEmailPattern: password.loginEmailPattern || null });
        if (password.loginEmailPattern) {
          state.stopped = true;
          this.logger.warn('has_email؛ اکانت دارای loginEmail است و هیچ تلاش دیگری انجام نمی‌شود.');
          return state;
        }
      }
      await this.sendCode(state, 1);
      if (this.sendCodeVariants && state.sent?.type === 'app') {
        this.logger.warn('ترکیب دوم sendCode با cooldown؛ این فقط آزمایش اختیاری است.');
        await this.wait(this.cooldown?.milliseconds || 300000);
        await this.sendCode(state, 2);
      }
      return this.handleResponse(state);
    } catch (error) {
      if (error?.errorMessage === 'SESSION_PASSWORD_NEEDED') return this.stop2FA(state, error);
      if (error?.errorMessage === 'SEND_CODE_UNAVAILABLE') return this.failedAttempt(state, 'SEND_CODE_UNAVAILABLE');
      if (/^FLOOD_WAIT_\d+$/.test(error?.errorMessage || '') && !this.floodHandled.has('sendCode')) {
        this.floodHandled.add('sendCode');
        const seconds = Number(error.seconds ?? error.errorMessage.split('_').at(-1));
        this.logger.warn('FLOOD_WAIT روی sendCode؛ صبر و همان variant فقط یک‌بار', { seconds });
        await this.wait(seconds * 1000);
        await this.sendCode(state, 1);
        return this.handleResponse(state);
      }
      throw error;
    }
  }
  async sendCode(state, variant) {
    const request = sendCodeRequest(state.phone, this.apiId, this.apiHash, variant);
    const response = await this.invokeSendCode(state, request, variant, 0);
    updateLoginState(state, response);
    state.lastSendCodeAt = performance.now();
    this.logger.info('نتیجه sendCode', { variant, type: state.sent.type, codeLength: state.sent.codeLength, hashFingerprint: hashFingerprint(state.phoneCodeHash), hashLength: state.phoneCodeHash.length, hashSource: state.hashSource });
    return response;
  }

  async invokeSendCode(state, request, variant, retryCount) {
    try {
      return await this.rpc(`auth.sendCode:variant${variant}`, request);
    } catch (error) {
      const captcha = parseRecaptchaError(error);
      if (!captcha) throw error;
      if (!this.captchaProvider || !this.captchaKey) throw error;
      const methodKey = `${captcha.action}__${captcha.sitekey}`;
      if (retryCount >= 2 || this.captchaHandled.size >= 3) {
        throw Object.assign(error, { captchaExhausted: true, captchaAttempts: retryCount });
      }
      this.captchaHandled.add(methodKey);
      const started = Date.now();
      let solution;
      try {
        solution = await solveCaptcha({ provider: this.captchaProvider, key: this.captchaKey, sitekey: captcha.sitekey, wait: this.wait, fetchImpl: this.fetchImpl });
      } catch (captchaError) {
        this.logger.error('حل کپچا ناموفق', { provider: this.captchaProvider, action: captcha.action, sitekey: captcha.sitekey, error: errorDetails(captchaError) });
        throw Object.assign(error, { captchaSolveFailed: true });
      }
      this.logger.warn('کپچا حل شد و بلافاصله با همان query مصرف می‌شود', {
        action: captcha.action, sitekey: captcha.sitekey, provider: this.captchaProvider,
        durationMs: solution.durationMs, solveAttempts: solution.attempts,
        tokenMasked: maskCaptchaToken(solution.token), retryCount: retryCount + 1,
      });
      return await this.invokeSendCode(state, new Api.InvokeWithReCaptcha({ token: solution.token, query: request }), variant, retryCount + 1);
    }
  }
  async handleResponse(state) {
    if (state.stopped || state.completed) return state;
    if (state.sent?.type === 'payment') {
      state.stopped = true;
      this.logger.info('sentCodePaymentRequired؛ نتیجه معتبر و توقف بدون ارسال کد', { type: state.sent.type });
      return state;
    }
    if (!state.sent) return this.manualSignIn(state);
    const decision = decideNextAction(state.sent);
    this.logger.info('تصمیم نوع پاسخ', { type: state.sent.type, action: decision.action, codeLength: state.sent.codeLength });
    if (decision.action === 'setup_email') return this.emailSetupWithAccountVerification(state);
    if (decision.action === 'resend_code') return this.resend(state);
    if (decision.action === 'manual_code' && state.sent.type === 'app' && this.appEmailEnabled && !state.appEmailHandled) {
      state.appEmailHandled = true;
      return this.emailSetupWithAccountVerification(state);
    }
    const channel = state.sent.type === 'sms' ? 'sms' : ['call', 'missed_call'].includes(state.sent.type) ? state.sent.type : decision.action;
    return this.signInLoop(state, channel);
  }
  async resend(state) {
    const result = await this.rpc('auth.resendCode', assertSmsResendAllowed(state, this.now()));
    updateLoginState(state, result);
    return this.handleResponse(state);
  }

  async emailSetupWithAccountVerification(state) {
    const firstAttemptAt = performance.now();
    let domainFallback = false;
    let secondVariant = false;
    while (this.emailAttempts < 3) {
      const email = this.emailCandidates[this.emailAttempts] || '';
      if (!email) {
        const generated = !domainFallback ? replacementEmail(state.phone, this.emailDomain) : '';
        if (!generated) {
          this.logger.warn('ایمیل تنظیم نشده؛ TELEGRAM_LOGIN_EMAIL یا TELEGRAM_EMAIL_DOMAIN لازم است.');
          return this.failedAttempt(state, 'email_not_configured');
        }
        this.emailCandidates[this.emailAttempts] = generated;
        domainFallback = true;
      }
      this.emailAttempts += 1;
      try {
        if (performance.now() - firstAttemptAt > 5000) this.logger.warn('فاصله بیش از پنج ثانیه پیش از sendVerifyEmailCode', { elapsedMs: performance.now() - firstAttemptAt });
        const request = createRequests(state).emailCode(this.emailCandidates[this.emailAttempts - 1]);
        const bytes = request.getBytes();
        this.logger.info('TL واقعی SendVerifyEmailCode', { requestConstructorId: request.constructor?.CONSTRUCTOR_ID?.toString(16), expectedRequestConstructorId: Api.account.SendVerifyEmailCode.CONSTRUCTOR_ID.toString(16), purposeConstructorId: request.purpose.constructor?.CONSTRUCTOR_ID?.toString(16), expectedPurposeConstructorId: Api.EmailVerifyPurposeLoginSetup.CONSTRUCTOR_ID.toString(16), purposeIsCorrectInstance: request.purpose instanceof Api.EmailVerifyPurposeLoginSetup, requestJson: JSON.stringify(rpcObject(request)), serializedBytes: bytes.byteLength, serializedSha256: fingerprint(bytes) });
        const sentEmail = await this.rpc('account.sendVerifyEmailCode', request);
        if (!(sentEmail instanceof Api.account.SentEmailCode)) throw new Error('پاسخ sendVerifyEmailCode نامعتبر است.');
        const code = validateCode(await this.prompt.emailCode({ channel: 'email', length: sentEmail.length, timeoutMs: this.promptTimeoutMs }), sentEmail.length);
        const result = await this.rpc('account.verifyEmail', createRequests(state).verifyEmail(code));
        this.logger.info('پاسخ کامل verifyEmail', { result: rpcObject(result) });
        if (result instanceof Api.account.EmailVerifiedLogin) {
          if (!result.sentCode) {
            if (state.emailEmptyRefreshes++) {
              this.logger.warn('emailVerifiedLogin.sentCode دوباره خالی است؛ به manual_code می‌رود.');
              return this.failedAttempt(state, 'empty_sent_code');
            }
            await this.sendCode(state, 1);
          } else updateLoginState(state, result.sentCode);
          return this.handleResponse(state);
        }
        if (result instanceof Api.account.EmailVerified) return this.manualSignIn(state);
        throw new Error('پاسخ verifyEmail پشتیبانی نمی‌شود.');
      } catch (error) {
        const code = error?.errorMessage || '';
        if (code === 'EMAIL_INVALID' || code === 'EMAIL_NOT_ALLOWED') {
          this.logger.warn(`${code}؛ ایمیل بعدی بدون retry با همان ورودی`, describeError(error));
          continue;
        }
        if (code === 'PHONE_HASH_EXPIRED' && !domainFallback) {
          domainFallback = true;
          const generated = replacementEmail(state.phone, this.emailDomain);
          if (generated) {
            this.emailCandidates[this.emailAttempts - 1] = generated;
            this.emailAttempts -= 1;
            this.logger.warn('PHONE_HASH_EXPIRED؛ فقط ایمیل الگویی جایگزین می‌شود، نه retry با همان ایمیل', describeError(error));
            continue;
          }
        }
        if (code === 'PHONE_HASH_EXPIRED' && !secondVariant) {
          secondVariant = true;
          this.logger.warn('PHONE_HASH_EXPIRED؛ یک sendCode تازه فقط یک‌بار', describeError(error));
          await this.sendCode(state, 2);
          if (state.sent?.type === 'app') continue;
          return this.handleResponse(state);
        }
        if (/^FLOOD_WAIT_\d+$/.test(code) && !this.floodHandled.has('email')) {
          this.floodHandled.add('email');
          const seconds = Number(error.seconds ?? code.split('_').at(-1));
          this.logger.warn('FLOOD_WAIT؛ صبر و فقط تلاش کنترل‌شده', { seconds });
          await this.wait(seconds * 1000);
          this.emailAttempts -= 1;
          continue;
        }
        if (code === 'TASK_ALREADY_EXISTS' && !this.taskHandled.has('email')) {
          this.taskHandled.add('email');
          this.logger.warn('TASK_ALREADY_EXISTS؛ ۳۰ ثانیه صبر و فقط یک تلاش کنترل‌شده', describeError(error));
          await this.wait(30000);
          this.emailAttempts -= 1;
          continue;
        }
        this.logger.warn('ایمیل ناموفق؛ manual_code آخرین fallback است', { ...describeError(error), fallback: 'manual_code' });
        return this.failedAttempt(state, code || 'email_failed');
      }
    }
    this.logger.warn('سقف سه آدرس ایمیل؛ به manual_code می‌رود.');
    return this.failedAttempt(state, 'email_attempt_limit');
  }
  appEmailSetup(state) { return this.emailSetupWithAccountVerification(state); }

  async failedAttempt(state, reason) {
    if (this.probeInvalidCode && state.phoneCodeHash) await this.diagnosticInvalidCode(state);
    state.stoppedReason = reason;
    if (!state.phoneCodeHash) {
      state.stopped = true;
      this.logger.warn('phoneCodeHash وجود ندارد؛ signIn ارسال نمی‌شود.', { reason });
      return state;
    }
    return this.manualSignIn(state);
  }
  async diagnosticInvalidCode(state) {
    try { await this.rpc('auth.signIn:DIAGNOSTIC_INVALID_CODE', createRequests(state).signIn('0'.repeat(state.sent?.codeLength || 5))); }
    catch (error) {
      this.logger.warn('نتیجه تست تشخیصی کد غلط', error?.errorMessage === 'PHONE_CODE_INVALID' ? { ...describeError(error), hashAssessment: 'hash_alive_for_signIn' } : describeError(error));
      return;
    }
    this.logger.warn('تست تشخیصی کد غلط بدون خطا بود؛ جریان متوقف شد.');
    state.stopped = true;
  }
  async manualSignIn(state) { return this.signInLoop(state, 'manual_code'); }
  async stop2FA(state, error) {
    state.stopped = true;
    state.stoppedReason = '2FA';
    this.logger.warn('۲FA؛ SESSION_PASSWORD_NEEDED ثبت شد و طبق بریف نهایی متوقف می‌شود.', describeError(error));
    return state;
  }
  async signInLoop(state, channel) {
    for (let attempts = 0; attempts < 3 && !state.completed && !state.stopped; attempts += 1) {
      const length = state.sent?.codeLength;
      let code;
      try { code = validateCode(await this.prompt.code({ channel, length, timeoutMs: this.promptTimeoutMs }), length); }
      catch (error) { this.logger.error('دریافت کد ناموفق', errorDetails(error)); throw error; }
      try {
        const result = await this.rpc('auth.signIn', createRequests(state).signIn(code));
        if (result instanceof Api.auth.AuthorizationSignUpRequired) {
          const firstName = String(await this.prompt.firstName?.() || '').trim() || 'User';
          const lastName = String(await this.prompt.lastName?.() || '').trim() || '';
          const signedUp = await this.rpc('auth.signUp', new Api.auth.SignUp({ phoneNumber: state.phone, phoneCodeHash: requireHash(state), firstName, lastName }));
          const authorization = authorizationFrom(signedUp);
          state.completed = true;
          this.logger.info('auth.authorizationSignUpRequired با auth.signUp تکمیل شد');
          return authorization;
        }
        const authorization = authorizationFrom(result);
        state.completed = true;
        const hash = deriveAuthorizationHash(authorization, this.previousAuthorizationHash);
        if (hash !== null) {
          await this.rpc('account.changeAuthorizationSettings', new Api.account.ChangeAuthorizationSettings({ hash, confirmed: true }));
        } else this.logger.warn('changeAuthorizationSettings رد شد: hash عددی نشست در پاسخ واقعی موجود نیست.');
        if (this.loginEmail) this.logger.info('loginEmail برای حساب تنظیم شد؛ ایمیل خام ذخیره نمی‌شود.');
        return authorization;
      } catch (error) {
        const code = error?.errorMessage || '';
        if (code === 'SESSION_PASSWORD_NEEDED') return this.stop2FA(state, error);
        if (code === 'SEND_CODE_UNAVAILABLE') {
          this.logger.warn('SEND_CODE_UNAVAILABLE؛ manual_code آخرین fallback است.', describeError(error));
          if (this.probeInvalidCode) await this.diagnosticInvalidCode(state);
          state.stopped = true;
          state.stoppedReason = code;
          return state;
        }
        if (code === 'PHONE_HASH_EXPIRED' && channel === 'manual_code') throw error;
        if (code === 'PHONE_CODE_INVALID') { this.logger.warn('کد نامعتبر؛ دوباره بخوانید', describeError(error)); continue; }
        if (/^FLOOD_WAIT_\d+$/.test(code) && !this.floodHandled.has('signIn')) {
          this.floodHandled.add('signIn');
          await this.wait(Number(error.seconds ?? code.split('_').at(-1)) * 1000);
          continue;
        }
        if (code === 'SEND_CODE_UNAVAILABLE') return this.manualSignIn(state);
        this.logger.error('auth.signIn ناموفق', describeError(error));
        throw error;
      }
    }
    throw new Error('سه کد نامعتبر وارد شد.');
  }
}
