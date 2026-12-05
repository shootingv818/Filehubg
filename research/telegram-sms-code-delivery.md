# چرا سندر تلگرام دیگر کد را با SMS نمی‌فرستد

**موضوع:** تحویل کد ورود (`auth.sendCode`) به شمارهٔ هدف از طریق SMS
**مبنای فنی:** `core.telegram.org` — لایهٔ ۲۲۵ (متدها) و ۲۲۷ (دیتابیس خطاها)، استخراج‌شده مستقیم از `errors.json` رسمی
**تاریخ بررسی:** همین حالا، از منابع زنده

---

## ۱. جواب کوتاه

هیچ ابزار سندر و هیچ پارامتری در API نمی‌تواند تلگرام را مجبور کند کد را **به‌صورت SMS** به یک شمارهٔ دلخواه بفرستد.

کانال تحویل کد (اپ / SMS / تماس / ایمیل / Fragment / Firebase) **توسط سرور تلگرام** انتخاب می‌شود، نه توسط کلاینت. و از لایهٔ ۱۵۲ به بعد، مسیر SMS و تماس عملاً برای همهٔ کلاینت‌های غیررسمی بسته شده است.

این یک باگ در ابزار تو نیست. یک تصمیم سرور است.

---

## ۲. مکانیزم واقعی — چرا نمی‌شود SMS را اجبار کرد

پاسخ `auth.sendCode` یک آبجکت `auth.SentCode` است که فیلد `type` آن نوع تحویل را مشخص می‌کند:

```
auth.sentCode#5e002502 flags:# type:auth.SentCodeType
                       phone_code_hash:string
                       next_type:flags.1?auth.CodeType
                       timeout:flags.2?int = auth.SentCode;
```

انواع ممکن `SentCodeType`:

| مقدار | معنی |
|---|---|
| `auth.sentCodeTypeApp` | کد در **چت تلگرام** (چت «Telegram») آمد — بدون SMS |
| `auth.sentCodeTypeSms` | کد با SMS آمد |
| `auth.sentCodeTypeCall` | تماس صوتی و کد خوانده شد |
| `auth.sentCodeTypeFlashCall` | فلش‌کال |
| `auth.sentCodeTypeMissedCall` | تماس ناموفق (پیش‌شمارهٔ عدد کد) |
| `auth.sentCodeTypeEmailCode` | کد به ایمیل رفت |
| `auth.sentCodeTypeSetUpEmailRequired` | تلگرام اول ایمیل می‌خواهد |
| `auth.sentCodeTypeFragmentSms` | کد در **fragment.com** است، نه SMS |
| `auth.sentCodeTypeFirebaseSms` | مسیر Firebase — فقط اپ‌های رسمی موبایل |
| `auth.sentCodeTypeSmsWord` / `SmsPhrase` | کد داخل یک کلمه/عبارت SMS |

و `CodeSettings` — کل چیزی که کلاینت می‌تواند کنترل کند:

```
codeSettings#ad253d78 flags:# allow_flashcall:flags.0?true
                        current_number:flags.1?true
                        allow_app_hash:flags.4?true
                        allow_missed_call:flags.5?true
                        logout_tokens:flags.6?Vector<bytes>
                        allow_firebase:flags.7?true
                        token:flags.8?string
                        app_sandbox:flags.8?Bool
                        unknown_number:flags.9?true = CodeSettings;
```

دقت کن: **همه‌شان «اجازه» هستند، هیچ‌کدام «دستور» نیستند.** حتی یک `allow_sms` وجود ندارد. تو فقط می‌توانی بعضی مسیرها را *ممنوع* کنی؛ نمی‌توانی مسیری را *تحمیل* کنی.

---

## ۳. جملهٔ رسمی که همه‌چیز را می‌گوید

از `core.telegram.org/api/auth` (بخش Sending a verification code):

