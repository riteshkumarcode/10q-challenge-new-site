#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — P0 HOTFIX: CROSS-PROCESS COMMERCE MIGRATION LOCK (REAL POSTGRESQL)
//
// Many INDEPENDENT OS processes call the REAL working-tree getCommerceDb() against the same
// EMPTY disposable PostgreSQL database at the same instant. Verifies the session-level
// advisory lock serialises schema initialisation across processes.
//
//   P0LOCK_PG_ADMIN_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/postgres \
//     node scripts/test-commerce-pg-migration-lock.js
//
// Optional: P0LOCK_IMPL=<path to an alternative db.ts> (negative control).
// Safety: host must be 127.0.0.1/localhost; only databases named p0lock_* are created/dropped.
// ==============================================================================

const path = require('path');
const { spawn } = require('child_process');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const ADMIN_URL = process.env.P0LOCK_PG_ADMIN_URL || '';
const IMPL = process.env.P0LOCK_IMPL || path.join(frontendDir, 'lib', 'commerce', 'db.ts');
const LOCK_NS = 0x31305143; // must match lib/commerce/db.ts
const LOCK_ID = 1;
// Expected migrations = the ordered list in frontend/lib/commerce/db.ts (single source of truth).
const DERIVED_VERSIONS = (require('fs').readFileSync(require('path').join(__dirname, '..', 'frontend', 'lib', 'commerce', 'db.ts'), 'utf8').match(/version: '(\d{2}_[a-z0-9_]+)'/g) || []).map((m) => m.slice(10, -1));
const EXPECTED = DERIVED_VERSIONS;
const pg = require(require.resolve('pg', { paths: [frontendDir] }));

// ------------------------------------------------------------------------------
// Worker process: one getCommerceDb() call, then report outcome + scripts executed.
// ------------------------------------------------------------------------------
async function worker() {
  let scripts = 0;
  // Every query (pool.query delegates to a Client; the lock connection IS a Client) passes
  // through Client.prototype.query exactly once, so count migration scripts there only.
  const realClientQuery = pg.Client.prototype.query;
  pg.Client.prototype.query = function (text, ...rest) {
    const sql = typeof text === 'string' ? text : (text && text.text) || '';
    if (sql.length > 400 && /CREATE (TABLE|OR REPLACE FUNCTION|INDEX)/i.test(sql)) scripts++;
    return realClientQuery.call(this, text, ...rest);
  };
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), {
    alias: { '@': frontendDir, pg: require.resolve('pg', { paths: [frontendDir] }), '@electric-sql/pglite': require.resolve('@electric-sql/pglite', { paths: [frontendDir] }) },
    interopDefault: true, moduleCache: true,
  });
  const dbmod = await jiti.import(IMPL);
  // Start barrier: all workers begin within the same instant.
  const startAt = Number(process.env.P0LOCK_START_AT || 0);
  if (startAt > Date.now()) await new Promise((r) => setTimeout(r, startAt - Date.now()));
  let outcome = 'ok';
  try { await dbmod.getCommerceDb(); }
  catch (e) { outcome = `error:${e.code || ''}:${String(e.message).slice(0, 70)}`; }
  console.log(`WORKER_RESULT ${JSON.stringify({ outcome, scripts })}`);
  // Stay alive briefly (connection pool open) so the runner can verify the lock is NOT still held.
  await new Promise((r) => setTimeout(r, Number(process.env.P0LOCK_HOLD_MS || 0)));
  try { await dbmod.closeCommerceDb(); } catch {}
  process.exit(0);
}

// ------------------------------------------------------------------------------
// Runner
// ------------------------------------------------------------------------------
let passed = 0, failed = 0;
function report(ok, name, detail) {
  if (ok) { passed++; console.log(`  PASS  ${name}`); } else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        -> ${detail}` : ''}`); }
}
const dbUrl = (name) => { const u = new URL(ADMIN_URL); u.pathname = `/${name}`; return u.toString(); };

