#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — migration 09 (09_order_lifecycle) COPY-ONLY dry run and verification.
//
// NEVER opens the given database directory itself: it makes a byte copy in the OS temp folder,
// hashes the source before and after (must be identical), and works only on the copy.
//
//   Dry run (before applying):  node scripts/migration09-copy-check.js <pglite-dir>
//       copies the directory, applies the application's migration registry to the COPY
//       (exactly what the first commerce request after startup would do), then checks it.
//   Verify (after applying):    node scripts/migration09-copy-check.js <pglite-dir> --verify-only
//       copies the (already migrated) directory and runs the integrity checks without applying.
//
// Refuses when DATABASE_URL is set, when NODE_ENV=production, or when the source is not a
// PGlite directory. Exit 0 = all checks passed; 1 = a check failed; 2 = refused.
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const repoRoot = path.resolve(__dirname, '..');
const fe = path.join(repoRoot, 'frontend');

const refuse = (m) => { console.error(`[REFUSED] ${m}`); process.exit(2); };
const srcArg = process.argv[2];
const verifyOnly = process.argv.includes('--verify-only');
if (!srcArg || srcArg.startsWith('--')) refuse('usage: node scripts/migration09-copy-check.js <pglite-dir> [--verify-only]');
if ((process.env.DATABASE_URL || '').trim()) refuse('DATABASE_URL is set. This tool works only on PGlite directory copies, never on a PostgreSQL server.');
if (process.env.NODE_ENV === 'production') refuse('NODE_ENV=production.');
const src = path.resolve(srcArg);
if (!fs.existsSync(path.join(src, 'PG_VERSION'))) refuse(`${src} is not a PGlite data directory (PG_VERSION missing).`);

function hashTree(dir) {
  const h = crypto.createHash('sha256');
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else h.update(path.relative(dir, p)).update(fs.readFileSync(p));
    }
  })(dir);
  return h.digest('hex');
}