> "Note that in some conditions when signing up or logging in using an SMS code/call, only the `auth.sentCodeTypeFirebaseSms` code type may be used. Currently, only mobile official apps can make use of Firebase SMS authentication: this means that in some conditions, only the official applications can receive a login/signup code via SMS/call. **Third-party apps and non-mobile official apps may log in using any of the other code delivery methods** (Telegram codes, Fragment codes, email codes, future auth tokens, QR codes, and passkeys)."

> "Developers whose third-party apps require SMS authorization can contact us at `sms@telegram.org`, specifying `#enableSMS` in the email subject."

یعنی: اگر کلاینت تو اپ رسمی موبایل تلگرام نباشد، تلگرام **از اساس** مسیر SMS/تماس را به تو نمی‌دهد — مگر با درخواست کتبی به `sms@telegram.org` و تأیید آن‌ها.

ضمناً خود تلگرام متدی دارد به نام `auth.reportMissingCode` که در توضیحش نوشته: **«Official apps only, reports that the SMS authentication code wasn't delivered.»** — یعنی حتی *گزارش نرسیدن* SMS هم فقط از اپ رسمی پذیرفته می‌شود. این خودش نشان می‌دهد مسیر SMS کاملاً در انحصار اپ رسمی است.

---

## ۴. پس سندر قدیمی چطور کار می‌کرد؟

سه سناریو، به ترتیب احتمال:

### الف) کد اصلاً SMS نبود — پیام در چت تلگرام بود
کد به‌صورت `auth.sentCodeTypeApp` در چت سرویس «Telegram» می‌آمد. اکثر «سندر»های تجاری همین را می‌فروختند و اسمش را SMS می‌گذاشتند. اگر ابزار تو هم با اکانت خودِ شمارهٔ هدف کار می‌کرد، این حالت است — و «خراب شدن» یعنی ابزار دیگر لاگین نیست یا api_id‌اش مرده.

### ب) از `api_id` رسمی (لو رفته یا استخراج‌شده از اپ اندروید) استفاده می‌کرد
این تنها راه واقعی گرفتن `sentCodeTypeFirebaseSms` بود. تلگرام این را با دو چیز بست:
1. `allow_firebase` حالا نیاز به **تأیید یکپارچگی دستگاه** دارد: `SafetyNet Attestation` یا `Google Play Integrity` — یعنی نانس امضاشده با کلید اپ رسمی. یک api_id بدون آن APK جواب نمی‌دهد.
2. api_id‌های لو رفته با خطای `API_ID_PUBLISHED_FLOOD` مسدود می‌شوند.

### ج) شمارهٔ ایرانی → مسیر Fragment
وقتی اپراتور مقصد تحویل SMS را رد می‌کند، سرور `auth.sentCodeTypeFragmentSms` برمی‌گرداند: کد در `fragment.com` است، پشت لاگین کیف پول TON. هیچ SMS‌ای در کار نیست. برای شماره‌های ایرانی این حالت رایج است.

---

## ۵. کدهای خطای دقیق — این جدول را با لاگ ابزارت تطبیق بده

استخراج مستقیم از `errors.json` رسمی، لایهٔ ۲۲۷:

| کد | نام خطا | متد | معنی |
|---|---|---|---|
| 400 | `API_ID_PUBLISHED_FLOOD` | `auth.sendCode` | **این api_id جایی منتشر شده، دیگر قابل استفاده نیست** |
| 400 | `PHONE_NUMBER_FLOOD` | `auth.sendCode`, `auth.signUp` | برای این شماره زیاد کد خواسته شده |
| 400 | `SMS_CODE_CREATE_FAILED` | `auth.sendCode` | ساخت کد SMS سمت سرور شکست خورد |
| 406 | `SEND_CODE_UNAVAILABLE` | `auth.resendCode` | ارسال کد در دسترس نیست |
| 400 | `PHONE_NUMBER_BANNED` | `auth.sendCode` | شماره بن شده |
| 400/406 | `PHONE_NUMBER_INVALID` | `auth.sendCode` و ۱۵ متد دیگر | فرمت شماره غلط (باید E.164) |
| 406 | `PHONE_PASSWORD_FLOOD` | `auth.sendCode` | تلاش زیاد برای ورود |
| 400 | `PHONE_NUMBER_APP_SIGNUP_FORBIDDEN` | `auth.sendCode` | با این اپ نمی‌توان ثبت‌نام کرد |
| 500 | `AUTH_RESTART` | `auth.sendCode` | باید فرآیند احراز هویت از نو شروع شود |
| 420 | `FLOOD_WAIT_%d` | عمومی | N ثانیه صبر کن |
| 303 | `PHONE_MIGRATE_%d` | عمومی | شماره در دیتاسنتر دیگری است |

