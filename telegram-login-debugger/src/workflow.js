import { Api } from 'teleproto';
import { decideNextAction, describeError, maskPhone, safeSentCode } from './protocol.js';

/** Pure state machine: secrets stay in `state`, never in its log-safe representation. */
export function createLoginState(phone) {
  return { phone, phoneCodeHash: null, sent: null, completed: false };
}

export function updateLoginState(state, response, now = Date.now()) {
  if (!state?.phone) throw new Error('State ورود بدون شماره ساخته شده است.');
  if (state.completed) throw new Error('این جریان قبلاً کامل شده؛ برای درخواست تازه state جدید بسازید.');
  if (!response || typeof response !== 'object') throw new Error('پاسخ تلگرام معتبر نیست.');
  const sent = safeSentCode(response, now);
  if (sent.nextAction === 'finish') {
    state.completed = true;
    state.sent = sent;
    state.phoneCodeHash = null;
    return sent;
  }
  if (typeof response.phoneCodeHash !== 'string' || !response.phoneCodeHash) {
    throw new Error('تلگرام phone_code_hash معتبر نداد؛ ادامه جریان امن نیست.');
  }
  state.phoneCodeHash = response.phoneCodeHash;
  state.sent = sent;
  return sent;
}

export function requireHash(state) {
  if (!state?.phoneCodeHash || state.completed) throw new Error('state ورود معتبر/فعال نیست؛ ابتدا auth.sendCode بگیرید.');
  return state.phoneCodeHash;
}

export function assertSmsResendAllowed(state, now = Date.now()) {
  const hash = requireHash(state);
  const sent = state.sent;
  if (sent?.nextType !== 'sms') throw new Error('تلگرام SMS را به‌عنوان next_type اعلام نکرده؛ resend مجاز نیست.');
  if (!Number.isInteger(sent.timeout) || sent.timeout < 0) throw new Error('timeout معتبر تلگرام موجود نیست؛ resend انجام نشد.');
  const readyAt = sent.resendNotBefore ? Date.parse(sent.resendNotBefore) : NaN;
  if (!Number.isFinite(readyAt)) throw new Error('زمان مجاز resend معتبر نیست؛ state را تازه کنید.');
  if (now < readyAt) throw new Error(`هنوز مهلت تلگرام تمام نشده؛ ${Math.ceil((readyAt - now) / 1000)} ثانیه صبر کنید.`);
  return hash;
}

export function createRequests(state) {
  return {
    emailCode(email) {
      return new Api.account.SendVerifyEmailCode({
        purpose: new Api.EmailVerifyPurposeLoginSetup({
          phoneNumber: state.phone,
          phoneCodeHash: requireHash(state),
        }),
        email,
      });
    },
    verifyEmail(code) {
      return new Api.auth.SignIn({
        phoneNumber: state.phone,
        phoneCodeHash: requireHash(state),
        emailVerification: new Api.EmailVerificationCode({ code }),
      });
    },
    resend(now) {
      return new Api.auth.ResendCode({
        phoneNumber: state.phone,
        phoneCodeHash: assertSmsResendAllowed(state, now),
      });
    },
  };
}

export class LoginDebugger {
  constructor({ client, apiId, apiHash, logger, prompt, wait = defaultWait, now = Date.now, onAction = () => {} }) {
    this.client = client;
    this.apiId = apiId;
    this.apiHash = apiHash;
    this.logger = logger;
    this.prompt = prompt;
    this.wait = wait;
    this.now = now;
    this.onAction = onAction;
  }

  async invoke(step, request) {
    this.logger.info(step, { request: request.className });
    try {
      return await this.client.invoke(request);
    } catch (error) {
      const details = describeError(error);
      this.logger.error(step, details);
      const wrapped = new Error(details.message);
      wrapped.code = details.code;
      wrapped.cause = error;
      throw wrapped;
    }
  }

  async sendInitialCode(phone) {
    const state = createLoginState(phone);
    this.logger.info('شروع', { phone: maskPhone(phone) });
    const response = await this.invoke('auth.sendCode', new Api.auth.SendCode({
      phoneNumber: state.phone,
      apiId: this.apiId,
      apiHash: this.apiHash,
      settings: new Api.CodeSettings({ allowFlashcall: false, allowMissedCall: false }),
    }));
    const sent = updateLoginState(state, response, this.now());
    this.logger.info('پاسخ auth.sendCode', sent);
    await this.route(state);
    return state;
  }

  async route(state) {
    const decision = decideNextAction(state.sent);
    this.logger.info('تصمیم جریان', { action: decision.action, reason: decision.reason });
    await this.onAction(decision, state);
    if (decision.action === 'setup_email') await this.setupEmail(state);
    else if (decision.action === 'email_code') await this.verifyExistingEmail(state);
    else if (decision.action === 'wait') {
      await this.wait(state.sent.timeout * 1000);
      await this.resendSms(state);
    } else if (decision.action === 'resend_sms') await this.resendSms(state);
  }

  async setupEmail(state) {
    const email = await this.prompt.email();
    const result = await this.invoke('account.sendVerifyEmailCode', createRequests(state).emailCode(email));
    this.logger.info('پاسخ account.sendVerifyEmailCode', {
      result: result.className,
      emailPattern: result.emailPattern || null,
      codeLength: result.length || null,
    });
    const code = await this.prompt.emailCode();
    await this.signInWithEmail(state, code);
  }

  async verifyExistingEmail(state) {
    const code = await this.prompt.emailCode();
    await this.signInWithEmail(state, code);
  }

  async signInWithEmail(state, code) {
    const result = await this.invoke('auth.signIn با کد ایمیل', createRequests(state).verifyEmail(code));
    state.completed = true;
    state.phoneCodeHash = null;
    this.logger.info('پاسخ auth.signIn', { result: result.className, requiresSignup: result.className?.includes('SignUpRequired') || false });
    this.logger.info('پایان', { message: 'تأیید ایمیل پاسخ داده شد. برای تست مجدد، session معتبر دیگر کد نمی‌خواهد؛ session آزمایشی جدا بسازید.' });
  }

  async resendSms(state) {
    const response = await this.invoke('auth.resendCode برای SMS', createRequests(state).resend(this.now()));
    const sent = updateLoginState(state, response, this.now());
    this.logger.info('پاسخ auth.resendCode', sent);
    const decision = decideNextAction(sent);
    this.logger.info('نتیجه درخواست SMS', { smsConfirmed: sent.type === 'sms', reason: decision.reason });
    await this.onAction(decision, state);
  }
}

function defaultWait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
