#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — operator database tool (Phase 4.6). Runs inside the operator container
// (deploy/operator) or from a release checkout. Never prints a password, token, hash or e-mail.
//
//   node scripts/operator/tenq-db.js health                 read-only health of every store
//   node scripts/operator/tenq-db.js migrations             registry vs applied migrations (read-only)
//   node scripts/operator/tenq-db.js migrate --operator "<name>" --backup-id <verified backup id>
//        [--confirm]   (with TENQ_MIGRATE_CONFIRM=MIGRATE-<database>-<YYYYMMDD UTC>)
//   node scripts/operator/tenq-db.js password-policy        validate PASSWORD_BLOCKLIST_FILE
//
// Connects with DATABASE_URL (the NON-superuser application role) using the application's own TLS
// policy (lib/db-tls.ts: verify-full against PGSSLROOTCERT). Refuses a superuser connection.
// "migrate" is for an ALREADY INITIALIZED database being upgraded to a new release (application
// stopped, verified backup taken first); a new database is created only by tenq-prod-init.
// It applies the application's own migration registry (lib/commerce/db.ts, lib/content/db.ts) under
// the application's advisory lock; it never runs SQL of its own.
// Exit codes: 0 ok / healthy, 2 refused, 4 unhealthy, 1 unexpected error.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const FRONTEND = path.join(REPO, 'frontend');
const AUTH_DB_REL = path.join('database', '10q_auth_dev.db');

class Refusal extends Error { constructor(m) { super(m); this.refusal = true; } }
const refuse = (m) => { throw new Refusal(m); };
const utcStamp = (d = new Date()) => d.toISOString().slice(0, 10).replace(/-/g, '');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
    else out._.push(a);
  }
  return out;
}

async function loadApp(rel) {
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true, moduleCache: true });
  return jiti.import(path.join(FRONTEND, rel));
}

function dataDir() {
  const d = process.env.DATA_STORE_DIR;
  if (!d || !path.isAbsolute(d)) refuse('DATA_STORE_DIR must be set to an absolute path.');
  return d;
}

