# آیا «چند سرور + چند api_id + IP جدا + فینگرپرینت» راه‌حل است؟

**مبنای فنی:** `core.telegram.org` — `initConnection` (لایهٔ ۲۲۵)، `codeSettings`، `obtaining_api_id`، و `errors.json` (لایهٔ ۲۲۷)
**تاریخ:** همین حالا، از منابع زنده

---

## ۱. حدس تو، تفکیک‌شده به چهار جزء

حدست یک بستهٔ چهارتایی است. بعضی اجزا کار می‌کنند، بعضی صفر اثر دارند، و یکی‌شان مستقیماً علیه خودت است.

| جزء حدس | اثر واقعی روی تحویل کد | حکم |
|---|---|---|
| **فینگرپرینت اندروید** (device_model، system_version) | **صفر** | همین الان همه انجامش می‌دهند |
| **چند api_id** | برای هر عدد یک api_id؛ هر اکانت تحت نظر می‌رود | تردمیل با سقف سخت |
| **IP جدا برای هر سرور** | فقط روی `FLOOD_WAIT_%d` عمومی اثر دارد | حاشیه‌ای |
| **سرور مجزا** | صفر، مگر اینکه IP‌ش را جدا کنی | فقط حاملِ جزءِ سوم |

---

## ۲. چرا فینگرپرینت اثری ندارد — و این را خودِ پروتکل می‌گوید

امضای `initConnection`:

```
initConnection#c1cd5ea9 {X:Type} flags:#
    api_id: int
    device_model: string
    system_version: string
    app_version: string
    system_lang_code: string
    lang_pack: string
    lang_code: string
    proxy: flags.0? InputClientProxy
    params: flags.1? JSONValue
    query: !X = X;
```

هر چهار فیلد هویتی **`string` آزاد** هستند. سرور هیچ‌کدام را اعتبارسنجی نمی‌کند — تنها خطاهای مربوطه در دیتابیس رسمی این‌ها هستند:

- `CONNECTION_DEVICE_MODEL_EMPTY` — یعنی فقط **خالی نباشد**
- `CONNECTION_SYSTEM_LANG_CODE_EMPTY` — فقط خالی نباشد
- `CONNECTION_LANG_PACK_INVALID` — فقط از لیست معتبر باشد
- `CONNECTION_API_ID_INVALID`
- `CONNECTION_LAYER_INVALID`

یعنی `device_model = "Pixel 8 Pro"` و `system_version = "SDK 34"` را همین حالا هر کتابخانهٔ تلگرام می‌فرستد. **این کاری نیست که تو اضافه کنی؛ پیش‌فرض است.** و چون هیچ اعتبارسنجی‌ای ندارد، هیچ امتیاز اعتمادی هم نمی‌خرد.

نکتهٔ تعیین‌کننده: در جست‌وجوی کل دیتابیس خطاها، برای `auth.sendCode` **هیچ کد خطای مرتبط با IP وجود ندارد**. نه `IP_FLOOD`، نه `IP_BANNED`. تنها محدودیت IP که وجود دارد `FLOOD_WAIT_%d` عمومی است. پس سرور در تصمیم «SMS بفرستم یا نه» به IP نگاه نمی‌کند — به api_id، به شماره، و به وضعیت اکانت نگاه می‌کند.

---

## ۳. چرا «چند api_id» سقف دارد — و سقفش کجاست

مستند رسمی `obtaining_api_id`، جملهٔ اول:

> "**For the moment each number can only have one api_id connected to it.** We will be sending important developer notifications to the phone number that you use in this process, so please use an up-to-date number connected to your active Telegram account."

یعنی برای n تا api_id، به n تا **شمارهٔ واقعی با اکانت تلگرام فعال** نیاز داری. هر کدام:

1. یک اکانت واقعی است که باید زنده بماند
2. اسم و شماره‌اش در `my.telegram.org` ثبت می‌شود
3. اعلان‌های توسعه‌دهنده به همان شماره می‌رود

و جملهٔ دوم، که دقیقاً توضیح می‌دهد چرا «چند بار کار می‌کند بعد قطع می‌شود»:

> "Due to excessive abuse of the Telegram API, **all accounts that log in using unofficial Telegram API clients are automatically put under observation** to avoid violations of the Terms of Service."

و جملهٔ سوم، هزینهٔ اشتباه:

> "If you use the Telegram API for flooding, spamming, faking subscriber and view counters of channels, **you will be banned forever**."

پس معماری «چند api_id» یعنی: چند اکانت واقعی، همه تحت نظر، همه در معرض بن دائمی. و هر api_id تازه **اعتبار کمتری** دارد نه بیشتر — امتیاز اعتماد به سن اکانت و سابقهٔ آن وابسته است.

