import fs from 'node:fs';
import path from 'node:path';
import { maskEmail, maskPhone } from './protocol.js';

const SECRET_KEYS = /(phone_?code_?hash|api_?hash|session|phone_?code$|emailVerification|password|nonce|token)/i;

export function sanitize(value, depth = 0) {
  if (depth > 5) return '[حداکثر عمق]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.test(key) || (key === 'code' && /^\d{4,12}$/.test(String(item)))) output[key] = '[حذف‌شده]';
    else if (key === 'phone' || key === 'phoneNumber') output[key] = maskPhone(item);
    else if (key.toLowerCase().includes('email') && key !== 'emailPattern') output[key] = maskEmail(item);
    else output[key] = sanitize(item, depth + 1);
  }
  return output;
}

export class SafeLogger {
  constructor(directory, { consoleOutput = console } = {}) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = path.join(directory, `${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
    fs.writeFileSync(this.file, '', { mode: 0o600, flag: 'wx' });
    this.console = consoleOutput;
    this.counter = 0;
  }

  write(level, step, data = {}) {
    const event = sanitize({ time: new Date().toISOString(), sequence: ++this.counter, level, step, ...data });
    fs.appendFileSync(this.file, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    const line = `[${String(event.sequence).padStart(2, '0')}] ${step}: ${data.message || data.reason || ''}`.trim();
    if (level === 'error') this.console.error(line);
    else this.console.log(line);
    if (Object.keys(data).length) this.console.log(JSON.stringify(event, null, 2));
  }

  info(step, data) { this.write('info', step, data); }
  warn(step, data) { this.write('warn', step, data); }
  error(step, data) { this.write('error', step, data); }
}