function startWorkers(n, dbName, { holdMs = 0, startDelayMs = 1500 } = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(PAYU_|TEST_|ALLOW_PGLITE|DATA_STORE_DIR|CONTENT_DATA_STORE_DIR|NEXT_PUBLIC_|P0LOCK_PG_ADMIN_URL)/.test(k)) delete env[k];
  Object.assign(env, { NODE_ENV: 'test', P0LOCK_WORKER: '1', DATABASE_URL: dbUrl(dbName), P0LOCK_START_AT: String(Date.now() + startDelayMs), P0LOCK_HOLD_MS: String(holdMs) });
  const procs = Array.from({ length: n }, () => {
    const c = spawn(process.execPath, [__filename], { cwd: frontendDir, env });
    let out = '';
    c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
    const done = new Promise((res) => c.on('close', () => {
      const m = out.match(/WORKER_RESULT (.*)/);
      res(m ? JSON.parse(m[1]) : { outcome: `no result: ${out.slice(-150).replace(/\s+/g, ' ')}`, scripts: -1 });
    }));
    const resultPrinted = new Promise((res) => { const t = setInterval(() => { if (/WORKER_RESULT/.test(out)) { clearInterval(t); res(); } }, 20); c.on('close', () => { clearInterval(t); res(); }); });
    return { done, resultPrinted, out: () => out };
  });
  return procs;
}

