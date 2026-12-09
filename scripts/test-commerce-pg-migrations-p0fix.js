#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — P0 HOTFIX: COMMERCE MIGRATION RUNNER ON REAL POSTGRESQL
//
// Exercises the REAL working-tree lib/commerce/db.ts (getCommerceDb → ensureCommerceSchema)
// against a DISPOSABLE local PostgreSQL. Each scenario runs in its own child process
// (fresh module state) against its own freshly created database.
//
//   P0FIX_PG_ADMIN_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/postgres \
//     node scripts/test-commerce-pg-migrations-p0fix.js
//
// Optional: P0FIX_IMPL=<path to an alternative db.ts> (negative control against a snapshot).
//
// Safety: refuses to run unless the admin URL host is 127.0.0.1/localhost. Only databases
// named p0fix_* are created/dropped. Never touches repository databases; never reads
// production configuration.
// ==============================================================================

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync, spawn } = require('child_process');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const ADMIN_URL = process.env.P0FIX_PG_ADMIN_URL || '';
const CASE = process.env.P0FIX_CASE;
const IMPL = process.env.P0FIX_IMPL || path.join(frontendDir, 'lib', 'commerce', 'db.ts');

// Expected migrations = the ordered list in frontend/lib/commerce/db.ts (single source of truth).
const DERIVED_VERSIONS = (require('fs').readFileSync(require('path').join(__dirname, '..', 'frontend', 'lib', 'commerce', 'db.ts'), 'utf8').match(/version: '(\d{2}_[a-z0-9_]+)'/g) || []).map((m) => m.slice(10, -1));
const EXPECTED_VERSIONS = DERIVED_VERSIONS;
const REQUIRED_OBJECTS = [
  'commerce.orders', 'commerce.payment_attempts', 'commerce.payments', 'commerce.enrollments',
  'commerce.payment_anomalies', 'commerce.enrollment_payment_orders', 'commerce.order_items',
  'commerce.coupons', 'commerce.coupon_redemptions', 'commerce.refunds', 'commerce.payment_events',
  'commerce.gateway_settlements', 'commerce.invoices', 'commerce.invoice_number_seq',
  'learning.student_topic_progress', 'learning.student_content_progress', 'learning.student_doubts',
  'learning.student_notes',
];

function dbUrl(name) { const u = new URL(ADMIN_URL); u.pathname = `/${name}`; return u.toString(); }
function guard() {
  let u; try { u = new URL(ADMIN_URL); } catch { return 'P0FIX_PG_ADMIN_URL is not a valid URL'; }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) return 'refusing: host must be 127.0.0.1/localhost';
  return null;
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        -> ${err && err.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }

