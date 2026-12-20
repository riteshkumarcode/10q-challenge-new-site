#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — test-series-upgrade entitlement counts (regression for the production preview of
// rel-748fc04c1010: the order-item count queried a non-existent column and was silently reported
// as null).
//
//   PGLITE_DIR=<dir containing node_modules/@electric-sql/pglite> node scripts/test-ts-upgrade-entitlements.js [<source content dir>]
//
// The SQL runs in PGlite (PostgreSQL compiled to WASM, in memory — no server, nothing on disk), on
// the production column layout of commerce.order_items / commerce.enrollments, inside a READ ONLY
// transaction as in production. Then end-to-end: a database that cannot be reached makes inventory
// and dry run exit 4 (UNAVAILABLE) and --confirm refuse, against TEMPORARY store copies only.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const TOOL = path.join(__dirname, 'test-series-upgrade.js');
const { countTestSeriesEntitlements } = require(TOOL);

const PGLITE_DIR = process.env.PGLITE_DIR;
let PGlite;
try { ({ PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [PGLITE_DIR || REPO] }))); } catch {
  console.log('FAIL PGlite not found: set PGLITE_DIR to a directory where @electric-sql/pglite is installed.'); process.exit(1);
}

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`PASS ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 2).join(' | ')}`); } };

// Production column layout (migrations/commerce/03_*.sql; verified read-only on production 2026-12-20).
const SCHEMA = `
  CREATE SCHEMA commerce;
  CREATE TABLE commerce.order_items (
    id SERIAL PRIMARY KEY, order_id INT NOT NULL, product_type VARCHAR(32) NOT NULL DEFAULT 'COURSE', product_id VARCHAR(64) NOT NULL,
    product_title_snapshot VARCHAR(255) NOT NULL DEFAULT 'x', quantity INT NOT NULL DEFAULT 1, unit_price NUMERIC(10,2) NOT NULL DEFAULT 0,
    line_total NUMERIC(10,2) NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
  CREATE TABLE commerce.enrollments (id SERIAL PRIMARY KEY, student_id INT NOT NULL, course_id VARCHAR(64) NOT NULL,
    enrollment_source VARCHAR(32) NOT NULL, settlement_status VARCHAR(32) NOT NULL, access_state VARCHAR(32) NOT NULL);`;
async function db(items = [], enrolments = [], schema = SCHEMA) {
  const d = new PGlite();
  await d.exec(schema);
  for (const [type, id] of items) await d.query('INSERT INTO commerce.order_items (order_id, product_type, product_id) VALUES (1, $1, $2)', [type, id]);
  for (const [cid, src, set, acc] of enrolments) await d.query('INSERT INTO commerce.enrollments (student_id, course_id, enrollment_source, settlement_status, access_state) VALUES (1,$1,$2,$3,$4)', [cid, src, set, acc]);
  return d;
}
const digest = async (d) => {
  const rows = [];
  for (const tbl of ['commerce.order_items', 'commerce.enrollments']) rows.push((await d.query(`SELECT * FROM ${tbl} ORDER BY id`).catch(() => ({ rows: 'absent' }))).rows);
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
};
/** As production: READ ONLY transaction, every statement recorded; rolled back afterwards. */
async function countRO(d) {
  const seen = [];
  const client = { query: (sql, p) => { seen.push(String(sql).trim()); return d.query(sql, p); } };
  await d.query('BEGIN READ ONLY');
  try {
    assert.strictEqual((await d.query('SHOW transaction_read_only')).rows[0].transaction_read_only, 'on');
    return { result: await countTestSeriesEntitlements(client), seen };
  } finally { await d.query('ROLLBACK'); }
}

const UNRELATED = [['COURSE', '12'], ['COURSE', '3'], ['COURSE', 'TS:'], ['COURSE', 'TS:abc'], ['COURSE', 'TS:-4'], ['COURSE', 'TS:1.5'], ['COURSE', 'XTS:12'],
  ['COURSE', 'ts:12'], ['COURSE', 'TS:12 extra'], ['COURSE', 'TS:1234567890'], ['BUNDLE', 'B:1'], ['COURSE', 'course-TS:9'], ['TEST_SERIES_X', '5']];

