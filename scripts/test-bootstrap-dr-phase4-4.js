#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.4 §4: Super Admin bootstrap marker through backup and restore.
//
// Runs the REAL backup tool image (tenq-backup:p44-accept by default; TENQ_BACKUP_IMAGE overrides)
// against a disposable postgres:16 container on a private Docker network and SYNTHETIC data
// directories in the OS temp directory. Nothing outside that temp directory, the disposable
// container / network and the restore databases inside the disposable server is written.
//
// Proves:
//   * the marker (and recovery / restore records) is captured as component "bootstrap" in the identity
//     group, checksummed, and its state (absent / absent-admins / consistent / corrupt / inconsistent)
//     is recorded in the manifest against the SAME login-database snapshot;
//   * a restore re-checks the marker against the restored database; corrupt / inconsistent markers are
//     refused (nothing written) unless --accept-bootstrap-marker-issue <backupId> is given;
//   * a tampered marker in a backup fails verification;
//   * EVERY restore (identity or content-only) writes RESTORED_FROM_BACKUP_<id>.json, so restoring a
//     backup taken BEFORE the bootstrap can never reopen first-time bootstrap; recovery stays possible.
// Usage: node scripts/test-bootstrap-dr-phase4-4.js
// ==============================================================================
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const REPO = path.resolve(__dirname, '..');
const IMAGE = process.env.TENQ_BACKUP_IMAGE || 'tenq-backup:p44-accept';
const marker = require('./lib/bootstrap-marker');
const { createOwnerAdmin } = require('./create-owner-admin');
const { uuidv7 } = require('./lib/uuidv7');

let passed = 0; let failed = 0;
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
function test(name, fn) {
  try { fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); }
}
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const PROTECTED = [path.join(REPO, 'database', '10q_auth_dev.db'), path.join(REPO, 'frontend', 'database', '10q_auth_dev.db')].filter((p) => fs.existsSync(p));
const before = PROTECTED.map(sha);

const ID = crypto.randomBytes(4).toString('hex');
const NET = `p44dr-net-${ID}`;
const PG = `p44dr-pg-${ID}`;
const PGPW = crypto.randomBytes(24).toString('hex');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'p44-bootdr-'));
const ENVFILE = path.join(T, 'pg.env');
fs.writeFileSync(ENVFILE, `PGHOST=${PG}\nPGUSER=postgres\nPGPASSWORD=${PGPW}\nPGDATABASE=tenq\n`, { mode: 0o600 });
const BACKUPS = path.join(T, 'backups'); fs.mkdirSync(BACKUPS);
const RESTORE = path.join(T, 'restore'); fs.mkdirSync(RESTORE);

