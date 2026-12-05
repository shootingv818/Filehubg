# Telegram Login Debugger

اسکریپت مستقل Node.js برای بررسی مرحله‌به‌مرحله ورود **حساب و شماره خودتان** با MTProto رسمی و کتابخانه نگهداری‌شده `teleproto` (سازگار با GramJS). هدف ابزار تشخیص این است که تلگرام واقعاً کدام کانال (ایمیل، SMS، اپ، تماس یا Fragment) را انتخاب کرده است.

> **محدودیت قطعی تلگرام:** هیچ پارامتری برای اجبار `sendCode` به SMS یا اجبار درخواست ایمیل وجود ندارد. سرور تلگرام تصمیم می‌گیرد. در بسیاری از حساب‌ها SMS/تماس فقط با اپ رسمی موبایل و Firebase/Play Integrity ممکن است. این پروژه هیچ fingerprint، اعتبارنامه اپ رسمی یا توکن امنیتی را جعل نمی‌کند و SMS را تضمین نمی‌کند.

## نصب روی سرور از GitHub

```bash
git clone https://github.com/shootingv818/Filehubg.git
cd Filehubg/telegram-login-debugger
bash install.sh
```

اگر مخزن قبلاً روی سرور هست:

```bash
cd /path/to/Filehubg
git pull origin main
cd telegram-login-debugger
bash install.sh
```

نصب‌کننده Node.js و npm را بررسی، وابستگی‌های lock‌شده را نصب و تست‌ها را اجرا می‌کند. روی Ubuntu/Debian اگر Node قدیمی‌تر از 20 یا npm موجود نباشد، نسخه‌ی 22 LTS را از مخزن رسمی NodeSource نصب/ارتقا می‌دهد؛ در سایر سیستم‌ها Node 20+ را دستی نصب کنید. این اسکریپت هیچ درخواستی به تلگرام نمی‌فرستد.

## نصب

Node.js نسخه ۲۰ یا بالاتر لازم است.

```sh
cd telegram-login-debugger
npm install
cp .env.example .env
```

از حساب خودتان در <https://my.telegram.org/apps> یک `api_id` و `api_hash` بسازید و در `.env` بگذارید. این فایل در Git نادیده گرفته می‌شود.

```env
TELEGRAM_API_ID=12345678
TELEGRAM_API_HASH=your_private_32_character_hash
```

## اجرا

```sh
npm start
# یا:
node src/cli.js
# خاموش‌کردن فقط شاخه‌ی ایمیلِ app:
node src/cli.js --no-app-email
```

1. شماره را بین‌المللی وارد کنید؛ مثلاً `+989121234567`.
2. ابزار `auth.sendCode` را صدا می‌زند و نوع واقعی `type` و `next_type` و `timeout` را نمایش می‌دهد.
3. اگر پاسخ `app` باشد، شاخه‌ی پیش‌فرض ایمیل اجرا می‌شود: ایمیل خودتان را می‌گیرد و `account.sendVerifyEmailCode` با `EmailVerifyPurposeLoginSetup` صدا می‌زند، سپس کد را با طول اعلام‌شده می‌خواند و `account.verifyEmail` را اجرا می‌کند. پاسخ `emailVerifiedLogin.sentCode` با **hash تازه‌ی داخل همان پاسخ** و type جدید به جریان برمی‌گردد. اگر ایمیل خطا بدهد، خطای امن ثبت و `manual_code` آخرین fallback می‌شود.
4. اگر سرور `email_setup_required` بدهد، ایمیل خودتان و سپس کد ایمیل را می‌گیرد؛ با `account.sendVerifyEmailCode` و `EmailVerifyPurposeLoginSetup` و در نهایت `auth.signIn(emailVerification=...)`.
5. اگر کد از قبل به ایمیل تنظیم‌شده رفته باشد، فقط کد ایمیل را می‌گیرد.
6. اگر سرور `next_type=sms` بدهد، تا پایان `timeout` صبر می‌کند و سپس فقط یک `auth.resendCode` می‌زند. در غیر این صورت resend انجام نمی‌شود. پاسخ `type=sms` نیز پرامپت کد SMS را باز می‌کند.
7. کد نامعتبر پرامپت را باز نگه می‌دارد (حداکثر ۵ تلاش). کد منقضی فقط یک `sendCode` جدید ایجاد می‌کند. `SESSION_PASSWORD_NEEDED` با SRP امن خود teleproto و رمز پنهان ادامه می‌یابد.