**نکتهٔ مهم:** اگر `ok = true` گرفتی و در پاسخ `type` برابر `auth.sentCodeTypeApp` بود، هیچ خطایی رخ نداده — تلگرام **عمداً** SMS نفرستاد. این رایج‌ترین حالت است و ابزارهای سندر آن را به‌عنوان «ارسال شد» نشان می‌دهند.

### خطای جدیدی که باید بشناسی: ورود پولی
از لایه‌های اخیر، `auth.sendCode` می‌تواند `auth.sentCodePaymentRequired` برگرداند:

```
auth.sentCodePaymentRequired#f8827ebf store_product:string
                                     phone_code_hash:string
                                     support_email_address:string
                                     support_email_subject:string
                                     premium_days:int currency:string
                                     amount:long = auth.SentCode;
```

یعنی برای بعضی شماره‌ها/شرایط، تلگرام برای صدور کد **پول** می‌خواهد، و تا پرداخت نشود هیچ کدی (SMS یا غیره) صادر نمی‌شود. وضعیت با `auth.checkPaidAuth` (`phone_number` + `phone_code_hash` + `form_id`) پیگیری می‌شود.

---

## ۶. عیب‌یابی: کدام حالت را داری؟

```
پاسخ auth.sendCode را چاپ کن (فقط فیلد type و ok — نه phone_code_hash):

├─ ok=false, error=API_ID_PUBLISHED_FLOOD
│    → api_id مرده. علت شمارهٔ یک: ابزار عمومی از یک api_id مشترک استفاده می‌کرد
│      و تلگرام آن را مسدود کرد. هیچ راه دور زدنی وجود ندارد؛ ثبت اپ جدید لازم است
│      (و آن هم مسیر SMS نمی‌گیرد).
│
├─ ok=false, error=PHONE_NUMBER_FLOOD یا FLOOD_WAIT_%d
│    → محدودیت زمانی. با ۲۴ تا ۴۸ ساعت انتظار برمی‌گردد، ولی فقط برای پیام در اپ.
│
├─ ok=false, error=SMS_CODE_CREATE_FAILED
│    → سرور نتوانست کد SMS بسازد. یعنی همین‌جا تلگرام تصمیم گرفت SMS ندهد.
│      تلاش مجدد فایده ندارد؛ با ۴۰۶ و AUTH_RESTART به حلقه می‌افتی.
│
├─ ok=true, type=auth.sentCodeTypeApp
│    → هیچ خطایی نیست. تلگرام عمداً کد را در چت اپ گذاشت. SMS نمی‌آید.
│
├─ ok=true, type=auth.sentCodeTypeFragmentSms
│    → کد در fragment.com است. شمارهٔ تو از مسیر اپراتور رد نشده.
│
├─ ok=true, type=auth.sentCodeTypeFirebaseSms
│    → مسیر ممکن است SMS شود، ولی فقط اگر بتوانی Play Integrity / SafetyNet
│      را با امضای اپ رسمی پاس کنی. کلاینت غیررسمی نمی‌تواند.
│
└─ auth.sentCodePaymentRequired
     → کد پولی شده. تا پرداخت، هیچ کدی صادر نمی‌شود.
```

---

