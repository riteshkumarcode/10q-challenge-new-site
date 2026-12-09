#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — guarded production initialization (Phase 4.3; operator guide: deploy/docs/INITIALIZATION.md)
//
// OWNER-AUTHORISED, DRY-RUN BY DEFAULT. Creates the EMPTY production stores exactly as the
// application would, but explicitly, audited, in a fixed order, and only on empty targets:
//
//   node scripts/prod-init/tenq-prod-init.js <phase> --data-dir /data --operator "<name>" \
//        --owner-approval "<decision-register sign-off ref>" --expect-db-name <db> --expect-db-owner <role> \
//        [--content-source <frozen approved dir> --content-manifest <sha256 manifest.json> [--documents-source <dir>]] \
//        [--backup-dir <completed tenq-backup directory>]  [--report <file>]  [--confirm]
//
//   phases: preflight | auth | commerce | content-schema | content-store | verify | marker | all
//           (all = preflight, auth, commerce, content-schema, content-store, verify; then the operator
//            takes and verifies the first backup and runs `marker`)
//
// Rules (see the plan §1/§2):
//   * Without --confirm every check runs, the plan is printed and NOTHING is written (no audit line).
//   * --confirm additionally needs TENQ_INIT_CONFIRM=INIT-<database name>-<YYYYMMDD UTC> (typed by the
//     operator) and --owner-approval. There is no --force. Every refusal exits 2 and changes nothing.
//   * NODE_ENV=production, DATA_STORE_DIR absolute and equal to --data-dir, DATABASE_URL a PostgreSQL
//     URL (never PGlite / file), database name + owner equal to --expect-db-name / --expect-db-owner,
//     connected role not a superuser, no staging identity, nothing inside the repository or an
//     acceptance / backup directory.
//   * Refuses existing or non-empty targets: an auth database file (any size), -wal/-shm, any table
//     in commerce / learning / content / identity, any commerce.schema_migrations row, the completion
//     marker. Nothing is ever dropped, truncated or overwritten.
//   * The schemas come from the application's own code (single source of truth): lib/auth/database.ts
//     + scripts/migrate-auth-lms.js (lms_01), the lib/commerce/db.ts migration registry (01 … 10, incl.
//     10_student_uuid), lib/content/db.ts. The content store is copied by scripts/init-content-store.js.
//   * Audit: one JSON line per confirmed step in <data-dir>/audit/initialization.log.jsonl (append-only,
//     0600). Never a password, token, key or credential-bearing URL.
//   * Run from the release checkout (frontend/node_modules installed) with the application STOPPED.
// Exit codes: 0 ok, 2 refused, 1 unexpected error.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const FRONTEND = path.join(REPO, 'frontend');
const TOOL_VERSION = 'tenq-prod-init/1.0.0';
const PHASES = ['preflight', 'auth', 'commerce', 'content-schema', 'content-store', 'verify', 'marker', 'all'];
const MARKER = 'INITIALIZATION_COMPLETED.json';
const PG_SCHEMAS = ['commerce', 'learning', 'content', 'identity'];
const REQUIRED_CONTENT_STORES = ['courses.json', 'subjects.json', 'course-subjects.json', 'chapters.json', 'topics.json', 'exams.json',
  'test-series.json', 'questions.json', 'videos.json', 'documents.json'];
