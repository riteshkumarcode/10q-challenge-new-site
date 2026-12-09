#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PHASE 3.1A identity reconciliation + administrator safety tests
//
// Covers: reconciliation rules (scripts/lib/identity-reconciliation.js), ambiguous quarantine,
// conflicting SQLite IDs, administrator role preservation, prevention of automatic promotion,
// default (no) permissions for new admins, explicit authorised role assignment (Roles API and
// the offline scripts/assign-admin-role.js tool), bootstrap initialisation and startup safety.
//
// Isolation: every database used here is a BYTE COPY inside a fresh OS temp directory
// (TEST_DATABASE_MODE=isolated). The two real login databases are only read for hashing and
// copying; the suite asserts they are byte-identical before and after.
// Usage: node scripts/test-identity-admin-safety-phase3-1a.js
// ==============================================================================
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const repo = path.resolve(__dirname, '..');
const frontendDir = path.join(repo, 'frontend');

if (!process.argv.includes('--main')) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10q-p31a-'));
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, P31A_TEST_ROOT: root } });
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  process.exit(r.status ?? 1);
}

const testRoot = process.env.P31A_TEST_ROOT;
if (!testRoot || !path.resolve(testRoot).startsWith(path.resolve(os.tmpdir())) || !fs.existsSync(testRoot)) {
  console.error('[P31A TEST GUARD] P31A_TEST_ROOT must be an existing directory inside the OS temp dir.');
  process.exit(2);
}
const SRC_ROOT_DB = path.join(repo, 'database', '10q_auth_dev.db');
const SRC_FE_DB = path.join(repo, 'frontend', 'database', '10q_auth_dev.db');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const srcHashes = { root: sha(SRC_ROOT_DB), fe: sha(SRC_FE_DB) };

let copyN = 0;
const copyOf = (src, tag) => { const d = path.join(testRoot, `${tag}-${++copyN}.db`); fs.copyFileSync(src, d); return d; };
const firstCopy = copyOf(SRC_ROOT_DB, 'recovered');

process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = testRoot;
process.env.TEST_SQLITE_PATH = firstCopy;
delete process.env.DATABASE_URL;
process.env.DATA_STORE_DIR = path.join(testRoot, 'data-store');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'p31a-test-only-' + crypto.randomBytes(24).toString('hex');
process.env.SETUP_ADMIN_SECRET = 'p31a-setup-' + crypto.randomBytes(16).toString('hex');

const { DatabaseSync } = require('node:sqlite');
// jiti on Windows: one module instance per .ts file (same shim as scripts/test-entitlement-rules-phase2.js),
// so the route handlers and this suite share the SAME auth database handle when copies are switched.
{
  const Module = require('module');
  const slots = new Map();
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.') && e.name !== 'dist') walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(e.name)) continue;
      for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
    }
  })(path.join(frontendDir, 'lib'));
}
const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));
const R = require('./lib/identity-reconciliation');
const { assignAdminRole } = require('./assign-admin-role');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        -> ${err && err.message}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

const raw = (file) => new DatabaseSync(file, { readOnly: true });
/** Everything about accounts + historical tables except the additive adminRole column. */
function fingerprint(file) {
  const db = raw(file);
  try {
    const users = db.prepare('SELECT id, fullName, email, mobileNumber, passwordHash, role, targetExam, isActive, createdAt, updatedAt FROM users ORDER BY id').all();
    const sessions = db.prepare('SELECT * FROM user_sessions ORDER BY id').all();
    const logs = db.prepare('SELECT * FROM admin_activity_logs ORDER BY id').all();
    const h = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
    return { users: h(users), sessions: h(sessions), logs: h(logs), nUsers: users.length, nLogs: logs.length };
  } finally { db.close(); }
}
const adminRoles = (file) => { const db = raw(file); try { return db.prepare("SELECT id, adminRole FROM users WHERE role='ADMIN' ORDER BY id").all(); } finally { db.close(); } };

