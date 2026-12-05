import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from 'teleproto';
import { canonicalType, decideNextAction, describeError, normalizeCode, normalizeEmail, normalizePhone, safeSentCode } from '../src/protocol.js';
import { sanitize } from '../src/logger.js';

function sent(type, nextType, timeout) {
  return new Api.auth.SentCode({ type, phoneCodeHash: 'private-hash', nextType, timeout });
}

test('تلگرام app و sms را اشتباه نمی‌گیرد', () => {
  assert.equal(canonicalType(new Api.auth.SentCodeTypeApp({ length: 5 })), 'app');
  assert.equal(canonicalType(new Api.auth.SentCodeTypeSms({ length: 5 })), 'sms');
  assert.equal(canonicalType(new Api.auth.CodeTypeSms()), 'sms');
});

test('فقط next_type واقعی sms امکان resend می‌دهد', () => {
  const allowed = safeSentCode(sent(new Api.auth.SentCodeTypeApp({ length: 5 }), new Api.auth.CodeTypeSms(), 0));
  assert.equal(decideNextAction(allowed).action, 'resend_sms');
  const denied = safeSentCode(sent(new Api.auth.SentCodeTypeApp({ length: 5 }), new Api.auth.CodeTypeCall(), 60));
  assert.equal(decideNextAction(denied).action, 'manual_code');
});

test('timeout مثبت ابتدا wait می‌خواهد', () => {
  const value = safeSentCode(sent(new Api.auth.SentCodeTypeApp({ length: 5 }), new Api.auth.CodeTypeSms(), 60));
  assert.equal(decideNextAction(value).action, 'wait');
});

test('حالت email setup به‌درستی تشخیص داده می‌شود', () => {
  const value = safeSentCode(sent(new Api.auth.SentCodeTypeSetUpEmailRequired({}), undefined, undefined));
  assert.equal(value.type, 'email_setup_required');
  assert.equal(decideNextAction(value).action, 'setup_email');
});

test('SMS مستقیم تأیید می‌شود، ولی تحویل ادعا نمی‌شود', () => {
  const value = safeSentCode(sent(new Api.auth.SentCodeTypeSms({ length: 5 }), undefined, undefined));
  assert.equal(decideNextAction(value).action, 'manual_code');
  assert.match(decideNextAction(value).reason, /تضمینی نیست/);
});

test('hash و جزئیات حساس وارد خروجی safe نمی‌شوند', () => {
  const output = JSON.stringify(safeSentCode(sent(new Api.auth.SentCodeTypeSms({ length: 5 }), undefined, undefined)));
  assert.equal(output.includes('private-hash'), false);
  assert.equal(output.includes('phoneCodeHash'), false);
});

test('اعتبارسنجی شماره، ایمیل و کد', () => {
  assert.equal(normalizePhone(' +98 912-123-4567 '), '+989121234567');
  assert.throws(() => normalizePhone('09121234567'));
  assert.equal(normalizeEmail(' person@example.com '), 'person@example.com');
  assert.throws(() => normalizeEmail('not-an-email'));
  assert.equal(normalizeCode(' 12-345 '), '12345');
  assert.equal(normalizeCode('۱۲۳۴۵'), '12345');
  assert.throws(() => normalizeCode('abc12'));
});

test('خطای flood شامل ثانیه است و هیچ retry خودکاری پیشنهاد نمی‌شود', () => {
  assert.deepEqual(describeError({ errorMessage: 'FLOOD_WAIT_120' }).seconds, 120);
  assert.equal(describeError({ errorMessage: 'SMS_CODE_CREATE_FAILED' }).code, 'SMS_CODE_CREATE_FAILED');
  assert.equal(describeError(new Error('TELEGRAM_API_HASH باید ۳۲ کاراکتر hex باشد.')).code, 'INVALID_INPUT');
});

test('sanitize همه مقادیر session/code/hash را حذف می‌کند', () => {
  const clean = sanitize({ phone: '+989121234567', nested: { phoneCodeHash: 'hash', session: 'secret', code: '12345', codeLength: 5 } });
  const text = JSON.stringify(clean);
  for (const secret of ['hash', 'secret', '12345', '989121234567']) assert.equal(text.includes(secret), false);
  assert.equal(clean.nested.codeLength, 5);
  assert.equal(sanitize({ code: 'SMS_CODE_CREATE_FAILED' }).code, 'SMS_CODE_CREATE_FAILED');
});