async function main() {
  let u; try { u = new URL(ADMIN_URL); } catch { console.error('[P0LOCK GUARD] P0LOCK_PG_ADMIN_URL invalid'); process.exit(2); }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) { console.error('[P0LOCK GUARD] host must be local'); process.exit(2); }
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const ver = (await admin.query('SHOW server_version')).rows[0].server_version;
  console.log('10Q P0 hotfix — cross-process commerce migration lock (real PostgreSQL)');
  console.log(`PostgreSQL ${ver}; implementation under test: ${path.basename(path.dirname(IMPL))}/${path.basename(IMPL)}${process.env.P0LOCK_IMPL ? ' (CONTROL)' : ''}\n`);
  const created = [];
  const fresh = async (name) => { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${name}`); created.push(name); return name; };
  const inspect = async (name) => {
    const c = new pg.Client({ connectionString: dbUrl(name) }); await c.connect();
    const has = (await c.query(`SELECT to_regclass('commerce.schema_migrations')::text AS r`)).rows[0].r;
    const versions = has ? (await c.query(`SELECT version FROM commerce.schema_migrations ORDER BY version`)).rows.map((r) => r.version) : [];
    const missing = [];
    for (const o of ['commerce.orders', 'commerce.payments', 'commerce.enrollments', 'commerce.order_items', 'commerce.coupons', 'commerce.invoices', 'learning.student_doubts', 'learning.student_notes']) {
      if (!(await c.query(`SELECT to_regclass($1)::text AS r`, [o])).rows[0].r) missing.push(o);
    }
    if (!(await c.query(`SELECT to_regproc('commerce.settle_payment_authoritative')::text AS r`)).rows[0].r) missing.push('settle_payment_authoritative');
    await c.end();
    return { versions, missing };
  };
  const lockHolders = async (name) => (await admin.query(
    `SELECT COUNT(*)::int n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
     WHERE l.locktype = 'advisory' AND l.classid = $1 AND l.objid = $2 AND l.objsubid = 2 AND l.granted AND d.datname = $3`,
    [LOCK_NS, LOCK_ID, name])).rows[0].n;
  const lockWaiters = async (name) => (await admin.query(
    `SELECT COUNT(*)::int n FROM pg_locks l JOIN pg_database d ON d.oid = l.database
     WHERE l.locktype = 'advisory' AND l.classid = $1 AND l.objid = $2 AND l.objsubid = 2 AND NOT l.granted AND d.datname = $3`,
    [LOCK_NS, LOCK_ID, name])).rows[0].n;

  async function concurrent(label, n) {
    const db = await fresh(`p0lock_${label.toLowerCase()}`);
    const results = await Promise.all(startWorkers(n, db).map((p) => p.done));
    const st = await inspect(db);
    const ok = results.filter((r) => r.outcome === 'ok').length;
    const scripts = results.reduce((a, r) => a + Math.max(0, r.scripts), 0);
    const e23505 = results.filter((r) => /23505/.test(r.outcome)).length;
    console.log(`  INFO  ${label} ${n} processes: ok=${ok}/${n}, 23505 errors=${e23505}, migration scripts executed in total=${scripts}, versions=${st.versions.length}, missing objects=${st.missing.length}`);
    if (ok !== n) console.log(`  INFO  ${label} outcomes: ${JSON.stringify(results.map((r) => r.outcome))}`);
    report(ok === n && e23505 === 0 && scripts === EXPECTED.length && JSON.stringify(st.versions) === JSON.stringify(EXPECTED) && st.missing.length === 0,
      `${label} ${n} independent processes on one EMPTY database -> all succeed, no 23505, migrations executed exactly once (one per migration), complete schema`);
  }

  try {
    // T1/T2-style single process sanity (fresh DB, then a second process on the same DB)
    const d1 = await fresh('p0lock_t1');
    const [r1] = await Promise.all(startWorkers(1, d1, { startDelayMs: 0 }).map((p) => p.done));
    const st1 = await inspect(d1);
    report(r1.outcome === 'ok' && r1.scripts === EXPECTED.length && JSON.stringify(st1.versions) === JSON.stringify(EXPECTED) && st1.missing.length === 0,
      'T1 single process on an empty database initialises completely', JSON.stringify({ r1, st1 }));
    const [r2] = await Promise.all(startWorkers(1, d1, { startDelayMs: 0 }).map((p) => p.done));
    report(r2.outcome === 'ok' && r2.scripts === 0, 'T2 second process on the initialised database -> ok, no migration re-executed', JSON.stringify(r2));
    report(await lockHolders(d1) === 0, 'T2b no migration lock left held after the processes exit');

    await concurrent('T3', 4);
    await concurrent('T4', 10);

    // T5 — migration failure while other processes wait for the lock.
    const d5 = await fresh('p0lock_t5');
    const c5 = new pg.Client({ connectionString: dbUrl(d5) }); await c5.connect();
    await c5.query(`CREATE SCHEMA commerce; CREATE TABLE commerce.orders (id INT PRIMARY KEY);`); // controlled obstacle (breaks migration 01)
    await c5.query('SELECT pg_advisory_lock($1, $2)', [LOCK_NS, LOCK_ID]);   // the runner holds the lock first
    const w5 = startWorkers(2, d5, { holdMs: 2500, startDelayMs: 0 });
    let waiting = 0;
    for (let i = 0; i < 200 && waiting < 2; i++) { await new Promise((r) => setTimeout(r, 50)); waiting = await lockWaiters(d5); }
    report(waiting === 2, 'T5a two independent processes are blocked waiting on the migration lock', `waiting=${waiting}`);
    await c5.query('SELECT pg_advisory_unlock($1, $2)', [LOCK_NS, LOCK_ID]);
    await Promise.all(w5.map((p) => p.resultPrinted));                       // both finished their attempt, still alive
    const heldWhileAlive = await lockHolders(d5);
    const r5 = await Promise.all(w5.map((p) => p.done));
    const st5 = await inspect(d5);
    const genuine = r5.every((r) => /^error:42703:column "user_id" does not exist/.test(r.outcome));
    console.log(`  INFO  T5 outcomes: ${JSON.stringify(r5.map((r) => r.outcome))}; lock holders while workers alive=${heldWhileAlive}`);
    report(genuine, 'T5b each process reports the genuine PostgreSQL migration error (42703), not a wrapper/lock error');
    report(heldWhileAlive === 0, 'T5c the lock is released after the failure (while the failed processes are still running)');
    report(!st5.versions.includes('01_init_commerce_schema'), 'T5d the failed migration is not recorded as successful', JSON.stringify(st5.versions));
    const partial = (await c5.query(`SELECT to_regclass('commerce.payment_attempts')::text r`)).rows[0].r;
    report(!partial, 'T5e the failed migration script was rolled back atomically');

    // T6 — correct the failure; concurrent retry converges to a complete schema.
    await c5.query('DROP TABLE commerce.orders;');
    await c5.end();
    const r6 = await Promise.all(startWorkers(3, d5).map((p) => p.done));
    const st6 = await inspect(d5);
    const s6 = r6.reduce((a, r) => a + Math.max(0, r.scripts), 0);
    report(r6.every((r) => r.outcome === 'ok') && JSON.stringify(st6.versions) === JSON.stringify(EXPECTED) && st6.missing.length === 0 && s6 === EXPECTED.length,
      'T6 after correcting the obstacle, 3 concurrent processes retry -> complete schema, correct records, migrations executed once', JSON.stringify({ r6, st6, s6 }));
  } finally {
    for (const d of created) { try { await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } catch {} }
    await admin.end();
  }
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.env.P0LOCK_WORKER) worker().catch((e) => { console.log(`WORKER_RESULT ${JSON.stringify({ outcome: `fatal:${e.message}`, scripts: -1 })}`); process.exit(1); });
else main().catch((e) => { console.error('FATAL', e && e.message); process.exit(1); });
