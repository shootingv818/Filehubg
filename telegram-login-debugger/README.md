# Telegram Login Debugger — فلوی نهایی ایمیل

ابزار آزمایشی Node.js با `teleproto 1.236.0` برای ورود اکانت **بدون loginEmail**. هیچ تضمینی برای SMS، ایمیل یا موفقیت سرور وجود ندارد؛ تست‌های mock فقط صحت منطق و serializer را نشان می‌دهند.

## تنظیمات

```bash
cp .env.example .env
chmod 600 .env
```

متغیرها:
- `TELEGRAM_API_ID` / `TELEGRAM_API_HASH`: جفت شخصی شما در حالت بدون پروفایل رسمی.
- `TELEGRAM_LOGIN_EMAIL`: ایمیل خودتان؛ دیگر در هر تلاش پرسیده نمی‌شود و ماسک می‌شود.
- `TELEGRAM_EMAIL_DOMAIN`: دامنه‌ی شما برای ساخت `t{phone}@domain` پس از `PHONE_HASH_EXPIRED` یا رد ایمیل.
- `TELEGRAM_LOGIN_COOLDOWN_MINUTES=5`: cooldown بین اجراهای همان شماره.
- `TELEGRAM_SESSION_FILE=login.session`: نام خصوصی session در `.runtime`. پیش‌فرض جدید برای شروع بدون نشست، session قبلی را پاک نمی‌کند و آن را بارگیری نمی‌کند.
- `TELEGRAM_APP_EMAIL=true`: مسیر ایمیل در پاسخ app.
- `CAPTCHA_PROVIDER=capsolver` / `2captcha` و `CAPTCHA_KEY`: اختیاری برای حل `RECAPTCHA_CHECK_<action>__<sitekey>`؛ بدون key مسیر هشدار قبلی حفظ می‌شود.

## اجرا

```bash
npm ci
node src/cli.js
# پروفایل رسمی؛ apiId و apiHash همیشه جفت عوض می‌شوند:
node src/cli.js --official-profile=android
node src/cli.js --official-profile=desktop
# آزمایش دو ترکیب sendCode با cooldown چنددقیقه‌ای بین آن‌ها:
node src/cli.js --official-profile=android --send-code-variants
# تست کد غلط پس از تلاش ناموفق:
node src/cli.js --official-profile=android --probe-invalid-code
```

`--official-profile` مدل، نسخه‌ی سیستم، platform، appVersion و زبان‌ها را نیز انتخاب و لاگ می‌کند. `platform` در socket استفاده می‌شود و جزئیات واقعی TL `initConnection` توسط خود teleproto ساخته می‌شود. API HASH کامل در لاگ نمی‌رود.

**در اجرای عادی `sendCode` یک‌بار انجام می‌شود.** دو ترکیب فقط با `--send-code-variants` فعال‌اند و بین آن‌ها cooldown اعمال می‌شود؛ هیچ‌کدام تضمین تحویل کد روی خط نیستند.

## جریان

1. `account.getPassword()` و لاگ `hasPassword`/`loginEmailPattern`؛ اگر نشست احرازنشده با `AUTH_KEY_UNREGISTERED`/`UNAUTHORIZED` جواب داد، این probe متوقف نمی‌شود و `auth.sendCode` مستقل اجرا می‌شود. `has_email` فقط با `loginEmailPattern` واقعی توقف ایجاد می‌کند.
2. اگر `loginEmailPattern` موجود باشد: وضعیت `has_email` و توقف، بدون تلاش دیگر.
3. `auth.sendCode` با پروفایل انتخاب‌شده و hash/length واقعی پاسخ.
4. `app` یا `SetUpEmailRequired` → نمونه‌ی واقعی `Api.EmailVerifyPurposeLoginSetup` با hash همان پاسخ → `account.sendVerifyEmailCode`. بین پاسخ app و ایمیل RPC دیگری قرار نمی‌گیرد.
5. `account.verifyEmail` با `Api.EmailVerificationCode` و طول `account.SentEmailCode.length`.
6. پاسخ `emailVerifiedLogin.sentCode` به همان حالت ورود می‌رود. اگر خالی باشد، یک `sendCode` تازه؛ نه `signIn` با کد خالی.
7. نوع نهایی: `sms`، `email_code`، `app`، `call` و `missedCall` با prompt مربوط و `type.length`. `manual_code` fallback آخر است.
8. `auth.signIn({ phoneNumber, phoneCodeHash, phoneCode })`. اگر پاسخ `auth.authorizationSignUpRequired` باشد، با `firstName`/`lastName` از prompt، `auth.signUp` انجام می‌شود.
9. `SESSION_PASSWORD_NEEDED` وضعیت `۲FA` و توقف است؛ طبق بریف نهایی SRP انجام نمی‌شود.
10. پس از موفقیت، session تازه ذخیره می‌شود. `account.changeAuthorizationSettings({ hash, confirmed: true })` فقط در صورت وجود hash عددی واقعی نشست در پاسخ انجام می‌شود؛ auth-key hash جایگزین آن نمی‌شود.