let failures = 0;
const check = (ok, label, detail = '') => { if (!ok) failures++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`); };

(async () => {
  const srcHashBefore = hashTree(src);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10q-mig09-copy-'));
  const copy = path.join(root, 'pglite');
  fs.cpSync(src, copy, { recursive: true });
  fs.cpSync(path.join(repoRoot, 'migrations'), path.join(root, 'migrations'), { recursive: true });
  fs.mkdirSync(path.join(root, 'work'));
  process.chdir(path.join(root, 'work'));
  Object.assign(process.env, { TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: root, TEST_PGLITE_DIR: copy, NODE_ENV: 'test', TEST_SQLITE_PATH: path.join(root, 'auth.db'), DATA_STORE_DIR: path.join(root, 'store') });
  const { pathToFileURL } = require('url');
  const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite', { paths: [fe] })).href);

  const dump = async (db, colmap) => {
    const out = {};
    for (const t of Object.keys(colmap)) {
      const exists = (await db.query(`SELECT to_regclass($1)::text AS r`, [t])).rows[0].r;
      if (!exists) { out[t] = 'missing'; continue; }
      const rows = (await db.query(`SELECT ${colmap[t].map((c) => `"${c}"`).join(',')} FROM ${t} ORDER BY 1`)).rows;
      out[t] = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16) + `:${rows.length}`;
    }
    return out;
  };
  const columns = async (db) => {
    const m = {};
    for (const r of (await db.query(`SELECT table_schema||'.'||table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema IN ('commerce','learning') AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = columns.table_schema AND table_type = 'BASE TABLE') ORDER BY table_schema, table_name, ordinal_position`)).rows) (m[r.t] = m[r.t] || []).push(r.c);
    return m;
  };

  let db = new PGlite(copy); await db.waitReady;
  const colsBefore = await columns(db);
  const before = await dump(db, colsBefore);
  const vBefore = (await db.query(`SELECT version FROM commerce.schema_migrations ORDER BY version`)).rows.map((r) => r.version);
  const pendingDupsBefore = (await db.query(`SELECT COUNT(*)::int n FROM (SELECT user_id, course_id FROM commerce.orders WHERE status = 'PENDING_PAYMENT' GROUP BY 1,2 HAVING COUNT(*) > 1) x`)).rows[0].n;
  await db.close();
  console.log(`\nSource: ${src}\nCopy:   ${copy}\nMode:   ${verifyOnly ? 'verify only (no migration applied)' : 'dry run (registry applied to the copy)'}`);
  console.log(`Versions on source: ${vBefore.length} (${vBefore[vBefore.length - 1] || 'none'})`);
  console.log(`Student+course pairs with more than one PENDING_PAYMENT order before: ${pendingDupsBefore} (migration 09 keeps the newest, expires the rest with an audit event)`);

  if (!verifyOnly) {
    const { createJiti } = require(path.join(fe, 'node_modules', 'jiti'));
    const jiti = createJiti(path.join(fe, 'package.json'), { alias: { '@': fe }, interopDefault: true });
    const m = await jiti.import(path.join(fe, 'lib', 'commerce', 'db.ts'));
    await m.getCommerceDb();
    await m.closeCommerceDb();
  }

  db = new PGlite(copy); await db.waitReady;
  const one = async (sql, p) => (await db.query(sql, p)).rows[0];
  const all = async (sql, p) => (await db.query(sql, p)).rows;
  const v = (await all(`SELECT version FROM commerce.schema_migrations ORDER BY version`)).map((r) => r.version);
  console.log('\nChecks');
  check(v.length === 9 && v[8] === '09_order_lifecycle', 'schema_migrations holds 01-09 exactly once each', `${v.length} versions, last ${v[v.length - 1]}`);
  check((await all(`SELECT version FROM commerce.schema_migrations GROUP BY 1 HAVING COUNT(*) > 1`)).length === 0, 'no migration recorded twice');
  if (!verifyOnly) {
    const after = await dump(db, colsBefore);
    const changed = Object.keys(before).filter((t) => t !== 'commerce.schema_migrations' && before[t] !== after[t]);
    const expiredByMigration = (await one(`SELECT COUNT(*)::int n FROM commerce.payment_events WHERE source = 'MIGRATION_09'`)).n;
    const allowed = changed.every((t) => (t === 'commerce.orders' || t === 'commerce.payment_events') && expiredByMigration > 0);
    check(allowed, 'pre-existing rows unchanged in every pre-existing column (except audited duplicate-pending expiry)', changed.length ? `changed: ${changed.join(', ')}; MIGRATION_09 events ${expiredByMigration}` : 'no changes');
    check(Object.keys(colsBefore).every((t) => after[t] !== 'missing'), 'no pre-existing table dropped');
  }
  check(!!(await one(`SELECT 1 AS x FROM pg_indexes WHERE indexname = 'uq_orders_one_pending_per_student_course'`)), 'unique index uq_orders_one_pending_per_student_course exists');
  check(!!(await one(`SELECT to_regclass('commerce.payment_reconciliation_cases')::text AS t`)).t, 'table commerce.payment_reconciliation_cases exists');
  for (const fn of ['pending_order_ttl', 'expire_pending_orders', 'settle_payment_authoritative']) {
    const n = (await one(`SELECT COUNT(*)::int n FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'commerce' AND p.proname = $1`, [fn])).n;
    check(n === 1, `function commerce.${fn} exists exactly once`, `count ${n}`);
  }
  const settle = await one(`SELECT prosrc FROM pg_proc WHERE proname = 'settle_payment_authoritative'`);
  check(settle && /RECEIVED_LATE/.test(settle.prosrc) && /payment_reconciliation_cases/.test(settle.prosrc), 'settlement function contains the late-payment and reconciliation paths');
  check((await one(`SELECT EXTRACT(EPOCH FROM commerce.pending_order_ttl())::int AS s`)).s === 1800, 'pending order TTL is 30 minutes');
  check((await all(`SELECT user_id, course_id FROM commerce.orders WHERE status = 'PENDING_PAYMENT' GROUP BY 1,2 HAVING COUNT(*) > 1`)).length === 0, 'at most one PENDING_PAYMENT order per student + course');
  check((await all(`SELECT user_id, course_id FROM commerce.enrollments WHERE access_state <> 'REVOKED' GROUP BY 1,2 HAVING COUNT(*) > 1`)).length === 0, 'no duplicate current enrolments');
  const fks = await all(`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent, (SELECT array_agg(a.attname ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, n) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS ccols, (SELECT array_agg(a.attname ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, n) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS pcols FROM pg_constraint c JOIN pg_namespace ns ON ns.oid = c.connamespace WHERE c.contype = 'f' AND ns.nspname IN ('commerce','learning')`);
  let orphans = 0;
  for (const f of fks) {
    const cc = Array.isArray(f.ccols) ? f.ccols : String(f.ccols).replace(/[{}]/g, '').split(',');
    const pc = Array.isArray(f.pcols) ? f.pcols : String(f.pcols).replace(/[{}]/g, '').split(',');
    orphans += (await one(`SELECT COUNT(*)::int n FROM ${f.child} ch WHERE ${cc.map((c) => `ch.${c} IS NOT NULL`).join(' AND ')} AND NOT EXISTS (SELECT 1 FROM ${f.parent} p WHERE ${cc.map((c, i) => `p.${pc[i]} = ch.${c}`).join(' AND ')})`)).n;
  }
  check(orphans === 0, 'zero foreign-key orphans across commerce / learning', `${fks.length} foreign keys`);
  console.log('Orders by status:', JSON.stringify(await all(`SELECT status, COUNT(*)::int n FROM commerce.orders GROUP BY 1 ORDER BY 1`)));
  await db.close();

  check(hashTree(src) === srcHashBefore, 'source directory byte-identical after the run (never opened)');
  process.chdir(os.tmpdir());
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.message); process.exit(1); });