const SUSPICIOUS_DB_NAME = /(dev|test|accept|staging|rehears|sandbox|demo)/i;
// Test offers seeded by migrations/commerce/03_orders_coupons_settlement_schema.sql, column for column.
// Never launch offers: removed from a brand-new production database (D-5 / D-8), and ONLY when a row
// equals this seed in every seeded column (and nothing ever reserved or redeemed it). Any difference
// stops the initialization with nothing removed. scripts/test-prod-init-phase4-3.js proves on a real
// PostgreSQL that these values are exactly what migration 03 inserts.
const SEED_COUPON_ROWS = {
  BITSAT500: { description: 'Flat ₹500 discount for BITSAT Champions batch enrollments.', discount_type: 'FLAT', discount_value: 500, minimum_order_amount: 2000, maximum_discount_amount: 500, total_redemption_limit: 500, per_student_redemption_limit: 1, applicable_courses: '["1"]', starts_at: '2026-11-01T00:00:00.000Z', expires_at: '2026-12-31T23:59:59.000Z', is_active: true, times_redeemed: 42 },
  EARLYBIRD: { description: '20% off for early aspirant enrollments.', discount_type: 'PERCENTAGE', discount_value: 20, minimum_order_amount: 1000, maximum_discount_amount: 1000, total_redemption_limit: 200, per_student_redemption_limit: 1, applicable_courses: '[]', starts_at: '2026-11-01T00:00:00.000Z', expires_at: '2026-12-31T23:59:59.000Z', is_active: true, times_redeemed: 78 },
  RANKER10: { description: '10% discount on all mock test series and course packs.', discount_type: 'PERCENTAGE', discount_value: 10, minimum_order_amount: 500, maximum_discount_amount: 500, total_redemption_limit: 1000, per_student_redemption_limit: 2, applicable_courses: '[]', starts_at: '2026-11-01T00:00:00.000Z', expires_at: '2027-06-30T23:59:59.000Z', is_active: true, times_redeemed: 115 },
};
const SEED_COUPONS = Object.fromEntries(Object.entries(SEED_COUPON_ROWS).map(([k, v]) => [k, v.times_redeemed]));
const SEED_COLUMNS = Object.keys(SEED_COUPON_ROWS.BITSAT500);
/** Normalises one commerce.coupons row to the seed's representation (numbers, JSON text, UTC ISO). */
function normaliseCouponRow(r) {
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  const ts = (v) => (v === null || v === undefined ? null : new Date(v).toISOString());
  const json = (v) => (v === null || v === undefined ? null : JSON.stringify(typeof v === 'string' ? JSON.parse(v) : v));
  return { description: r.description, discount_type: r.discount_type, discount_value: num(r.discount_value), minimum_order_amount: num(r.minimum_order_amount), maximum_discount_amount: num(r.maximum_discount_amount), total_redemption_limit: num(r.total_redemption_limit), per_student_redemption_limit: num(r.per_student_redemption_limit), applicable_courses: json(r.applicable_courses), starts_at: ts(r.starts_at), expires_at: ts(r.expires_at), is_active: r.is_active === true || r.is_active === 't', times_redeemed: num(r.times_redeemed) };
}
/** Columns in which a row differs from its migration-03 seed ([] = exact match; null = not a seed code). */
function seedCouponDifferences(r) {
  const want = SEED_COUPON_ROWS[r.code];
  if (!want) return null;
  const got = normaliseCouponRow(r);
  return SEED_COLUMNS.filter((c) => JSON.stringify(got[c]) !== JSON.stringify(want[c]));
}

class Refusal extends Error { constructor(m) { super(m); this.refusal = true; } }
const refuse = (m) => { throw new Refusal(m); };
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const within = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const utcStamp = (d = new Date()) => d.toISOString().slice(0, 10).replace(/-/g, '');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a === '--accept-integer-only-commerce') out.acceptIntegerOnly = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
    else out._.push(a);
  }
  return out;
}

/** postgres://user@host:port/db — the password is never kept. */
function describeDatabaseUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { refuse('DATABASE_URL is not a valid URL.'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) refuse(`DATABASE_URL must be a PostgreSQL URL (got scheme ${u.protocol}); PGlite and file databases are never production targets.`);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!db) refuse('DATABASE_URL has no database name.');
  return { user: decodeURIComponent(u.username || ''), host: u.hostname, port: u.port || '5432', database: db, redacted: `postgres://${u.username ? decodeURIComponent(u.username) + '@' : ''}${u.hostname}:${u.port || '5432'}/${db}` };
}

function gitCommit() {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
  if (r.status === 0) return r.stdout.trim();
  // Phase 4.6: the operator image has no git; the release commit is baked in at build time.
  const env = String(process.env.TENQ_RELEASE_COMMIT || '').trim();
  if (/^[0-9a-f]{7,40}$/i.test(env)) return env;
  try { const f = fs.readFileSync(path.join(REPO, 'RELEASE_COMMIT'), 'utf8').trim(); if (/^[0-9a-f]{7,40}$/i.test(f)) return f; } catch { /* not an operator image */ }
  return null;
}

/** Context checks shared by every phase (read-only). */
function environmentChecks(a, checks) {
  const ok = (name, detail) => checks.push({ check: name, result: 'PASS', detail });
  if (process.env.NODE_ENV !== 'production') refuse('NODE_ENV must be "production".');
  ok('NODE_ENV', 'production');
  for (const k of ['TEST_DATABASE_MODE', 'TEST_SQLITE_PATH', 'TEST_PGLITE_DIR', 'ALLOW_PGLITE_IN_PRODUCTION']) if (process.env[k]) refuse(`${k} is set; test / PGlite settings are never allowed during production initialization.`);
  const dataDirArg = a['data-dir'];
  if (!dataDirArg || !path.isAbsolute(dataDirArg)) refuse('--data-dir <absolute path> is required.');
  const envDir = process.env.DATA_STORE_DIR;
  if (!envDir || !path.isAbsolute(envDir)) refuse('DATA_STORE_DIR must be set to an absolute path.');
  const dataDir = path.resolve(dataDirArg);
  if (path.resolve(envDir) !== dataDir) refuse('DATA_STORE_DIR and --data-dir differ.');
  if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) refuse(`--data-dir ${dataDir} does not exist (the persistent volume must be mounted first).`);
  for (const forbidden of [REPO, path.join(os.homedir(), '.cache')]) if (within(dataDir, forbidden)) refuse(`--data-dir is inside ${forbidden}; production data never lives in the repository.`);
  if (/(^|[\\/])(\.next|standalone|backups?|isolated_acceptance_env|10q_lms_acceptance_env_[^\\/]*|incident_evidence)([\\/]|$)/i.test(dataDir)) refuse('--data-dir points into a build, backup, evidence or acceptance directory.');
  if (within(process.cwd(), dataDir)) refuse('do not run the tool from inside the data directory.');
  ok('data directory', dataDir);
  if (fs.existsSync(path.join(dataDir, 'database', MARKER))) refuse(`${MARKER} exists: this data directory has already been initialized (ALREADY_INITIALIZED).`);
  ok('completion marker', 'absent');
  if (!process.env.DATABASE_URL) refuse('DATABASE_URL is not set.');
  const db = describeDatabaseUrl(process.env.DATABASE_URL);
  if (!a['expect-db-name'] || !a['expect-db-owner']) refuse('--expect-db-name and --expect-db-owner are required.');
  if (db.database !== a['expect-db-name']) refuse(`DATABASE_URL database "${db.database}" differs from --expect-db-name "${a['expect-db-name']}".`);
  if (SUSPICIOUS_DB_NAME.test(db.database)) refuse(`database name "${db.database}" looks like a development / test / staging database.`);
  ok('DATABASE_URL', db.redacted);
  if (!a.operator || String(a.operator).trim().length < 2) refuse('--operator "<name>" is required.');
  if (!fs.existsSync(path.join(FRONTEND, 'node_modules', 'jiti')) || !fs.existsSync(path.join(FRONTEND, 'node_modules', 'pg'))) refuse('run from the release checkout with frontend/node_modules installed (jiti, pg).');
  return { dataDir, db };
}