## خطاها و محدودیت تلاش

- `PHONE_HASH_EXPIRED`: ابتدا ایمیل الگویی از دامنه‌ی env؛ فقط در صورت نیاز یک `sendCode` تازه.
- `EMAIL_INVALID` / `EMAIL_NOT_ALLOWED`: ایمیل بعدی؛ حداکثر سه آدرس.
- `TASK_ALREADY_EXISTS`: ۳۰ ثانیه و یک تلاش کنترل‌شده.
- `FLOOD_WAIT_X`: X ثانیه و فقط یک تلاش کنترل‌شده برای هر بخش.
- `SEND_CODE_UNAVAILABLE`: fallback امن؛ اگر hash وجود نداشته باشد `signIn` نامعتبر ارسال نمی‌شود.
- `RECAPTCHA_CHECK_<action>__<sitekey>`: اگر `CAPTCHA_PROVIDER` و `CAPTCHA_KEY` تنظیم شده باشند، با سرویس انتخابی حل و بلافاصله با `invokeWithReCaptcha({ token, query })` مصرف می‌شود؛ poll هر ۵ ثانیه تا ۱۲۰ ثانیه و در timeout یک createTask دیگر. اگر باز کپچا آمد حداکثر دو بار دیگر تکرار می‌شود و سپس توقف. توکن ماسک می‌شود و CAPTCHA_KEY هرگز لاگ نمی‌شود.
- هیچ retry با همان `sendVerifyEmailCode` و همان ورودی انجام نمی‌شود.
- `PHONE_CODE_INVALID` در `--probe-invalid-code` یعنی hash برای signIn شناخته شده؛ نه تضمین معتبر بودن آن برای متد account.

## reset اختیاری و خطرناک

```bash
TELEGRAM_SESSION_FILE=authorized.session node src/cli.js --reset-sessions
```

پیش‌فرض خاموش و نیازمند session واردشده و عبارت تأیید `RESET ALL SESSIONS` است. ابتدا `account.getAuthorizations`، سپس reset غیرجاری‌ها و در آخر current، سپس client تازه با `StringSession` خالی و auth key جدید. **همه‌ی نشست‌ها باطل می‌شوند و مالک اکانت باید دوباره وارد شود.** session جدید فقط پس از signIn موفق ذخیره می‌شود. در unauthorized، وضعیت `manual_code_required` ثبت و بدون hash معتبر `signIn` ارسال نمی‌شود.

## لاگ و امنیت

- `logs/*.jsonl`: مراحل و خطاهای ماسک‌شده.
- `logs/*.rpc.jsonl`: request/response ساختاری، timestamp، duration، DC و fingerprint کلید.
- `phoneCodeHash` با طول و SHA-256 کوتاه، ایمیل ماسک‌شده، کد/رمز/session/API HASH حذف‌شده.
- `.runtime/cooldown`: فقط timestamp و نام فایل hash‌شده، نه شماره‌ی خام.

## اعتبارسنجی

```bash
npm test
npm run check
node --check src/config.js
```

تست‌ها شامل constructor/serializer واقعی teleproto، پروفایل‌ها، `has_email`، app/setup، `verifyEmail`، sms/email/call/app، hash خالی، خطاها، cooldown و reset هستند. این تست‌ها رفتار سرور یا رسیدن به `emailVerifiedLogin` واقعی را تضمین نمی‌کنند؛ برای معیار پذیرش باید اجرای واقعی اکانت خودتان و لاگ آن بررسی شود.