(async () => {
  const dbMod = await load('lib/auth/database.ts');
  const { AuthDb } = dbMod;
  const perms = await load('lib/auth/permissions.ts');
  const session = await load('lib/auth/session.ts');
  const serverAuth = await load('lib/auth/serverAuth.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  const rolesRoute = await load('app/api/admin/roles/route.ts');
  const meRoute = await load('app/api/auth/me/route.ts');
  const bootstrapRoute = await load('app/api/auth/bootstrap-admin/route.ts');

  const BASE = 'http://localhost:3000';
  const req = (url, { method = 'GET', token, body, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    h.set('x-forwarded-for', `10.31.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`);
    return new NextRequest(`${BASE}${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  };
  const json = async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) });
  const useDb = (file) => { dbMod.closeSqliteDb(); process.env.TEST_SQLITE_PATH = file; };

  // =====================================================================================
  console.log('\n1. Reconciliation rules (pure)');
  const base = { email: 'same@x.in', fullName: 'Asha Rao', mobileNumber: '9876543210', passwordHash: 'scrypt$a', createdAt: '2026-11-01T00:00:00Z', role: 'STUDENT' };
  await test('copy of the same account row -> CONFIRMED_MATCH (mappable)', async () => {
    const r = R.classifyAccounts(base, { ...base });
    assert(r.status === 'CONFIRMED_MATCH' && R.isSafelyMappable(r.status));
  });
  await test('same e-mail but different account creation -> NEEDS_OWNER_REVIEW (quarantined)', async () => {
    const r = R.classifyAccounts(base, { ...base, createdAt: '2026-11-20T00:00:00Z', passwordHash: 'scrypt$b' });
    assert(r.status === 'NEEDS_OWNER_REVIEW' && !R.isSafelyMappable(r.status));
  });
  await test('e-mail match alone never confirms identity (same e-mail, same createdAt, different password lineage)', async () => {
    assert(R.classifyAccounts(base, { ...base, passwordHash: 'scrypt$other' }).status !== 'CONFIRMED_MATCH');
  });
  await test('different e-mail, shared name or mobile -> AMBIGUOUS (quarantined)', async () => {
    assert(R.classifyAccounts(base, { ...base, email: 'other@x.in', passwordHash: 'p2', createdAt: 'c2', mobileNumber: null }).status === 'AMBIGUOUS');
    assert(R.classifyAccounts(base, { ...base, email: 'other@x.in', passwordHash: 'p2', createdAt: 'c2', fullName: 'Other' }).status === 'AMBIGUOUS');
  });
  await test('nothing shared but the integer ID -> CONFIRMED_DIFFERENT_PERSON', async () => {
    const r = R.classifyAccounts(base, { email: 'b@y.com', fullName: 'Bob', mobileNumber: '1111111111', passwordHash: 'q', createdAt: 'z', role: 'ADMIN' });
    assert(r.status === 'CONFIRMED_DIFFERENT_PERSON' && !R.isSafelyMappable(r.status));
  });
  await test('one side missing -> SOURCE_MISSING', async () => { assert(R.classifyAccounts(base, null).status === 'SOURCE_MISSING'); });
  await test('historical record without e-mail snapshot is never attached by integer ID alone', async () => {
    const r = R.classifyHistoricalRecord({ ownerId: 8 }, { ...base, id: 8 });
    assert(r.status === 'NEEDS_OWNER_REVIEW' && !R.isSafelyMappable(r.status));
  });
  await test('historical record whose e-mail snapshot differs from the current ID holder -> CONFIRMED_DIFFERENT_PERSON', async () => {
    assert(R.classifyHistoricalRecord({ ownerId: 8, snapshotEmail: 'real@x.in' }, { ...base, email: 'stranger@x.in' }).status === 'CONFIRMED_DIFFERENT_PERSON');
  });
  await test('e-mail matches but the ID belonged to another account in a snapshot -> AMBIGUOUS (quarantined)', async () => {
    const r = R.classifyHistoricalRecord({ ownerId: 8, snapshotEmail: base.email }, base, [{ source: 'snapA', account: { ...base, email: 'prior@x.in', passwordHash: 'old', createdAt: 'old' } }]);
    assert(r.status === 'AMBIGUOUS' && !R.isSafelyMappable(r.status));
  });
  await test('record older than the account now holding the ID -> NEEDS_OWNER_REVIEW', async () => {
    assert(R.classifyHistoricalRecord({ ownerId: 8, snapshotEmail: base.email, createdAt: '2026-10-01T00:00:00Z' }, base).status === 'NEEDS_OWNER_REVIEW');
  });
  await test('no account at the ID -> SOURCE_MISSING', async () => { assert(R.classifyHistoricalRecord({ ownerId: 26, snapshotEmail: 'a@b.c' }, null).status === 'SOURCE_MISSING'); });

  // =====================================================================================
  console.log('\n2. Conflicting SQLite IDs (byte copies of the two real login databases)');
  const feCopy = copyOf(SRC_FE_DB, 'frontend');
  const recRaw = copyOf(SRC_ROOT_DB, 'recovered-raw');
  const load1 = (file) => { const db = raw(file); try { return db.prepare('SELECT * FROM users WHERE id = 1').get(); } finally { db.close(); } };
  await test('ID 1 in the recovered DB and ID 1 in the frontend DB are CONFIRMED_DIFFERENT_PERSON', async () => {
    const a = load1(recRaw), b = load1(feCopy);
    assert(a && b && a.role === 'ADMIN' && b.role === 'STUDENT', 'fixture shape');
    assert(R.classifyAccounts(a, b).status === 'CONFIRMED_DIFFERENT_PERSON');
  });
  await test('recovered attempts/doubts would NOT be attached to an unrelated account that receives the same ID', async () => {
    const attempts = JSON.parse(fs.readFileSync(path.join(repo, 'data', 'test-attempts.json'), 'utf8'));
    const stranger = { id: 8, email: 'new.registrant@example.com', fullName: 'New Registrant', passwordHash: 'x', createdAt: new Date().toISOString() };
    const mine = attempts.filter((a) => Number(a.studentId) === 8);
    assert(mine.length > 0, 'fixture has attempts for ID 8');
    for (const a of mine) {
      const s = R.classifyHistoricalRecord({ ownerId: 8, snapshotEmail: a.studentEmail, createdAt: a.createdAt }, stranger).status;
      assert(!R.isSafelyMappable(s), `attempt ${a.id} classified ${s}`);
    }
  });

  // =====================================================================================
  console.log('\n3. Administrator role preservation on the recovered login DB (copy)');
  const before = fingerprint(firstCopy);
  await test('precondition: recovered copy has 22 admins and no adminRole column', async () => {
    const db = raw(firstCopy);
    try {
      assert(!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'adminRole'), 'column absent');
      assert(Number(db.prepare("SELECT COUNT(*) c FROM users WHERE role='ADMIN'").get().c) === 22, '22 admins');
    } finally { db.close(); }
  });
  await test('opening through the application adds the column but promotes NOBODY (22 x NULL)', async () => {
    AuthDb.countAdmins(); // first open => schema steps run
    dbMod.closeSqliteDb();
    const roles = adminRoles(firstCopy);
    assert(roles.length === 22 && roles.every((r) => r.adminRole === null), JSON.stringify(roles.filter((r) => r.adminRole !== null)));
  });
  await test('repeated restarts (5 open/close cycles) still promote nobody', async () => {
    for (let i = 0; i < 5; i++) { AuthDb.findUserById(1); dbMod.closeSqliteDb(); }
    assert(adminRoles(firstCopy).every((r) => r.adminRole === null));
  });
  await test('no account, session or audit row was modified by initialisation', async () => {
    const after = fingerprint(firstCopy);
    assert(after.users === before.users, 'users changed');
    assert(after.sessions === before.sessions, 'sessions changed');
    assert(after.logs === before.logs, 'audit logs changed');
  });
  await test('existing explicit role values are preserved verbatim across restarts', async () => {
    const c = copyOf(SRC_ROOT_DB, 'recovered-roles');
    const w = new DatabaseSync(c);
    w.exec('ALTER TABLE users ADD COLUMN adminRole TEXT');
    w.prepare("UPDATE users SET adminRole = 'ACADEMIC_MANAGER' WHERE id = 5").run();
    w.prepare("UPDATE users SET adminRole = 'FINANCE_MANAGER' WHERE id = 10").run();
    w.close();
    const pre = adminRoles(c);
    useDb(c);
    for (let i = 0; i < 3; i++) { AuthDb.countAdmins(); dbMod.closeSqliteDb(); }
    const post = adminRoles(c);
    assert(JSON.stringify(pre) === JSON.stringify(post), 'role values changed');
    assert(post.filter((r) => r.adminRole === null).length === 20, 'other 20 still NULL');
  });
  useDb(firstCopy);
  await test('a recovered admin with NULL role holds no admin permission (fail closed)', async () => {
    const u = AuthDb.findUserById(26);
    assert(u && u.role === 'ADMIN' && u.adminRole === null, 'fixture');
    const tok = (await session.createAuthSession(u, '127.0.0.1', 'p31a')).token;
    for (const m of perms.ADMIN_MODULES) {
      const r = await serverAuth.requireAdmin(req('/api/admin/x', { token: tok }), m, 'READ');
      assert(!r.authenticated && r.errorResponse.status === 403, `module ${m} allowed`);
    }
    const full = await serverAuth.requireAdmin(req('/api/admin/x', { token: tok }));
    assert(!full.authenticated && full.errorResponse.status === 403, 'module-less requireAdmin allowed');
    assert((await rolesRoute.GET(req('/api/admin/roles', { token: tok }))).status === 403, 'roles API allowed');
    const me = await json(await meRoute.GET(req('/api/auth/me', { token: tok })));
    assert(me.status === 200 && me.body.user.adminRole === null && Object.keys(me.body.user.permissions || {}).length === 0, '/me permissions not empty');
  });

  // =====================================================================================
  console.log('\n4. New administrators get no role (and no permission) unless one is assigned explicitly');
  const hash = await hashPassword('P31a-Test-Pass-2026');
  const stamp = Date.now();
  await test('createUser(ADMIN) without adminRole stores NULL, not SUPER_ADMIN', async () => {
    const u = AuthDb.createUser({ fullName: 'No Role', email: `norole-${stamp}@test.invalid`, passwordHash: hash, role: 'ADMIN', isActive: true });
    assert(u.adminRole === null && AuthDb.findUserById(u.id).adminRole === null);
    assert(Object.keys(perms.permissionsForRole(u.adminRole)).length === 0);
  });
  await test('createUser(ADMIN) with an unknown role stores NULL (fail closed)', async () => {
    const u = AuthDb.createUser({ fullName: 'Bad Role', email: `badrole-${stamp}@test.invalid`, passwordHash: hash, role: 'ADMIN', adminRole: 'GOD', isActive: true });
    assert(AuthDb.findUserById(u.id).adminRole === null);
  });
  await test('non-admin accounts never store an adminRole, even if one is passed', async () => {
    const u = AuthDb.createUser({ fullName: 'Stu', email: `stu-${stamp}@test.invalid`, passwordHash: hash, role: 'STUDENT', adminRole: 'SUPER_ADMIN', isActive: true });
    assert(AuthDb.findUserById(u.id).adminRole === null);
  });
  await test('an admin row inserted without a role stays NULL after the next start', async () => {
    const r = AuthDb.getDb().prepare("INSERT INTO users (fullName, email, passwordHash, role, isActive, createdAt, updatedAt) VALUES ('Raw', ?, ?, 'ADMIN', 1, ?, ?)").run(`raw-${stamp}@test.invalid`, hash, new Date().toISOString(), new Date().toISOString());
    dbMod.closeSqliteDb();
    assert(AuthDb.findUserById(Number(r.lastInsertRowid)).adminRole === null);
  });
  await test('setAdminRole rejects an invalid role value', async () => {
    let e = null; try { AuthDb.setAdminRole(26, 'GOD'); } catch (x) { e = x; }
    assert(e && AuthDb.findUserById(26).adminRole === null);
  });
  await test('bootstrap stays closed on the recovered DB (22 active admins) and creates nothing', async () => {
    const n = AuthDb.getDb().prepare('SELECT COUNT(*) c FROM users').get().c;
    const r = await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', { method: 'POST', headers: { 'x-setup-secret': process.env.SETUP_ADMIN_SECRET }, body: { fullName: 'Boot', email: `boot-${stamp}@test.invalid`, password: 'BootPass-2026-x' } }));
    assert(r.status === 403 && AuthDb.getDb().prepare('SELECT COUNT(*) c FROM users').get().c === n);
  });

  // =====================================================================================
  console.log('\n5. Explicit authorised assignment');
  const toolCopy = copyOf(SRC_ROOT_DB, 'recovered-tool');
  const toolHash = sha(toolCopy);
  const email26 = (() => { const d = raw(toolCopy); try { return d.prepare('SELECT email FROM users WHERE id = 26').get().email; } finally { d.close(); } })();
  const email7 = (() => { const d = raw(toolCopy); try { return d.prepare('SELECT email FROM users WHERE id = 7').get().email; } finally { d.close(); } })();
  const T = (o) => assignAdminRole({ db: toolCopy, userId: 26, email: email26, role: 'SUPER_ADMIN', operator: 'Test Operator', ...o });
  await test('offline tool refuses: missing db / wrong e-mail / invalid role / no operator / non-admin / bad id', async () => {
    assert(T({ db: undefined }).refused, 'no db');
    assert(T({ email: 'someone.else@10qchallenge.in' }).refused, 'email mismatch');
    assert(T({ role: 'GOD' }).refused, 'invalid role');
    assert(T({ operator: '' }).refused, 'no operator');
    assert(T({ userId: 8, email: 'x@y.z' }).refused, 'student / mismatch');
    assert(T({ userId: 'abc' }).refused, 'bad id');
  });
  await test('Phase 3.1D gate: ID 26 is refused SUPER_ADMIN before mailbox confirmation, rotation and fresh login', async () => {
    const r1 = T({});
    assert(r1.refused && /owner-confirmed-mailbox/.test(r1.reason), r1.reason);
    const r2 = T({ ownerConfirmedMailbox: true });
    assert(r2.refused && /not rotated/.test(r2.reason), r2.reason);
    assert(sha(toolCopy) === toolHash, 'refusals changed the file');
  });
  // Simulate, on this disposable copy only, what the owner's real procedure produces: password reset
  // through the e-mailed link (passwordChangedAt set, every older session revoked), then a fresh login.
  {
    const d = new DatabaseSync(toolCopy);
    const cols = d.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    for (const c of ['credentialStatus', 'credentialStatusReason', 'credentialStatusAt', 'passwordChangedAt']) if (!cols.includes(c)) d.exec(`ALTER TABLE users ADD COLUMN ${c} TEXT`);
    const now = new Date().toISOString();
    d.prepare('UPDATE users SET passwordChangedAt = ? WHERE id = 26').run(now);
    d.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = 26 AND isRevoked = 0').run();
    d.prepare('INSERT INTO user_sessions (sessionId, userId, csrfToken, expiresAt, isRevoked, ipAddress, userAgent, createdAt) VALUES (?, 26, ?, ?, 0, ?, ?, ?)')
      .run(`p31a-fresh-${stamp}`, 'csrf', new Date(Date.now() + 3600e3).toISOString(), '127.0.0.1', 'p31a', new Date(Date.now() + 1000).toISOString());
    d.close();
  }
  const toolHash2 = sha(toolCopy);
  const T2 = (o) => T({ ownerConfirmedMailbox: true, scanScripts: () => [], ...o });
  await test('offline tool dry run writes nothing (copy byte-identical)', async () => {
    const r = T2({});
    assert(r.ok && !r.applied && r.plan.to === 'SUPER_ADMIN' && r.plan.from === null, r.reason);
    assert(sha(toolCopy) === toolHash2, 'dry run changed the file');
  });
  await test('offline tool --confirm assigns exactly one role and writes an audit row', async () => {
    const pre = fingerprint(toolCopy);
    const r = T2({ confirm: true });
    assert(r.ok && r.applied, r.reason);
    const roles = adminRoles(toolCopy);
    assert(roles.filter((x) => x.adminRole !== null).length === 1 && roles.find((x) => x.id === 26).adminRole === 'SUPER_ADMIN', JSON.stringify(roles.filter((x) => x.adminRole)));
    const d = raw(toolCopy);
    try {
      const log = d.prepare("SELECT * FROM admin_activity_logs WHERE action = 'ADMIN_ROLE_ASSIGNED_OFFLINE'").all();
      assert(log.length === 1 && log[0].userId === 26 && /Test Operator/.test(log[0].details), 'audit row');
      const others = d.prepare('SELECT id, fullName, email, mobileNumber, passwordHash, role, targetExam, isActive, createdAt FROM users WHERE id <> 26 ORDER BY id').all();
      const preDb = new DatabaseSync(copyOf(SRC_ROOT_DB, 'cmp'), { readOnly: true });
      const othersBefore = preDb.prepare('SELECT id, fullName, email, mobileNumber, passwordHash, role, targetExam, isActive, createdAt FROM users WHERE id <> 26 ORDER BY id').all();
      preDb.close();
      assert(JSON.stringify(others) === JSON.stringify(othersBefore), 'other accounts changed');
    } finally { d.close(); }
    assert(fingerprint(toolCopy).nLogs === pre.nLogs + 1, 'exactly one audit row added');
  });
  await test('offline tool refuses once a Super Admin exists, and never overwrites an existing role', async () => {
    assert(T({ userId: 7, email: email7, confirm: true }).refused, 'second super admin via tool');
    assert(adminRoles(toolCopy).find((x) => x.id === 7).adminRole === null);
  });
  useDb(toolCopy);
  await test('the assigned Super Admin can assign a role through the audited Roles API', async () => {
    const sup = AuthDb.findUserById(26);
    const tok = (await session.createAuthSession(sup, '127.0.0.1', 'p31a')).token;
    const r = await json(await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok, body: { id: 7, adminRole: 'CONTENT_MANAGER' } })));
    assert(r.status === 200, `status ${r.status} ${JSON.stringify(r.body)}`);
    assert(AuthDb.findUserById(7).adminRole === 'CONTENT_MANAGER');
    const log = AuthDb.getDb().prepare("SELECT details FROM admin_activity_logs WHERE action = 'UPDATE_ADMIN_ACCOUNT' AND entityId = '7'").all();
    assert(log.length === 1, 'audited');
  });
  await test('a non-Super-Admin cannot assign roles (403) and a NULL-role admin cannot either', async () => {
    const cm = AuthDb.findUserById(7);
    const t1 = (await session.createAuthSession(cm, '127.0.0.1', 'p31a')).token;
    assert((await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: t1, body: { id: 7, adminRole: 'SUPER_ADMIN' } }))).status === 403, 'content manager self-elevation');
    const nul = AuthDb.findUserById(1);
    const t2 = (await session.createAuthSession(nul, '127.0.0.1', 'p31a')).token;
    assert((await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: t2, body: { id: 1, adminRole: 'SUPER_ADMIN' } }))).status === 403, 'null-role self-elevation');
    assert(AuthDb.findUserById(7).adminRole === 'CONTENT_MANAGER' && AuthDb.findUserById(1).adminRole === null);
  });
  await test('after the explicit assignments, the remaining 20 recovered admins are still NULL', async () => {
    dbMod.closeSqliteDb();
    const roles = adminRoles(toolCopy);
    assert(roles.filter((x) => x.adminRole === null).length === 20, JSON.stringify(roles.filter((x) => x.adminRole)));
  });

  // =====================================================================================
  console.log('\n6. Bootstrap / first-admin initialisation (fresh disposable DB)');
  // Phase 4.4: the bootstrap marker / restore records live NEXT TO the login database and close
  // first-time bootstrap for that directory. Section 5 assigns SUPER_ADMIN to copies in testRoot (which
  // writes the marker there), so a genuinely fresh platform needs its own directory.
  const freshDir = path.join(testRoot, 'fresh-platform');
  fs.mkdirSync(freshDir, { recursive: true });
  const fresh = path.join(freshDir, 'fresh-bootstrap.db');
  useDb(fresh);
  await test('bootstrap on an empty DB creates the first admin with SUPER_ADMIN explicitly, audited', async () => {
    const r = await json(await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', { method: 'POST', headers: { 'x-setup-secret': process.env.SETUP_ADMIN_SECRET }, body: { fullName: 'First Admin', email: `first-${stamp}@test.invalid`, password: 'FirstAdmin-2026-x' } })));
    assert(r.status === 200, `status ${r.status} ${JSON.stringify(r.body)}`);
    const u = AuthDb.findUserById(r.body.admin.id);
    assert(u.adminRole === 'SUPER_ADMIN');
    const log = AuthDb.getDb().prepare("SELECT details FROM admin_activity_logs WHERE action = 'BOOTSTRAP_INITIAL_ADMIN'").get();
    assert(log && /SUPER_ADMIN/.test(log.details));
  });
  await test('bootstrap with a wrong secret is refused and creates nothing', async () => {
    const f2Dir = path.join(testRoot, 'fresh-platform-2');
    fs.mkdirSync(f2Dir, { recursive: true });
    const f2 = path.join(f2Dir, 'fresh-bootstrap-2.db');
    useDb(f2);
    const r = await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', { method: 'POST', headers: { 'x-setup-secret': 'wrong-secret-0000000000' }, body: { fullName: 'X', email: `x-${stamp}@test.invalid`, password: 'FirstAdmin-2026-x' } }));
    assert(r.status === 401 && AuthDb.countAdmins() === 0);
  });
  await test('scripts/bootstrap-admin.js (CLI) gives SUPER_ADMIN explicitly on a fresh copy of itself only', async () => {
    // The CLI writes to <script dir>/../database/10q_auth_dev.db, so run a COPY of the script from a temp tree.
    const tree = path.join(testRoot, 'cli-tree');
    fs.mkdirSync(path.join(tree, 'scripts'), { recursive: true });
    fs.copyFileSync(path.join(repo, 'scripts', 'bootstrap-admin.js'), path.join(tree, 'scripts', 'bootstrap-admin.js'));
    const r = spawnSync(process.execPath, [path.join(tree, 'scripts', 'bootstrap-admin.js'), `cli-${stamp}@test.invalid`, 'CLI Admin', 'CliAdmin2026x'], { env: { ...process.env, SETUP_ADMIN_SECRET: process.env.SETUP_ADMIN_SECRET }, encoding: 'utf8' });
    assert(r.status === 0, r.stderr || r.stdout);
    const d = raw(path.join(tree, 'database', '10q_auth_dev.db'));
    try { assert(d.prepare("SELECT adminRole FROM users WHERE role = 'ADMIN'").get().adminRole === 'SUPER_ADMIN'); } finally { d.close(); }
    const again = spawnSync(process.execPath, [path.join(tree, 'scripts', 'bootstrap-admin.js'), `cli2-${stamp}@test.invalid`, 'CLI Admin 2', 'CliAdmin2026x'], { env: { ...process.env }, encoding: 'utf8' });
    assert(again.status !== 0, 'second bootstrap must be rejected');
  });

  // =====================================================================================
  console.log('\n7. Startup safety (source) and protection of the real login databases');
  await test('database.ts contains no automatic SUPER_ADMIN promotion or default', async () => {
    const src = fs.readFileSync(path.join(frontendDir, 'lib', 'auth', 'database.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    assert(!/SET\s+adminRole\s*=\s*'SUPER_ADMIN'/i.test(src), 'UPDATE ... SUPER_ADMIN present');
    assert(!/\?\?\s*'SUPER_ADMIN'/.test(src), "?? 'SUPER_ADMIN' default present");
  });
  await test('no application module assigns adminRole SUPER_ADMIN implicitly (only the bootstrap route, explicitly)', async () => {
    const hits = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (['node_modules', '.next'].includes(e.name)) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /adminRole\s*[:=]\s*'SUPER_ADMIN'|\?\?\s*'SUPER_ADMIN'/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(frontendDir, p).replace(/\\/g, '/'));
      }
    })(path.join(frontendDir, 'app'));
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /adminRole\s*[:=]\s*'SUPER_ADMIN'|\?\?\s*'SUPER_ADMIN'/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(frontendDir, p).replace(/\\/g, '/'));
      }
    })(path.join(frontendDir, 'lib'));
    assert(JSON.stringify(hits) === JSON.stringify(['app/api/auth/bootstrap-admin/route.ts']), JSON.stringify(hits));
  });
  dbMod.closeSqliteDb();
  await test('both real login databases are byte-identical to the start of the run', async () => {
    assert(sha(SRC_ROOT_DB) === srcHashes.root, 'recovered login DB changed');
    assert(sha(SRC_FE_DB) === srcHashes.fe, 'frontend login DB changed');
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
