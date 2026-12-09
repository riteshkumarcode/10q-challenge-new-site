// ==============================================================================
// 10Q CHALLENGE — UUIDv7 generator for permanent identities (Phase 3.1B design; RFC 9562 §5.7)
//
// Layout: 48-bit Unix epoch milliseconds | version 7 | 12-bit sequence | variant 10 | 62 random bits.
// A per-process monotonic sequence keeps IDs created in the same millisecond strictly increasing;
// the random tail (crypto.randomBytes) makes cross-process collisions negligible. Time-ordered IDs
// keep PostgreSQL B-tree indexes compact. Not wired into the application yet (design only).
// ==============================================================================
'use strict';
const crypto = require('crypto');

let lastMs = -1;
let seq = 0;

function uuidv7(nowMs = Date.now()) {
  let ms = nowMs;
  if (ms <= lastMs) {
    ms = lastMs;
    seq = (seq + 1) & 0xfff;
    if (seq === 0) ms = ++lastMs; // 4096 IDs in one millisecond: borrow the next millisecond
  } else {
    seq = crypto.randomBytes(2).readUInt16BE(0) & 0x3ff; // random start, leaves headroom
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

const UUIDV7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isUuidV7 = (v) => typeof v === 'string' && UUIDV7_RE.test(v);
const uuidV7Timestamp = (v) => parseInt(v.replace(/-/g, '').slice(0, 12), 16);

module.exports = { uuidv7, isUuidV7, uuidV7Timestamp };