function confirmGate(a, db) {
  if (!a.confirm) return false;
  const expected = `INIT-${db.database}-${utcStamp()}`;
  if (process.env.TENQ_INIT_CONFIRM !== expected) refuse(`--confirm requires TENQ_INIT_CONFIRM=INIT-<database>-<YYYYMMDD UTC> to be typed by the operator (expected for today: INIT-${db.database}-${utcStamp()}).`);
  if (!a['owner-approval'] || String(a['owner-approval']).trim().length < 3) refuse('--owner-approval "<signed decision register reference>" is required with --confirm.');
  return true;
}

async function pgClient() {
  const { Client } = require(path.join(FRONTEND, 'node_modules', 'pg'));
  // Phase 4.6: the read-only checks use exactly the application's TLS policy (lib/db-tls.ts):
  // verify-full against DATABASE_SSL_CA / PGSSLROOTCERT for every non-loopback host. (Before, they
  // verified against the system CA store only, which rejects the private PostgreSQL CA used on the
  // Docker network, so preflight could never connect in the production topology.)
  const { postgresPoolTarget } = await loadApp('lib/db-tls.ts');
  const c = new Client(postgresPoolTarget(process.env.DATABASE_URL));
  await c.connect();
  return c;
}

/** Read-only PostgreSQL identity, ownership and emptiness facts. */
async function inspectPostgres(a) {
  const c = await pgClient();
  try {
    const id = (await c.query(`SELECT current_database() AS db, current_user AS usr, r.rolsuper AS super, o.rolname AS owner, current_setting('server_version') AS version
                               FROM pg_database d JOIN pg_roles o ON o.oid = d.datdba JOIN pg_roles r ON r.rolname = current_user WHERE d.datname = current_database()`)).rows[0];
    const tables = (await c.query(`SELECT table_schema, COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = ANY($1) GROUP BY table_schema`, [PG_SCHEMAS])).rows;
    const tableCount = Object.fromEntries(PG_SCHEMAS.map((s) => [s, Number((tables.find((t) => t.table_schema === s) || { n: 0 }).n)]));
    const staging = (await c.query(`SELECT to_regclass('content.environment_identity') AS t`)).rows[0].t;
    const migrations = (await c.query(`SELECT to_regclass('commerce.schema_migrations') AS t`)).rows[0].t
      ? (await c.query('SELECT version FROM commerce.schema_migrations ORDER BY version')).rows.map((r) => r.version) : [];
    return { id, tableCount, staging: !!staging, migrations };
  } finally {
    await c.end();
  }
}

function registryVersions() {
  // Read from the single source of truth (never a copied list).
  const src = fs.readFileSync(path.join(FRONTEND, 'lib', 'commerce', 'db.ts'), 'utf8');
  return [...src.matchAll(/version:\s*'(\d{2}_[a-z0-9_]+)'/g)].map((m) => m[1]);
}

function authPaths(dataDir) {
  const dir = path.join(dataDir, 'database');
  return { dir, db: path.join(dir, '10q_auth_dev.db') };
}

function audit(ctx, entry) {
  if (!ctx.confirmed) return;
  const dir = path.join(ctx.dataDir, 'audit');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const line = JSON.stringify({ at: new Date().toISOString(), tool: TOOL_VERSION, gitCommit: ctx.commit, operator: String(ctx.a.operator).trim(), ownerApproval: String(ctx.a['owner-approval'] || '').trim(), target: { database: ctx.db.redacted, server: ctx.pg ? ctx.pg.id.version : null, dataDir: ctx.dataDir }, ...entry });
  fs.appendFileSync(path.join(dir, 'initialization.log.jsonl'), line + '\n', { mode: 0o600 });
}