## ۷. تنها مسیر رسمی که واقعاً «کد به شماره» می‌فرستد

`Telegram Gateway API` — `gatewayapi.telegram.org`

هزینه: **۰.۰۱ دلار به‌ازای هر کد تحویل‌شده** (تلگرام می‌گوید تا ۵۰ برابر ارزان‌تر از SMS). کد به‌صورت پیام در تلگرام می‌رود، نه SMS اپراتور. اگر تا `ttl` تحویل نشود، هزینه برمی‌گردد.

اما دو قید که کار را برای «شمارهٔ دلخواه» تمام می‌کند — از FAQ رسمی خودِ تلگرام:

> "All phone numbers they use must be from users who **voluntarily shared their number** with the service in order to receive messages to their registered Telegram account."

> "Do my users need to opt-in to receive my messages? Yes. The registered phone numbers of Telegram users are always private — so users must **voluntarily opt-in**."

متدها: `checkSendAbility` → `sendVerificationMessage` → `checkVerificationStatus` ← `revokeVerificationMessage`.
فرمت شماره: E.164. `ttl` بین ۳۰ تا ۳۶۰۰ ثانیه. `code` خودت می‌تواند ۴ تا ۸ رقم عددی باشد. پیام به `+` خودت **رایگان** است (برای تست).

**این مسیر هم شمارهٔ دلخواه را پوشش نمی‌دهد.** فقط شماره‌ای که خودش اجازه داده.

---

## ۸. نتیجه

| پرسش | جواب |
|---|---|
| چرا سندر من دیگر SMS نمی‌فرستد؟ | تلگرام مسیر SMS/تماس را برای کلاینت‌های غیررسمی بست؛ `type` حالا `App` یا `FragmentSms` است |
| پارامتری برای اجبار به SMS هست؟ | نه. `CodeSettings` فقط «اجازه» دارد، نه «دستور» |
| با api_id جدید درست می‌شود؟ | کد در چت اپ می‌آید، نه SMS |
| با api_id اپ رسمی درست می‌شود؟ | نیاز به امضای اپ + Play Integrity — عملاً بسته |
| شمارهٔ ایرانی؟ | عمدتاً `FragmentSms` |
| آیا تلگرام این را برمی‌گرداند؟ | نه. جهت حرکت از ۲۰۲۳ به این سو یک‌طرفه بوده: بستن بیشتر، نه کمتر |
| تنها راه مجاز ارسال کد به شماره | Gateway API با opt-in صریح صاحب شماره |

---

## منابع

| منبع | آدرس |
|---|---|
| User Authorization (نقل‌قول کلیدی + CodeSettings + همهٔ SentCodeType) | `https://core.telegram.org/api/auth` |
| auth.sendCode (امضا + خطاهای مجاز) | `https://core.telegram.org/method/auth.sendCode` |
| auth.reportMissingCode («Official apps only») | `https://core.telegram.org/method/auth.reportMissingCode` |
| دیتابیس کامل خطاها (لایهٔ ۲۲۷) | `https://core.telegram.org/api/errors.json` |
| Error handling | `https://core.telegram.org/api/errors` |
| Fragment / شمارهٔ کلکسیونی | `https://core.telegram.org/api/fragment` |
| Telegram Gateway — معرفی و قیمت | `https://core.telegram.org/gateway` |
| Gateway API — مرجع کامل متدها | `https://core.telegram.org/gateway/api` |
| auth.checkPaidAuth (ورود پولی) | `https://core.telegram.org/method/auth.checkPaidAuth` |
| گزارش میدانی GramJS: کد دریافت نمی‌شود | `https://github.com/gram-js/gramjs/issues/546` |
| گزارش میدانی: `SMS_CODE_CREATE_FAILED` در زمان لاگین | `https://github.com/tellomi/Telegram/pull/80` |
| همان، با تحلیل مسیر خطا در `auth.sendCode` | `https://github.com/tellomi/Telegram/pull/163` |
