#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — unified backup / verification / restore / retention tool (Phase 4.3)
//
// Runs in the backup image (deploy/backup/Dockerfile: postgres:16 client tools + Node.js 24) on the
// internal database network, with the application data volume mounted READ-ONLY at /data and the
// backup destination at /backups. No third-party dependencies.
//
//   tenq-backup init                         create the backup root layout (marker + directories)
//   tenq-backup keygen --out <file>          create a 256-bit encryption key file (0600, never printed)
//   tenq-backup backup [--tier auto|daily|manual] [--protect] [--label <text>]
//   tenq-backup verify --backup <id|dir>     manifest + checksums + completeness + compatibility
//   tenq-backup status [--max-age-hours 26]  list backups; non-zero exit when unhealthy (monitoring)
//   tenq-backup restore --backup <id|dir> --data-target <empty dir> --pg-target-db <new db>
//                       [--components all|content] [--dry-run] [--report <file>]
//                       [--replace --preserve-to <dir> --confirm <backup id>]   (destructive; see docs)
//                       [--pg-owner <application role>]  (default: owner recorded in the manifest; Phase 4.6)
//   tenq-backup prune [--apply]              retention (daily / weekly / monthly); dry run by default
//   tenq-backup protect --backup <id> [--off]
//
// Configuration (environment; never printed):
//   DATA_STORE_DIR (default /data)  BACKUP_ROOT (default /backups)
//   PostgreSQL: PGHOST, PGPORT, PGSSLMODE, PGSSLROOTCERT, and POSTGRES_USER / POSTGRES_PASSWORD /
//               POSTGRES_DB (same env file as the database container) or PGUSER / PGPASSWORD / PGDATABASE
//   BACKUP_ENCRYPTION_KEY_FILE  (optional; when set, every stored file is AES-256-GCM encrypted)
//   BACKUP_REQUIRE_ENCRYPTION=true  refuse to run without a key
//   BACKUP_RETAIN_DAILY (7) BACKUP_RETAIN_WEEKLY (5) BACKUP_RETAIN_MONTHLY (12)
//   BACKUP_APP_VERSION (free text recorded in the manifest, e.g. the git commit / image tag)
//
// Safety rules (enforced; operator guide: deploy/docs/BACKUP_GUIDE.md, deploy/docs/RESTORE_GUIDE.md):
//   * the live data directory is only read; PostgreSQL is read with pg_dump (one consistent snapshot)
//   * SQLite is copied with the SQLite online backup API, never by copying the live file
//   * a backup is built in <root>/.staging/<id>.partial and only renamed into <root>/backups/<id>
//     after every file is written, checksummed and the manifest + COMPLETE marker are in place
//   * restore never overwrites: targets must be empty / new unless --replace + --confirm <id>, and
//     then the existing data is preserved first
//   * secrets are never written to manifests, reports or logs
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const readline = require('readline');

const TOOL_VERSION = '1.0.0';
const FORMAT_VERSION = 1;
// Registered schema migrations known to this application version, in order (must equal
// frontend/lib/commerce/db.ts; enforced by scripts/test-backup-dr-phase4-3.js).
const KNOWN_MIGRATIONS = [
  '01_init_commerce_schema', '02_settlement_procedure', '03_orders_coupons_settlement_schema', '04_invoices_schema',
  '05_init_learning_schema', '06_doubts_and_notes_schema', '07_enrolment_corrections', '08_entitlement_lifecycle',
  '09_order_lifecycle', '10_student_uuid', '11_owner_test_enrollment', '12_topic_progress_context',
];
const REQUIRED_SQLITE_TABLES = ['users', 'user_sessions'];
const ROOT_MARKER = '.tenq-backup-root';
const ID_RE = /^tenq-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const ENC_MAGIC = Buffer.from('TENQENC1');
// Files never captured from the data directory (temporary, lock and probe files; SQLite side files).
const EXCLUDE_RE = [/\.tmp\.[^/]*$/, /(^|\/)\.[^/]*\.lock$/, /\.lock$/, /\.part-[0-9a-f]+$/, /(^|\/)\.write-probe-/, /(^|\/)\.ready-probe-/, /-journal$/, /-wal$/, /-shm$/];
// Components and restore groups: identity/financial data must always be restored together.
// 'bootstrap' = the Super Admin bootstrap marker and its records (Phase 4.4); they describe the login
// database, so they belong to the identity group and are only ever restored together with it.
const GROUPS = {
  identity: ['postgres', 'sqlite', 'student-json', 'student-files', 'bootstrap', 'init-marker'],
  content: ['content-json', 'content-files'],
};
// Bootstrap state files kept next to the login database (scripts/lib/bootstrap-marker.js).
const BOOTSTRAP_MARKER_REL = 'database/BOOTSTRAP_COMPLETED.json';
// Production initialisation marker (scripts/prod-init/tenq-prod-init.js). No secret: time, tool,
// commit and a redacted database description. Operator tools check it before acting on a data
// directory, so it is captured and restored with the identity group (2026-12-12; it was
// previously reported as an unsupported file and skipped).
const INIT_MARKER_REL = 'database/INITIALIZATION_COMPLETED.json';
const BOOTSTRAP_FILE_RE = /^database\/(BOOTSTRAP_COMPLETED|BOOTSTRAP_RECOVERY_[A-Za-z0-9_-]+|BOOTSTRAP_REPLACEMENT_[A-Za-z0-9_-]+|RESTORED_FROM_BACKUP_[A-Za-z0-9_-]+)\.json$/;
const AUTH_DB_REL = 'database/10q_auth_dev.db';
// Student / identity-linked JSON stores (records keyed by user id): restored only with the accounts.
const STUDENT_JSON = new Set(['test-attempts.json', 'doubts.json', 'notification-outbox.json', 'faculty-course-scope.json']);
const STUDENT_DIRS = ['storage/doubt_attachments', 'doubt_attachments'];

// ------------------------------------------------------------------------------------------ utils
class Refused extends Error {}
const refuse = (m) => { throw new Refused(m); };
const log = (...a) => console.log(`[tenq-backup ${new Date().toISOString()}]`, ...a);
const sha256File = (p) => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(p).on('error', rej).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))); });
const sha256Buf = (b) => crypto.createHash('sha256').update(b).digest('hex');
const rel = (p) => p.split(path.sep).join('/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const n = argv[i + 1]; if (n === undefined || n.startsWith('--')) o[k] = true; else { o[k] = n; i++; } }
    else o._.push(a);
  }
  return o;
}

function cfg() {
  return {
    dataDir: path.resolve(process.env.DATA_STORE_DIR || '/data'),
    root: path.resolve(process.env.BACKUP_ROOT || '/backups'),
    keyFile: process.env.BACKUP_ENCRYPTION_KEY_FILE || '',
    requireEnc: String(process.env.BACKUP_REQUIRE_ENCRYPTION || '').toLowerCase() === 'true',
    retain: { daily: +(process.env.BACKUP_RETAIN_DAILY || 7), weekly: +(process.env.BACKUP_RETAIN_WEEKLY || 5), monthly: +(process.env.BACKUP_RETAIN_MONTHLY || 12) },
    appVersion: process.env.BACKUP_APP_VERSION || 'unspecified',
  };
}

/** PostgreSQL connection for child processes. Password only ever travels in the child environment. */
function pgEnv(dbOverride) {
  const e = { ...process.env };
  e.PGUSER = process.env.PGUSER || process.env.POSTGRES_USER || '';
  e.PGPASSWORD = process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD || '';
  e.PGDATABASE = dbOverride || process.env.PGDATABASE || process.env.POSTGRES_DB || '';
  if (!e.PGHOST) refuse('PGHOST is not set (PostgreSQL host on the internal network).');
  if (!e.PGUSER || !e.PGDATABASE) refuse('PostgreSQL user / database not configured (POSTGRES_USER / POSTGRES_DB).');
  return e;
}
function pgTarget() { return { host: process.env.PGHOST || '', database: process.env.PGDATABASE || process.env.POSTGRES_DB || '', sslmode: process.env.PGSSLMODE || 'unset' }; }