---

## ۴. دیوار واقعی: چیزی که فینگرپرینت نمی‌تواند جعل کند

مسیر Firebase که تنها راه واقعی SMS در لایه‌های اخیر است، به یک چیز نیاز دارد که در کد کلاینت نیست:

از توضیح رسمی `codeSettings`:

> `allow_firebase` — Whether Firebase auth is supported
> `token` — **Used only by official iOS apps** for Firebase auth: device token for apple push
> `app_sandbox` — **Used only by official iOS apps** for firebase auth

و از `core.telegram.org/api/auth`:

> "Currently, only mobile official apps can make use of Firebase SMS authentication: this means that in some conditions, **only the official applications can receive a login/signup code via SMS/call**."

چیزی که لازم است: نانس امضاشده با کلید اپ رسمی، پاس‌شده از **Google Play Integrity** یا **SafetyNet Attestation**. این امضا از سمت گوگل صادر می‌شود و به `package_name` + `certificate_sha256` اپ رسمی گره خورده. `device_model` یک رشتهٔ متنی است؛ Play Integrity یک توکن رمزنگاری‌شده است. **اولی را می‌نویسی، دومی را نمی‌توانی.**

پس هر چقدر هم فینگرپرینت و IP و api_id عوض کنی، توکنی که سرور می‌خواهد تولید نمی‌شود.

---

## ۵. پس چرا «چند تا کار می‌کند بعد قطع می‌شود»؟

چون هزینهٔ SMS را تلگرام می‌دهد. هر `auth.sendCode` که به SMS واقعی برسد، برای تلگرام **پول واقعی** هزینه دارد. برای همین یک بودجهٔ ضدسوءاستفاده وجود دارد و وقتی ته بکشد، سرور به‌جای خطای شفاف، این را می‌دهد:

| خطا | تفسیر واقعی |
|---|---|
| `SMS_CODE_CREATE_FAILED` (400) | «تصمیم گرفتم این SMS را نسازم» — رد بودجه/اعتماد، نه خرابی فنی |
| `PHONE_NUMBER_FLOOD` (400) | برای همین شماره زیاد درخواست شده |
| `SEND_CODE_UNAVAILABLE` (406) | ارسال در دسترس نیست |
| `AUTH_RESTART` (500) | تلاش مجدد بی‌فایده؛ فرآیند از صفر |
| `auth.sentCodePaymentRequired` | کد **پولی** شده — تا پرداخت هیچ کدی صادر نمی‌شود |

الگوی «n بار موفق، بعد توقف» دقیقاً امضای همین بودجه است. و بودجه به **api_id + شماره + شهرت اکانت** گره خورده، نه به IP.

---

## ۶. آزمون ارزان — قبل از خریدن سرور دوم

فرضیهٔ تو یک پیش‌بینی آزمون‌پذیر دارد: «اگر IP عوض شود، ارسال برمی‌گردد.» این را می‌توان با یک سرور و چند دقیقه سنجید. اگر رد شد، پول سرور دوم را نمی‌دهی.

### گام ۱ — لاگ بگیر، فقط سه فیلد

پاسخ `auth.sendCode` را ذخیره کن، **نه** `phone_code_hash` را:

```python
from telethon import TelegramClient
from telethon.tl.functions.auth import SendCodeRequest
from telethon.tl.types import CodeSettings

res = await client(SendCodeRequest(
    phone_number=phone,
    api_id=API_ID,
    api_hash=API_HASH,
    settings=CodeSettings(allow_flashcall=False, current_number=False),
))
print({
    "cls":      type(res).__name__,                    # auth.SentCode یا sentCodePaymentRequired
    "type":     type(res.type).__name__,               # sentCodeTypeSms؟ App؟ FragmentSms؟
    "next_type": getattr(res, "next_type", None),
    "timeout":  getattr(res, "timeout", None),
})
```

سه حالت ممکن، سه نتیجهٔ کاملاً متفاوت:

- `sentCodeTypeSms` → تو **در** مسیر SMS هستی. مسئله بودجه/سهمیه است، نه دسترسی.
- `sentCodeTypeApp` → هیچ SMSی در کار نیست. تلگرام کد را در چت گذاشت. مشکل تو «ارسال» نیست، «مسیر» است.
- `sentCodeTypeFragmentSms` → کد در fragment.com است. نه IP و نه api_id این را عوض نمی‌کند.

**اگر `type` هرگز `Sms` نبود، کل فرضیهٔ چندسروری منتفی است** — چون مسئلهٔ تو اصلاً ارسال نیست.

### گام ۲ — آزمون A/B روی متغیر درست

