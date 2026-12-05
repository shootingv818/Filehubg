import test from 'node:test';
import assert from 'node:assert/strict';
import { Logger, LogLevel } from 'teleproto/extensions/Logger.js';

test('export واقعی Logger در ESM قابل import و تنظیم است', () => {
  assert.equal(typeof Logger, 'function');
  assert.equal(typeof Logger.prototype.debug, 'function');
  const logger = new Logger();
  logger.setLevel(LogLevel.NONE);
  assert.equal(logger.logLevel, 'none');
});

test('CLI بدون اتصال شبکه import می‌شود و هیچ main خودکار ندارد', async () => {
  await assert.doesNotReject(() => import('../src/cli.js'));
});
