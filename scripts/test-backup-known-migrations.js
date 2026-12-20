#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — backup verification vs. PostgreSQL migrations (regression for 2026-12-20: the
// application registered and applied 12_topic_progress_context, the backup tool did not know it, and
// every backup — daily and the pre-release protected one — failed verify as INCOMPATIBLE).
//
//   node scripts/test-backup-known-migrations.js
//
// No database, no network: synthetic backups in os.tmpdir() verified by the real verifyBackup().
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const b = require('./backup/tenq-backup.js');

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`PASS ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); } };
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// The migrations the application registers and applies (frontend/lib/commerce/db.ts), in order.
const registered = [...fs.readFileSync(path.join(REPO, 'frontend', 'lib', 'commerce', 'db.ts'), 'utf8').matchAll(/version:\s*'(\d{2}_[a-z0-9_]+)'/g)].map((m) => m[1]);
const PREVIOUS = ['01_init_commerce_schema', '02_settlement_procedure', '03_orders_coupons_settlement_schema', '04_invoices_schema',
  '05_init_learning_schema', '06_doubts_and_notes_schema', '07_enrolment_corrections', '08_entitlement_lifecycle',
  '09_order_lifecycle', '10_student_uuid', '11_owner_test_enrollment'];

/** A complete, unencrypted backup directory in the format tenq-backup writes (format 1). */
function makeBackup({ migrations, sqliteTables = ['users', 'user_sessions'], components = ['postgres', 'sqlite', 'content-json'], key = null, tamper = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-backup-verify-'));
  const rel = path.relative(REPO, dir); assert.ok(rel.startsWith('..') || path.isAbsolute(rel));
  const files = components.map((component, i) => {
    const plain = Buffer.from(`synthetic ${component} ${i}\n`);
    const stored = `files/${component}-${i}.bin`;
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    fs.writeFileSync(path.join(dir, stored), plain);
    return { component, path: `data/${component}-${i}`, bytes: plain.length, sha256: sha(plain), stored, storedSha256: sha(plain), storedBytes: plain.length };
  });
  const keyId = key ? sha(Buffer.concat([Buffer.from('tenq-key-id:'), key])).slice(0, 16) : null;
  const manifest = { format: 1, backupId: 'tenq-20261220T000000Z-abcdef', completedAt: new Date().toISOString(), application: { version: 'test' },
    encryption: key ? { algorithm: 'aes-256-gcm', keyId } : { algorithm: 'none' }, files,
    schema: { postgresMigrations: migrations, sqlite: { 'database/auth.db': sqliteTables } } };
  const mbuf = Buffer.from(JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'manifest.json'), mbuf);
  const sums = files.map((f) => `${f.storedSha256}  ${f.stored}`).concat(`${sha(mbuf)}  manifest.json`).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums);
  if (key) fs.writeFileSync(path.join(dir, 'manifest.hmac'), crypto.createHmac('sha256', key).update(mbuf).digest('hex') + '\n');
  fs.writeFileSync(path.join(dir, 'COMPLETE'), JSON.stringify({ backupId: manifest.backupId, manifestSha256: sha(mbuf), sumsSha256: sha(Buffer.from(sums)) }) + '\n');
  if (tamper) tamper(dir);
  return dir;
}
const cfg = (keyFile = '') => ({ root: os.tmpdir(), keyFile, requireEnc: false });
const dirs = [];
const verify = async (opts, c = cfg()) => { const d = makeBackup(opts); dirs.push(d); return b.verifyBackup(c, d, { quiet: true }); };
const incompatible = (r) => r.problems.filter((p) => /INCOMPATIBLE/.test(p));

(async () => {
  await t('12_topic_progress_context is in the accepted list', async () => {
    assert.ok(b.KNOWN_MIGRATIONS.includes('12_topic_progress_context'));
  });
  await t('accepted list equals exactly the migrations the application registers, in order (D3 without a database)', async () => {
    assert.ok(registered.length >= 12, `parsed ${registered.length} versions from db.ts`);
    assert.deepStrictEqual(b.KNOWN_MIGRATIONS, registered);
  });
  await t('every previously accepted migration (01–11) is still accepted, in the same order', async () => {
    assert.deepStrictEqual(b.KNOWN_MIGRATIONS.slice(0, PREVIOUS.length), PREVIOUS);
  });
  await t('verify: backup with migrations 01–12 (production today) passes with no problem', async () => {
    const r = await verify({ migrations: [...PREVIOUS, '12_topic_progress_context'] });
    assert.deepStrictEqual(r.problems, []); assert.strictEqual(r.ok, true);
  });
  await t('verify: older backup with 01–11 (taken before migration 12) still passes', async () => {
    const r = await verify({ migrations: PREVIOUS });
    assert.deepStrictEqual(r.problems, []);
  });
  await t('verify: an unknown future migration is still rejected as INCOMPATIBLE', async () => {
    const r = await verify({ migrations: [...PREVIOUS, '12_topic_progress_context', '13_future_unknown'] });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(incompatible(r), ['INCOMPATIBLE: backup has schema migrations unknown to this application version: 13_future_unknown (restore with the newer application)']);
  });
  await t('verify: a history that is not a prefix of the application order (11 missing) is rejected', async () => {
    const r = await verify({ migrations: [...PREVIOUS.slice(0, 10), '12_topic_progress_context'] });
    assert.strictEqual(r.ok, false); assert.match(incompatible(r)[0] || '', /not a prefix/);
  });
  await t('verify: the auth database schema is still checked (missing user_sessions table rejected)', async () => {
    const r = await verify({ migrations: [...PREVIOUS, '12_topic_progress_context'], sqliteTables: ['users'] });
    assert.strictEqual(r.ok, false); assert.ok(r.problems.some((p) => /lacks table user_sessions/.test(p)), r.problems.join('|'));
  });
  await t('verify: a missing required component (postgres dump) is rejected', async () => {
    const r = await verify({ migrations: [...PREVIOUS, '12_topic_progress_context'], components: ['sqlite', 'content-json'] });
    assert.strictEqual(r.ok, false); assert.ok(r.problems.includes('INCOMPLETE: component postgres missing'));
  });
  await t('verify: a corrupted file is still detected', async () => {
    const r = await verify({ migrations: [...PREVIOUS, '12_topic_progress_context'], tamper: (d) => fs.appendFileSync(path.join(d, 'files', 'postgres-0.bin'), 'x') });
    assert.strictEqual(r.ok, false); assert.ok(r.problems.some((p) => /CORRUPTED/.test(p)), r.problems.join('|'));
  });
  await t('verify: encrypted-backup manifest authentication still enforced (right key passes, tampered HMAC fails)', async () => {
    const key = crypto.randomBytes(32);
    const kdir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-backup-key-')); dirs.push(kdir);
    const kf = path.join(kdir, 'backup.key'); fs.writeFileSync(kf, key.toString('base64'));
    const good = await verify({ migrations: [...PREVIOUS, '12_topic_progress_context'], key }, cfg(kf));
    assert.deepStrictEqual(good.problems, []);
    const bad = await verify({ migrations: [...PREVIOUS, '12_topic_progress_context'], key, tamper: (d) => fs.writeFileSync(path.join(d, 'manifest.hmac'), '0'.repeat(64)) }, cfg(kf));
    assert.ok(bad.problems.includes('CORRUPTED: manifest authentication (HMAC) failed'), bad.problems.join('|'));
  });
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