// ------------------------------------------------------------------------------
// Child side
// ------------------------------------------------------------------------------
async function child() {
  const pg = require(require.resolve('pg', { paths: [frontendDir] }));
  // Spy: count migration-script executions and record the driver's result shape. Counted at
  // Client.prototype.query because EVERY query passes through it exactly once — pool.query()
  // delegates to a pooled Client, and the migration-lock connection is itself a Client.
  const spy = { scripts: 0, arrayResults: 0, singleResults: 0, all: 0 };
  const realQuery = pg.Client.prototype.query;
  pg.Client.prototype.query = function (text, ...rest) {
    spy.all++;
    const sql = typeof text === 'string' ? text : (text && text.text) || '';
    const isScript = sql.length > 400 && /CREATE (TABLE|OR REPLACE FUNCTION|INDEX|SEQUENCE)/i.test(sql);
    const shape = (r) => { if (Array.isArray(r)) spy.arrayResults++; else if (r && Array.isArray(r.rows)) spy.singleResults++; };
    if (isScript) {
      spy.scripts++;
      // pg-pool calls client.query(text, values, callback) (callback style, returns undefined);
      // direct callers use the promise style. Observe the result shape in both cases.
      const cbIndex = rest.findIndex((a) => typeof a === 'function');
      if (cbIndex >= 0) {
        const cb = rest[cbIndex];
        rest[cbIndex] = function (err, res) { if (!err) shape(res); return cb.apply(this, arguments); };
      }
    }
    const p = realQuery.call(this, text, ...rest);
    if (isScript && p && typeof p.then === 'function') p.then(shape, () => {});
    return p;
  };

  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), {
    alias: {
      '@': frontendDir,
      pg: require.resolve('pg', { paths: [frontendDir] }),
      '@electric-sql/pglite': require.resolve('@electric-sql/pglite', { paths: [frontendDir] }),
    },
    interopDefault: true, moduleCache: true,
  });
  const dbmod = await jiti.import(IMPL);
  const raw = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await raw.connect();
  const q = async (sql, a) => (await raw.query(sql, a)).rows;
  const versions = async () => (await q(`SELECT version FROM commerce.schema_migrations ORDER BY version`)).map((r) => r.version);
  const missingObjects = async () => {
    const out = [];
    for (const o of REQUIRED_OBJECTS) if (!(await q(`SELECT to_regclass($1)::text AS r`, [o]))[0].r) out.push(o);
    if (!(await q(`SELECT to_regproc('commerce.settle_payment_authoritative')::text AS r`))[0].r) out.push('commerce.settle_payment_authoritative()');
    return out;
  };

  const C = process.env.P0FIX_CASE;
  try {
    if (C === 'T1') {
      await test('T1 empty PostgreSQL database -> getCommerceDb() initialises; all objects + every migration record exist', async () => {
        const db = await dbmod.getCommerceDb();
        assert((await db.query('SELECT 1 AS ok')).rows[0].ok === 1, 'client must work');
        const missing = await missingObjects();
        assert(missing.length === 0, `missing objects: ${missing.join(', ')}`);
        const v = await versions();
        assert(JSON.stringify(v) === JSON.stringify(EXPECTED_VERSIONS), `versions: ${JSON.stringify(v)}`);
        assert(spy.scripts === EXPECTED_VERSIONS.length, `expected exactly ${EXPECTED_VERSIONS.length} migration-script executions, got ${spy.scripts}`);
      });
    }

    if (C === 'T2') {
      await test('T2 already-initialised DB, new process + 5 repeated calls -> stable; NO migration script re-executed', async () => {
        const before = await q(`SELECT version, applied_at FROM commerce.schema_migrations ORDER BY version`);
        for (let i = 0; i < 5; i++) await dbmod.getCommerceDb();
        const after = await q(`SELECT version, applied_at FROM commerce.schema_migrations ORDER BY version`);
        assert(JSON.stringify(before) === JSON.stringify(after) && after.length === EXPECTED_VERSIONS.length, 'migration records changed');
        assert(spy.scripts === 0, `no migration script may be re-executed; scripts executed=${spy.scripts}`);
        assert((await missingObjects()).length === 0, 'objects missing');
      });
    }

    if (C === 'T3') {
      await test('T3 result shapes: multi-statement scripts return an ARRAY (no .rows), single-statement a QueryResult; runner handles both', async () => {
        const probePool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
        const multi = await probePool.query('SELECT 1 AS a; SELECT 2 AS b;');
        assert(Array.isArray(multi) && multi.length === 2 && multi.rows === undefined && multi[1].rows[0].b === 2, 'driver: multi-statement -> array of QueryResult, no top-level .rows');
        const single = await probePool.query('SELECT 1 AS a;');
        assert(!Array.isArray(single) && single.rows[0].a === 1, 'driver: single statement -> QueryResult');
        await probePool.end();
        await dbmod.getCommerceDb();
        await new Promise((r) => setTimeout(r, 50));
        console.log(`  INFO  T3 migration scripts executed=${spy.scripts}: array results=${spy.arrayResults} (multi-statement), single QueryResult=${spy.singleResults} (02_settlement_procedure is one CREATE FUNCTION)`);
        assert(spy.scripts === EXPECTED_VERSIONS.length && spy.arrayResults + spy.singleResults === EXPECTED_VERSIONS.length, `scripts=${spy.scripts}, array=${spy.arrayResults}, single=${spy.singleResults}`);
        assert(spy.arrayResults >= 1, 'the multi-statement (array) path must actually be exercised');
        assert((await versions()).length === EXPECTED_VERSIONS.length, 'all migrations recorded');
      });
    }

    if (C === 'T4') {
      await test('T4a controlled failure in migration 01 -> error propagates, nothing recorded, script rolled back atomically', async () => {
        await raw.query(`CREATE SCHEMA IF NOT EXISTS commerce; CREATE TABLE commerce.orders (id INT PRIMARY KEY);`); // incompatible pre-existing table
        let err = null;
        try { await dbmod.getCommerceDb(); } catch (e) { err = e; }
        assert(err, 'getCommerceDb must reject');
        assert(!/reading 'length'|reading 'rows'/.test(err.message), `must be the PostgreSQL error, not a wrapper TypeError: ${err.message}`);
        assert(err.code || /column|type|exist|foreign/i.test(err.message), `expected a PostgreSQL error, got: ${err.message}`);
        const v = await versions();
        assert(!v.includes('01_init_commerce_schema'), `failed migration must not be recorded: ${JSON.stringify(v)}`);
        const partial = (await q(`SELECT to_regclass('commerce.payment_attempts')::text AS r`))[0].r;
        assert(!partial, 'statements before the failing one must be rolled back (implicit transaction)');
        console.log(`  INFO  T4a error surfaced: ${String(err.code || '')} ${String(err.message).slice(0, 90)}`);
      });
      await test('T4b retry while the obstacle remains -> fails again (never falsely initialised)', async () => {
        let err = null;
        try { await dbmod.getCommerceDb(); } catch (e) { err = e; }
        assert(err, 'retry must still reject');
        assert(!(await versions()).includes('01_init_commerce_schema'), 'still not recorded');
      });
      await test('T4c obstacle removed -> same process retries and fully initialises', async () => {
        await raw.query(`DROP TABLE commerce.orders;`);
        await dbmod.getCommerceDb();
        assert(JSON.stringify(await versions()) === JSON.stringify(EXPECTED_VERSIONS), 'all versions recorded after recovery');
        assert((await missingObjects()).length === 0, 'objects missing after recovery');
      });
    }

    if (C === 'T4L') {
      await test('T4d failure in a LATER migration (03) -> 01/02 recorded, 03+ not; retry resumes at 03', async () => {
        await raw.query(`CREATE SCHEMA IF NOT EXISTS commerce; CREATE TABLE commerce.coupons (id INT PRIMARY KEY);`); // breaks 03's seed/index
        let err = null;
        try { await dbmod.getCommerceDb(); } catch (e) { err = e; }
        assert(err && !/reading 'length'/.test(err.message), `expected PostgreSQL error, got ${err && err.message}`);
        const v = await versions();
        assert(v.includes('01_init_commerce_schema') && v.includes('02_settlement_procedure'), `01/02 should be recorded: ${JSON.stringify(v)}`);
        assert(!v.includes('03_orders_coupons_settlement_schema') && !v.includes('04_invoices_schema'), `03+ must not be recorded: ${JSON.stringify(v)}`);
        const partial03 = (await q(`SELECT to_regclass('commerce.order_items')::text AS r`))[0].r;
        assert(!partial03, 'migration 03 statements must be rolled back as a unit');
        await raw.query(`DROP TABLE commerce.coupons;`);
        await dbmod.getCommerceDb();
        assert(JSON.stringify(await versions()) === JSON.stringify(EXPECTED_VERSIONS), 'resumed and completed');
      });
    }

    if (C === 'T5') {
      await test('T5a 10 concurrent getCommerceDb() in one process on an empty DB -> one initialisation, consistent schema', async () => {
        const clients = await Promise.all(Array.from({ length: 10 }, () => dbmod.getCommerceDb()));
        assert(clients.every((c) => c && typeof c.query === 'function'), 'all callers get a client');
        assert(spy.scripts === EXPECTED_VERSIONS.length, `scripts executed=${spy.scripts} (expected exactly ${EXPECTED_VERSIONS.length})`);
        assert(JSON.stringify(await versions()) === JSON.stringify(EXPECTED_VERSIONS), 'versions recorded once');
        const dup = await q(`SELECT version, COUNT(*)::int n FROM commerce.schema_migrations GROUP BY version HAVING COUNT(*) > 1`);
        assert(dup.length === 0, 'no duplicate migration records');
      });
    }

    if (C === 'XPROC') {
      // One of several simultaneous processes: report the outcome; the runner decides.
      let outcome = 'ok';
      try { await dbmod.getCommerceDb(); } catch (e) { outcome = `error: ${e.code || ''} ${String(e.message).slice(0, 80)}`; }
      console.log(`XPROC_RESULT ${outcome}`);
      await raw.end();
      await dbmod.closeCommerceDb();
      process.exit(0);
    }
  } finally {
    try { await raw.end(); } catch {}
    try { await dbmod.closeCommerceDb(); } catch {}
  }
  process.exit(failed === 0 ? 0 : 1);
}

