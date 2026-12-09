#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PUBLIC WEBSITE: CONTACT ENQUIRY TESTS (isolated)
// Exercises the REAL app/api/contact/route.ts and app/api/admin/enquiries/route.ts
// (via jiti) with a disposable PGlite content DB and a disposable SQLite rate-limit DB
// inside a fresh OS temp root. Never touches repository databases. Deletes the root.
//
// Usage: node scripts/test-contact-enquiry-mw.js
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const frontendDir = path.resolve(__dirname, '..', 'frontend');

if (!process.env.MW_CHILD) {
  const root = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), '10q-mw-contact-'));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(DATABASE_URL|DATA_STORE_DIR|CONTENT_DATA_STORE_DIR|TEST_|ALLOW_PGLITE)/.test(k)) delete env[k];
  Object.assign(env, {
    MW_CHILD: '1', NODE_ENV: 'test', DATA_STORE_DIR: path.join(root, 'data_store'),
    // R6 fixture: simulate one trusted reverse proxy (as in production) so per-client X-Forwarded-For
    // addresses identify distinct clients; without it forwarding headers are ignored by design.
    TRUST_PROXY_HOPS: '1',
    TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: root, TEST_SQLITE_PATH: path.join(root, 'auth.db'),
  });
  fs.mkdirSync(env.DATA_STORE_DIR, { recursive: true });
  console.log('10Q public website — contact enquiry tests (isolated)');
  const r = spawnSync(process.execPath, [__filename], { cwd: frontendDir, env, stdio: 'inherit', timeout: 300000 });
  let removed = false;
  try { fs.rmSync(root, { recursive: true, force: true }); removed = !fs.existsSync(root); } catch {}
  console.log(`Disposable root removed: ${removed}`);
  process.exit(r.status === 0 && removed ? 0 : 1);
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`  PASS  ${m}`); } else { fail++; console.log(`  FAIL  ${m}`); } };

// jiti on Windows: share one module instance per file (see test-payu-security-p22.js).
const Module = require('module');
const slots = new Map();
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p); continue; }
    if (!/\.(ts|tsx)$/.test(e.name)) continue;
    for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
  }
})(path.join(frontendDir, 'lib'));

(async () => {
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
  const load = (rel) => jiti.import(path.join(frontendDir, rel));
  const { NextRequest } = await load('node_modules/next/server.js');
  const contact = await load('app/api/contact/route.ts');
  const admin = await load('app/api/admin/enquiries/route.ts');
  const { getContentDb, closeContentDb } = await load('lib/content/db.ts');

  let ipSeq = 10;
  const post = (body, { origin = 'http://localhost:3000', ip, raw } = {}) => contact.POST(new NextRequest('http://localhost:3000/api/contact', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), 'x-real-ip': ip || `203.0.113.${ipSeq++}`, referer: 'http://localhost:3000/contact' },
    body: raw !== undefined ? raw : JSON.stringify(body),
  }));
  const good = (over = {}) => ({ name: 'Test Student', email: `student${Math.random().toString(36).slice(2, 8)}@example.com`, phone: '+91 90000 00000', topic: 'BITSAT', message: 'I would like to know more about the BITSAT course batches.', consent: true, website: '', elapsedMs: 5000, ...over });
  const count = async () => Number((await (await getContentDb()).query('SELECT COUNT(*)::int AS n FROM content.contact_enquiries')).rows[0].n);

  try {
    const r1 = await post(good());
    const j1 = await r1.json();
    ok(r1.status === 201 && j1.success && /^ENQ-\d{8}-[0-9A-F]{6}$/.test(j1.reference), `valid enquiry -> 201 with reference (${j1.reference})`);
    ok(!/email (has been )?sent|we emailed/i.test(JSON.stringify(j1)), 'response does not claim an email was sent');
    const db = await getContentDb();
    const row = (await db.query('SELECT * FROM content.contact_enquiries WHERE reference = $1', [j1.reference])).rows[0];
    ok(row && row.name === 'Test Student' && row.topic === 'BITSAT' && row.status === 'NEW' && row.source_path === '/contact', 'enquiry persisted with all fields');
    ok(row && /^[0-9a-f]{64}$/.test(row.ip_hash) && !String(row.ip_hash).includes('203.0.113'), 'client IP stored only as a salted hash');

    const before = await count();
    const v = await post(good({ name: 'A', email: 'not-an-email', message: 'short', consent: false, phone: '12' }));
    const vj = await v.json();
    ok(v.status === 422 && vj.fieldErrors && vj.fieldErrors.name && vj.fieldErrors.email && vj.fieldErrors.message && vj.fieldErrors.consent && vj.fieldErrors.phone, 'invalid fields -> 422 with field errors');
    ok((await post(good({ website: 'http://spam.example' }))).status === 400, 'honeypot filled -> 400');
    ok((await post(good({ elapsedMs: 300 }))).status === 400, 'submitted too fast -> 400');
    ok((await post(good(), { origin: 'https://evil.example' })).status === 403, 'cross-site origin -> 403');
    ok((await post(null, { raw: 'x'.repeat(11000) })).status === 400, 'oversized body -> 400');
    ok((await post(null, { raw: '{not json' })).status === 400, 'malformed JSON -> 400');
    ok((await post(good({ message: 'see http://a.x http://b.x http://c.x http://d.x links' }))).status === 422, 'too many links -> 422');
    ok((await count()) === before, 'no rejected submission was stored');

    const ip = '198.51.100.7';
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await post(good(), { ip })).status);
    ok(codes.slice(0, 5).every((c) => c === 201) && codes[5] === 429, `per-IP rate limit: 5 accepted then 429 (${codes.join(',')})`);
    const email = 'repeat@example.com';
    const ecodes = [];
    for (let i = 0; i < 4; i++) ecodes.push((await post(good({ email }))).status);
    ok(ecodes.slice(0, 3).every((c) => c === 201) && ecodes[3] === 429, `per-email rate limit: 3 accepted then 429 (${ecodes.join(',')})`);

    const unauth = await admin.GET(new NextRequest('http://localhost:3000/api/admin/enquiries'));
    ok(unauth.status === 401, 'admin enquiries API requires authentication (401)');
  } finally {
    await closeContentDb();
  }
  console.log(`\nResult: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack); process.exit(1); });