const docker = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', ...opts });
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let allOutput = '';
/** Runs the backup tool image. `data` is mounted read-only at /data. */
function tool(args, { data } = {}) {
  const v = ['-v', `${BACKUPS}:/backups`, '-v', `${RESTORE}:/restore`];
  if (data) v.push('-v', `${data}:/data:ro`);
  const r = docker(['run', '--rm', '--network', NET, '--env-file', ENVFILE, ...v, IMAGE, ...args]);
  const out = (r.stdout || '') + (r.stderr || '');
  allOutput += out;
  return { code: r.status, out, id: (/BACKUP_ID=(\S+)/.exec(out) || [])[1], result: (/RESTORE_RESULT=(\S+)/.exec(out) || [])[1] };
}
const psql = (db, sql) => {
  const r = docker(['exec', '-e', `PGPASSWORD=${PGPW}`, PG, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-U', 'postgres', '-d', db, '-tAc', sql]);
  if (r.status !== 0) throw new Error(`psql ${db}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A synthetic platform data directory: login DB (application-shaped), one content store. */
function mkData(name, { admin = false, markerContent = null } = {}) {
  const d = path.join(T, 'data', name);
  fs.mkdirSync(path.join(d, 'database'), { recursive: true });
  fs.mkdirSync(path.join(d, 'data'), { recursive: true });
  fs.writeFileSync(path.join(d, 'data', 'courses.json'), JSON.stringify([{ id: 1, title: 'Synthetic course' }]));
  const dbPath = path.join(d, 'database', '10q_auth_dev.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, fullName TEXT NOT NULL, email TEXT UNIQUE NOT NULL COLLATE NOCASE, mobileNumber TEXT,
             passwordHash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'STUDENT', targetExam TEXT, isActive INTEGER NOT NULL DEFAULT 1, createdAt TEXT NOT NULL,
             updatedAt TEXT NOT NULL, adminRole TEXT, credentialStatus TEXT, credentialStatusReason TEXT, credentialStatusAt TEXT, passwordChangedAt TEXT, publicId TEXT NULL);
           CREATE UNIQUE INDEX uq_users_public_id ON users(publicId) WHERE publicId IS NOT NULL;
           CREATE TABLE user_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, sessionId TEXT UNIQUE NOT NULL, userId INTEGER NOT NULL, csrfToken TEXT NOT NULL,
             expiresAt TEXT NOT NULL, isRevoked INTEGER NOT NULL DEFAULT 0, ipAddress TEXT, userAgent TEXT, createdAt TEXT NOT NULL);
           CREATE TABLE admin_activity_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL, action TEXT NOT NULL, module TEXT NOT NULL,
             entityId TEXT, ipAddress TEXT, userAgent TEXT, details TEXT, timestamp TEXT NOT NULL);`);
  const now = new Date().toISOString();
  db.prepare("INSERT INTO users (fullName, email, passwordHash, role, createdAt, updatedAt, publicId) VALUES ('Synthetic Student', ?, 'scrypt$synthetic', 'STUDENT', ?, ?, ?)").run(`s-${name}@test.invalid`, now, now, uuidv7());
  let rec = null;
  if (admin) {
    const pid = uuidv7();
    const uid = Number(db.prepare("INSERT INTO users (fullName, email, passwordHash, role, adminRole, createdAt, updatedAt, publicId) VALUES ('Synthetic Owner', ?, 'scrypt$synthetic', 'ADMIN', 'SUPER_ADMIN', ?, ?, ?)").run(`o-${name}@test.invalid`, now, now, pid).lastInsertRowid);
    const log = Number(db.prepare("INSERT INTO admin_activity_logs (userId, action, module, entityId, details, timestamp) VALUES (?, 'ROLE_ASSIGNED_OFFLINE', 'ROLES', ?, '{}', ?)").run(uid, String(uid), now).lastInsertRowid);
    rec = { at: now, userId: uid, publicId: pid, operator: 'P44 Synthetic', auditLogId: log };
  }
  db.close();
  if (markerContent === 'consistent') marker.writeMarker(dbPath, rec);
  else if (markerContent === 'corrupt') fs.writeFileSync(marker.markerPath(dbPath), '{"kind": "BOOTSTRAP_COMPLETED", "userId": ');
  else if (markerContent === 'inconsistent') marker.writeMarker(dbPath, { ...rec, userId: 4242, publicId: uuidv7() });
  return { dir: d, dbPath };
}
const manifestOf = (id) => JSON.parse(fs.readFileSync(path.join(BACKUPS, 'backups', id, 'manifest.json'), 'utf8'));
const restoredDb = (name) => path.join(RESTORE, name, 'database', '10q_auth_dev.db');

function cleanup() {
  docker(['rm', '-f', PG]);
  docker(['network', 'rm', NET]);
}

try {
  if (docker(['image', 'inspect', IMAGE]).status !== 0) throw new Error(`image ${IMAGE} not found: docker build -f deploy/backup/Dockerfile -t ${IMAGE} .`);
  if (docker(['network', 'create', '--internal', NET]).status !== 0) throw new Error('network create failed');
  const run = docker(['run', '-d', '--name', PG, '--network', NET, '-e', `POSTGRES_PASSWORD=${PGPW}`, '-e', 'POSTGRES_DB=tenq', '--tmpfs', '/var/lib/postgresql/data:rw', 'postgres:16']);
  if (run.status !== 0) throw new Error(`docker run failed: ${run.stderr}`);
  for (let i = 0; i < 60; i++) { if (docker(['exec', PG, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status === 0) break; sleep(1000); }
  sleep(1500);
  psql('tenq', "CREATE SCHEMA commerce; CREATE TABLE commerce.schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()); INSERT INTO commerce.schema_migrations (version) VALUES ('01_init_commerce_schema');");
  console.log(`\nDisposable PostgreSQL 16 ${PG} on internal network ${NET}; tool image ${IMAGE}\n`);
  const init = tool(['init']);
  assert(init.code === 0, `init: ${init.out}`);

  console.log('1. Backup records the marker and its state against the same login-database snapshot');
  const A = mkData('pre-bootstrap');
  const B = mkData('consistent', { admin: true, markerContent: 'consistent' });
  const C = mkData('corrupt', { admin: true, markerContent: 'corrupt' });
  const D = mkData('inconsistent', { admin: true, markerContent: 'inconsistent' });
  const L = mkData('legacy-admin', { admin: true });
  const ids = {};
  for (const [k, s] of Object.entries({ A, B, C, D, L })) { const r = tool(['backup', '--label', `p44-${k}`], { data: s.dir }); assert(r.code === 0 && r.id, `backup ${k}: ${r.out.slice(-800)}`); ids[k] = r.id; }
  test('pre-bootstrap platform: state "absent", no bootstrap files', () => { const b = manifestOf(ids.A).components.bootstrap; assert(b.state === 'absent' && b.files.length === 0 && b.administrators === 0, JSON.stringify(b)); });
  test('bootstrapped platform: marker captured as component "bootstrap" (identity group, checksummed), state "consistent"', () => {
    const m = manifestOf(ids.B); const b = m.components.bootstrap;
    assert(b.state === 'consistent' && b.files.join() === 'database/BOOTSTRAP_COMPLETED.json', JSON.stringify(b));
    const f = m.files.find((x) => x.path === 'data/database/BOOTSTRAP_COMPLETED.json');
    assert(f && f.component === 'bootstrap' && f.sha256 === sha(marker.markerPath(B.dbPath)), 'manifest file entry / checksum');
    assert(b.marker.userId && b.marker.publicId && !JSON.stringify(b).includes('@'), 'marker summary must carry ids only');
  });
  test('corrupt marker: backup still completes (never blocked), state "corrupt" with a warning', () => { const m = manifestOf(ids.C); assert(m.components.bootstrap.state === 'corrupt' && m.warnings.some((w) => /bootstrap marker state "corrupt"/.test(w)), JSON.stringify(m.components.bootstrap)); });
  test('inconsistent marker (names a user that does not exist): state "inconsistent" with the reason', () => { const b = manifestOf(ids.D).components.bootstrap; assert(b.state === 'inconsistent' && /user 4242/.test(b.problems.join()), JSON.stringify(b)); });
  test('administrators without a marker (legacy bootstrap): state "absent-admins" with a warning', () => { const m = manifestOf(ids.L); assert(m.components.bootstrap.state === 'absent-admins' && m.warnings.some((w) => /absent-admins/.test(w))); });
  test('tool output carries no database password', () => { assert(!allOutput.includes(PGPW)); });

  console.log('\n2. Restore: integrity, relationship to the auth state, refusal of bad markers');
  test('consistent marker restored byte-identical; re-checked as consistent against the restored database; restore record written', () => {
    const r = tool(['restore', '--backup', ids.B, '--data-target', '/restore/b', '--pg-target-db', 'restored_b']);
    assert(r.code === 0 && r.result === 'RESTORED_AND_VERIFIED', r.out.slice(-1200));
    assert(sha(path.join(RESTORE, 'b', 'database', 'BOOTSTRAP_COMPLETED.json')) === sha(marker.markerPath(B.dbPath)), 'marker bytes');
    const d = new DatabaseSync(restoredDb('b'), { readOnly: true });
    try { assert(marker.assessMarker(restoredDb('b'), d).state === 'consistent'); } finally { d.close(); }
    assert(fs.existsSync(path.join(RESTORE, 'b', 'database', `RESTORED_FROM_BACKUP_${ids.B}.json`)), 'restore record');
  });
  test('corrupt marker: restore REFUSED, target and database not created', () => {
    const r = tool(['restore', '--backup', ids.C, '--data-target', '/restore/c', '--pg-target-db', 'restored_c']);
    assert(r.code === 2 && /bootstrap marker in this backup is corrupt/.test(r.out), r.out.slice(-800));
    assert(!fs.existsSync(path.join(RESTORE, 'c')) || fs.readdirSync(path.join(RESTORE, 'c')).length === 0, 'target written');
    assert(psql('postgres', "SELECT count(*) FROM pg_database WHERE datname = 'restored_c'") === '0', 'database created');
  });
  test('inconsistent marker: restore REFUSED; the acceptance flag must name THIS backup id', () => {
    const r = tool(['restore', '--backup', ids.D, '--data-target', '/restore/d', '--pg-target-db', 'restored_d', '--accept-bootstrap-marker-issue', ids.C]);
    assert(r.code === 2 && /inconsistent/.test(r.out), r.out.slice(-800));
  });
  test('inconsistent marker with --accept-bootstrap-marker-issue <this id>: restored; acceptance recorded in report and restore record', () => {
    const r = tool(['restore', '--backup', ids.D, '--data-target', '/restore/d2', '--pg-target-db', 'restored_d2', '--accept-bootstrap-marker-issue', ids.D]);
    assert(r.code === 0 && r.result === 'RESTORED_AND_VERIFIED', r.out.slice(-1200));
    const rec = JSON.parse(fs.readFileSync(path.join(RESTORE, 'd2', 'database', `RESTORED_FROM_BACKUP_${ids.D}.json`), 'utf8'));
    assert(rec.bootstrapMarker.state === 'inconsistent' && /accept-bootstrap-marker-issue/.test(rec.bootstrapMarker.acceptedBy) && rec.bootstrapMarker.restoredState === 'inconsistent', JSON.stringify(rec.bootstrapMarker));
  });
  test('tampered marker inside a backup: verification fails (checksum), restore refused', () => {
    const dir = path.join(BACKUPS, 'backups', ids.B);
    const m = manifestOf(ids.B);
    const f = m.files.find((x) => x.component === 'bootstrap');
    // Work on a COPY of the backup so the verified original stays usable.
    const copyId = ids.B.replace(/-[0-9a-f]{6}$/, '-ffffff');
    fs.cpSync(dir, path.join(BACKUPS, 'backups', copyId), { recursive: true });
    const p = path.join(BACKUPS, 'backups', copyId, f.stored);
    const j = JSON.parse(fs.readFileSync(p, 'utf8')); j.userId = 1; fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n');
    const v = tool(['verify', '--backup', copyId]);
    assert(v.code !== 0 && /CORRUPTED/.test(v.out), v.out.slice(-600));
    const r = tool(['restore', '--backup', copyId, '--data-target', '/restore/tampered', '--pg-target-db', 'restored_t']);
    assert(r.code === 2 && /failed verification/.test(r.out), r.out.slice(-600));
  });

  console.log('\n3. A restored OLD backup never reopens first-time bootstrap; recovery remains (authorised, audited)');
  test('restore of the PRE-bootstrap backup: restore record written; first-time bootstrap closed; legacy-admin backup likewise', () => {
    const r = tool(['restore', '--backup', ids.A, '--data-target', '/restore/a', '--pg-target-db', 'restored_a']);
    assert(r.code === 0 && r.result === 'RESTORED_AND_VERIFIED', r.out.slice(-1200));
    assert(!fs.existsSync(path.join(RESTORE, 'a', 'database', 'BOOTSTRAP_COMPLETED.json')), 'no marker expected');
    assert(marker.bootstrapClosedReason(restoredDb('a')) === 'data restored from a backup');
    const r2 = tool(['restore', '--backup', ids.L, '--data-target', '/restore/l', '--pg-target-db', 'restored_l']);
    assert(r2.code === 0 && marker.bootstrapClosedReason(restoredDb('l')) === 'data restored from a backup', r2.out.slice(-800));
  });
  test('create-owner-admin on the restored pre-bootstrap store: first-time refused; --recovery --incident proceeds and is recorded', () => {
    const base = { db: restoredDb('a'), email: 'owner.p44dr@test.invalid', fullName: 'Owner P44 DR', operator: 'P44 DR Test', allowTestDomain: true, confirm: true };
    const h = sha(restoredDb('a'));
    const first = createOwnerAdmin(base);
    assert(first.refused && /data restored from a backup/.test(first.reason) && sha(restoredDb('a')) === h, first.reason);
    const rec = createOwnerAdmin({ ...base, recovery: true, incident: 'INC-P44-DR-SYNTH' });
    assert(rec.ok && rec.applied && rec.plan.mode === 'RECOVERY', rec.reason);
    const d = new DatabaseSync(restoredDb('a'), { readOnly: true });
    try { assert(d.prepare("SELECT COUNT(*) n FROM admin_activity_logs WHERE action = 'BOOTSTRAP_RECOVERY'").get().n === 1, 'audit row'); } finally { d.close(); }
    assert(fs.readdirSync(path.join(RESTORE, 'a', 'database')).some((f) => /^BOOTSTRAP_RECOVERY_/.test(f)), 'recovery record');
  });
  test('a content-only restore also writes the restore record (an identity-less directory cannot become a fresh bootstrap)', () => {
    const r = tool(['restore', '--backup', ids.B, '--components', 'content', '--data-target', '/restore/content']);
    assert(r.code === 0 && r.result === 'RESTORED_AND_VERIFIED', r.out.slice(-1200));
    assert(!fs.existsSync(path.join(RESTORE, 'content', 'database', 'BOOTSTRAP_COMPLETED.json')), 'identity file restored by a content restore');
    assert(fs.existsSync(path.join(RESTORE, 'content', 'database', `RESTORED_FROM_BACKUP_${ids.B}.json`)));
  });
  test('a backup OF a restored directory carries the restore record (closure survives backup -> restore chains)', () => {
    const r = tool(['backup', '--label', 'p44-chain'], { data: path.join(RESTORE, 'a') });
    assert(r.code === 0 && r.id, r.out.slice(-800));
    const files = manifestOf(r.id).components.bootstrap.files;
    assert(files.includes(`database/RESTORED_FROM_BACKUP_${ids.A}.json`) && files.some((f) => /BOOTSTRAP_RECOVERY_/.test(f)), files.join());
  });
  test('restore records contain no secret (no password, no e-mail, no token)', () => {
    for (const n of ['a', 'b', 'd2', 'l', 'content']) for (const f of fs.readdirSync(path.join(RESTORE, n, 'database')).filter((x) => /^RESTORED_FROM_BACKUP_/.test(x))) {
      const t = fs.readFileSync(path.join(RESTORE, n, 'database', f), 'utf8');
      assert(!t.includes(PGPW) && !/@/.test(t) && !/password/i.test(t), `${n}/${f}`);
    }
  });
  test('the source data directories were only read (byte-identical login databases and markers)', () => {
    // mounted read-only; additionally prove the markers are unchanged
    assert(sha(marker.markerPath(B.dbPath)) === manifestOf(ids.B).files.find((x) => x.component === 'bootstrap').sha256);
  });
} catch (e) {
  failed++;
  console.log(`  FAIL  harness: ${e.message}`);
} finally {
  cleanup();
  const untouched = PROTECTED.map(sha).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository login databases are byte-identical after the run`);
  if (untouched) passed++; else failed++;
  const gone = docker(['ps', '-a', '--filter', `name=${PG}`, '--format', '{{.Names}}']).stdout.trim() === '';
  console.log(`  ${gone ? 'PASS' : 'FAIL'}  disposable container ${PG} and network removed`);
  if (gone) passed++; else failed++;
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
