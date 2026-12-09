// UUIDv7 (RFC 9562 §5.7) — TypeScript port of scripts/lib/uuidv7.js (Phase 3.1B design).
// 48-bit Unix ms | version 7 | 12-bit monotonic sequence | variant 10 | random tail.
import crypto from 'crypto';

let lastMs = -1;
let seq = 0;

export function uuidv7(nowMs = Date.now()): string {
  let ms = nowMs;
  if (ms <= lastMs) {
    ms = lastMs;
    seq = (seq + 1) & 0xfff;
    if (seq === 0) ms = ++lastMs;
  } else {
    seq = crypto.randomBytes(2).readUInt16BE(0) & 0x3ff;
  }
  lastMs = ms;
  const b = crypto.randomBytes(16);
  b.writeUIntBE(ms, 0, 6);
  b[6] = 0x70 | ((seq >> 8) & 0x0f);
  b[7] = seq & 0xff;
  b[8] = 0x80 | (b[8] & 0x3f);
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const UUIDV7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isUuidV7 = (v: unknown): v is string => typeof v === 'string' && UUIDV7_RE.test(v);