کدهای فارسی/عربی و خط‌تیره‌دار نرمال می‌شوند و طول دقیق آن‌ها از پاسخ سرور کنترل می‌شود. ورودی API hash، کدها و رمز 2FA هنگام تایپ پنهان است. کد، شماره کامل، ایمیل، `phone_code_hash` و session در گزارش‌ها ذخیره نمی‌شوند.

### نکته بسیار مهم درباره ترتیب ایمیل و SMS

در شاخه‌ی app، `account.verifyEmail` فقط نتیجه‌ی واقعی سرور را پردازش می‌کند: اگر `emailVerifiedLogin` با `sentCode` تازه بیاید، همان ادامه می‌یابد و نوع کانال تضمین نمی‌شود. در مسیر جداگانه‌ی `type=email_code`، تأیید کد با `auth.signIn(emailVerification=...)` معمولاً **ورود را کامل می‌کند** و دیگر درخواست SMS اضافه‌ای انجام نمی‌شود.

اگر session از قبل وارد شده باشد، هیچ کدی نمی‌فرستد. برای اجرای تشخیصی جداگانه یک نام session تازه انتخاب کنید:

```env
TELEGRAM_SESSION_FILE=test-2.session
```

بعد از ورود موفق، این session یک نشست واقعی در حساب شماست. آن را مثل رمز عبور نگه دارید، در Telegram > Settings > Devices نشست‌های ناشناس را بررسی کنید و در صورت نیاز نشست را از خود تلگرام لغو کنید.

## خواندن نتیجه

گزارش JSONL در `logs/` با دسترسی محدود ساخته می‌شود.

| مقدار | معنی |
|---|---|
| `type=sms` | سرور ارسال SMS را تأیید کرده؛ تحویل توسط اپراتور هنوز تضمین نیست |
| `type=app` | کد به چت سرویس Telegram در نشست‌های دیگر رفته؛ ابزار پرامپت دستی آن را باز می‌کند، نه SMS |
| `type=email_setup_required` | تلگرام راه‌اندازی ایمیل را اجباری کرده |
| `type=email_code` | کد به ایمیل تنظیم‌شده رفته |
| `next_type=sms` | تنها حالتی که اسکریپت پس از timeout مجاز به resend برای SMS است |
| `type=firebase_sms` | مسیر اپ رسمی موبایل؛ اسکریپت توکن یکپارچگی جعل نمی‌کند |
| `type=fragment_sms` | کد در Fragment است، نه پیامک اپراتور |
| `result=payment_required` | سرور پرداخت خواسته؛ اسکریپت متوقف می‌شود |

خطاهای `FLOOD_WAIT_*`، `PHONE_NUMBER_FLOOD`، `SMS_CODE_CREATE_FAILED`، `SEND_CODE_UNAVAILABLE`، `PHONE_CODE_EXPIRED`، `PHONE_HASH_EXPIRED` و خطاهای ایمیل به فارسی توضیح داده می‌شوند. در شاخه‌ی app فقط برای `PHONE_HASH_EXPIRED` یک `sendCode` تازه و یک تکرار ایمیل انجام می‌شود؛ retry دیگری یا تغییر client/connection وجود ندارد.

برای ردیابی تطابق شماره و hash بین `sendCode` و `sendVerifyEmailCode`، لاگ فقط `clientId`، طول شماره، `phoneMatches` و fingerprint امن SHA-256 (۱۶ کاراکتر اول) را ثبت می‌کند. شماره‌ی کامل و hash خام هرگز لاگ نمی‌شوند.

## تست بدون شماره واقعی

```sh
npm test
npm run check
```

۲۷ تست با constructor واقعی teleproto و client ساختگی اجرا می‌شوند: تشخیص نوع پاسخ، state، حذف اسرار از لاگ، ساخت درخواست ایمیل، جلوگیری از resend زودهنگام/غیرمجاز، ادامه app/SMS با signIn، شاخه‌ی app→verifyEmail→emailVerifiedLogin، fallback خطای ایمیل، کد نامعتبر/منقضی و هدایت 2FA به SRP. هیچ اتصال واقعی در تست برقرار نمی‌شود.

## منابع رسمی

- <https://core.telegram.org/api/auth>
- <https://core.telegram.org/method/auth.sendCode>
- <https://core.telegram.org/method/auth.resendCode>
- <https://core.telegram.org/method/account.sendVerifyEmailCode>
- <https://core.telegram.org/method/auth.signIn>
- درخواست دسترسی SMS برای اپ‌های شخص ثالث واجد شرایط: `sms@telegram.org` با موضوع `#enableSMS`