// ------------------------------------------------------------------------------
// Runner side
// ------------------------------------------------------------------------------
async function runner() {
  const problem = guard();
  if (problem) { console.error(`[P0FIX GUARD] ${problem}`); process.exit(2); }
  const pg = require(require.resolve('pg', { paths: [frontendDir] }));
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const ver = (await admin.query('SHOW server_version')).rows[0].server_version;
  console.log('10Q P0 hotfix — commerce migration runner on real PostgreSQL');
  console.log(`PostgreSQL ${ver}; implementation under test: ${path.relative(path.resolve(frontendDir, '..'), IMPL)}\n`);
  const created = [];
  const freshDb = async (name) => {
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.query(`CREATE DATABASE ${name}`);
    created.push(name);
    return name;
  };
  const baseEnv = () => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(PAYU_|TEST_|ALLOW_PGLITE|DATA_STORE_DIR|CONTENT_DATA_STORE_DIR|NEXT_PUBLIC_)/.test(k)) delete env[k];
    delete env.P0FIX_PG_ADMIN_URL;
    return { ...env, NODE_ENV: 'test' };
  };
  let tp = 0, tf = 0;
  const runCase = (label, dbName) => {
    const env = { ...baseEnv(), P0FIX_CASE: label, DATABASE_URL: dbUrl(dbName) };
    const r = spawnSync(process.execPath, [__filename], { cwd: frontendDir, env, encoding: 'utf8', timeout: 240000 });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    const lines = out.split(/\r?\n/).filter((l) => /^\s+(PASS|FAIL|INFO)\s/.test(l) || /^\s+->/.test(l));
    lines.forEach((l) => console.log(l));
    const p = lines.filter((l) => /^\s+PASS\s/.test(l)).length, f = lines.filter((l) => /^\s+FAIL\s/.test(l)).length;
    tp += p; tf += f;
    if (r.status !== 0 && f === 0) { tf++; console.log(`  FAIL  ${label} child exited ${r.status}:\n${out.split(/\r?\n/).filter((l) => !/^\s+at /.test(l)).slice(-10).join('\n')}`); }
    const pw = new URL(ADMIN_URL).password;
    if (pw && out.includes(pw)) { tf++; console.log('  FAIL  child output contained the database password'); }
  };

  try {
    const d1 = await freshDb('p0fix_t1');
    runCase('T1', d1);
    runCase('T2', d1);                       // same, already-initialised DB in a NEW process
    runCase('T3', await freshDb('p0fix_t3'));
    runCase('T4', await freshDb('p0fix_t4'));
    runCase('T4L', await freshDb('p0fix_t4l'));
    runCase('T5', await freshDb('p0fix_t5'));

    // T5b — cross-process: 4 processes initialise the same EMPTY database simultaneously.
    const dx = await freshDb('p0fix_xproc');
    const env = { ...baseEnv(), P0FIX_CASE: 'XPROC', DATABASE_URL: dbUrl(dx) };
    const outcomes = await Promise.all(Array.from({ length: 4 }, () => new Promise((res) => {
      const c = spawn(process.execPath, [__filename], { cwd: frontendDir, env });
      let out = '';
      c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
      c.on('close', () => res((out.match(/XPROC_RESULT (.*)/) || [null, `no result (${out.slice(-120)})`])[1]));
    })));
    const okCount = outcomes.filter((o) => o === 'ok').length;
    console.log(`  INFO  T5b cross-process (4 simultaneous processes, empty DB): ${okCount}/4 initialised on first attempt; outcomes=${JSON.stringify(outcomes)}`);
    // A follow-up call (as a later request would) must converge to a complete, consistent schema.
    const conv = spawnSync(process.execPath, [__filename], { cwd: frontendDir, env, encoding: 'utf8', timeout: 120000 });
    const convOk = /XPROC_RESULT ok/.test(conv.stdout || '');
    const xc = new pg.Client({ connectionString: dbUrl(dx) }); await xc.connect();
    const xv = (await xc.query(`SELECT version FROM commerce.schema_migrations ORDER BY version`)).rows.map((r) => r.version);
    const xdup = (await xc.query(`SELECT COUNT(*)::int n FROM (SELECT version FROM commerce.schema_migrations GROUP BY version HAVING COUNT(*) > 1) d`)).rows[0].n;
    await xc.end();
    const t5b = convOk && JSON.stringify(xv) === JSON.stringify(EXPECTED_VERSIONS) && xdup === 0;
    console.log(`  ${t5b ? 'PASS' : 'FAIL'}  T5b after concurrent cross-process start, a subsequent call converges: complete schema, 6 records, no duplicates`);
    if (t5b) tp++; else tf++;
  } finally {
    for (const d of created) { try { await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } catch {} }
    await admin.end();
  }
  console.log(`\nResult: ${tp} passed, ${tf} failed`);
  process.exit(tf === 0 ? 0 : 1);
}

if (CASE) child().catch((e) => { console.error('FATAL', e && e.message); process.exit(1); });
else runner().catch((e) => { console.error('FATAL', e && e.message); process.exit(1); });
