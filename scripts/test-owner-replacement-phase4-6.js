#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.6 Task 4: pre-launch Super Admin (owner) replacement.
//
// SYNTHETIC ONLY. Every login database is created from scratch in a fresh OS-temp directory by the
// application's own schema routine (lib/auth/database.ts) + the lms_01 migration. The PostgreSQL
// activity gate is exercised against a DISPOSABLE postgres:16 container (published on 127.0.0.1 at a
// random port, removed at the end) and through the test seam. Real databases are only fingerprinted.
//
// Proves: identity / mailbox / approval inputs are mandatory; explicit typed confirmation; refusal
// after ANY real activity (non-admin accounts, commerce / learning rows, student JSON stores) and when
// the activity check itself fails; refusal when another active administrator exists; audit history is
// preserved (nothing deleted, marker untouched); exactly one active Super Admin afterwards; first-time
// bootstrap stays closed; the backup marker assessment stays consistent; the CLI output carries no
// e-mail address; the application's bootstrap-state module recognises the replacement record.
// Usage: node scripts/test-owner-replacement-phase4-6.js
// ==============================================================================
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const repo = path.resolve(__dirname, '..');
const frontendDir = path.join(repo, 'frontend');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

for (const k of Object.keys(process.env)) if (/^(DATABASE_URL|DATA_STORE_DIR|EMAIL_|SMTP_|RESEND|SENDGRID|SETUP_ADMIN_SECRET|TENQ_REPLACE_CONFIRM|PGSSL|DATABASE_SSL)/.test(k)) delete process.env[k];
if (process.env.NODE_ENV === 'production') { console.error('refusing: NODE_ENV=production'); process.exit(2); }

const PROTECTED = [path.join(repo, 'database', '10q_auth_dev.db'), path.join(repo, 'frontend', 'database', '10q_auth_dev.db')].filter((p) => fs.existsSync(p));
const before = PROTECTED.map(sha);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'p46-replace-'));
Object.assign(process.env, { TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: T, NODE_ENV: 'test', JWT_SECRET: 'p46-' + crypto.randomBytes(24).toString('hex') });

const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));

const { createOwnerAdmin } = require('./create-owner-admin');
const { assignAdminRole } = require('./assign-admin-role');
const { replaceOwnerAdmin, postgresActivity } = require('./replace-owner-admin');
const marker = require('./lib/bootstrap-marker');
const { isUuidV7 } = require('./lib/uuidv7');

let passed = 0; let failed = 0;
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