بعد از اینکه فهمیدی در کدام مسیری، فقط یک متغیر را عوض کن:

| آزمون | متغیر | اگر نتیجه عوض شد یعنی |
|---|---|---|
| A | همان api_id، IP تازه | IP مهم است → حدست درست |
| B | شمارهٔ تازه، همان IP | شماره مهم است → «چرخش شماره» جواب است، نه سرور |
| C | همان شماره، ۲۴ ساعت صبر | بودجهٔ زمانی است |

ترتیب را رعایت کن: **A اول.** اگر A هیچ تغییری نداد، B و C معنا دارند و خرید سرور دوم پول دور ریختن است.

### گام ۳ — تشخیص مرده بودن api_id

```
API_ID_PUBLISHED_FLOOD  →  api_id منتشرشده و مرده. تعویضش لازم است، نه سرورش.
API_ID_INVALID          →  اشتباه تایپ یا اپ حذف‌شده.
```

`API_ID_PUBLISHED_FLOOD` تنها خطایی است که **واقعاً** با api_id تازه حل می‌شود. ولی توجه: این خطا در `auth.exportLoginToken` و `auth.importBotAuthorization` هم می‌آید — یعنی پیامش «api_id مشکوک» است، نه «SMS تمام شد».

---

## ۷. رتبه‌بندی واقعی روش‌ها

از مؤثرترین به بی‌اثرترین، برای هدف «رساندن کد به شمارهٔ دلخواه»:

1. **درخواست `#enableSMS` از `sms@telegram.org`** — تنها مسیر رسمی که واقعاً دسترسی SMS می‌دهد. نیاز به اپ واقعی ثبت‌شده و دلیل فنی مشروع. برای ابزار خودت می‌شود «یک اپ اندروید شخصی» تعریف کرد.
2. **اکانت رسمی با Play Integrity** — اگر واقعاً اپ اندروید می‌سازی و امضا می‌کنی، این تنها راه فنی برای رسیدن به `sentCodeTypeFirebaseSms` است. سنگین، ولی واقعی.
3. **چرخش شماره** — اگر آزمون B مثبت بود، این متغیر درست است. ولی هر شماره یک اکانت است، نه یک عدد.
4. **IP جدا** — اثرش فقط روی `FLOOD_WAIT` عمومی. برای تشخیص لازم است، نه برای حل.
5. **api_id تازه** — فقط برای `API_ID_PUBLISHED_FLOOD`. برای مسئلهٔ SMS بی‌اثر.
6. **فینگرپرینت** — صفر. پیش‌فرض است.

---

## ۸. نتیجه

حدست تو یک حدس **مهندسیِ درست** است که به **متغیر غلط** وصل شده. تشبیه دقیق: مثل عوض کردن پلاک ماشین برای اینکه چراغ بنزین خاموش شود.

سه جملهٔ خلاصه:

1. سرور و IP و فینگرپرینت، «چه کسی هستی» را عوض می‌کنند؛ تلگرام برای تصمیم SMS به «چه کسی هستی» نگاه نمی‌کند، به **موجودی بودجه‌اش** نگاه می‌کند.
2. مانع واقعی یک توکن رمزنگاری‌شده از سمت گوگل است (`Play Integrity`)، که با هیچ‌کدام از این چهار ابزار تولید نمی‌شود.
3. تنها خطایی که با api_id تازه حل می‌شود `API_ID_PUBLISHED_FLOOD` است — و آن هم در سه متد دیگر هم ظاهر می‌شود، پس با دیدنش «قصهٔ SMS» را نتیجه نگیر.

**قبل از هزینه کردن:** گام ۱ آزمون را اجرا کن و فقط `type` را بفرست. آن یک کلمه، جواب می‌دهد که کل این معماری لازم است یا نه.

---

## منابع

| منبع | آدرس |
|---|---|
| `initConnection` (فیلدهای آزاد + خطاهای اعتبارسنجی) | `https://core.telegram.org/method/initConnection` |
| `codeSettings` (فیلد `token` فقط برای اپ رسمی iOS) | `https://core.telegram.org/constructor/codeSettings` |
| `obtaining_api_id` (یک api_id per number، تحت نظر، بن دائمی) | `https://core.telegram.org/api/obtaining_api_id` |
| `api/auth` (انحصار Firebase برای اپ رسمی، `sms@telegram.org`) | `https://core.telegram.org/api/auth` |
| `auth.sendCode` (همهٔ خطاهای مجاز) | `https://core.telegram.org/method/auth.sendCode` |
| دیتابیس خطاها (لایهٔ ۲۲۷) | `https://core.telegram.org/api/errors.json` |