function auditEntries(dataDir) {
  const f = path.join(dataDir, 'audit', 'initialization.log.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

async function loadApp(rel) {
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true, moduleCache: true });
  return jiti.import(path.join(FRONTEND, rel));
}

// ------------------------------------------------------------------------------------------------
async function phasePreflight(ctx) {
  const { checks, dataDir } = ctx;
  const ok = (n, d) => checks.push({ check: n, result: 'PASS', detail: d });
  const pg = ctx.pg;
  if (pg.id.super) refuse(`the connected role "${pg.id.usr}" is a superuser; initialize as the application role.`);
  ok('role is not superuser', pg.id.usr);
  if (pg.id.owner !== ctx.a['expect-db-owner']) refuse(`database owner "${pg.id.owner}" differs from --expect-db-owner "${ctx.a['expect-db-owner']}".`);
  if (pg.id.usr !== pg.id.owner) refuse(`connected role "${pg.id.usr}" does not own the database (owner "${pg.id.owner}").`);
  ok('database owner', `${pg.id.owner} (${pg.id.db}, PostgreSQL ${pg.id.version})`);
  if (pg.staging) refuse('the target database identifies itself as STAGING (content.environment_identity exists).');
  ok('not a staging database', 'content.environment_identity absent');
  const reg = registryVersions();
  if (!reg.includes('10_student_uuid') && !ctx.a.acceptIntegerOnly) refuse('the application registry has no 10_student_uuid migration (D-13 option A requires it); --accept-integer-only-commerce is an explicit, audited waiver.');
  ok('migration registry', `${reg.length} versions, last ${reg[reg.length - 1]}`);
  const free = fs.statfsSync ? (() => { const s = fs.statfsSync(dataDir); return Number(s.bavail) * Number(s.bsize); })() : null;
  if (free !== null && free < 1024 ** 3) refuse(`less than 1 GiB free in ${dataDir}.`);
  ok('free space', free === null ? 'unknown' : `${Math.floor(free / 1024 ** 2)} MiB`);
  ok('clock', `${new Date().toISOString()} (TZ ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  const backupTool = path.join(REPO, 'scripts', 'backup', 'tenq-backup.js');
  if (!fs.existsSync(backupTool)) refuse('scripts/backup/tenq-backup.js is missing (backup prerequisite).');
  ok('backup tool', 'scripts/backup/tenq-backup.js present');
  // Phase 4.4: the password reuse blocklist is mandatory in production (every password-setting path
  // refuses with 503 without it). Validated here; contents are never printed, only the digest count.
  const blf = process.env.PASSWORD_BLOCKLIST_FILE;
  if (!blf || !path.isAbsolute(blf)) refuse('PASSWORD_BLOCKLIST_FILE must be set to an absolute path (create it with scripts/password-blocklist.js --out <file>).');
  if (within(path.resolve(blf), REPO)) refuse('PASSWORD_BLOCKLIST_FILE must be outside the repository.');
  let bl;
  try { bl = JSON.parse(fs.readFileSync(blf, 'utf8')); } catch { refuse('PASSWORD_BLOCKLIST_FILE is not readable JSON.'); }
  const blProblems = require('../password-blocklist').validate(bl);
  if (blProblems.length) refuse(`PASSWORD_BLOCKLIST_FILE is invalid: ${blProblems.join('; ')}`);
  const { RETIRED_PASSWORD_SHA256 } = require('../assign-admin-role');
  if (![...RETIRED_PASSWORD_SHA256].every((h) => bl.hashes.includes(h))) refuse('PASSWORD_BLOCKLIST_FILE does not contain every retired credential digest (regenerate it with scripts/password-blocklist.js).');
  ok('password blocklist', `${bl.hashes.length} digest(s), retired credentials included`);
  // Facts that later phases refuse on (reported here so the dry run shows them up front).
  const auth = authPaths(dataDir);
  checks.push({ check: 'auth store', result: fs.existsSync(auth.db) ? 'EXISTS (auth phase will refuse)' : 'absent', detail: auth.db });
  checks.push({ check: 'PostgreSQL tables', result: Object.values(pg.tableCount).some((n) => n > 0) ? 'NON-EMPTY (commerce/content phases will refuse)' : 'none', detail: JSON.stringify(pg.tableCount) });
  return { registry: reg };
}

async function phaseAuth(ctx) {
  const { dataDir, checks } = ctx;
  const p = authPaths(dataDir);
  if (fs.existsSync(p.db)) refuse(`auth store already exists: ${p.db} (existing store; nothing is ever overwritten).`);
  for (const s of ['-wal', '-shm', '-journal']) if (fs.existsSync(p.db + s)) refuse(`${path.basename(p.db + s)} exists without its database: investigate before initializing.`);
  const plan = { create: p.db, schema: 'lib/auth/database.ts (application routine)', then: 'scripts/migrate-auth-lms.js --apply (lms_01_account_identity)', users: 0 };
  if (!ctx.confirmed) return { plan };
  fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  const { AuthDb, closeSqliteDb } = await loadApp('lib/auth/database.ts');
  AuthDb.countAdmins(); // first open creates the schema exactly as the application does
  closeSqliteDb();
  const { DatabaseSync } = require('node:sqlite');
  { const d = new DatabaseSync(p.db); d.exec('PRAGMA wal_checkpoint(TRUNCATE);'); d.close(); }
  const bk = path.join(dataDir, 'audit', 'init-auth-backup');
  fs.mkdirSync(bk, { recursive: true, mode: 0o700 });
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'migrate-auth-lms.js'), '--db', p.db, '--apply', '--backup-dir', bk], { encoding: 'utf8', env: process.env });
  if (r.status !== 0) throw new Error(`lms_01 migration failed: ${(r.stderr || r.stdout || '').slice(0, 400)}`);
  const d = new DatabaseSync(p.db, { readOnly: true });
  let facts;
  try {
    const cols = d.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    facts = {
      users: Number(d.prepare('SELECT COUNT(*) c FROM users').get().c),
      publicId: cols.includes('publicId'), emailVerifiedAt: cols.includes('emailVerifiedAt'),
      lms01: !!d.prepare("SELECT 1 FROM auth_schema_migrations WHERE version = 'lms_01_account_identity'").get(),
      integrity: d.prepare('PRAGMA integrity_check').get().integrity_check,
    };
  } finally { d.close(); }
  if (facts.users !== 0 || !facts.publicId || !facts.emailVerifiedAt || !facts.lms01 || facts.integrity !== 'ok') throw new Error(`auth verification failed: ${JSON.stringify(facts)}`);
  try { fs.chmodSync(p.dir, 0o700); fs.chmodSync(p.db, 0o600); } catch { /* not supported on this filesystem */ }
  checks.push({ check: 'auth store created', result: 'PASS', detail: JSON.stringify(facts) });
  return { plan, facts };
}

/**
 * Migration 03 seeds BITSAT500 / EARLYBIRD / RANKER10 (active, counters 42 / 78 / 115). On a brand-new
 * database they are removed, but only if EVERY coupon row is exactly one of those seed rows (every
 * seeded column equal) and no redemption exists at all; anything else throws with nothing removed,
 * for investigation. A real (non-seed) coupon is never removed, and no coupon is ever created here.
 * `db` is any client with query(sql, params) → { rows } (pg Pool / Client or PGlite).
 * Returns the removed codes (codes only: no secret, no personal data).
 */
async function removeSeedCoupons(db) {
  const seeded = (await db.query(`SELECT id, code, ${SEED_COLUMNS.join(', ')} FROM commerce.coupons ORDER BY code`)).rows;
  const unexpected = seeded.map((r) => ({ code: r.code, diff: seedCouponDifferences(r) })).filter((x) => x.diff === null || x.diff.length);
  if (unexpected.length) throw new Error(`coupon rows differ from the migration-03 seed; nothing removed: ${unexpected.map((x) => `${x.code} (${x.diff === null ? 'not a seed code' : x.diff.join(', ')})`).join('; ')}`);
  const used = Number((await db.query('SELECT COUNT(*)::int AS n FROM commerce.coupon_redemptions')).rows[0].n);
  if (used) throw new Error('coupon redemptions exist on a database that should be brand new; nothing removed');
  if (!seeded.length) return [];
  // The DELETE repeats the guard (seed codes, ids read above, no redemption) so a row changed or
  // redeemed in between is not removed; the row count must match exactly or the transaction-less
  // statement is reported (rows that did not match stay in place).
  const del = await db.query(`DELETE FROM commerce.coupons c WHERE c.id = ANY($1::uuid[]) AND c.code = ANY($2::text[])
                                AND NOT EXISTS (SELECT 1 FROM commerce.coupon_redemptions r WHERE r.coupon_id = c.id) RETURNING c.code`,
  [seeded.map((r) => r.id), Object.keys(SEED_COUPONS)]);
  const removed = del.rows.map((r) => r.code).sort();
  if (removed.length !== seeded.length) throw new Error(`seed coupon removal matched ${removed.length} of ${seeded.length} row(s); investigate (removed: ${removed.join(', ') || 'none'})`);
  return removed;
}

async function phaseCommerce(ctx) {
  const pg = ctx.pg;
  for (const s of ['commerce', 'learning', 'identity']) if (pg.tableCount[s] > 0) refuse(`schema ${s} already contains ${pg.tableCount[s]} table(s) (non-empty target).`);
  if (pg.migrations.length) refuse(`commerce.schema_migrations already records ${pg.migrations.length} version(s).`);
  const reg = registryVersions();
  const plan = { apply: reg, via: 'lib/commerce/db.ts registry under its advisory lock', rows: 0,
    seedCoupons: `remove the ${Object.keys(SEED_COUPONS).length} test coupons that migration 03 seeds into every new database (${Object.keys(SEED_COUPONS).join(', ')}; fabricated redemption counters) — D-5 / D-8: production starts with no coupon` };
  if (!ctx.confirmed) return { plan };
  const { getCommerceDb, closeCommerceDb } = await loadApp('lib/commerce/db.ts');
  const db = await getCommerceDb();
  try {
    const removedSeedCoupons = await removeSeedCoupons(db);
    const applied = (await db.query('SELECT version FROM commerce.schema_migrations ORDER BY version')).rows.map((r) => r.version);
    if (JSON.stringify(applied) !== JSON.stringify([...reg].sort())) throw new Error(`recorded versions ${JSON.stringify(applied)} differ from the registry ${JSON.stringify(reg)}`);
    const tables = (await db.query(`SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_schema IN ('commerce','learning') AND table_type = 'BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t);
    const nonEmpty = [];
    for (const t of tables) {
      if (t === 'commerce.schema_migrations') continue;
      const n = Number((await db.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n);
      if (n) nonEmpty.push(`${t}=${n}`);
    }
    if (nonEmpty.length) throw new Error(`tables are not empty after initialization: ${nonEmpty.join(', ')}`);
    const seq = (await db.query('SELECT last_value::int AS v, is_called FROM commerce.invoice_number_seq')).rows[0];
    if (!(Number(seq.v) === 1 && seq.is_called === false)) throw new Error(`invoice_number_seq is not at its start (${JSON.stringify(seq)})`);
    const facts = { versions: applied.length, last: applied[applied.length - 1], tables: tables.length, rows: 0, invoiceSeq: 'starts at 1', removedSeedCoupons };
    ctx.checks.push({ check: 'commerce + learning created', result: 'PASS', detail: JSON.stringify(facts) });
    return { plan, facts };
  } finally { await closeCommerceDb(); }
}

async function phaseContentSchema(ctx) {
  if (ctx.pg.tableCount.content > 0) refuse(`schema content already contains ${ctx.pg.tableCount.content} table(s) (non-empty target).`);
  const plan = { apply: ['migrations/content/01_blog_cms_schema.sql', 'content.blog_preview_tokens'], via: 'lib/content/db.ts', never: '00_staging_environment_identity_provisioning.sql' };
  if (!ctx.confirmed) return { plan };
  const { getContentDb, closeContentDb } = await loadApp('lib/content/db.ts');
  const db = await getContentDb();
  try {
    const tables = (await db.query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'content' AND table_type = 'BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t);
    if (!tables.includes('blogs') || !tables.includes('blog_preview_tokens')) throw new Error(`content schema incomplete: ${tables.join(', ')}`);
    if (tables.includes('environment_identity')) throw new Error('staging identity table present after initialization');
    for (const t of tables) { const n = Number((await db.query(`SELECT COUNT(*)::int AS n FROM content.${t}`)).rows[0].n); if (n) throw new Error(`content.${t} has ${n} row(s)`); }
    const facts = { tables: tables.length, rows: 0 };
    ctx.checks.push({ check: 'content schema created', result: 'PASS', detail: JSON.stringify(facts) });
    return { plan, facts };
  } finally { await closeContentDb(); }
}

async function phaseContentStore(ctx) {
  const a = ctx.a;
  if (!a['content-source'] || !a['content-manifest']) refuse('--content-source <frozen approved dir> and --content-manifest <manifest.json> are required (catalogue checklist I-2).');
  const src = path.resolve(a['content-source']);
  if (!fs.existsSync(src)) refuse(`content source not found: ${src}`);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.resolve(a['content-manifest']), 'utf8')); } catch { refuse('--content-manifest is not readable JSON.'); }
  const files = manifest && manifest.files;
  if (!files || typeof files !== 'object' || !Object.keys(files).length) refuse('the content manifest must contain { "files": { "<name>.json": "<sha256>" } }.');
  for (const f of fs.readdirSync(src).filter((x) => x.endsWith('.json'))) if (!(f in files)) refuse(`${f} is in the content source but not in the approved manifest.`);
  for (const [f, h] of Object.entries(files)) {
    const p = path.join(src, f);
    if (!fs.existsSync(p)) refuse(`${f} is in the approved manifest but missing from the content source.`);
    if (sha256File(p) !== String(h).toLowerCase()) refuse(`${f} differs from the owner-approved manifest (sha256).`);
  }
  for (const f of REQUIRED_CONTENT_STORES) if (!(f in files)) refuse(`the approved content lacks the required store ${f}.`);
  const existing = fs.existsSync(path.join(ctx.dataDir, 'data')) ? fs.readdirSync(path.join(ctx.dataDir, 'data')).filter((f) => f.endsWith('.json')) : [];
  if (existing.length) refuse(`${ctx.dataDir}/data already contains ${existing.length} JSON store(s) (existing content).`);
  const args = [path.join(REPO, 'scripts', 'init-content-store.js'), '--source', src, '--target', ctx.dataDir, '--operator', String(a.operator)];
  if (a['documents-source']) args.push('--documents-source', path.resolve(a['documents-source']));
  const plan = { tool: 'scripts/init-content-store.js', source: src, approvedFiles: Object.keys(files).length, documentsSource: a['documents-source'] || null };
  const dry = spawnSync(process.execPath, args, { encoding: 'utf8', env: process.env });
  if (dry.status !== 0) refuse(`init-content-store dry run refused: ${(dry.stderr || dry.stdout || '').trim().slice(0, 400)}`);
  if (!ctx.confirmed) return { plan };
  const r = spawnSync(process.execPath, [...args, '--confirm'], { encoding: 'utf8', env: process.env });
  if (r.status !== 0) throw new Error(`init-content-store failed: ${(r.stderr || r.stdout || '').slice(0, 400)}`);
  const copied = {};
  for (const [f, h] of Object.entries(files)) {
    const t = path.join(ctx.dataDir, 'data', f);
    if (['test-attempts.json', 'doubts.json', 'coupons.json'].includes(f)) { if (fs.existsSync(t)) throw new Error(`${f} must never be copied`); continue; }
    if (!fs.existsSync(t) || sha256File(t) !== String(h).toLowerCase()) throw new Error(`${f}: target does not match the approved manifest`);
    copied[f] = true;
  }
  fs.mkdirSync(path.join(ctx.dataDir, 'storage', 'doubt_attachments'), { recursive: true, mode: 0o700 });
  const facts = { copied: Object.keys(copied).length, studentAndRetiredStoresCopied: 0, doubtAttachments: 'created empty' };
  ctx.checks.push({ check: 'content store copied', result: 'PASS', detail: JSON.stringify(facts) });
  return { plan, facts };
}