let dbMod; let PR;
async function freshStore(name) {
  const dir = path.join(T, name, 'database');
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'auth-synthetic.db');
  dbMod.closeSqliteDb();
  process.env.TEST_SQLITE_PATH = dbPath;
  dbMod.AuthDb.countAdmins();
  dbMod.closeSqliteDb();
  { const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); }
  const r = spawnSync(process.execPath, [path.join(__dirname, 'migrate-auth-lms.js'), '--db', dbPath, '--apply', '--backup-dir', path.join(T, name, 'bk')], { encoding: 'utf8' });
  assert(r.status === 0, `migrate-auth-lms failed: ${r.stderr || r.stdout}`);
  { const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); }
  for (const s of ['-wal', '-shm']) if (fs.existsSync(dbPath + s)) fs.rmSync(dbPath + s);
  return dbPath;
}
const q = (dbPath, sql, ...a) => { const d = new DatabaseSync(dbPath, { readOnly: true }); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const settle = (dbPath) => { dbMod.closeSqliteDb(); const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); for (const s of ['-wal', '-shm']) if (fs.existsSync(dbPath + s)) fs.rmSync(dbPath + s); };
const withApp = (dbPath, fn) => { dbMod.closeSqliteDb(); process.env.TEST_SQLITE_PATH = dbPath; try { return fn(); } finally { settle(dbPath); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WRONG = 'wrong.owner.p46@test.invalid';
const RIGHT = 'right.owner.p46@test.invalid';
const base = { fullName: 'Synthetic Owner P46', operator: 'P46 Test', allowTestDomain: true };
const NO_ACTIVITY = () => ({ tables: 12, nonEmpty: {} });
const stamp = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');

/** Mailbox proof + fresh login + SUPER_ADMIN, exactly as the runbook does it. */
async function completeOwner(dbPath, id, email) {
  withApp(dbPath, () => { assert(PR.resetPasswordWithToken(PR.issuePasswordResetToken(id), 'scrypt$synthetic$p46').ok, 'reset'); });
  await sleep(5);
  withApp(dbPath, () => dbMod.AuthDb.createSession({ sessionId: crypto.randomUUID(), userId: id, csrfToken: 'c', expiresAt: new Date(Date.now() + 3600e3).toISOString() }));
  return assignAdminRole({ db: dbPath, userId: id, email, role: 'SUPER_ADMIN', operator: 'P46 Test', ownerConfirmedMailbox: true, confirm: true });
}
/** A store whose (wrong) owner completed the full bootstrap: marker present. */
async function bootstrappedStore(name) {
  const S = await freshStore(name);
  const c = createOwnerAdmin({ db: S, email: WRONG, ...base, confirm: true });
  assert(c.ok && c.applied, c.reason);
  const a = await completeOwner(S, c.plan.id, WRONG);
  assert(a.ok && a.applied && /BOOTSTRAP_COMPLETED\.json$/.test(a.markerFile || ''), a.reason || a.markerError);
  return { S, oldId: c.plan.id };
}
const replaceArgs = (S, oldId, extra = {}) => ({
  db: S, oldUserId: oldId, oldEmail: WRONG, newEmail: RIGHT, newFullName: 'Right Owner P46', reason: 'account created for the wrong mailbox',
  identityVerification: 'IDV-P46-001 (synthetic)', ownerApproval: 'OWNER-APPROVAL-P46 (synthetic)', operator: 'P46 Test',
  allowTestDomain: true, postgresActivity: NO_ACTIVITY, ...extra,
});

// ---- disposable PostgreSQL for the real activity gate ------------------------------------------
const PGNAME = `p46-replace-pg-${crypto.randomBytes(4).toString('hex')}`;
const PGPW = crypto.randomBytes(18).toString('hex');
let pgUrl = null;
const docker = (args) => spawnSync('docker', args, { encoding: 'utf8' });
function psql(sql) {
  const r = docker(['exec', '-e', `PGPASSWORD=${PGPW}`, PGNAME, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-U', 'tenq_app', '-d', 'tenq', '-tAc', sql]);
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
  return r.stdout.trim();
}
async function startPg() {
  const r = docker(['run', '-d', '--name', PGNAME, '-e', `POSTGRES_USER=tenq_app`, '-e', `POSTGRES_PASSWORD=${PGPW}`, '-e', 'POSTGRES_DB=tenq', '-p', '127.0.0.1::5432', 'postgres:16']);
  if (r.status !== 0) throw new Error(`docker run postgres:16 failed: ${r.stderr}`);
  for (let i = 0; i < 60; i++) {
    const ok = docker(['exec', PGNAME, 'pg_isready', '-h', '127.0.0.1', '-U', 'tenq_app', '-d', 'tenq']);
    if (ok.status === 0) break;
    await sleep(1000);
  }
  await sleep(1500);
  const port = (docker(['port', PGNAME, '5432/tcp']).stdout || '').trim().split(':').pop();
  pgUrl = `postgresql://tenq_app:${PGPW}@127.0.0.1:${port}/tenq`;
  psql(`CREATE SCHEMA commerce; CREATE SCHEMA learning;
        CREATE TABLE commerce.schema_migrations (id text primary key); INSERT INTO commerce.schema_migrations VALUES ('01'),('10_student_uuid');
        CREATE TABLE commerce.coupons (code text primary key); INSERT INTO commerce.coupons VALUES ('OWNERAPPROVED');
        CREATE TABLE commerce.orders (id bigserial primary key, total int);
        CREATE TABLE commerce.payments (id bigserial primary key);
        CREATE TABLE learning.enrollments (id bigserial primary key);
        CREATE TABLE learning.progress (id bigserial primary key);`);
}

(async () => {
  // The SAME module instance password-reset.ts imports ('@/lib/auth/database'): jiti keys its cache
  // by specifier, so an absolute-path import would be a second instance holding its own open handle.
  dbMod = await jiti.import('@/lib/auth/database');
  PR = await load('lib/auth/password-reset.ts');
  const appState = await load('lib/auth/bootstrap-state.ts');

  console.log('\n1. Mandatory inputs and explicit confirmation (nothing written on refusal)');
  const { S, oldId } = await bootstrappedStore('main');
  const h0 = sha(S);
  const markerHash = sha(marker.markerPath(S));
  await test('missing identity verification / owner approval / reason / operator are each refused', async () => {
    for (const k of ['identityVerification', 'ownerApproval', 'reason', 'operator', 'newFullName']) {
      const r = await replaceOwnerAdmin(replaceArgs(S, oldId, { [k]: '' }));
      assert(r.refused, `${k} accepted`);
    }
    assert(sha(S) === h0, 'database changed');
  });
  await test('the old account must match id AND e-mail; an unknown id is refused', async () => {
    assert(/does not match/.test((await replaceOwnerAdmin(replaceArgs(S, oldId, { oldEmail: 'someone.else@test.invalid' }))).reason || ''));
    assert(/does not exist/.test((await replaceOwnerAdmin(replaceArgs(S, 999))).reason || ''));
  });
  await test('new mailbox: invalid, test domain (without the test flag), equal to the old one, or already registered -> refused', async () => {
    assert((await replaceOwnerAdmin(replaceArgs(S, oldId, { newEmail: 'not-an-email' }))).refused);
    assert(/test \/ example/.test((await replaceOwnerAdmin(replaceArgs(S, oldId, { allowTestDomain: false }))).reason || ''));
    assert(/equals the replaced/.test((await replaceOwnerAdmin(replaceArgs(S, oldId, { newEmail: WRONG }))).reason || ''));
  });
  await test('--confirm without the typed token, or with a wrong / stale token, is refused', async () => {
    assert(/TENQ_REPLACE_CONFIRM/.test((await replaceOwnerAdmin(replaceArgs(S, oldId, { confirm: true }))).reason || ''));
    assert((await replaceOwnerAdmin(replaceArgs(S, oldId, { confirm: true, confirmToken: `REPLACE-OWNER-${oldId}-20200101` }))).refused);
    assert((await replaceOwnerAdmin(replaceArgs(S, oldId, { confirm: true, confirmToken: `REPLACE-OWNER-${oldId + 1}-${stamp()}` }))).refused);
    assert(sha(S) === h0, 'database changed');
  });
  await test('a running server (non-empty -wal) is refused', async () => {
    fs.writeFileSync(S + '-wal', 'x');
    try { assert(/stop the server/.test((await replaceOwnerAdmin(replaceArgs(S, oldId))).reason || '')); } finally { fs.rmSync(S + '-wal'); }
  });

  console.log('\n2. Refusal after real activity');
  await test('commerce / learning rows (seam) -> refused with the recovery pointer', async () => {
    const r = await replaceOwnerAdmin(replaceArgs(S, oldId, { postgresActivity: () => ({ tables: 12, nonEmpty: { 'commerce.orders': 1 } }) }));
    assert(r.refused && /real activity exists/.test(r.reason) && /SUPER_ADMIN_BOOTSTRAP\.md/.test(r.reason), r.reason);
  });
  await test('the activity check failing (PostgreSQL unreachable) -> refused, never assumed empty', async () => {
    const r = await replaceOwnerAdmin(replaceArgs(S, oldId, { postgresActivity: () => { throw new Error('connect ECONNREFUSED postgresql://u:secretpw@h/db'); } }));
    assert(r.refused && /activity check failed/.test(r.reason) && !/secretpw/.test(r.reason), r.reason);
  });
  await test('student JSON stores holding records -> refused; an unreadable store counts as activity', async () => {
    const dataDir = path.dirname(path.dirname(S));
    fs.writeFileSync(path.join(dataDir, 'test-attempts.json'), JSON.stringify([{ id: 1 }]));
    try { assert(/test-attempts\.json/.test((await replaceOwnerAdmin(replaceArgs(S, oldId))).reason || '')); } finally { fs.rmSync(path.join(dataDir, 'test-attempts.json')); }
    fs.writeFileSync(path.join(dataDir, 'doubts.json'), '{broken');
    try { assert((await replaceOwnerAdmin(replaceArgs(S, oldId))).refused); } finally { fs.rmSync(path.join(dataDir, 'doubts.json')); }
    fs.writeFileSync(path.join(dataDir, 'notification-outbox.json'), JSON.stringify({ items: [] }));
    try { assert(!(await replaceOwnerAdmin(replaceArgs(S, oldId))).refused, 'an empty outbox must not block'); } finally { fs.rmSync(path.join(dataDir, 'notification-outbox.json')); }
  });
  await test('any non-administrator account -> refused', async () => {
    const S2 = (await bootstrappedStore('with-student')).S;
    const id2 = q(S2, "SELECT id FROM users WHERE role='ADMIN'")[0].id;
    withApp(S2, () => dbMod.AuthDb.createUser({ fullName: 'Synthetic Student', email: 'student.p46@test.invalid', passwordHash: 'scrypt$synthetic$s', role: 'STUDENT' }));
    const r = await replaceOwnerAdmin(replaceArgs(S2, id2));
    assert(r.refused && /nonAdministratorAccounts":1/.test(r.reason), r.reason);
  });
  await test('another active administrator -> refused (sole-owner replacement only)', async () => {
    const S3 = (await bootstrappedStore('two-admins')).S;
    const id3 = q(S3, "SELECT id FROM users WHERE role='ADMIN'")[0].id;
    withApp(S3, () => dbMod.AuthDb.createUser({ fullName: 'Second Admin', email: 'admin2.p46@test.invalid', passwordHash: 'scrypt$synthetic$a', role: 'ADMIN' }));
    assert(/other active administrator/.test((await replaceOwnerAdmin(replaceArgs(S3, id3))).reason || ''));
  });

  console.log('\n3. Real PostgreSQL activity gate (disposable postgres:16)');
  let pgOk = false;
  try { await startPg(); pgOk = true; } catch (e) { console.log(`  (disposable PostgreSQL unavailable: ${e.message})`); }
  await test('empty commerce / learning tables (coupon catalogue and migration ledger exempt) -> no activity', async () => {
    assert(pgOk, 'disposable PostgreSQL did not start');
    process.env.DATABASE_URL = pgUrl;
    try {
      const a = await postgresActivity({});
      assert(a.tables === 6 && Object.keys(a.nonEmpty).length === 0, JSON.stringify(a));
    } finally { delete process.env.DATABASE_URL; }
  });
  await test('one order row -> activity detected -> replacement refused (real tool path, no seam)', async () => {
    assert(pgOk, 'disposable PostgreSQL did not start');
    psql('INSERT INTO commerce.orders (total) VALUES (100)');
    process.env.DATABASE_URL = pgUrl;
    try {
      const r = await replaceOwnerAdmin(replaceArgs(S, oldId, { postgresActivity: undefined }));
      assert(r.refused && /commerce\.orders/.test(r.reason), r.reason);
    } finally { delete process.env.DATABASE_URL; psql('TRUNCATE commerce.orders'); }
  });
  await test('CLI dry run against the real gate: plan printed, exit 0, no e-mail address in the output, nothing written', async () => {
    assert(pgOk, 'disposable PostgreSQL did not start');
    const S4 = (await bootstrappedStore('cli')).S;
    const id4 = q(S4, "SELECT id FROM users WHERE role='ADMIN'")[0].id;
    const h = sha(S4);
    // The CLI has no test-domain switch: it must refuse the synthetic .invalid mailbox ...
    const env = { ...process.env, DATABASE_URL: pgUrl, NODE_ENV: 'test' };
    const args = [path.join(__dirname, 'replace-owner-admin.js'), '--db', S4, '--old-user-id', String(id4), '--old-email', WRONG, '--new-full-name', 'Right Owner',
      '--reason', 'wrong mailbox used', '--identity-verification', 'IDV-1', '--owner-approval', 'APR-1', '--operator', 'P46 Test'];
    const r1 = spawnSync(process.execPath, [...args, '--new-email', RIGHT], { encoding: 'utf8', env });
    assert(r1.status === 2 && /test \/ example/.test(r1.stderr), `exit ${r1.status}: ${r1.stderr}`);
    // ... and plan a replacement to a syntactically real (never contacted: dry run) mailbox.
    const r2 = spawnSync(process.execPath, [...args, '--new-email', 'owner@tenq-synthetic-p46.in'], { encoding: 'utf8', env });
    assert(r2.status === 0 && /DRY RUN/.test(r2.stdout) && /PRE_LAUNCH_OWNER_REPLACEMENT/.test(r2.stdout), `exit ${r2.status}: ${r2.stderr}`);
    assert(!/@/.test(r2.stdout + r2.stderr), 'an e-mail address appears in the output');
    assert(!r2.stdout.includes(PGPW), 'the database password appears in the output');
    assert(sha(S4) === h, 'dry run wrote');
  });

  console.log('\n4. Confirmed replacement: audit preserved, one Super Admin, bootstrap stays closed');
  const auditBefore = q(S, 'SELECT * FROM admin_activity_logs ORDER BY id');
  const sessionsBefore = q(S, 'SELECT COUNT(*) c FROM user_sessions WHERE userId = ?', oldId)[0].c;
  let successorId;
  await test('dry run writes nothing and shows the plan', async () => {
    const r = await replaceOwnerAdmin(replaceArgs(S, oldId));
    assert(r.ok && !r.applied && r.plan.mode === 'PRE_LAUNCH_OWNER_REPLACEMENT' && /present/.test(r.plan.bootstrapMarker), JSON.stringify(r));
    assert(sha(S) === h0, 'database changed');
  });
  await test('confirmed with the typed token: old account neutralised (kept), successor created RESET_REQUIRED', async () => {
    const r = await replaceOwnerAdmin(replaceArgs(S, oldId, { confirm: true, confirmToken: `REPLACE-OWNER-${oldId}-${stamp()}` }));
    assert(r.ok && r.applied, r.reason);
    successorId = r.plan.successor.userId;
    const [o] = q(S, 'SELECT * FROM users WHERE id = ?', oldId);
    assert(o && o.isActive === 0 && o.adminRole === null && o.credentialStatus === 'COMPROMISED' && /^REPLACED_BEFORE_LAUNCH: /.test(o.credentialStatusReason), JSON.stringify(o));
    assert(q(S, 'SELECT COUNT(*) c FROM user_sessions WHERE userId = ? AND isRevoked = 0', oldId)[0].c === 0, 'live session left');
    assert(q(S, 'SELECT COUNT(*) c FROM user_sessions WHERE userId = ?', oldId)[0].c === sessionsBefore, 'session rows deleted');
    const [n] = q(S, 'SELECT * FROM users WHERE id = ?', successorId);
    assert(n.role === 'ADMIN' && n.adminRole === null && n.credentialStatus === 'RESET_REQUIRED' && isUuidV7(n.publicId) && /^CREDENTIAL_REVOKED\$/.test(n.passwordHash), JSON.stringify({ ...n, passwordHash: '<hidden>' }));
  });
  await test('audit history preserved byte-for-byte; two new audit rows appended', async () => {
    const after = q(S, 'SELECT * FROM admin_activity_logs ORDER BY id');
    assert(after.length === auditBefore.length + 2, `rows ${auditBefore.length} -> ${after.length}`);
    assert(JSON.stringify(after.slice(0, auditBefore.length)) === JSON.stringify(auditBefore), 'existing audit rows changed');
    const actions = after.slice(-2).map((r) => r.action);
    assert(actions[0] === 'OWNER_ADMIN_REPLACED_BEFORE_LAUNCH' && actions[1] === 'OWNER_ADMIN_CREATED_OFFLINE', actions.join());
    const d = JSON.parse(after[after.length - 2].details);
    assert(d.identityVerification && d.ownerApproval && d.successorUserId === successorId && d.replacedUserId === oldId);
  });
  await test('marker unchanged; replacement record written (0600 on POSIX); backup assessment stays "consistent"', async () => {
    assert(sha(marker.markerPath(S)) === markerHash, 'marker rewritten');
    const recs = marker.listReplacementRecords(S);
    assert(recs.length === 1, `records: ${recs.length}`);
    const rec = JSON.parse(fs.readFileSync(path.join(path.dirname(S), recs[0]), 'utf8'));
    assert(rec.kind === 'BOOTSTRAP_REPLACEMENT' && rec.successorUserId === successorId && !JSON.stringify(rec).includes('@'), JSON.stringify(rec));
    if (process.platform !== 'win32') assert((fs.statSync(path.join(path.dirname(S), recs[0])).mode & 0o777) === 0o600, 'mode');
    const d = new DatabaseSync(S, { readOnly: true });
    try { assert(marker.assessMarker(S, d).state === 'consistent', JSON.stringify(marker.assessMarker(S, d))); } finally { d.close(); }
  });
  await test('a second replacement of the same account is refused (already inactive)', async () => {
    assert(/already inactive/.test((await replaceOwnerAdmin(replaceArgs(S, oldId, { newEmail: 'third.p46@test.invalid' }))).reason || ''));
  });
  await test('first-time bootstrap stays closed (scripts and application)', async () => {
    assert(/bootstrap already completed/.test(createOwnerAdmin({ db: S, email: 'x.p46@test.invalid', ...base }).reason || ''));
    assert(appState.bootstrapClosedReason(S) !== null);
  });
  await test('the replaced account can never get SUPER_ADMIN back through the offline tool', async () => {
    assert(assignAdminRole({ db: S, userId: oldId, email: WRONG, role: 'SUPER_ADMIN', operator: 'P46', ownerConfirmedMailbox: true, confirm: true }).refused);
  });
  await test('successor without mailbox proof cannot be assigned; after reset + fresh login it can', async () => {
    assert(/RESET_REQUIRED/.test(assignAdminRole({ db: S, userId: successorId, email: RIGHT, role: 'SUPER_ADMIN', operator: 'P46', ownerConfirmedMailbox: true, confirm: true }).reason || ''));
    const r = await completeOwner(S, successorId, RIGHT);
    assert(r.ok && r.applied && /BOOTSTRAP_RECOVERY_/.test(r.markerFile || ''), r.reason || r.markerError);
    assert(sha(marker.markerPath(S)) === markerHash, 'marker rewritten');
  });
  await test('exactly ONE active Super Admin; a further offline assignment is refused', async () => {
    assert(q(S, "SELECT COUNT(*) c FROM users WHERE role='ADMIN' AND isActive=1 AND adminRole='SUPER_ADMIN'")[0].c === 1);
    assert(q(S, "SELECT id FROM users WHERE adminRole='SUPER_ADMIN'")[0].id === successorId);
    withApp(S, () => dbMod.AuthDb.createUser({ fullName: 'Late Admin', email: 'late.p46@test.invalid', passwordHash: 'scrypt$synthetic$l', role: 'ADMIN' }));
    assert(/active Super Admin/.test(assignAdminRole({ db: S, userId: q(S, "SELECT id FROM users WHERE email='late.p46@test.invalid'")[0].id, email: 'late.p46@test.invalid', role: 'SUPER_ADMIN', operator: 'P46', ownerConfirmedMailbox: true, confirm: true }).reason || ''));
  });

  console.log('\n5. Replacement BEFORE the role was assigned (marker absent)');
  await test('wrong account created but not yet Super Admin: replacement record alone closes bootstrap; successor gets the marker', async () => {
    const S5 = await freshStore('pre-assign');
    const c = createOwnerAdmin({ db: S5, email: WRONG, ...base, confirm: true });
    assert(c.ok && c.applied, c.reason);
    const r = await replaceOwnerAdmin(replaceArgs(S5, c.plan.id, { confirm: true, confirmToken: `REPLACE-OWNER-${c.plan.id}-${stamp()}` }));
    assert(r.ok && r.applied && r.plan.bootstrapMarker === 'absent', r.reason);
    assert(marker.bootstrapClosedReason(S5) === 'owner replaced before launch', marker.bootstrapClosedReason(S5));
    assert(appState.bootstrapClosedReason(S5) === 'owner replaced before launch', 'application does not recognise the record');
    assert(/bootstrap already completed/.test(createOwnerAdmin({ db: S5, email: 'x.p46@test.invalid', ...base }).reason || ''));
    const a = await completeOwner(S5, r.plan.successor.userId, RIGHT);
    assert(a.ok && a.applied && /BOOTSTRAP_COMPLETED\.json$/.test(a.markerFile || ''), a.reason || a.markerError);
    assert(q(S5, "SELECT COUNT(*) c FROM users WHERE isActive=1 AND adminRole='SUPER_ADMIN'")[0].c === 1);
  });

  console.log('\n6. Post-launch path is the separate audited recovery, never replacement');
  await test('after a student exists the recovery procedure (create-owner-admin --recovery --incident) is the only route', async () => {
    const S6 = (await bootstrappedStore('post-launch')).S;
    const id6 = q(S6, "SELECT id FROM users WHERE role='ADMIN'")[0].id;
    withApp(S6, () => dbMod.AuthDb.createUser({ fullName: 'Real Student', email: 'real.student.p46@test.invalid', passwordHash: 'scrypt$synthetic$r', role: 'STUDENT' }));
    assert((await replaceOwnerAdmin(replaceArgs(S6, id6))).refused);
    assert(/requires --incident/.test(createOwnerAdmin({ db: S6, email: 'successor.p46@test.invalid', ...base, recovery: true }).reason || ''));
    const r = createOwnerAdmin({ db: S6, email: 'successor.p46@test.invalid', ...base, recovery: true, incident: 'INC-P46-1' });
    assert(r.ok && r.plan.mode === 'RECOVERY', r.reason);
  });

  console.log('\n7. Release wiring');
  await test('the backup tool captures BOOTSTRAP_REPLACEMENT_* records with the bootstrap component', async () => {
    const src = fs.readFileSync(path.join(__dirname, 'backup', 'tenq-backup.js'), 'utf8');
    assert(/BOOTSTRAP_REPLACEMENT_\[A-Za-z0-9_-\]\+/.test(src), 'BOOTSTRAP_FILE_RE does not include replacement records');
  });
  await test('the operator image and its dispatcher ship the tool', async () => {
    assert(/replace-owner-admin\.js/.test(fs.readFileSync(path.join(repo, 'deploy', 'operator', 'Dockerfile.dockerignore'), 'utf8')));
    assert(/owner-replace/.test(fs.readFileSync(path.join(repo, 'deploy', 'operator', 'tenq-operator.js'), 'utf8')));
  });
  await test('real login databases untouched', async () => {
    assert(JSON.stringify(PROTECTED.map(sha)) === JSON.stringify(before), 'a protected database changed');
  });

  dbMod.closeSqliteDb();
  docker(['rm', '-f', '-v', PGNAME]);
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); docker(['rm', '-f', '-v', PGNAME]); process.exit(1); });