function redactedDb() {
  if (!process.env.DATABASE_URL) refuse('DATABASE_URL is not set.');
  let u; try { u = new URL(process.env.DATABASE_URL); } catch { refuse('DATABASE_URL is not a valid URL.'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) refuse('DATABASE_URL must be a PostgreSQL URL.');
  return { user: decodeURIComponent(u.username), database: decodeURIComponent(u.pathname.slice(1)), host: u.hostname, text: `postgres://${decodeURIComponent(u.username)}@${u.hostname}:${u.port || 5432}/${decodeURIComponent(u.pathname.slice(1))}` };
}

async function pgConnect() {
  const { Client } = require(path.join(FRONTEND, 'node_modules', 'pg'));
  const { postgresPoolTarget } = await loadApp('lib/db-tls.ts');
  const c = new Client(postgresPoolTarget(process.env.DATABASE_URL));
  await c.connect();
  return c;
}

function registryVersions() {
  const src = fs.readFileSync(path.join(FRONTEND, 'lib', 'commerce', 'db.ts'), 'utf8');
  return [...src.matchAll(/version:\s*'(\d{2}_[a-z0-9_]+)'/g)].map((m) => m[1]);
}

async function pgFacts(c) {
  const id = (await c.query(`SELECT current_user AS usr, r.rolsuper AS super, pg_get_userbyid(d.datdba) AS owner, current_database() AS db,
                                    current_setting('server_version') AS version, COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS ssl
                               FROM pg_database d JOIN pg_roles r ON r.rolname = current_user WHERE d.datname = current_database()`)).rows[0];
  const hasMig = (await c.query(`SELECT to_regclass('commerce.schema_migrations') AS t`)).rows[0].t;
  const applied = hasMig ? (await c.query('SELECT version FROM commerce.schema_migrations ORDER BY version')).rows.map((r) => r.version) : [];
  const reg = registryVersions();
  const pending = reg.filter((v) => !applied.includes(v));
  const unknown = applied.filter((v) => !reg.includes(v));
  let coupons = null;
  if ((await c.query(`SELECT to_regclass('commerce.coupons') AS t`)).rows[0].t) coupons = Number((await c.query('SELECT count(*)::int AS n FROM commerce.coupons')).rows[0].n);
  return { id, applied, registry: reg, pending, unknown, coupons };
}

function blocklistFacts() {
  const f = process.env.PASSWORD_BLOCKLIST_FILE;
  if (!f || !path.isAbsolute(f)) return { ok: false, problem: 'PASSWORD_BLOCKLIST_FILE is not set to an absolute path' };
  let bl; try { bl = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return { ok: false, problem: 'PASSWORD_BLOCKLIST_FILE is missing or not readable JSON' }; }
  const problems = require('../password-blocklist').validate(bl);
  if (problems.length) return { ok: false, problem: problems.join('; ') };
  const { RETIRED_PASSWORD_SHA256 } = require('../assign-admin-role');
  if (![...RETIRED_PASSWORD_SHA256].every((h) => bl.hashes.includes(h))) return { ok: false, problem: 'retired credential digests missing' };
  return { ok: true, digests: bl.hashes.length };
}

function authFacts(dir) {
  const marker = require('../lib/bootstrap-marker');
  const p = path.join(dir, AUTH_DB_REL);
  if (!fs.existsSync(p)) return { exists: false };
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(p, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA quick_check').get();
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    const n = (sql) => Number(db.prepare(sql).get().n);
    const hasCred = cols.includes('credentialStatus');
    const facts = {
      exists: true,
      integrity: Object.values(integrity)[0],
      publicIdColumn: cols.includes('publicId'),
      users: n('SELECT count(*) AS n FROM users'),
      usersWithoutPublicId: cols.includes('publicId') ? n('SELECT count(*) AS n FROM users WHERE publicId IS NULL') : null,
      administrators: n("SELECT count(*) AS n FROM users WHERE role = 'ADMIN'"),
      activeSuperAdmins: cols.includes('adminRole') ? n(`SELECT count(*) AS n FROM users WHERE adminRole = 'SUPER_ADMIN' AND isActive = 1${hasCred ? ' AND credentialStatus IS NULL' : ''}`) : 0,
      bootstrapMarker: marker.assessMarker(p, db).state,
      bootstrapClosed: marker.bootstrapClosedReason(p),
      restoreRecords: marker.listRestoreRecords(p).length,
      replacementRecords: marker.listReplacementRecords(p).length,
    };
    return facts;
  } finally { db.close(); }
}

async function cmdHealth() {
  const dir = dataDir();
  const report = { tool: 'tenq-db/1.0.0', at: new Date().toISOString(), checks: {}, problems: [] };
  const bad = (m) => report.problems.push(m);
  // Data directory
  const st = fs.existsSync(dir) ? fs.statSync(dir) : null;
  report.checks.dataDir = st ? { owner: st.uid, mode: (st.mode & 0o777).toString(8), initialized: fs.existsSync(path.join(dir, 'database', 'INITIALIZATION_COMPLETED.json')) || fs.existsSync(path.join(dir, 'INITIALIZATION_COMPLETED.json')) } : 'missing';
  if (!st) bad('data directory missing');
  // Blocklist
  const bl = blocklistFacts(); report.checks.passwordBlocklist = bl.ok ? `ok (${bl.digests} digests, retired included)` : bl.problem;
  if (!bl.ok) bad(`password blocklist: ${bl.problem}`);
  // Auth store
  const auth = authFacts(dir); report.checks.authStore = auth;
  if (auth.exists) {
    if (auth.integrity !== 'ok') bad(`auth store integrity: ${auth.integrity}`);
    if (!auth.publicIdColumn) bad('auth store has no publicId column');
    if (auth.usersWithoutPublicId) bad(`${auth.usersWithoutPublicId} account(s) without publicId`);
    if (auth.activeSuperAdmins > 1) bad(`${auth.activeSuperAdmins} active Super Admins (expected at most 1 unless deliberately invited)`);
    if (['corrupt', 'inconsistent'].includes(auth.bootstrapMarker)) bad(`bootstrap marker ${auth.bootstrapMarker}`);
  }
  // PostgreSQL
  const db = redactedDb(); report.checks.database = db.text;
  let c;
  try {
    c = await pgConnect();
    const f = await pgFacts(c);
    report.checks.postgres = { role: f.id.usr, superuser: f.id.super, owner: f.id.owner, version: f.id.version, tls: f.id.ssl, migrationsApplied: f.applied.length, migrationsPending: f.pending, unknownMigrations: f.unknown, coupons: f.coupons };
    if (f.id.super) bad(`connected role "${f.id.usr}" is a superuser (the application must use the non-superuser role)`);
    if (f.id.owner !== f.id.usr) bad(`connected role "${f.id.usr}" does not own database "${f.id.db}" (owner "${f.id.owner}")`);
    if (!f.id.ssl && !['localhost', '127.0.0.1', '::1'].includes(db.host)) bad('connection is not TLS-encrypted');
    if (f.applied.length && f.pending.length) bad(`pending migrations: ${f.pending.join(', ')}`);
    if (f.unknown.length) bad(`database has migrations unknown to this release: ${f.unknown.join(', ')} (older release?)`);
  } catch (e) {
    if (e.refusal) throw e;
    bad(`PostgreSQL: ${String(e.code || e.message).replace(/postgres(ql)?:\/\/[^\s]*/gi, '<url>').slice(0, 160)}`);
  } finally { if (c) await c.end().catch(() => {}); }
  report.result = report.problems.length ? 'UNHEALTHY' : 'HEALTHY';
  return { code: report.problems.length ? 4 : 0, out: report };
}

async function cmdMigrations() {
  const c = await pgConnect();
  try {
    const f = await pgFacts(c);
    return { code: 0, out: { database: redactedDb().text, role: f.id.usr, superuser: f.id.super, applied: f.applied, pending: f.pending, unknownToRelease: f.unknown } };
  } finally { await c.end().catch(() => {}); }
}

function audit(dir, entry) {
  const adir = path.join(dir, 'audit');
  fs.mkdirSync(adir, { recursive: true, mode: 0o700 });
  fs.appendFileSync(path.join(adir, 'operations.log.jsonl'), JSON.stringify({ at: new Date().toISOString(), tool: 'tenq-db/1.0.0', ...entry }) + '\n', { mode: 0o600 });
}

async function cmdMigrate(a) {
  const dir = dataDir();
  if (process.env.NODE_ENV !== 'production') refuse('NODE_ENV must be "production".');
  if (!a.operator || String(a.operator).trim().length < 2) refuse('--operator "<name>" is required.');
  if (!fs.existsSync(path.join(dir, 'database', 'INITIALIZATION_COMPLETED.json')) && !fs.existsSync(path.join(dir, 'INITIALIZATION_COMPLETED.json'))) refuse('this data directory was never initialized (INITIALIZATION_COMPLETED.json missing): use tenq-prod-init, not migrate.');
  const id = String(a['backup-id'] || '');
  if (!/^tenq-[A-Za-z0-9-]+$/.test(id)) refuse('--backup-id <id of a verified backup taken just before this migration> is required.');
  const broot = process.env.BACKUP_ROOT || '/backups';
  if (!fs.existsSync(path.join(broot, 'backups', id, 'COMPLETE'))) refuse(`backup ${id} is not a completed backup under ${broot}/backups (mount the backup directory read-only).`);
  const db = redactedDb();
  const c = await pgConnect();
  let f;
  try { f = await pgFacts(c); } finally { await c.end().catch(() => {}); }
  if (f.id.super) refuse(`the connected role "${f.id.usr}" is a superuser; migrate as the application role.`);
  if (f.id.owner !== f.id.usr) refuse(`connected role "${f.id.usr}" does not own the database.`);
  if (!f.applied.length) refuse('commerce.schema_migrations is empty: the database was never initialized (use tenq-prod-init).');
  if (f.unknown.length) refuse(`the database has migrations this release does not know (${f.unknown.join(', ')}): never run an older release against a newer database.`);
  const plan = { database: db.text, pending: f.pending, contentSchema: 'lib/content/db.ts ensureContentSchema (idempotent)' };
  if (!a.confirm) return { code: 0, out: { dryRun: true, plan } };
  const expected = `MIGRATE-${db.database}-${utcStamp()}`;
  if (process.env.TENQ_MIGRATE_CONFIRM !== expected) refuse(`--confirm requires TENQ_MIGRATE_CONFIRM=${expected} typed by the operator.`);
  const { getCommerceDb, closeCommerceDb } = await loadApp('lib/commerce/db.ts');
  const { getContentDb, closeContentDb } = await loadApp('lib/content/db.ts');
  try { await getCommerceDb(); await getContentDb(); } finally { await closeCommerceDb().catch(() => {}); await closeContentDb().catch(() => {}); }
  const c2 = await pgConnect();
  let after; try { after = await pgFacts(c2); } finally { await c2.end().catch(() => {}); }
  audit(dir, { action: 'MIGRATE', operator: String(a.operator).trim(), backupId: id, database: db.text, applied: f.pending, pendingAfter: after.pending });
  if (after.pending.length) refuse(`migrations still pending after apply: ${after.pending.join(', ')}`);
  return { code: 0, out: { applied: f.pending, total: after.applied.length } };
}

async function main(argv) {
  const a = parseArgs(argv);
  const cmd = a._[0];
  try {
    if (cmd === 'health') return await cmdHealth();
    if (cmd === 'migrations') return await cmdMigrations();
    if (cmd === 'migrate') return await cmdMigrate(a);
    if (cmd === 'password-policy') { const b = blocklistFacts(); return { code: b.ok ? 0 : 4, out: b.ok ? { result: 'OK', digests: b.digests, retiredIncluded: true } : { result: 'INVALID', problem: b.problem } }; }
    return { code: 2, out: { refused: 'usage: tenq-db.js health | migrations | migrate --operator <name> --backup-id <id> [--confirm] | password-policy' } };
  } catch (e) {
    if (e.refusal) return { code: 2, out: { refused: e.message } };
    return { code: 1, out: { error: String(e.message || e).replace(/postgres(ql)?:\/\/[^\s]*/gi, '<url>').slice(0, 300) } };
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(({ code, out }) => { console.log(JSON.stringify(out, null, 2)); process.exit(code); });
}
module.exports = { main };