async function phaseVerify(ctx) {
  const problems = [];
  const p = authPaths(ctx.dataDir);
  if (!fs.existsSync(p.db)) problems.push('auth store missing');
  else {
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(p.db, { readOnly: true });
    try {
      const cols = d.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
      if (!cols.includes('publicId')) problems.push('users.publicId missing');
      if (!d.prepare("SELECT 1 FROM sqlite_master WHERE name = 'auth_schema_migrations'").get() || !d.prepare("SELECT 1 FROM auth_schema_migrations WHERE version = 'lms_01_account_identity'").get()) problems.push('lms_01 not recorded');
      const users = Number(d.prepare('SELECT COUNT(*) c FROM users').get().c);
      const noUuid = cols.includes('publicId') ? Number(d.prepare('SELECT COUNT(*) c FROM users WHERE publicId IS NULL').get().c) : users;
      if (noUuid) problems.push(`${noUuid} account(s) without publicId`);
    } finally { d.close(); }
  }
  const pg = await inspectPostgres(ctx.a);
  const reg = registryVersions();
  if (JSON.stringify(pg.migrations) !== JSON.stringify([...reg].sort())) problems.push(`commerce.schema_migrations ${JSON.stringify(pg.migrations)} != registry`);
  if (pg.staging) problems.push('staging identity present');
  const c = await pgClient();
  try {
    if (!(await c.query(`SELECT to_regclass('content.blogs') AS t`)).rows[0].t) problems.push('content.blogs missing');
    const nulls = [];
    for (const t of ['commerce.orders', 'commerce.enrollments', 'learning.student_doubts', 'learning.student_notes']) {
      const r = await c.query(`SELECT COUNT(*)::int AS n FROM ${t} WHERE student_uuid IS NULL`).catch(() => null);
      if (!r) nulls.push(`${t}: student_uuid column missing`); else if (Number(r.rows[0].n)) nulls.push(`${t}: ${r.rows[0].n} row(s) without student_uuid`);
    }
    problems.push(...nulls);
  } finally { await c.end(); }
  for (const f of REQUIRED_CONTENT_STORES) if (!fs.existsSync(path.join(ctx.dataDir, 'data', f))) problems.push(`content store ${f} missing`);
  for (const f of ['test-attempts.json', 'doubts.json', 'coupons.json']) if (fs.existsSync(path.join(ctx.dataDir, 'data', f))) problems.push(`${f} must not be in a fresh production store`);
  if (problems.length) refuse(`verification failed: ${problems.join('; ')}`);
  ctx.checks.push({ check: 'end-to-end verification', result: 'PASS', detail: 'auth, commerce, learning, content schema and content store consistent' });
  return { facts: { problems: 0 } };
}