function run(cmd, argv, { env, stdoutFile, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, { env: env || process.env, stdio: [input ? 'pipe' : 'ignore', stdoutFile ? 'pipe' : 'pipe', 'pipe'] });
    let out = ''; let err = '';
    if (stdoutFile) { const ws = fs.createWriteStream(stdoutFile, { mode: 0o600 }); child.stdout.pipe(ws); } else child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    if (input) { child.stdin.end(input); }
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${scrub(err).slice(0, 600)}`)));
  });
}
/** Remove anything that could be a credential from tool output before it is logged. */
function scrub(s) { return String(s).replace(/(password|passwd|pwd)=\S+/gi, '$1=<redacted>').replace(/postgres(ql)?:\/\/[^@\s]+@/gi, 'postgresql://<redacted>@'); }
async function psql(sql, db) { return run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql], { env: pgEnv(db) }); }

// ------------------------------------------------------------------------------------- encryption
function loadKey(c, needed) {
  if (!c.keyFile) { if (c.requireEnc || needed) refuse('Encryption key required: set BACKUP_ENCRYPTION_KEY_FILE.'); return null; }
  let raw; try { raw = fs.readFileSync(c.keyFile, 'utf8').trim(); } catch { refuse('BACKUP_ENCRYPTION_KEY_FILE cannot be read.'); }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) refuse('BACKUP_ENCRYPTION_KEY_FILE must contain 32 random bytes, base64 encoded (tenq-backup keygen).');
  return key;
}
const keyId = (key) => sha256Buf(Buffer.concat([Buffer.from('tenq-key-id:'), key])).slice(0, 16);
async function encryptFile(src, dst, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const out = fs.createWriteStream(dst, { mode: 0o600 });
  out.write(Buffer.concat([ENC_MAGIC, iv]));
  // Stream with back-pressure (large dumps never sit in memory); the auth tag is appended last.
  await new Promise((res, rej) => { const rs = fs.createReadStream(src); rs.on('error', rej); c.on('error', rej); out.on('error', rej); c.on('end', res); rs.pipe(c).pipe(out, { end: false }); });
  await new Promise((res, rej) => { out.end(c.getAuthTag(), (e) => e ? rej(e) : res()); });
}
async function decryptFile(src, dst, key) {
  const size = fs.statSync(src).size;
  const fd = fs.openSync(src, 'r'); const head = Buffer.alloc(20); fs.readSync(fd, head, 0, 20, 0);
  const tag = Buffer.alloc(16); fs.readSync(fd, tag, 0, 16, size - 16); fs.closeSync(fd);
  if (!head.subarray(0, 8).equals(ENC_MAGIC)) throw new Error('not an encrypted backup file');
  const d = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(8, 20)); d.setAuthTag(tag);
  const out = fs.createWriteStream(dst, { mode: 0o600 });
  await new Promise((res, rej) => { const rs = fs.createReadStream(src, { start: 20, end: size - 17 }); rs.on('error', rej); d.on('error', rej); out.on('error', rej); out.on('finish', res); rs.pipe(d).pipe(out); });
}
const hmac = (key, buf) => crypto.createHmac('sha256', key).update(buf).digest('hex');

// ------------------------------------------------------------------------------------- root/layout
function rootPaths(c) { return { root: c.root, backups: path.join(c.root, 'backups'), staging: path.join(c.root, '.staging'), reports: path.join(c.root, 'reports'), lock: path.join(c.root, '.backup.lock') }; }
function assertRoot(c) {
  const p = rootPaths(c);
  if (!fs.existsSync(path.join(c.root, ROOT_MARKER))) refuse(`${c.root} is not an initialised backup root (run: tenq-backup init).`);
  const d = path.resolve(c.dataDir); const r = path.resolve(c.root);
  if (r === d || r.startsWith(d + path.sep) || d.startsWith(r + path.sep)) refuse('BACKUP_ROOT must be separate from DATA_STORE_DIR.');
  return p;
}
function cmdInit(c) {
  const d = path.resolve(c.dataDir); const r = path.resolve(c.root);
  if (r === d || r.startsWith(d + path.sep) || d.startsWith(r + path.sep)) refuse('BACKUP_ROOT must be separate from DATA_STORE_DIR.');
  fs.mkdirSync(c.root, { recursive: true, mode: 0o700 });
  const entries = fs.readdirSync(c.root).filter((e) => e !== ROOT_MARKER && !['backups', '.staging', 'reports'].includes(e));
  if (!fs.existsSync(path.join(c.root, ROOT_MARKER)) && entries.length) refuse(`${c.root} is not empty and is not a backup root; refusing to adopt it.`);
  for (const s of ['backups', '.staging', 'reports']) fs.mkdirSync(path.join(c.root, s), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(c.root, ROOT_MARKER))) fs.writeFileSync(path.join(c.root, ROOT_MARKER), JSON.stringify({ createdAt: new Date().toISOString(), tool: TOOL_VERSION }) + '\n', { mode: 0o600 });
  log(`backup root ready: ${c.root}`);
}
function cmdKeygen(a) {
  if (!a.out) refuse('--out <file> is required.');
  if (fs.existsSync(a.out)) refuse(`${a.out} already exists; refusing to overwrite an encryption key.`);
  fs.writeFileSync(a.out, crypto.randomBytes(32).toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
  const key = Buffer.from(fs.readFileSync(a.out, 'utf8').trim(), 'base64');
  log(`key written to ${a.out} (key id ${keyId(key)}). Store an offline copy: without it encrypted backups cannot be restored.`);
}

function acquireLock(p, a) {
  const info = JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() });
  try { fs.writeFileSync(p.lock, info, { flag: 'wx', mode: 0o600 }); return; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  let held = {}; try { held = JSON.parse(fs.readFileSync(p.lock, 'utf8')); } catch {}
  const ageH = (Date.now() - Date.parse(held.at || 0)) / 3.6e6;
  if (a['break-stale-lock'] && ageH > 6) { log(`breaking stale lock (${ageH.toFixed(1)} h old)`); fs.rmSync(p.lock, { force: true }); return acquireLock(p, {}); }
  refuse(`another backup holds the lock since ${held.at || 'unknown'} (${ageH.toFixed(1)} h). If it is dead and older than 6 h, rerun with --break-stale-lock.`);
}

// ------------------------------------------------------------------------------------- data walk
function walkFiles(base) {
  const out = [];
  (function w(d) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue; // never follow links out of the data directory
      if (e.isDirectory()) w(p); else if (e.isFile()) out.push(rel(path.relative(base, p)));
    }
  })(base);
  return out.sort();
}
function classify(r) {
  if (EXCLUDE_RE.some((re) => re.test(r))) return null;
  if (BOOTSTRAP_FILE_RE.test(r)) return 'bootstrap';
  if (r === INIT_MARKER_REL) return 'init-marker';
  if (/^database\/[^/]+\.(db|sqlite|sqlite3)$/i.test(r)) return 'sqlite';
  if (r.startsWith('database/')) return 'unsupported';
  const base = path.posix.basename(r);
  if (r.endsWith('.json') && STUDENT_JSON.has(base)) return 'student-json';
  if (STUDENT_DIRS.some((d) => r.startsWith(d + '/'))) return 'student-files';
  if (r.endsWith('.json') && !r.includes('/', r.startsWith('data/') ? 5 : 0)) return 'content-json';
  return 'content-files';
}

/** Copy one live file safely: wait for writer locks, and only accept a read during which the file did not change. */
async function stableCopy(src, dst, isJson) {
  const dir = path.dirname(src);
  for (let attempt = 1; attempt <= 20; attempt++) {
    const locks = fs.readdirSync(dir).filter((f) => /^\..*\.lock$/.test(f));
    if (locks.length) { await sleep(250); continue; }
    const s1 = fs.statSync(src); const buf = fs.readFileSync(src); const s2 = fs.statSync(src);
    if (s1.mtimeMs !== s2.mtimeMs || s1.size !== s2.size || buf.length !== s2.size) { await sleep(250); continue; }
    if (isJson && buf.length) { try { JSON.parse(buf.toString('utf8')); } catch { await sleep(250); continue; } }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf, { mode: 0o600 });
    return { bytes: buf.length, sha256: sha256Buf(buf), records: isJson ? jsonRecords(buf) : undefined };
  }
  throw new Error(`file kept changing or stayed locked during backup: ${src}`);
}
function jsonRecords(buf) { try { const j = JSON.parse(buf.toString('utf8') || 'null'); return Array.isArray(j) ? j.length : j && typeof j === 'object' ? Object.keys(j).length : 0; } catch { return -1; } }

// ------------------------------------------------------------------------------------- sqlite
async function sqliteSnapshot(src, dst) {
  const { DatabaseSync, backup } = require('node:sqlite');
  const db = new DatabaseSync(src, { readOnly: true });
  try { await backup(db, dst); } finally { db.close(); }
  return sqliteFacts(dst);
}
function sqliteFacts(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const counts = {}; for (const t of tables) counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM "${t.replace(/"/g, '""')}"`).get().n;
    const ids = tables.includes('users') ? db.prepare('SELECT id FROM users').all().map((r) => String(r.id)) : [];
    const columns = {}; for (const t of tables) columns[t] = db.prepare(`PRAGMA table_info("${t.replace(/"/g, '""')}")`).all().map((c) => c.name);
    return { integrity: Object.values(integrity)[0], tables, counts, columns, userIds: ids };
  } finally { db.close(); }
}

