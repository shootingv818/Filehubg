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
# تست اختیاری auth.signIn با کد غلط؛ فقط برای تشخیص hash و با یک RPC اضافه:
node src/cli.js --probe-invalid-code
# فقط برای اکانتی که loginEmailPattern واقعی دارد:
node src/cli.js --reset-login-email
```

1. شماره را بین‌المللی وارد کنید؛ مثلاً `+989121234567`.
2. ابزار `auth.sendCode` را صدا می‌زند و نوع واقعی `type` و `next_type` و `timeout` را نمایش می‌دهد.
3. اگر پاسخ `app` باشد، شاخه‌ی پیش‌فرض ایمیل اجرا می‌شود: ایمیل خودتان را می‌گیرد و `account.sendVerifyEmailCode` با `EmailVerifyPurposeLoginSetup` صدا می‌زند، سپس کد را با طول اعلام‌شده می‌خواند و `account.verifyEmail` را اجرا می‌کند. پاسخ `emailVerifiedLogin.sentCode` با **hash و type داخل همان پاسخ** به جریان برمی‌گردد؛ تازه‌بودن یا تغییر hash تضمین نمی‌شود. اگر ایمیل خطا بدهد، خطای امن ثبت و `manual_code` آخرین fallback می‌شود.
4. اگر سرور `email_setup_required` بدهد، ایمیل خودتان و سپس کد ایمیل را می‌گیرد؛ با `account.sendVerifyEmailCode` و `EmailVerifyPurposeLoginSetup` و در نهایت `auth.signIn(emailVerification=...)`.
5. اگر کد از قبل به ایمیل تنظیم‌شده رفته باشد، فقط کد ایمیل را می‌گیرد.
6. اگر سرور `next_type=sms` بدهد، تا پایان `timeout` صبر می‌کند و سپس فقط یک `auth.resendCode` می‌زند. در غیر این صورت resend انجام نمی‌شود. پاسخ `type=sms` نیز پرامپت کد SMS را باز می‌کند.
7. کد نامعتبر پرامپت را باز نگه می‌دارد (حداکثر ۵ تلاش). کد منقضی فقط یک `sendCode` جدید ایجاد می‌کند. `SESSION_PASSWORD_NEEDED` با SRP امن خود teleproto و رمز پنهان ادامه می‌یابد.

کدهای فارسی/عربی و خط‌تیره‌دار نرمال می‌شوند و طول دقیق آن‌ها از پاسخ سرور کنترل می‌شود. ورودی API hash، کدها و رمز 2FA هنگام تایپ پنهان است. کد، شماره کامل، ایمیل، `phone_code_hash` و session در گزارش‌ها ذخیره نمی‌شوند.

### تطبیق کلاس‌ها و login email

در `teleproto` نصب‌شده، `SendVerifyEmailCode` دارای ID برابر `98e037bb` و `EmailVerifyPurposeLoginSetup` دارای ID برابر `4345be73` است؛ لاگ هر دو ID و `instanceof` را پیش از invoke ثبت می‌کند. سازنده با `{ email, purpose }` صدا زده می‌شود و serializer خود کتابخانه ترتیب رسمی TL یعنی `purpose` سپس `email` را انجام می‌دهد. `phoneCodeHash` فقط از آخرین `SentCode` خوانده می‌شود.

برای اکانت دارای login email، `--reset-login-email` ابتدا `account.Password.loginEmailPattern` را می‌خواند؛ فقط در صورت وجود آن `auth.resetLoginEmail` و سپس `auth.sendCode` تازه اجرا می‌شود. این حساب طبق گفته‌ی شما login email ندارد؛ پس این flag لازم نیست. `EMAIL_INVALID` حداکثر سه آدرس، `PHONE_HASH_EXPIRED` فقط یک `sendCode` تازه و `FLOOD_WAIT_X` فقط یک صبر دارد. `SESSION_PASSWORD_NEEDED` به SRP و سایر خطاها به `manual_code` می‌روند.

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

خطاهای `FLOOD_WAIT_*`، `PHONE_NUMBER_FLOOD`، `SMS_CODE_CREATE_FAILED`، `SEND_CODE_UNAVAILABLE`، `PHONE_CODE_EXPIRED`، `PHONE_HASH_EXPIRED` و خطاهای ایمیل به فارسی توضیح داده می‌شوند. شاخه‌ی app بعد از خطای ایمیل مستقیم به کد دستی می‌رود؛ retry یا تغییر client/connection ندارد.

هر RPC با کلاس کامل request/response، خطا و stack، زمان شروع/پایان و میلی‌ثانیه، DC قبل/بعد و fingerprint کلید اتصال در `logs/*.rpc.jsonl` ذخیره می‌شود. `PHONE_MIGRATE` با جزئیات خطا ثبت می‌شود و مهاجرت را خود teleproto انجام می‌دهد. لاگ عمومی در `logs/*.jsonl` باقی می‌ماند. hash خام، کد، ایمیل کامل، API HASH، رمز و session ثبت نمی‌شوند؛ hash با نوع، طول، fingerprint SHA-256 و چهار کاراکتر ابتدا/انتها توصیف می‌شود.

## تست بدون شماره واقعی

```sh
npm test
npm run check
```

۳۷ تست با constructor واقعی teleproto و client ساختگی اجرا می‌شوند: تشخیص نوع پاسخ، state، حذف اسرار از لاگ، ساخت درخواست ایمیل، جلوگیری از resend زودهنگام/غیرمجاز، ادامه app/SMS با signIn، شاخه‌ی app→verifyEmail→emailVerifiedLogin، fallback خطای ایمیل، کد نامعتبر/منقضی و هدایت 2FA به SRP. هیچ اتصال واقعی در تست برقرار نمی‌شود.

## منابع رسمی

- <https://core.telegram.org/api/auth>
- <https://core.telegram.org/method/auth.sendCode>
- <https://core.telegram.org/method/auth.resendCode>
- <https://core.telegram.org/method/account.sendVerifyEmailCode>
- <https://core.telegram.org/method/auth.signIn>
- درخواست دسترسی SMS برای اپ‌های شخص ثالث واجد شرایط: `sms@telegram.org` با موضوع `#enableSMS`