async function phaseMarker(ctx) {
  const done = new Set(auditEntries(ctx.dataDir).filter((e) => e.result === 'SUCCESS').map((e) => e.phase));
  for (const ph of ['auth', 'commerce', 'content-schema', 'content-store', 'verify']) if (!done.has(ph)) refuse(`phase ${ph} has no successful audit record; the marker is written only after every phase.`);
  const bdir = ctx.a['backup-dir'] ? path.resolve(ctx.a['backup-dir']) : null;
  if (!bdir || !fs.existsSync(path.join(bdir, 'COMPLETE')) || !fs.existsSync(path.join(bdir, 'manifest.json'))) refuse('--backup-dir must point at a COMPLETED tenq-backup backup taken after initialization (and verified with `tenq-backup.js verify`).');
  let complete; let manifest;
  try { complete = JSON.parse(fs.readFileSync(path.join(bdir, 'COMPLETE'), 'utf8')); manifest = JSON.parse(fs.readFileSync(path.join(bdir, 'manifest.json'), 'utf8')); } catch { refuse('backup COMPLETE / manifest.json unreadable.'); }
  if (complete.manifestSha256 !== sha256File(path.join(bdir, 'manifest.json'))) refuse('backup manifest does not match its COMPLETE record (corrupted).');
  const lastInit = [...auditEntries(ctx.dataDir)].filter((e) => e.phase === 'verify' && e.result === 'SUCCESS').pop();
  if (!manifest.startedAt || new Date(manifest.startedAt) < new Date(lastInit.at)) refuse('the backup predates the verification of the initialized stores; take a new full backup.');
  const plan = { marker: path.join(ctx.dataDir, 'database', MARKER), backupId: manifest.backupId };
  if (!ctx.confirmed) return { plan };
  const record = { kind: 'INITIALIZATION_COMPLETED', at: new Date().toISOString(), tool: TOOL_VERSION, gitCommit: ctx.commit, database: ctx.db.redacted, server: ctx.pg.id.version,
    registry: registryVersions(), authDbSha256: sha256File(authPaths(ctx.dataDir).db), firstBackup: { backupId: manifest.backupId, manifestSha256: complete.manifestSha256 },
    operator: String(ctx.a.operator).trim(), ownerApproval: String(ctx.a['owner-approval']).trim() };
  fs.writeFileSync(plan.marker, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  ctx.checks.push({ check: 'completion marker', result: 'PASS', detail: plan.marker });
  return { plan, facts: { marker: plan.marker } };
}

const RUNNERS = { preflight: phasePreflight, auth: phaseAuth, commerce: phaseCommerce, 'content-schema': phaseContentSchema, 'content-store': phaseContentStore, verify: phaseVerify, marker: phaseMarker };

async function run(argv) {
  const a = parseArgs(argv);
  const phase = a._[0];
  const checks = [];
  const out = { tool: TOOL_VERSION, phase, mode: a.confirm ? 'CONFIRM' : 'DRY_RUN', checks, results: {} };
  try {
    if (!PHASES.includes(phase)) refuse(`phase must be one of: ${PHASES.join(', ')}`);
    const { dataDir, db } = environmentChecks(a, checks);
    const confirmed = confirmGate(a, db);
    const ctx = { a, dataDir, db, checks, confirmed, commit: gitCommit() };
    process.chdir(REPO); // the application locates migrations/ relative to the working directory
    const sequence = phase === 'all' ? ['preflight', 'auth', 'commerce', 'content-schema', 'content-store', 'verify'] : [phase];
    if (phase === 'all' && confirmed) {
      // Validate every phase (dry) BEFORE writing anything, so a refusal can never leave a
      // half-initialized target (e.g. a missing content manifest after the databases were created).
      const dry = { ...ctx, confirmed: false, checks: [] };
      for (const ph of sequence) { if (ph === 'verify') continue; dry.pg = await inspectPostgres(a); await RUNNERS[ph](dry); }
    }
    for (const ph of sequence) {
      // Every phase re-reads the target and re-runs the identity / ownership checks first.
      ctx.pg = await inspectPostgres(a);
      if (ph !== 'preflight') await phasePreflight({ ...ctx, checks: [] });
      if (!confirmed && ph === 'verify') { out.results[ph] = { plan: 'read-only end-to-end verification (runs with --confirm, after the stores exist)' }; continue; }
      let r;
      try {
        r = await RUNNERS[ph](ctx); // without --confirm each phase only checks and returns its plan
      } catch (e) {
        if (confirmed) audit(ctx, { phase: ph, action: 'REFUSE', result: e.refusal ? 'REFUSED' : 'ERROR', reason: e.message });
        throw e;
      }
      out.results[ph] = r;
      if (confirmed && ph !== 'preflight') audit(ctx, { phase: ph, action: ph === 'verify' ? 'VERIFY' : ph === 'marker' ? 'WRITE_MARKER' : 'INITIALIZE', result: 'SUCCESS', facts: r.facts || null });
    }
    out.status = confirmed ? 'APPLIED' : 'DRY_RUN_OK';
    return { code: 0, out };
  } catch (e) {
    out.status = e.refusal ? 'REFUSED' : 'ERROR';
    out.reason = e.message;
    return { code: e.refusal ? 2 : 1, out };
  }
}

module.exports = { run, describeDatabaseUrl, registryVersions, SEED_COUPON_ROWS, seedCouponDifferences, removeSeedCoupons };

if (require.main === module) {
  run(process.argv.slice(2)).then(({ code, out }) => {
    const text = JSON.stringify(out, null, 2);
    const a = parseArgs(process.argv.slice(2));
    if (a.report) { try { fs.writeFileSync(path.resolve(a.report), text + '\n', { mode: 0o600 }); } catch {} }
    (code === 0 ? console.log : console.error)(text);
    process.exit(code);
  });
}