(async () => {
  await t('zero Test Series order items: VERIFIED and a real 0 (not null), all products counted', async () => {
    const d = await db([['COURSE', '12']]);
    const { result } = await countRO(d);
    assert.strictEqual(result.status, 'VERIFIED');
    assert.strictEqual(result.testSeriesOrderItems, 0); assert.strictEqual(result.orderItems.allProducts, 1);
    assert.strictEqual(result.testSeriesEnrolmentRows, 0); assert.deepStrictEqual(result.bySeries, []);
  });
  await t('empty table (production state today): verified zero', async () => {
    const { result } = await countRO(await db());
    assert.strictEqual(result.testSeriesOrderItems, 0); assert.strictEqual(result.orderItems.allProducts, 0);
  });
  await t('one Test Series order item (TEST_SERIES + "TS:12", as order-service writes it)', async () => {
    const { result } = await countRO(await db([['TEST_SERIES', 'TS:12'], ['COURSE', '12']]));
    assert.strictEqual(result.testSeriesOrderItems, 1); assert.strictEqual(result.orderItems.typedAndKeyed, 1);
    assert.deepStrictEqual(result.orderItems.bySeries, [{ product_id: 'TS:12', product_type: 'TEST_SERIES', n: 1 }]);
  });
  await t('multiple Test Series order items, incl. a historical COURSE + "TS:7" line (migration 03 backfill)', async () => {
    const { result } = await countRO(await db([['TEST_SERIES', 'TS:12'], ['TEST_SERIES', 'TS:12'], ['TEST_SERIES', 'TS:3'], ['COURSE', 'TS:7'], ['COURSE', '12'], ['COURSE', '1']]));
    assert.strictEqual(result.testSeriesOrderItems, 4);
    assert.deepStrictEqual({ ...result.orderItems, bySeries: undefined }, { testSeries: 4, typedAndKeyed: 3, legacyKeyOnly: 1, typeWithoutTsKey: 0, allProducts: 6, bySeries: undefined });
    assert.deepStrictEqual(result.orderItems.bySeries.map((r) => [r.product_id, r.product_type, r.n]), [['TS:12', 'TEST_SERIES', 2], ['TS:3', 'TEST_SERIES', 1], ['TS:7', 'COURSE', 1]]);
  });
  await t('unrelated product types and ids are excluded (course ids, malformed / lower-case / prefixed / over-long TS keys, other types)', async () => {
    const { result } = await countRO(await db([...UNRELATED, ['TEST_SERIES', 'TS:2']]));
    assert.strictEqual(result.testSeriesOrderItems, 1, JSON.stringify(result.orderItems));
    assert.strictEqual(result.orderItems.allProducts, UNRELATED.length + 1);
    assert.deepStrictEqual(result.orderItems.bySeries.map((r) => r.product_id), ['TS:2']);
  });
  await t('a TEST_SERIES line with a malformed product id is counted AND reported as inconsistent', async () => {
    const { result } = await countRO(await db([['TEST_SERIES', 'abc'], ['TEST_SERIES', 'TS:5']]));
    assert.strictEqual(result.testSeriesOrderItems, 2); assert.strictEqual(result.orderItems.typeWithoutTsKey, 1);
  });
  await t('surrounding whitespace is trimmed exactly like parseProductKey()', async () => {
    const { result } = await countRO(await db([['COURSE', ' TS:9 ']]));
    assert.strictEqual(result.testSeriesOrderItems, 1); assert.strictEqual(result.orderItems.bySeries[0].product_id, 'TS:9');
  });
  await t('Test Series enrolments are grouped; course enrolments excluded', async () => {
    const { result } = await countRO(await db([], [['TS:12', 'PURCHASE', 'SETTLED', 'ACTIVE'], ['TS:12', 'PURCHASE', 'SETTLED', 'ACTIVE'], ['TS:3', 'COMPLIMENTARY_GRANT', 'NOT_APPLICABLE', 'ACTIVE'], ['12', 'PURCHASE', 'SETTLED', 'ACTIVE']]));
    assert.strictEqual(result.testSeriesEnrolmentRows, 3);
    assert.deepStrictEqual(result.bySeries.map((r) => [r.course_id, r.n]), [['TS:12', 2], ['TS:3', 1]]);
  });
  await t('no production data is modified: only SELECTs are issued, inside a READ ONLY transaction; table contents identical', async () => {
    const d = await db([['TEST_SERIES', 'TS:12'], ['COURSE', 'TS:7'], ...UNRELATED], [['TS:12', 'PURCHASE', 'SETTLED', 'ACTIVE']]);
    const before = await digest(d);
    const { seen } = await countRO(d);
    assert.ok(seen.length >= 4 && seen.every((q) => /^SELECT\b/i.test(q)), `non-SELECT statement: ${seen.find((q) => !/^SELECT\b/i.test(q))}`);
    assert.strictEqual(await digest(d), before);
  });
  await t('schema mismatch — the old assumption (order_items.course_id, no product_type/product_id) — fails explicitly, no null/zero', async () => {
    const d = await db([], [], SCHEMA.replace(`product_type VARCHAR(32) NOT NULL DEFAULT 'COURSE', product_id VARCHAR(64) NOT NULL`, 'course_id VARCHAR(64) NOT NULL'));
    await assert.rejects(countRO(d), /SCHEMA_MISMATCH: commerce\.order_items has no column\(s\) product_type, product_id/);
  });
  await t('schema mismatch — order_items table missing — fails explicitly', async () => {
    const d = await db([], [], SCHEMA.replace(/CREATE TABLE commerce\.order_items[\s\S]*?\);/, ''));
    await assert.rejects(countRO(d), /SCHEMA_MISMATCH: table commerce\.order_items not found/);
  });
  await t('schema mismatch — enrolments column missing — fails explicitly', async () => {
    const d = await db([], [], SCHEMA.replace('access_state VARCHAR(32) NOT NULL', 'state VARCHAR(32) NOT NULL'));
    await assert.rejects(countRO(d), /SCHEMA_MISMATCH: commerce\.enrollments has no column\(s\) access_state/);
  });
  await t('a failing order-item query propagates as an error (never converted to null or zero)', async () => {
    const d = await db([['TEST_SERIES', 'TS:1']]);
    const broken = { query: (sql, p) => (/FROM commerce\.order_items/.test(sql) && /COUNT/.test(sql) ? Promise.reject(new Error('canceling statement due to statement timeout')) : d.query(sql, p)) };
    await assert.rejects(countTestSeriesEntitlements(broken), /statement timeout/);
  });
  await t('a count that comes back without a number fails explicitly', async () => {
    const d = await db();
    const odd = { query: (sql, p) => (/all_items/.test(sql) ? Promise.resolve({ rows: [{ total: null, typed: 0, key_only: 0, type_only: 0, all_items: 0 }] }) : d.query(sql, p)) };
    await assert.rejects(countTestSeriesEntitlements(odd), /no usable number/);
  });

  // ---------------------------------------------------------------- end to end: failure fails the preview
  const SRC = process.argv[2] || 'D:/10q_ts_prodcopy/data';
  const ORIGINAL = ['test-series.json', 'questions.json', 'exams.json', 'courses.json', 'subjects.json', 'chapters.json', 'topics.json'];
  if (!ORIGINAL.every((f) => fs.existsSync(path.join(SRC, f)))) {
    fail++; console.log(`FAIL end-to-end: source stores not found in ${SRC}`);
  } else {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-upgrade-ent-'));
    const rel = path.relative(REPO, root); assert.ok(rel.startsWith('..') || path.isAbsolute(rel));
    fs.mkdirSync(path.join(root, 'data'));
    for (const f of ORIGINAL) fs.copyFileSync(path.join(SRC, f), path.join(root, 'data', f));
    fs.writeFileSync(path.join(root, 'data', 'test-attempts.json'), '[]');
    // Loopback port 9 ("discard"): nothing listens; the connection is refused.
    const run = (...a) => {
      const r = spawnSync(process.execPath, [TOOL, ...a], { env: { ...process.env, DATA_STORE_DIR: root, DATABASE_URL: 'postgresql://nobody:x@127.0.0.1:9/none', NODE_ENV: 'production', JITI_FS_CACHE: 'false' }, encoding: 'utf8', timeout: 60000 });
      let json = null; try { json = JSON.parse(r.stdout); } catch { /* */ }
      return { code: r.status, json, err: (r.stderr || '').slice(0, 300) };
    };
    await t('unreachable database: inventory exits 4 with status UNAVAILABLE and no count', async () => {
      const r = run('inventory');
      assert.strictEqual(r.code, 4, `${r.code} ${r.err}`); assert.strictEqual(r.json.entitlements.status, 'UNAVAILABLE'); assert.ok(r.json.entitlements.error);
      assert.ok(!('testSeriesOrderItems' in r.json.entitlements));
    });
    await t('unreachable database: dry run exits 4 (plan still shown); --confirm refuses, nothing written', async () => {
      const dry = run('backfill', '--operator', 'ent-regression');
      assert.strictEqual(dry.code, 4); assert.strictEqual(dry.json.status, 'DRY_RUN'); assert.strictEqual(dry.json.entitlements.status, 'UNAVAILABLE');
      const conf = run('backfill', '--operator', 'ent-regression', '--confirm');
      assert.strictEqual(conf.code, 4); assert.strictEqual(conf.json.status, 'REFUSED');
      assert.deepStrictEqual(fs.readdirSync(path.join(root, 'data')).sort(), [...ORIGINAL, 'test-attempts.json'].sort(), 'nothing written');
    });
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
