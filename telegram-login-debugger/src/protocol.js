const TYPE_NAMES = Object.freeze({
  SentCodeTypeApp: 'app',
  SentCodeTypeSms: 'sms',
  SentCodeTypeCall: 'call',
  SentCodeTypeFlashCall: 'flash_call',
  SentCodeTypeMissedCall: 'missed_call',
  SentCodeTypeEmailCode: 'email_code',
  SentCodeTypeSetUpEmailRequired: 'email_setup_required',
  SentCodeTypeFragmentSms: 'fragment_sms',
  SentCodeTypeFirebaseSms: 'firebase_sms',
  SentCodeTypeSmsWord: 'sms_word',
  SentCodeTypeSmsPhrase: 'sms_phrase',
  CodeTypeSms: 'sms',
  CodeTypeCall: 'call',
  CodeTypeFlashCall: 'flash_call',
  CodeTypeMissedCall: 'missed_call',
});

const TYPE_FA = Object.freeze({
  app: 'پیام سرویس داخل تلگرام',
  sms: 'پیامک',
  call: 'تماس صوتی',
  flash_call: 'تماس لحظه‌ای',
  missed_call: 'تماس بی‌پاسخ',
  email_code: 'کد ایمیل ورود',
  email_setup_required: 'راه‌اندازی ایمیل الزامی است',
  fragment_sms: 'کد در Fragment',
  firebase_sms: 'SMS با Firebase، ویژه اپ رسمی موبایل',
  sms_word: 'کلمه در پیامک',
  sms_phrase: 'عبارت در پیامک',
  payment_required: 'تلگرام پرداخت لازم اعلام کرده است',
  already_authorized: 'همین session از قبل وارد شده است',
  success: 'ورود مستقیم بدون کد جدید',
  unknown: 'نوع ناشناخته؛ بدون اقدام اضافه متوقف شوید',
});

export function constructorName(value) {
  if (!value) return null;
  return value.className || value.constructor?.className || value.constructor?.name || null;
}

export function canonicalType(value) {
  const raw = constructorName(value);
  if (!raw) return null;
  for (const [suffix, name] of Object.entries(TYPE_NAMES)) {
    if (raw.endsWith(suffix)) return name;
  }
  return raw;
}

export function maskPhone(value) {
  const phone = String(value || '').replace(/[\s()-]/g, '');
  if (phone.length < 7) return '[شماره ماسک‌شده]';
  return `${phone.slice(0, 4)}••••${phone.slice(-3)}`;
}

export function maskEmail(value) {
  const [local = '', domain = ''] = String(value || '').split('@');
  if (!domain) return '[ایمیل ماسک‌شده]';
  return `${local.slice(0, 1)}•••@${domain}`;
}

export function normalizePhone(value) {
  const phone = String(value || '').trim().replace(/[\s()-]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    throw new Error('شماره باید بین‌المللی و در قالب E.164 باشد؛ نمونه: +989121234567');
  }
  return phone;
}

export function normalizeEmail(value) {
  const email = String(value || '').trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('ایمیل معتبر نیست.');
  }
  return email;
}

export function normalizeCode(value) {
  const code = String(value || '').trim()
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[-\s]/g, '');
  if (!/^\d{4,12}$/.test(code)) throw new Error('کد باید فقط ۴ تا ۱۲ رقم باشد؛ خط تیره و فاصله حذف می‌شوند.');
  return code;
}

export function safeSentCode(response, now = Date.now()) {
  if (!response) return { result: 'empty', message: 'پاسخ خالی از تلگرام' };
  const result = constructorName(response) || 'unknown';
  if (result.endsWith('SentCodeSuccess')) {
    return { result: 'success', nextAction: 'finish' };
  }
  if (result.endsWith('SentCodePaymentRequired')) {
    return {
      result: 'payment_required',
      nextAction: 'stop',
      storeProduct: response.storeProduct || null,
      currency: response.currency || null,
      amount: response.amount?.toString() || null,
      supportEmail: response.supportEmailAddress ? maskEmail(response.supportEmailAddress) : null,
    };
  }
  const type = response.type == null ? 'unknown' : (canonicalType(response.type) || 'unknown');
  const nextType = response.nextType == null ? null : canonicalType(response.nextType);
  const timeout = Number.isInteger(response.timeout) ? response.timeout : null;
  return {
    result: result.endsWith('SentCode') ? 'sent_code' : result,
    type,
    typeLabel: TYPE_FA[type] || TYPE_FA.unknown,
    nextType,
    nextTypeLabel: nextType ? (TYPE_FA[nextType] || nextType) : null,
    timeout,
    resendNotBefore: nextType && timeout !== null ? new Date(now + timeout * 1000).toISOString() : null,
    codeLength: Number.isInteger(response.type?.length) ? response.type.length : null,
    emailPattern: type === 'email_code' ? response.type?.emailPattern || null : null,
    fragmentUrl: type === 'fragment_sms' && /^https:\/\//.test(response.type?.url || '') ? response.type.url : null,
  };
}

