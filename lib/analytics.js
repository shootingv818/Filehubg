'use strict';

function clean(value, max = 250) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function first(value) {
  if (Array.isArray(value)) return clean(value[0]);
  return clean(value);
}

function firstMatch(text, patterns, fallback = 'نامشخص') {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].replace(/_/g, ' ');
  }
  return fallback;
}

function clientIp(req) {
  // Only trusted when TRUST_PROXY is explicitly enabled on the private server.
  if (process.env.TRUST_PROXY === '1') {
    const forwarded = first(req.headers['x-forwarded-for']);
    if (forwarded) return clean(forwarded.split(',')[0], 80);
  }
  return clean(req.ip || req.socket?.remoteAddress, 80);
}

function parseClientHints(req) {
  const raw = first(req.headers['sec-ch-ua']);
  const brands = [];
  for (const part of raw.split(',')) {
    const match = part.match(/"([^"]+)"\s*;\s*v="([^"]+)"/);
    if (match) brands.push({ brand: match[1], version: match[2] });
  }
  return {
    brands,
    mobile: first(req.headers['sec-ch-ua-mobile']) === '?1',
    platform: first(req.headers['sec-ch-ua-platform']),
    model: first(req.headers['sec-ch-ua-model']),
    platformVersion: first(req.headers['sec-ch-ua-platform-version']),
    fullVersion: first(req.headers['sec-ch-ua-full-version'])
  };
}

