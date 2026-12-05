import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { maskEmail, maskPhone } from './protocol.js';

const SECRET_KEYS = /(phone_?code_?hash|api_?hash|session|phone_?code$|emailVerification|password|nonce|token|auth_?key)/i;

export function fingerprint(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}

export function rpcObject(value, depth = 0) {
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { byteLength: value.byteLength, sha256: fingerprint(value) };
  if (typeof value !== 'object') return String(value);
  if (depth > 8) return '[حداکثر عمق]';
  if (Array.isArray(value)) return value.map((item) => rpcObject(item, depth + 1));
  const output = {};
  if (value.className || value.constructor?.name) output.constructor = value.className || value.constructor.name;
  for (const [key, item] of Object.entries(value)) {
    if (/phone_?code_?hash/i.test(key)) {
      output[key] = { type: typeof item, length: item?.length, sha256: fingerprint(item), prefix: item?.slice(0, 4), suffix: item?.slice(-4) };
    } else if (key === 'phoneNumber' || key === 'phone') output[key] = maskPhone(item);
    else if (key === 'email' || (key.toLowerCase().includes('email') && key !== 'emailPattern')) output[key] = maskEmail(item);
    else if (key === 'phoneCode' || (key === 'code' && /^\d{4,12}$/.test(String(item)))) output[key] = '[کد حذف شد]';
    else if (SECRET_KEYS.test(key)) output[key] = '[حذف‌شده]';
    else output[key] = rpcObject(item, depth + 1);
  }
  return output;
}

export function errorDetails(error) {
  if (!error || typeof error !== 'object') return { message: String(error) };
  const output = {};
  for (const key of ['constructorName', 'className', 'name', 'message', 'errorMessage', 'code', 'seconds', 'stack']) {
    const value = key === 'constructorName' ? error.constructor?.name : error[key];
    if (value !== undefined) output[key] = value;
  }
  if (error.rpcError) output.rpcError = rpcObject(error.rpcError);
  for (const key of Object.keys(error)) {
    if (!(key in output)) output[key] = rpcObject(error[key]);
  }
  return output;
}

export function sanitize(value, depth = 0) {
  if (depth > 12) return '[حداکثر عمق]';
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
    const name = new Date().toISOString().replace(/[:.]/g, '-');
    this.file = path.join(directory, `${name}.jsonl`);
    this.rpcFile = path.join(directory, `${name}.rpc.jsonl`);
    fs.writeFileSync(this.file, '', { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(this.rpcFile, '', { mode: 0o600, flag: 'wx' });
    this.console = consoleOutput;
    this.counter = 0;
  }

  write(level, step, data = {}, file = this.file) {
    const event = sanitize({ time: new Date().toISOString(), sequence: ++this.counter, level, step, ...data });
    fs.appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    this.console.log(`[${String(event.sequence).padStart(2, '0')}] ${step}${file === this.rpcFile ? ` (${data.method || ''} ${data.event || ''})` : ''}: ${data.message || ''}`);
    if (Object.keys(data).length && file !== this.rpcFile) this.console.log(JSON.stringify(event, null, 2));
  }

  rpc(data) { this.write('info', 'RPC', data, this.rpcFile); }
  info(step, data) { this.write('info', step, data); }
  warn(step, data) { this.write('warn', step, data); }
  error(step, data) { this.write('error', step, data); }
}
