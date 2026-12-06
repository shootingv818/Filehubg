import test from 'node:test';
import assert from 'node:assert/strict';
import { Logger, LogLevel } from 'teleproto/extensions/Logger.js';
import { TelegramClient } from 'teleproto';
import { StringSession } from 'teleproto/sessions';

test('export واقعی Logger در ESM قابل import و تنظیم است', () => {
  assert.equal(typeof Logger, 'function');
  assert.equal(typeof Logger.prototype.debug, 'function');
  const logger = new Logger();
  logger.setLevel(LogLevel.NONE);
  assert.equal(logger.logLevel, 'none');
});

test('ساخت TelegramClient با پروفایل Android و خاموش‌کردن لاگ بدون اتصال', () => {
  const client = new TelegramClient(new StringSession(''), 6, 'eb06d4abfb49dc3eeb1aeb98ae0f581e', {
    deviceModel: 'Samsung SM-G991B', systemVersion: '14', appVersion: '10.9.1', langCode: 'en', systemLangCode: 'en-US',
  });
  assert.equal(typeof client.setLogLevel, 'function');
  client.setLogLevel('none');
  assert.equal(client._initRequest?.deviceModel, 'Samsung SM-G991B');
  assert.equal(client._initRequest?.systemVersion, '14');
  assert.equal(client._initRequest?.appVersion, '10.9.1');
});

test('CLI بدون اتصال شبکه import می‌شود و هیچ main خودکار ندارد', async () => {
  await assert.doesNotReject(() => import('../src/cli.js'));
});