export function decideNextAction(sent) {
  if (!sent) return { action: 'stop', reason: 'پاسخی برای بررسی وجود ندارد.' };
  if (sent.nextAction === 'finish') return { action: 'finish', reason: 'تلگرام session را تأیید کرد.' };
  if (sent.type === 'email_setup_required') return { action: 'setup_email', reason: 'تلگرام راه‌اندازی ایمیل را خواسته است.' };
  if (sent.type === 'email_code') return { action: 'email_code', reason: 'کد به ایمیل از پیش تنظیم‌شده ارسال شده است.' };
  if (sent.type === 'sms') return { action: 'manual_code', reason: 'تلگرام ارسال SMS را تأیید کرده؛ کد پیامک را وارد کنید. تحویل اپراتور تضمینی نیست.' };
  if (sent.type === 'firebase_sms') return { action: 'manual_code', reason: 'اگر اپ رسمی کد Firebase را در اختیار شما قرار دهد، کد را وارد کنید؛ ابزار توکن جعل نمی‌کند.' };
  if (sent.type === 'fragment_sms') return { action: 'manual_code', reason: 'کد را از نشانی امن Fragment دریافت و وارد کنید؛ این SMS اپراتور نیست.' };
  if (sent.result === 'payment_required') return { action: 'stop', reason: 'تلگرام پرداخت خواسته است؛ ابزار هیچ پرداخت یا دورزدنی انجام نمی‌دهد.' };
  if (sent.nextType === 'sms') {
    return sent.timeout > 0
      ? { action: 'wait', reason: `روش بعدی SMS است؛ ${sent.timeout} ثانیه صبر لازم است.` }
      : { action: 'resend_sms', reason: 'تلگرام SMS را به‌عنوان روش بعدی اعلام کرده است.' };
  }
  if (['call', 'missed_call'].includes(sent.type)) return { action: sent.type, reason: 'رقم‌های آخر شماره‌ی تماس‌گیرنده را وارد کنید.' };
  if (sent.type === 'app') {
    return { action: 'manual_code', reason: 'کد داخل تلگرام را دریافت کنید؛ هیچ resend بدون next_type=sms انجام نمی‌شود.' };
  }
  if (sent.nextType) return { action: 'stop', reason: `روش بعدی پیشنهادی ${sent.nextTypeLabel || sent.nextType} است؛ این ابزار فقط SMS را با مجوز صریح پردازش می‌کند.` };
  return { action: 'stop', reason: `کانال ${sent.typeLabel || sent.type || 'نامشخص'} قابل‌پردازش خودکار نیست.` };
}

export function describeError(error) {
  const original = String(error?.errorMessage || error?.message || 'UNKNOWN_ERROR');
  if (/^(TELEGRAM_|شماره|ایمیل|کد|نام session)/.test(original)) {
    return { code: 'INVALID_INPUT', message: original };
  }
  const code = original.replace(/\s+/g, '_').slice(0, 180);
  const waitMatch = code.match(/FLOOD_WAIT_(\d+)/);
  if (waitMatch) return { code: 'FLOOD_WAIT', seconds: Number(waitMatch[1]), message: `تلگرام محدودیت زمانی دارد؛ ${waitMatch[1]} ثانیه یا بیشتر صبر کنید. تلاش مجدد خودکار انجام نشد.` };
  const messages = {
    API_ID_INVALID: 'API ID معتبر نیست؛ آن را در my.telegram.org بررسی کنید.',
    API_ID_PUBLISHED_FLOOD: 'این API ID عمومی/محدود شده است؛ از اعتبارنامه خصوصی و معتبر خودتان استفاده کنید.',
    PHONE_NUMBER_INVALID: 'شماره از نظر تلگرام نامعتبر است.',
    PHONE_NUMBER_BANNED: 'تلگرام این شماره را مسدود اعلام کرده است.',
    PHONE_NUMBER_FLOOD: 'برای این شماره بیش از حد درخواست شده؛ چندین روز تلاش مجدد نکنید.',
    PHONE_PASSWORD_FLOOD: 'تلاش‌های ورود بیش از حد شده؛ به حریم خصوصی و محدودیت تلگرام احترام بگذارید.',
    PHONE_CODE_EXPIRED: 'کد یا state ورود منقضی شده است؛ بعداً فرآیند را از ابتدا تکرار کنید.',
    PHONE_CODE_HASH_EMPTY: 'شناسه فنی ورود منقضی/نامعتبر است؛ فرآیند باید از ابتدا تکرار شود.',
    PHONE_HASH_EXPIRED: 'phone_code_hash را تلگرام منقضی یا نامعتبر دانسته؛ یک sendCode تازه فقط در شاخه ایمیل امتحان می‌شود.',
    PHONE_CODE_INVALID: 'کد واردشده پذیرفته نشد؛ آن را در لاگ ننویسید.',
    EMAIL_INVALID: 'ایمیل واردشده پذیرفته نشد.',
    EMAIL_NOT_ALLOWED: 'تلگرام استفاده از این ایمیل را برای ورود مجاز نمی‌داند.',
    EMAIL_NOT_SETUP: 'ایمیل ورود قبلاً تنظیم نشده است.',
    SEND_CODE_UNAVAILABLE: 'تلگرام ارسال مجدد کد را برای این شماره مجاز نمی‌داند.',
    SMS_CODE_CREATE_FAILED: 'سرور تلگرام کد SMS نساخت؛ تلاش‌های پیاپی یا تغییر فینگرپرینت راه‌حل نیست.',
    AUTH_RESTART: 'تلگرام خواسته فرآیند ورود از نو آغاز شود؛ اکنون تلاش مجدد خودکار نمی‌شود.',
    SESSION_PASSWORD_NEEDED: 'حساب رمز دو مرحله‌ای دارد؛ این ابزار فقط تا مرحله ارسال/تأیید کد می‌رود و رمز نمی‌گیرد.',
    UPDATE_APP_TO_LOGIN: 'این حساب فقط با کلاینت رسمی به‌روز می‌تواند وارد شود.',
  };
  const base = Object.keys(messages).find((key) => code === key || code.startsWith(`${key}_`));
  return { code, message: messages[base] || 'تلگرام خطای دیگری برگرداند؛ کد خطا را با مستندات رسمی بررسی کنید.' };
}