function parseVisitor(req) {
  const ua = first(req.headers['user-agent']) || 'User-Agent ارسال نشده';
  const hints = parseClientHints(req);
  const usefulBrands = hints.brands.filter((b) => !/not.?a.?brand|chromium/i.test(b.brand));
  const hintBrowser = usefulBrands.find((b) => /edg/i.test(b.brand))
    || usefulBrands.find((b) => /opr|opera/i.test(b.brand))
    || usefulBrands.find((b) => /chrome|safari|firefox|samsung/i.test(b.brand));

  let browser = 'مرورگر نامشخص';
  let browserVersion = '';
  if (hintBrowser) {
    browser = /edg/i.test(hintBrowser.brand) ? 'Microsoft Edge'
      : /opr|opera/i.test(hintBrowser.brand) ? 'Opera'
        : /samsung/i.test(hintBrowser.brand) ? 'Samsung Internet'
          : /chrome/i.test(hintBrowser.brand) ? 'Google Chrome'
            : /firefox/i.test(hintBrowser.brand) ? 'Firefox' : hintBrowser.brand;
    browserVersion = hints.fullVersion || hintBrowser.version;
  } else if (/SamsungBrowser\//i.test(ua)) {
    browser = 'Samsung Internet'; browserVersion = firstMatch(ua, [/SamsungBrowser\/([\d.]+)/i], '');
  } else if (/EdgA?\//i.test(ua)) {
    browser = 'Microsoft Edge'; browserVersion = firstMatch(ua, [/EdgA?\/([\d.]+)/i], '');
  } else if (/OPR\/|Opera Mini/i.test(ua)) {
    browser = 'Opera'; browserVersion = firstMatch(ua, [/(?:OPR|Version)\/([\d.]+)/i], '');
  } else if (/Firefox\/|FxiOS\//i.test(ua)) {
    browser = 'Firefox'; browserVersion = firstMatch(ua, [/(?:Firefox|FxiOS)\/([\d.]+)/i], '');
  } else if (/CriOS\//i.test(ua)) {
    browser = 'Chrome (iOS)'; browserVersion = firstMatch(ua, [/CriOS\/([\d.]+)/i], '');
  } else if (/Chrome\//i.test(ua)) {
    browser = 'Google Chrome'; browserVersion = firstMatch(ua, [/Chrome\/([\d.]+)/i], '');
  } else if (/Safari\//i.test(ua)) {
    browser = 'Safari'; browserVersion = firstMatch(ua, [/Version\/([\d.]+)/i], '');
  } else if (/curl\//i.test(ua)) {
    browser = 'curl'; browserVersion = firstMatch(ua, [/curl\/([\d.]+)/i], '');
  }

  let os = 'سیستم‌عامل نامشخص';
  let osVersion = '';
  if (/Windows NT/i.test(ua)) {
    os = 'Windows';
    const nt = firstMatch(ua, [/Windows NT ([\d.]+)/i], '');
    osVersion = ({ '10.0': '10 / 11', '6.3': '8.1', '6.2': '8', '6.1': '7' })[nt] || nt;
  } else if (/Android/i.test(ua)) {
    os = 'Android'; osVersion = firstMatch(ua, [/Android ([\d.]+)/i], '');
  } else if (/iPhone|iPad|iPod/i.test(ua) || (hints.platform === 'macOS' && hints.mobile)) {
    os = /iPad/i.test(ua) ? 'iPadOS' : 'iOS';
    osVersion = firstMatch(ua, [/OS ([\d_]+)/i], '');
  } else if (/Mac OS X/i.test(ua)) {
    os = 'macOS'; osVersion = firstMatch(ua, [/Mac OS X ([\d_]+)/i], '');
  } else if (/CrOS/i.test(ua)) {
    os = 'ChromeOS';
  } else if (/Linux/i.test(ua)) {
    os = 'Linux';
  }
  if (hints.platform) {
    os = hints.platform;
    if (hints.platformVersion && hints.platformVersion !== '""') osVersion = hints.platformVersion;
  }

  const mobileUa = /Mobile|iPhone|iPod|Android.*Mobile|Windows Phone|Opera Mini/i.test(ua);
  const tabletUa = /iPad|Tablet|Android(?!.*Mobile)/i.test(ua);
  const botUa = /bot|crawler|spider|preview|facebookexternalhit|whatsapp|telegrambot/i.test(ua);
  let deviceType = 'دسکتاپ';
  if (botUa) deviceType = 'ربات / پیش‌نمایش';
  else if (tabletUa) deviceType = 'تبلت';
  else if (mobileUa || hints.mobile) deviceType = 'موبایل';

  let model = hints.model && hints.model !== '""' ? hints.model : '';
  if (!model) model = firstMatch(ua, [/iPhone|iPad|iPod/i], '');
  if (!model && /Android/i.test(ua)) {
    const match = ua.match(/Android [^;)]+;\s*(?:[a-z]{2}(?:-[A-Z]{2})?;\s*)?([^;)]+)(?:\s+Build\/[^;)]+)?[;)]/i);
    if (match && !/^(wv|mobile|tablet)$/i.test(match[1].trim())) model = match[1].trim();
  }
  if (!model) model = deviceType === 'دسکتاپ' ? 'رایانه / لپ‌تاپ' : 'مدل اعلام نشده';

  return {
    ip: clientIp(req),
    userAgent: ua,
    browser,
    browserVersion: clean(browserVersion, 40),
    browserLabel: clean(browser + (browserVersion ? ' ' + browserVersion : ''), 100),
    os: clean(os, 50),
    osVersion: clean(osVersion, 40),
    osLabel: clean(os + (osVersion ? ' ' + osVersion : ''), 100),
    deviceType,
    deviceModel: clean(model, 120),
    isMobile: deviceType === 'موبایل' || deviceType === 'تبلت',
    language: first(req.headers['accept-language']) || 'اعلام نشده',
    referrer: first(req.headers.referer) || 'مستقیم / بدون ارجاع',
    // Best-effort request hints. These are client-provided, not verified hardware data.
    connection: first(req.headers['sec-ch-downlink']) ? `${first(req.headers['sec-ch-downlink'])} Mbps` : 'اعلام نشده',
    visitorId: first(req.headers['x-visitor-id']) || 'ارسال نشده',
    screen: first(req.headers['x-client-screen']) || 'دریافت نشده',
    viewport: first(req.headers['x-client-viewport']) || 'دریافت نشده',
    timezone: first(req.headers['x-client-timezone']) || 'دریافت نشده',
    platformDetail: first(req.headers['x-client-platform']) || 'دریافت نشده',
    cores: first(req.headers['x-client-cores']) || 'دریافت نشده',
    memory: first(req.headers['x-client-memory']) || 'دریافت نشده',
    touch: first(req.headers['x-client-touch']) || 'دریافت نشده'
  };
}

module.exports = { parseVisitor };