/**
 * Bootstrap marker state against a login database file (Phase 4.4; same rules as
 * scripts/lib/bootstrap-marker.js assessMarker, duplicated because this tool is self-contained):
 *   absent        no marker and no administrator (a pre-bootstrap platform)
 *   absent-admins no marker although administrators exist (legacy bootstrap or a lost marker)
 *   corrupt       marker unreadable / wrong kind / missing fields
 *   inconsistent  the user, publicId or audit row named by the marker is not in the database
 *   consistent    marker matches the database
 * Returns no secret: ids, publicId and timestamps only.
 */
function assessBootstrap(markerFile, dbFile) {
  const { DatabaseSync } = require('node:sqlite');
  const out = { state: 'absent', problems: [], marker: null, admins: null };
  const db = dbFile && fs.existsSync(dbFile) ? new DatabaseSync(dbFile, { readOnly: true }) : null;
  try {
    if (db) {
      const hasUsers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
      out.admins = hasUsers ? Number(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'ADMIN'").get().n) : 0;
    }
    if (!markerFile || !fs.existsSync(markerFile)) {
      if (out.admins) { out.state = 'absent-admins'; out.problems.push(`no bootstrap marker although ${out.admins} administrator account(s) exist`); }
      return out;
    }
    let m;
    try { m = JSON.parse(fs.readFileSync(markerFile, 'utf8')); } catch { out.state = 'corrupt'; out.problems.push('marker is not valid JSON'); return out; }
    if (!m || m.kind !== 'BOOTSTRAP_COMPLETED') out.problems.push('kind is not BOOTSTRAP_COMPLETED');
    if (!Number.isInteger(m && m.userId)) out.problems.push('userId missing');
    if (!(m && typeof m.at === 'string' && !Number.isNaN(Date.parse(m.at)))) out.problems.push('at missing');
    if (out.problems.length) { out.state = 'corrupt'; return out; }
    out.marker = { at: m.at, userId: m.userId, publicId: m.publicId ?? null, auditLogId: Number.isInteger(m.auditLogId) ? m.auditLogId : null };
    if (!db) { out.state = 'inconsistent'; out.problems.push('no login database next to the marker'); return out; }
    const u = db.prepare('SELECT id, role, publicId FROM users WHERE id = ?').get(m.userId);
    if (!u) out.problems.push(`user ${m.userId} named by the marker does not exist`);
    else {
      if (u.role !== 'ADMIN') out.problems.push(`user ${m.userId} is not an administrator`);
      if (m.publicId && u.publicId !== m.publicId) out.problems.push(`publicId of user ${m.userId} differs from the marker`);
    }
    if (out.marker.auditLogId !== null && !db.prepare('SELECT 1 FROM admin_activity_logs WHERE id = ?').get(out.marker.auditLogId)) out.problems.push(`audit row ${out.marker.auditLogId} named by the marker does not exist`);
    out.state = out.problems.length ? 'inconsistent' : 'consistent';
    return out;
  } finally { if (db) db.close(); }
}

// ------------------------------------------------------------------------------------- postgres
/** Row counts, migration versions and user references read from the dump itself (same snapshot). */
async function dumpFacts(dumpFile) {
  const child = spawn('pg_restore', ['--data-only', '-f', '-', dumpFile], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; child.stderr.on('data', (d) => { err += d; });
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const counts = {}; const migrations = []; const userRefs = {};
  let cur = null; let cols = []; let refIdx = [];
  for await (const line of rl) {
    if (!cur) {
      const m = /^COPY ([a-z0-9_]+)\.([a-z0-9_]+) \(([^)]*)\) FROM stdin;$/.exec(line);
      if (m) { cur = `${m[1]}.${m[2]}`; counts[cur] = 0; cols = m[3].split(', ').map((s) => s.replace(/"/g, '')); refIdx = cols.map((c, i) => (/^(user_id|student_id)$/.test(c) ? i : -1)).filter((i) => i >= 0); }
      continue;
    }
    if (line === '\\.') { cur = null; continue; }
    counts[cur]++;
    const f = line.split('\t');
    if (cur === 'commerce.schema_migrations') migrations.push(f[cols.indexOf('version')]);
    for (const i of refIdx) if (f[i] && f[i] !== '\\N') (userRefs[cur] = userRefs[cur] || new Set()).add(f[i]);
  }
  const code = await new Promise((r) => child.on('close', r));
  if (code !== 0) throw new Error(`pg_restore could not read the dump: ${scrub(err).slice(0, 400)}`);
  const list = await run('pg_restore', ['--list', dumpFile]);
  const schemas = [...new Set([...list.matchAll(/ SCHEMA - ([a-z0-9_]+) /g)].map((m) => m[1]))].sort();
  const tables = [...list.matchAll(/ TABLE ([a-z0-9_]+) ([a-z0-9_]+) /g)].map((m) => `${m[1]}.${m[2]}`).sort();
  return { counts, migrations, schemas, tables, userRefs: Object.fromEntries(Object.entries(userRefs).map(([k, v]) => [k, [...v]])) };
}

// ------------------------------------------------------------------------------------- backup
function newId() { const t = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); return `tenq-${t}-${crypto.randomBytes(3).toString('hex')}`; }

async function cmdBackup(c, a) {
  const p = assertRoot(c);
  const key = loadKey(c, false);
  if (!fs.existsSync(c.dataDir)) refuse(`DATA_STORE_DIR ${c.dataDir} does not exist.`);
  acquireLock(p, a);
  const id = newId();
  const staging = path.join(p.staging, `${id}.partial`);
  const failAt = process.env.TENQ_BACKUP_TEST_FAIL_AT || ''; // test hook: simulate interruption at a step
  const started = new Date().toISOString();
  try {
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    const plain = path.join(staging, 'plain'); fs.mkdirSync(plain, { mode: 0o700 });
    const comp = {}; const files = []; const warnings = []; const timings = {};
    const add = (component, r, info) => files.push({ component, path: r, ...info });

    // 1. PostgreSQL — one consistent snapshot (pg_dump runs in a single repeatable-read transaction).
    log('step 1/4 postgres: pg_dump (consistent snapshot)');
    timings.postgres = { start: new Date().toISOString() };
    fs.mkdirSync(path.join(plain, 'postgres'));
    const dumpRel = 'postgres/database.dump';
    await run('pg_dump', ['--format=custom', '--compress=6', '--no-owner', '--no-privileges', '--serializable-deferrable', '-f', path.join(plain, dumpRel)], { env: pgEnv() });
    const pgf = await dumpFacts(path.join(plain, dumpRel));
    timings.postgres.end = new Date().toISOString();
    add('postgres', dumpRel, { bytes: fs.statSync(path.join(plain, dumpRel)).size, sha256: await sha256File(path.join(plain, dumpRel)) });
    // Phase 4.6: the owning (application) role is recorded so a restore made by the provisioning role
    // recreates every object owned by the application role, never by the superuser.
    const databaseOwner = (await psql('SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()')).trim() || null;
    comp.postgres = { target: pgTarget(), databaseOwner, schemas: pgf.schemas, tables: pgf.tables, rowCounts: pgf.counts, migrations: pgf.migrations };
    if (failAt === 'after-postgres') throw new Error('TEST: simulated interruption after postgres');

    // 2. SQLite — online backup API (consistent even while the application writes).
    log('step 2/4 sqlite: online backup API');
    timings.sqlite = { start: new Date().toISOString() };
    const all = walkFiles(c.dataDir);
    const byComp = {}; for (const r of all) { const k = classify(r); if (k) (byComp[k] = byComp[k] || []).push(r); }
    if (byComp.unsupported) { warnings.push(`unsupported files under database/ were NOT captured: ${byComp.unsupported.length} (e.g. an embedded PGlite directory). Production must use PostgreSQL.`); }
    comp.sqlite = {};
    for (const r of byComp.sqlite || []) {
      const dst = path.join(plain, 'data', r); fs.mkdirSync(path.dirname(dst), { recursive: true });
      const facts = await sqliteSnapshot(path.join(c.dataDir, r), dst);
      if (facts.integrity !== 'ok') throw new Error(`SQLite integrity_check failed for ${r}`);
      comp.sqlite[r] = { tables: facts.tables, rowCounts: facts.counts, columns: facts.columns };
      comp.sqlite[r]._userIds = facts.userIds;
      add('sqlite', `data/${r}`, { bytes: fs.statSync(dst).size, sha256: await sha256File(dst) });
    }
    // Bootstrap marker + recovery / restore records, captured right after the login database and
    // checked against that same snapshot. A marker problem is recorded and warned about but never
    // blocks a backup (a backup must always be possible); restore enforces it.
    const bootFiles = [];
    for (const r of byComp.bootstrap || []) {
      const info = await stableCopy(path.join(c.dataDir, r), path.join(plain, 'data', r), false);
      add('bootstrap', `data/${r}`, { bytes: info.bytes, sha256: info.sha256 });
      bootFiles.push(r);
    }
    for (const r of byComp['init-marker'] || []) {
      const info = await stableCopy(path.join(c.dataDir, r), path.join(plain, 'data', r), false);
      add('init-marker', `data/${r}`, { bytes: info.bytes, sha256: info.sha256 });
    }
    const authSnap = path.join(plain, 'data', AUTH_DB_REL);
    const boot = assessBootstrap(bootFiles.includes(BOOTSTRAP_MARKER_REL) ? path.join(plain, 'data', BOOTSTRAP_MARKER_REL) : null, fs.existsSync(authSnap) ? authSnap : null);
    comp.bootstrap = { state: boot.state, problems: boot.problems, marker: boot.marker, administrators: boot.admins, files: bootFiles };
    if (!['consistent', 'absent'].includes(boot.state)) warnings.push(`bootstrap marker state "${boot.state}": ${boot.problems.join('; ')} (a restore of this backup will require --accept-bootstrap-marker-issue <backupId> for corrupt / inconsistent markers)`);
    log(`bootstrap marker: ${boot.state}${bootFiles.length ? ` (${bootFiles.length} file(s))` : ''}`);
    timings.sqlite.end = new Date().toISOString();
    if (failAt === 'after-sqlite') throw new Error('TEST: simulated interruption after sqlite');

    // 3. JSON stores (content + student) — lock-aware, change-detecting copies.
    log('step 3/4 json stores');
    timings.json = { start: new Date().toISOString() };
    comp.json = {};
    for (const k of ['content-json', 'student-json']) for (const r of byComp[k] || []) {
      const info = await stableCopy(path.join(c.dataDir, r), path.join(plain, 'data', r), true);
      comp.json[r] = { component: k, records: info.records, sha256: info.sha256 };
      add(k, `data/${r}`, { bytes: info.bytes, sha256: info.sha256 });
    }
    timings.json.end = new Date().toISOString();

    // 4. Uploaded / private files (captured after the JSON that references them).
    log('step 4/4 files');
    timings.files = { start: new Date().toISOString() };
    const fileCounts = {};
    for (const k of ['content-files', 'student-files']) for (const r of byComp[k] || []) {
      const info = await stableCopy(path.join(c.dataDir, r), path.join(plain, 'data', r), false);
      add(k, `data/${r}`, { bytes: info.bytes, sha256: info.sha256 });
      const top = r.split('/').slice(0, r.startsWith('storage/') ? 2 : 1).join('/'); fileCounts[top] = (fileCounts[top] || 0) + 1;
    }
    comp.files = fileCounts;
    timings.files.end = new Date().toISOString();
    if (failAt === 'after-files') throw new Error('TEST: simulated interruption after files');

    // Cross-store consistency: every user referenced by PostgreSQL / student JSON must exist in SQLite.
    const sqliteUsers = new Set(Object.values(comp.sqlite).flatMap((s) => s._userIds || []));
    const orphans = {};
    for (const [t, ids] of Object.entries(pgf.userRefs)) { const n = ids.filter((x) => !sqliteUsers.has(String(x))).length; if (n) orphans[t] = n; }
    for (const [r, meta] of Object.entries(comp.json)) if (meta.component === 'student-json') {
      try { const arr = JSON.parse(fs.readFileSync(path.join(plain, 'data', r), 'utf8')); const ids = new Set((Array.isArray(arr) ? arr : []).map((x) => String(x.userId ?? x.studentId ?? '')).filter(Boolean)); const n = [...ids].filter((x) => !sqliteUsers.has(x)).length; if (n) orphans[r] = n; } catch {}
    }
    for (const s of Object.values(comp.sqlite)) delete s._userIds;
    if (Object.keys(orphans).length) warnings.push(`user references without a SQLite account: ${JSON.stringify(orphans)}`);

    // Encrypt (optional), move into place, checksum.
    const payload = path.join(staging, 'payload'); fs.mkdirSync(payload, { mode: 0o700 });
    for (const f of files) {
      const src = path.join(plain, f.path); const dst = path.join(payload, f.path + (key ? '.enc' : ''));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (key) { await encryptFile(src, dst, key); f.stored = rel(path.relative(staging, dst)); f.storedSha256 = await sha256File(dst); f.storedBytes = fs.statSync(dst).size; }
      else { fs.renameSync(src, dst); f.stored = rel(path.relative(staging, dst)); f.storedSha256 = f.sha256; f.storedBytes = f.bytes; }
    }
    fs.rmSync(plain, { recursive: true, force: true }); // plaintext staging copies removed before finalising

    const manifest = {
      format: FORMAT_VERSION, tool: TOOL_VERSION, backupId: id, label: typeof a.label === 'string' ? a.label.slice(0, 120) : null,
      tier: a.tier && a.tier !== true ? String(a.tier) : 'auto', protected: Boolean(a.protect),
      startedAt: started, completedAt: new Date().toISOString(), timings,
      application: { version: c.appVersion, knownMigrations: KNOWN_MIGRATIONS },
      schema: { postgresMigrations: pgf.migrations, postgresSchemas: pgf.schemas, postgresTables: pgf.tables, sqlite: Object.fromEntries(Object.entries(comp.sqlite).map(([k, v]) => [k, v.tables])) },
      source: { dataDir: c.dataDir, postgres: pgTarget() },
      encryption: key ? { algorithm: 'AES-256-GCM (per file)', keyId: keyId(key) } : { algorithm: 'none' },
      components: comp, warnings,
      files: files.map(({ component, path: pth, bytes, sha256, stored, storedSha256, storedBytes }) => ({ component, path: pth, bytes, sha256, stored, storedSha256, storedBytes })),
      totals: { files: files.length, bytes: files.reduce((s, f) => s + f.bytes, 0) },
    };
    const mbuf = Buffer.from(JSON.stringify(manifest, null, 1) + '\n');
    fs.writeFileSync(path.join(staging, 'manifest.json'), mbuf, { mode: 0o600 });
    const sums = files.map((f) => `${f.storedSha256}  ${f.stored}`).concat(`${sha256Buf(mbuf)}  manifest.json`).join('\n') + '\n';
    fs.writeFileSync(path.join(staging, 'SHA256SUMS'), sums, { mode: 0o600 });
    if (key) fs.writeFileSync(path.join(staging, 'manifest.hmac'), hmac(key, mbuf) + '\n', { mode: 0o600 });
    if (failAt === 'before-complete') throw new Error('TEST: simulated interruption before COMPLETE');
    fs.writeFileSync(path.join(staging, 'COMPLETE'), JSON.stringify({ backupId: id, manifestSha256: sha256Buf(mbuf), sumsSha256: sha256Buf(Buffer.from(sums)), completedAt: manifest.completedAt }) + '\n', { mode: 0o600 });
    if (a.protect) fs.writeFileSync(path.join(staging, 'PROTECTED'), `protected at backup time\n`, { mode: 0o600 });
    fs.renameSync(staging, path.join(p.backups, id));
    log(`backup COMPLETE ${id}: ${files.length} files, ${(manifest.totals.bytes / 1048576).toFixed(2)} MiB${key ? ', encrypted' : ''}${warnings.length ? `, ${warnings.length} warning(s)` : ''}`);
    for (const w of warnings) log(`WARNING ${w}`);
    console.log(`BACKUP_ID=${id}`);
    return id;
  } catch (e) {
    log(`backup FAILED (${id}); the incomplete copy stays in .staging/${id}.partial and is never used: ${scrub(e.message)}`);
    throw e;
  } finally {
    fs.rmSync(p.lock, { force: true });
  }
}

// ------------------------------------------------------------------------------------- verify
function resolveBackup(c, ref) {
  if (!ref || ref === true) refuse('--backup <id|dir> is required.');
  const p = rootPaths(c);
  const dir = ID_RE.test(ref) ? path.join(p.backups, ref) : path.resolve(ref);
  if (!fs.existsSync(dir)) refuse(`backup not found: ${ref}`);
  return dir;
}
async function verifyBackup(c, dir, { quiet } = {}) {
  const problems = []; const say = quiet ? () => {} : log;
  if (/\.partial$/.test(dir) || dir.includes(`${path.sep}.staging${path.sep}`)) return { ok: false, problems: ['INCOMPLETE: backup is still in staging (interrupted or running)'] };
  if (!fs.existsSync(path.join(dir, 'COMPLETE'))) problems.push('INCOMPLETE: COMPLETE marker missing');
  let mbuf, manifest;
  try { mbuf = fs.readFileSync(path.join(dir, 'manifest.json')); manifest = JSON.parse(mbuf.toString('utf8')); } catch { problems.push('manifest.json missing or unreadable'); return { ok: false, problems }; }
  if (manifest.format !== FORMAT_VERSION) problems.push(`unsupported backup format ${manifest.format}`);
  let complete = null; try { complete = JSON.parse(fs.readFileSync(path.join(dir, 'COMPLETE'), 'utf8')); } catch {}
  if (complete && complete.manifestSha256 !== sha256Buf(mbuf)) problems.push('CORRUPTED: manifest.json does not match the COMPLETE marker');
  let sums = ''; try { sums = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8'); } catch { problems.push('SHA256SUMS missing'); }
  if (complete && sums && complete.sumsSha256 !== sha256Buf(Buffer.from(sums))) problems.push('CORRUPTED: SHA256SUMS does not match the COMPLETE marker');
  if (manifest.encryption && manifest.encryption.algorithm !== 'none') {
    const key = loadKey(c, true);
    if (keyId(key) !== manifest.encryption.keyId) problems.push('encryption key does not match this backup (key id differs)');
    else { let mac = ''; try { mac = fs.readFileSync(path.join(dir, 'manifest.hmac'), 'utf8').trim(); } catch {} if (mac !== hmac(key, mbuf)) problems.push('CORRUPTED: manifest authentication (HMAC) failed'); }
  }
  const listed = new Map(sums.split('\n').filter(Boolean).map((l) => { const i = l.indexOf('  '); return [l.slice(i + 2), l.slice(0, i)]; }));
  if (listed.get('manifest.json') && listed.get('manifest.json') !== sha256Buf(mbuf)) problems.push('CORRUPTED: manifest.json checksum mismatch');
  let checked = 0;
  for (const f of manifest.files || []) {
    const fp = path.join(dir, f.stored);
    if (!fs.existsSync(fp)) { problems.push(`MISSING: ${f.stored}`); continue; }
    if (fs.statSync(fp).size !== f.storedBytes) { problems.push(`CORRUPTED (size): ${f.stored}`); continue; }
    const h = await sha256File(fp);
    if (h !== f.storedSha256 || listed.get(f.stored) !== h) problems.push(`CORRUPTED (checksum): ${f.stored}`);
    checked++;
  }
  // Completeness: the required components must be present.
  const comps = new Set((manifest.files || []).map((f) => f.component));
  for (const need of ['postgres', 'sqlite', 'content-json']) if (!comps.has(need)) problems.push(`INCOMPLETE: component ${need} missing`);
  // Compatibility with this application version.
  const mig = [...((manifest.schema && manifest.schema.postgresMigrations) || [])].sort(); // versions sort in applied order (NN_ prefix)
  const unknown = mig.filter((v) => !KNOWN_MIGRATIONS.includes(v));
  if (unknown.length) problems.push(`INCOMPATIBLE: backup has schema migrations unknown to this application version: ${unknown.join(', ')} (restore with the newer application)`);
  if (mig.some((v, i) => v !== KNOWN_MIGRATIONS[i])) if (!unknown.length) problems.push('INCOMPATIBLE: backup migration history is not a prefix of this application\'s migration order');
  for (const [file, tables] of Object.entries((manifest.schema && manifest.schema.sqlite) || {})) for (const t of REQUIRED_SQLITE_TABLES) if (!tables.includes(t)) problems.push(`INCOMPATIBLE: ${file} lacks table ${t}`);
  say(`verify ${manifest.backupId}: ${checked}/${(manifest.files || []).length} files checked, ${problems.length ? problems.length + ' problem(s)' : 'OK'}`);
  return { ok: problems.length === 0, problems, manifest };
}
async function cmdVerify(c, a) {
  const dir = resolveBackup(c, a.backup);
  const r = await verifyBackup(c, dir);
  for (const pr of r.problems) log(`  - ${pr}`);
  if (!r.ok) { process.exitCode = 3; return; }
  console.log('VERIFY_OK');
}

// ------------------------------------------------------------------------------------- status/list
function listBackups(c) {
  const p = rootPaths(c); const out = [];
  for (const id of fs.existsSync(p.backups) ? fs.readdirSync(p.backups) : []) {
    if (!ID_RE.test(id)) continue;
    const dir = path.join(p.backups, id); let m = null; try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch {}
    out.push({ id, dir, complete: fs.existsSync(path.join(dir, 'COMPLETE')), protected: fs.existsSync(path.join(dir, 'PROTECTED')), completedAt: m && m.completedAt, bytes: m && m.totals && m.totals.bytes });
  }
  const partials = fs.existsSync(p.staging) ? fs.readdirSync(p.staging).filter((n) => n.endsWith('.partial')) : [];
  return { backups: out.sort((x, y) => String(x.completedAt).localeCompare(String(y.completedAt))), partials };
}
async function cmdStatus(c, a) {
  assertRoot(c);
  const { backups, partials } = listBackups(c);
  for (const b of backups) console.log(`${b.id}  ${b.complete ? 'COMPLETE ' : 'INCOMPLETE'} ${b.protected ? 'PROTECTED' : '         '} ${b.completedAt || '-'}  ${((b.bytes || 0) / 1048576).toFixed(2)} MiB`);
  for (const pt of partials) console.log(`${pt}  INCOMPLETE (staging: interrupted or running)`);
  const last = backups.filter((b) => b.complete).pop();
  const maxAge = +(a['max-age-hours'] || 26);
  const ageH = last ? (Date.now() - Date.parse(last.completedAt)) / 3.6e6 : Infinity;
  const issues = [];
  if (!last) issues.push('no complete backup');
  else if (ageH > maxAge) issues.push(`latest complete backup is ${ageH.toFixed(1)} h old (limit ${maxAge} h)`);
  if (partials.length) issues.push(`${partials.length} incomplete backup(s) in staging`);
  if (a.deep && last) {
    try { const r = await verifyBackup(c, last.dir, { quiet: true }); if (!r.ok) issues.push(`latest backup failed verification: ${r.problems[0]}`); }
    catch (e) { issues.push(`latest backup could not be verified: ${scrub(e.message)}`); }
  }
  console.log(issues.length ? `STATUS=UNHEALTHY ${issues.join('; ')}` : `STATUS=OK latest=${last.id} age=${ageH.toFixed(1)}h`);
  if (issues.length) process.exitCode = 4;
}

// ------------------------------------------------------------------------------------- retention
function retentionPlan(backups, r) {
  const keep = new Map(); const complete = backups.filter((b) => b.complete && b.completedAt).sort((x, y) => y.completedAt.localeCompare(x.completedAt));
  const isoWeek = (d) => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const y = t.getUTCFullYear(); return `${y}-W${Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7)}`; };
  const bucket = (fn, n, why) => { const seen = new Set(); for (const b of complete) { const k = fn(new Date(b.completedAt)); if (seen.has(k)) continue; seen.add(k); if (seen.size > n) break; if (!keep.has(b.id)) keep.set(b.id, why); } };
  bucket((d) => d.toISOString().slice(0, 10), r.daily, 'daily');
  bucket(isoWeek, r.weekly, 'weekly');
  bucket((d) => d.toISOString().slice(0, 7), r.monthly, 'monthly');
  for (const b of backups) if (b.protected) keep.set(b.id, 'protected');
  if (complete[0]) keep.set(complete[0].id, keep.get(complete[0].id) || 'latest');
  return backups.map((b) => ({ ...b, keep: keep.has(b.id) || !b.complete, reason: keep.get(b.id) || (b.complete ? 'expired' : 'incomplete (never pruned automatically)') }));
}
function cmdPrune(c, a) {
  const p = assertRoot(c);
  const { backups, partials } = listBackups(c);
  const plan = retentionPlan(backups, c.retain);
  const del = plan.filter((x) => !x.keep);
  for (const x of plan) console.log(`${x.keep ? 'KEEP  ' : 'DELETE'} ${x.id}  (${x.reason})`);
  for (const pt of partials) console.log(`KEEP   .staging/${pt}  (incomplete: inspect, then remove manually)`);
  if (!a.apply) { console.log(`DRY RUN: ${del.length} backup(s) would be deleted. Rerun with --apply.`); return; }
  acquireLock(p, a);
  try {
    for (const x of del) {
      const dir = path.join(p.backups, x.id);
      if (!ID_RE.test(x.id) || path.dirname(dir) !== p.backups || fs.existsSync(path.join(dir, 'PROTECTED')) || !fs.existsSync(path.join(dir, 'manifest.json'))) { log(`skip ${x.id} (failed safety re-check)`); continue; }
      fs.rmSync(dir, { recursive: true, force: true });
      log(`pruned ${x.id}`);
    }
  } finally { fs.rmSync(p.lock, { force: true }); }
}
function cmdProtect(c, a) {
  const dir = resolveBackup(c, a.backup);
  const f = path.join(dir, 'PROTECTED');
  if (a.off) { fs.rmSync(f, { force: true }); log(`protection removed: ${path.basename(dir)}`); }
  else { fs.writeFileSync(f, `protected ${new Date().toISOString()}\n`, { mode: 0o600 }); log(`protected: ${path.basename(dir)}`); }
}

// ------------------------------------------------------------------------------------- restore
/**
 * Preserve a directory before it is replaced: copy everything (works across file systems / volumes),
 * verify every copied file by SHA-256, and only then remove the originals. If anything fails before the
 * removal, the original data is untouched.
 */
async function preserveDirectory(src, dst) {
  const files = walkFiles(src);
  // dst is new or empty (checked by the caller); copy entry by entry, never overwriting anything.
  for (const e of fs.readdirSync(src)) fs.cpSync(path.join(src, e), path.join(dst, e), { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
  for (const r of files) {
    const [a, b] = await Promise.all([sha256File(path.join(src, r)), sha256File(path.join(dst, r))]);
    if (a !== b) throw new Error(`preservation copy mismatch for ${r}; original data left in place`);
  }
  for (const e of fs.readdirSync(src)) fs.rmSync(path.join(src, e), { recursive: true, force: true });
  return files.length;
}
function isEmptyDir(d) { return fs.existsSync(d) && fs.statSync(d).isDirectory() && fs.readdirSync(d).length === 0; }
const safeIdent = (s) => /^[a-z_][a-z0-9_]{0,62}$/.test(s);

async function cmdRestore(c, a) {
  const dir = resolveBackup(c, a.backup);
  const dry = Boolean(a['dry-run']);
  const components = String(a.components && a.components !== true ? a.components : 'all');
  if (!['all', 'content'].includes(components)) refuse('--components must be "all" (complete platform) or "content" (content JSON + content files only). Identity and financial data (SQLite accounts, PostgreSQL, student JSON and attachments) can only be restored together.');
  const wantIdentity = components === 'all';
  const dataTarget = a['data-target'] && a['data-target'] !== true ? path.resolve(a['data-target']) : null;
  const pgDb = a['pg-target-db'] && a['pg-target-db'] !== true ? String(a['pg-target-db']) : null;
  const replace = Boolean(a.replace);
  if (!dataTarget) refuse('--data-target <directory> is required (an explicit, isolated destination).');
  if (wantIdentity && !pgDb) refuse('--pg-target-db <name> is required for a full restore.');
  // A content-only restore must never replace a directory: --replace moves EVERYTHING (accounts, student
  // data) out of the target, and only content would come back. Restore content into a new directory and
  // copy the chosen content files (runbook).
  if (!wantIdentity && replace) refuse('--replace is not allowed with --components content (it would remove accounts and student data from the target). Restore content into a new directory instead.');
  if (pgDb && !safeIdent(pgDb)) refuse('--pg-target-db must be a plain lower-case identifier.');
  if (path.resolve(dataTarget) === path.resolve(c.dataDir) && !replace) refuse('--data-target is the live data directory; that requires --replace (destructive).');

  const report = { tool: TOOL_VERSION, backup: path.basename(dir), startedAt: new Date().toISOString(), dryRun: dry, components, dataTarget, pgTargetDb: pgDb, replace, steps: [], checks: {}, result: 'pending' };
  const step = (s) => { report.steps.push(s); log(s); };
  try {
    // 1. Verification gate.
    const v = await verifyBackup(c, dir);
    report.checks.verification = v.ok ? 'OK' : v.problems;
    if (!v.ok) refuse(`backup failed verification; nothing restored: ${v.problems.join(' | ')}`);
    const m = v.manifest; const key = m.encryption.algorithm !== 'none' ? loadKey(c, true) : null;
    step(`verified backup ${m.backupId} (${m.files.length} files; created ${m.completedAt}; app ${m.application.version})`);

    // 1b. Bootstrap marker gate (Phase 4.4). A corrupt or inconsistent marker is never restored
    // silently: it needs an explicit, recorded acceptance naming this backup.
    const bootRec = (m.components && m.components.bootstrap) || null;
    const acceptBoot = a['accept-bootstrap-marker-issue'] && a['accept-bootstrap-marker-issue'] !== true ? String(a['accept-bootstrap-marker-issue']) : null;
    report.checks.bootstrapMarker = bootRec ? { state: bootRec.state, problems: bootRec.problems } : { state: 'unrecorded (backup predates Phase 4.4 marker capture)' };
    if (wantIdentity && bootRec && ['corrupt', 'inconsistent'].includes(bootRec.state)) {
      if (acceptBoot !== m.backupId) refuse(`the bootstrap marker in this backup is ${bootRec.state} (${bootRec.problems.join('; ')}). Nothing restored. Investigate first; to restore anyway pass --accept-bootstrap-marker-issue ${m.backupId} (recorded in the restore report and the restore record).`);
      report.checks.bootstrapMarker.acceptedBy = 'operator flag --accept-bootstrap-marker-issue';
      step(`bootstrap marker ${bootRec.state}: restore explicitly accepted by the operator`);
    }

    // 2. Destination safety.
    let preserve = null;
    const dataNonEmpty = fs.existsSync(dataTarget) && !isEmptyDir(dataTarget);
    if (dataNonEmpty && !replace) refuse(`--data-target ${dataTarget} is not empty. Restore only into a new/empty directory (or use --replace --preserve-to <dir> --confirm ${m.backupId}).`);
    let dbExists = false;
    // Phase 4.6: object ownership after restore. The restore connects as the provisioning role
    // (POSTGRES_USER), but the database and every restored object must belong to the application role
    // (the role that owned the source database), or the application would be refused access. Explicit
    // --pg-owner wins, then BACKUP_PG_RESTORE_OWNER, then the owner recorded in the manifest.
    let pgOwner = null;
    if (wantIdentity) {
      const recorded = m.components && m.components.postgres ? m.components.postgres.databaseOwner : null;
      const explicitOwner = (a['pg-owner'] && a['pg-owner'] !== true ? String(a['pg-owner']) : null) || process.env.BACKUP_PG_RESTORE_OWNER || null;
      pgOwner = explicitOwner || recorded || null;
      if (pgOwner && !safeIdent(pgOwner)) refuse('--pg-owner must be a plain lower-case role name.');
      const connected = pgEnv().PGUSER;
      // An owner REQUESTED by the operator (--pg-owner / BACKUP_PG_RESTORE_OWNER) is always checked, even
      // when it names the connected role. Only an owner merely RECORDED in an older backup that equals
      // the connected role (single-role deployments before Phase 4.6) keeps the legacy behaviour.
      const mustCheck = pgOwner && (explicitOwner || pgOwner !== connected);
      if (mustCheck && (await psql(`SELECT 1 FROM pg_roles WHERE rolname = '${pgOwner}'`, 'postgres')).trim() !== '1') {
        refuse(`role "${pgOwner}" (owner of the backed-up database) does not exist on this server; create it first (deploy/postgres/initdb) or pass --pg-owner <existing application role>. Nothing restored.`);
      }
      if (mustCheck && (await psql(`SELECT rolsuper::int FROM pg_roles WHERE rolname = '${pgOwner}'`, 'postgres')).trim() === '1') {
        refuse(`role "${pgOwner}" is a superuser; the restored database must be owned by the non-superuser application role. Nothing restored.`);
      }
      report.checks.databaseOwner = pgOwner ? `${pgOwner}${recorded ? '' : ' (not recorded in this backup; from --pg-owner / BACKUP_PG_RESTORE_OWNER)'}` : `${connected} (connected role; backup predates owner capture)`;
    }
    if (wantIdentity) {
      dbExists = (await psql(`SELECT 1 FROM pg_database WHERE datname = '${pgDb}'`, 'postgres')).trim() === '1';
      if (dbExists && !replace) refuse(`database "${pgDb}" already exists. Restore only into a new database (or use --replace --confirm ${m.backupId}).`);
    }
    if (replace) {
      if (a.confirm !== m.backupId) refuse(`destructive restore requires --confirm ${m.backupId}`);
      if (!a['preserve-to'] || a['preserve-to'] === true) refuse('destructive restore requires --preserve-to <empty directory> for the current data.');
      preserve = path.resolve(a['preserve-to']);
      if (fs.existsSync(preserve) && !isEmptyDir(preserve)) refuse(`--preserve-to ${preserve} must be new or empty.`);
      if (wantIdentity && dbExists) {
        const conns = +(await psql(`SELECT count(*) FROM pg_stat_activity WHERE datname = '${pgDb}' AND pid <> pg_backend_pid()`, 'postgres')).trim();
        if (conns > 0) refuse(`database "${pgDb}" has ${conns} active connection(s); stop the application first.`);
      }
    }
    report.checks.destination = { dataTargetEmpty: !dataNonEmpty, pgTargetExists: dbExists, preserveTo: preserve };
    const selected = m.files.filter((f) => wantIdentity || GROUPS.content.includes(f.component));
    step(`plan: restore ${selected.length} file(s) into ${dataTarget}${wantIdentity ? ` and PostgreSQL database "${pgDb}"` : ''}${replace ? ' — REPLACING existing data (preserved first)' : ''}`);
    if (dry) { report.result = 'DRY_RUN_OK'; step('dry run: verification and destination checks passed; nothing was written'); return finishReport(c, a, report); }

    // 3. Preserve current data before any replacement.
    if (replace) {
      fs.mkdirSync(preserve, { recursive: true, mode: 0o700 });
      if (dataNonEmpty) { const n = await preserveDirectory(dataTarget, preserve); step(`preserved existing data directory contents in ${preserve} (${n} files copied and checksum-verified, then removed from the target)`); }
      if (wantIdentity && dbExists) {
        const kept = `${pgDb}_pre_restore_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`.slice(0, 63);
        await psql(`ALTER DATABASE "${pgDb}" RENAME TO "${kept}"`, 'postgres');
        report.checks.preservedDatabase = kept; step(`preserved existing database as "${kept}"`);
      }
    }

    // 4. Files (decrypt or copy), verifying every plaintext checksum.
    fs.mkdirSync(dataTarget, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-restore-'));
    let dumpPlain = null;
    try {
      for (const f of selected) {
        const src = path.join(dir, f.stored);
        const out = f.component === 'postgres' ? path.join(tmp, 'database.dump') : path.join(dataTarget, f.path.replace(/^data\//, ''));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        if (key) await decryptFile(src, out, key); else fs.copyFileSync(src, out);
        const h = await sha256File(out);
        if (h !== f.sha256) refuse(`checksum mismatch after restore of ${f.path}; restore aborted`);
        if (f.component === 'postgres') dumpPlain = out;
      }
      step(`restored and checksum-verified ${selected.length} file(s)`);

      // 5. PostgreSQL into a NEW database.
      if (wantIdentity) {
        const asOwner = pgOwner && pgOwner !== pgEnv().PGUSER;
        await psql(`CREATE DATABASE "${pgDb}"${asOwner ? ` OWNER "${pgOwner}"` : ''}`, 'postgres');
        if (asOwner) await psql(`REVOKE ALL ON DATABASE "${pgDb}" FROM PUBLIC`, 'postgres');
        // --role: every restored object is created by (and therefore owned by) the application role.
        await run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', ...(asOwner ? [`--role=${pgOwner}`] : []), '-d', pgDb, dumpPlain], { env: pgEnv(pgDb) });
        step(`PostgreSQL restored into new database "${pgDb}"${asOwner ? ` owned by "${pgOwner}"` : ''}`);
      }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

    // 6. Post-restore verification: counts and integrity against the manifest.
    const mismatches = [];
    if (wantIdentity) {
      const want = m.components.postgres.rowCounts;
      const sql = Object.keys(want).map((t) => `SELECT '${t}', count(*) FROM ${t.split('.').map((x) => `"${x}"`).join('.')}`).join(' UNION ALL ');
      const got = Object.fromEntries((await psql(sql, pgDb)).trim().split('\n').filter(Boolean).map((l) => { const [t, n] = l.split('|'); return [t, +n]; }));
      for (const [t, n] of Object.entries(want)) if (got[t] !== n) mismatches.push(`${t}: expected ${n}, restored ${got[t]}`);
      report.checks.postgresRowCounts = mismatches.length ? 'MISMATCH' : `OK (${Object.keys(want).length} tables)`;
      const mig = (await psql('SELECT version FROM commerce.schema_migrations ORDER BY version', pgDb)).trim().split('\n').filter(Boolean);
      report.checks.migrations = JSON.stringify(mig) === JSON.stringify([...m.schema.postgresMigrations].sort()) ? `OK (${mig.length})` : 'MISMATCH';
      if (report.checks.migrations !== `OK (${mig.length})`) mismatches.push('schema_migrations differ');
      for (const [r, s] of Object.entries(m.components.sqlite)) {
        const f = sqliteFacts(path.join(dataTarget, r));
        if (f.integrity !== 'ok') mismatches.push(`${r}: integrity_check ${f.integrity}`);
        for (const [t, n] of Object.entries(s.rowCounts)) if (f.counts[t] !== n) mismatches.push(`${r}.${t}: expected ${n}, restored ${f.counts[t]}`);
      }
      report.checks.sqlite = mismatches.some((x) => x.includes('.db')) ? 'MISMATCH' : 'OK (integrity_check ok, row counts equal)';
      // The restored marker must stand in the same relationship to the restored login database as it
      // did at backup time (files are already checksum-verified; this re-checks the meaning).
      const markerOut = path.join(dataTarget, BOOTSTRAP_MARKER_REL);
      const authOut = path.join(dataTarget, AUTH_DB_REL);
      const again = assessBootstrap(fs.existsSync(markerOut) ? markerOut : null, fs.existsSync(authOut) ? authOut : null);
      report.checks.bootstrapMarker.restoredState = again.state;
      if (bootRec && again.state !== bootRec.state) mismatches.push(`bootstrap marker: backed up as ${bootRec.state}, restored as ${again.state}`);
    }
    for (const [r, meta] of Object.entries(m.components.json)) {
      if (!wantIdentity && meta.component !== 'content-json') continue;
      const got = jsonRecords(fs.readFileSync(path.join(dataTarget, r)));
      if (got !== meta.records) mismatches.push(`${r}: expected ${meta.records} records, restored ${got}`);
    }
    report.checks.json = 'records compared';
    if (mismatches.length) { report.checks.mismatches = mismatches; refuse(`post-restore verification failed: ${mismatches.slice(0, 5).join('; ')}`); }
    // Restore record (Phase 4.4): its presence permanently closes FIRST-TIME Super Admin bootstrap
    // for this data directory (create-owner-admin, the bootstrap HTTP route and the legacy CLI all
    // check it), so restoring a backup taken before the bootstrap can never reopen it. The audited
    // recovery procedure stays available. Written once ('wx'), never overwritten; no secrets.
    const recordRel = `database/RESTORED_FROM_BACKUP_${m.backupId}.json`;
    fs.mkdirSync(path.join(dataTarget, 'database'), { recursive: true });
    fs.writeFileSync(path.join(dataTarget, recordRel), JSON.stringify({
      kind: 'RESTORED_FROM_BACKUP', backupId: m.backupId, backupCompletedAt: m.completedAt, restoredAt: new Date().toISOString(),
      components, replace, bootstrapMarker: report.checks.bootstrapMarker, tool: TOOL_VERSION,
      effect: 'first-time Super Admin bootstrap is permanently closed for this data directory; use the documented recovery procedure',
    }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    report.checks.restoreRecord = recordRel;
    step(`wrote ${recordRel} (first-time bootstrap permanently closed for this data directory)`);
    report.result = 'RESTORED_AND_VERIFIED';
    step('post-restore verification passed (checksums, row counts, migrations, SQLite integrity, JSON record counts)');
    step('NEXT: start the application against the restored data directory and database, then check /api/health/ready (see the restore runbook).');
    return finishReport(c, a, report);
  } catch (e) {
    report.result = 'FAILED'; report.error = scrub(e.message);
    finishReport(c, a, report);
    throw e;
  }
}
function finishReport(c, a, report) {
  report.finishedAt = new Date().toISOString();
  const file = a.report && a.report !== true ? path.resolve(a.report) : path.join(rootPaths(c).reports, `restore-${report.backup}-${Date.now()}.json`);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(report, null, 1) + '\n', { mode: 0o600 }); log(`restore report: ${file}`); } catch (e) { log(`could not write the restore report: ${e.message}`); }
  console.log(`RESTORE_RESULT=${report.result}`);
  return report;
}

// ------------------------------------------------------------------------------------- main
async function main() {
  const a = args(process.argv.slice(2)); const c = cfg(); const cmd = a._[0];
  switch (cmd) {
    case 'init': return cmdInit(c);
    case 'keygen': return cmdKeygen(a);
    case 'backup': return cmdBackup(c, a);
    case 'verify': return cmdVerify(c, a);
    case 'status': case 'list': return cmdStatus(c, a);
    case 'restore': return cmdRestore(c, a);
    case 'prune': return cmdPrune(c, a);
    case 'protect': return cmdProtect(c, a);
    default: console.log('usage: tenq-backup init|keygen|backup|verify|status|restore|prune|protect  (see header of this file)'); process.exitCode = cmd ? 2 : 0;
  }
}
if (require.main === module) {
  main().catch((e) => { console.error(`[tenq-backup] ${e instanceof Refused ? 'REFUSED' : 'ERROR'}: ${scrub(e.message)}`); process.exitCode = e instanceof Refused ? 2 : 1; });
}
module.exports = { classify, retentionPlan, assessBootstrap, verifyBackup, KNOWN_MIGRATIONS, EXCLUDE_RE, ID_RE, GROUPS, BOOTSTRAP_FILE_RE };
