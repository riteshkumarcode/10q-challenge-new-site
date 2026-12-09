#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PHASE 3.1B identity safety and admin preparation tests
//
// Covers: non-privileged seeding (helper + the real staging seeder run in a temp folder),
// preservation of existing role values, controlled deactivation of the 21 approved test admins
// (on byte copies) and their inability to authenticate, the frontend login-database quarantine
// guard, quarantine of the 10 integer-only records, exclusion of designated test history from
// student analytics and identity backfill, and the canonical-identity draft schema (UUIDv7,
// uniqueness, immutability, quarantine constraints) on a disposable PGlite database.
//
// Every database used is a byte copy or a fresh file inside an OS temp directory. The real login
// databases and data files are only read (hashed / copied); the suite asserts they are unchanged.
// Usage: node scripts/test-identity-safety-phase3-1b.js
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10q-p31b-'));
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, P31B_TEST_ROOT: root } });
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  process.exit(r.status ?? 1);
}
const testRoot = process.env.P31B_TEST_ROOT;
if (!testRoot || !path.resolve(testRoot).startsWith(path.resolve(os.tmpdir())) || !fs.existsSync(testRoot)) {
  console.error('[P31B TEST GUARD] P31B_TEST_ROOT must be an existing directory inside the OS temp dir.');
  process.exit(2);
}

const SRC_ROOT_DB = path.join(repo, 'database', '10q_auth_dev.db');
const SRC_FE_DB = path.join(repo, 'frontend', 'database', '10q_auth_dev.db');
const SRC_ATTEMPTS = path.join(repo, 'data', 'test-attempts.json');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const protectedFiles = [SRC_ROOT_DB, SRC_FE_DB, SRC_ATTEMPTS, path.join(repo, 'data', 'doubts.json')];
const startHashes = protectedFiles.map(sha);
let n = 0;
const copyOf = (src, tag) => { const d = path.join(testRoot, `${tag}-${++n}.db`); fs.copyFileSync(src, d); return d; };

const mainDb = copyOf(SRC_ROOT_DB, 'recovered');
const storeDir = path.join(testRoot, 'store');
fs.mkdirSync(storeDir, { recursive: true });
fs.copyFileSync(SRC_ATTEMPTS, path.join(storeDir, 'test-attempts.json'));

process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = testRoot;
process.env.TEST_SQLITE_PATH = mainDb;
process.env.TEST_PGLITE_DIR = path.join(testRoot, 'pglite-unused');
delete process.env.DATABASE_URL;
process.env.DATA_STORE_DIR = storeDir;
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'p31b-test-only-' + crypto.randomBytes(24).toString('hex');

const { DatabaseSync } = require('node:sqlite');
{ // jiti on Windows: one module instance per .ts file (see scripts/test-entitlement-rules-phase2.js)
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
const { seedAuthAccounts } = require('./lib/seed-auth-accounts');
const { assignAdminRole } = require('./assign-admin-role');

// Phase 3.1D: SUPER_ADMIN assignment is gated (owner-confirmed mailbox, password rotated after the
// exposure, no pre-reset live sessions, a fresh login). On DISPOSABLE copies only, simulate the state
// the owner's real procedure produces so these (non-credential) tests can assign a reader role.
function simulateSuperAdminReadiness(file, id) {
  const d = new DatabaseSync(file);
  try {
    const cols = d.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    for (const c of ['credentialStatus', 'passwordChangedAt']) if (!cols.includes(c)) d.exec(`ALTER TABLE users ADD COLUMN ${c} TEXT`);
    const now = Date.now();
    d.prepare('UPDATE users SET passwordChangedAt = ?, credentialStatus = NULL WHERE id = ?').run(new Date(now).toISOString(), id);
    d.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(id);
    d.prepare('INSERT INTO user_sessions (sessionId, userId, csrfToken, expiresAt, isRevoked, ipAddress, userAgent, createdAt) VALUES (?, ?, ?, ?, 0, ?, ?, ?)')
      .run('p31d-ready-' + id + '-' + now, id, 'csrf', new Date(now + 3600e3).toISOString(), '127.0.0.1', 'p31d', new Date(now + 1000).toISOString());
  } finally { d.close(); }
}
const READY = { ownerConfirmedMailbox: true, scanScripts: () => [] };
const { planDeactivation, applyDeactivation, ROSTER } = require('./deactivate-test-admins');
const { uuidv7, isUuidV7, uuidV7Timestamp } = require('./lib/uuidv7');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        -> ${err && err.message}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const ro = (f) => new DatabaseSync(f, { readOnly: true });
const q1 = (f, sql, ...p) => { const d = ro(f); try { return d.prepare(sql).get(...p); } finally { d.close(); } };
const qa = (f, sql, ...p) => { const d = ro(f); try { return d.prepare(sql).all(...p); } finally { d.close(); } };
const hashRows = (rows) => crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const scryptHash = (pw) => { const salt = crypto.randomBytes(16).toString('hex'); return `scrypt$N=16384,r=8,p=1$${salt}$${crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 }).toString('hex')}`; };

(async () => {
  const dbMod = await load('lib/auth/database.ts');
  const { AuthDb } = dbMod;
  const perms = await load('lib/auth/permissions.ts');
  const session = await load('lib/auth/session.ts');
  const serverAuth = await load('lib/auth/serverAuth.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  const loginRoute = await load('app/api/auth/login/route.ts');
  const attemptsRoute = await load('app/api/admin/attempted-tests/route.ts');
  const staff = await load('lib/admin/staff-attempts.ts');
  const testData = await load('lib/identity/test-data.ts');
  const quarantine = await load('lib/db-quarantine.ts');
  const ops = await load('lib/admin/operations-summary.ts');

  const req = (url, { method = 'GET', token, body } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    h.set('x-forwarded-for', `10.32.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`);
    return new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  };
  const useDb = (f) => { dbMod.closeSqliteDb(); process.env.TEST_SQLITE_PATH = f; };

  // =====================================================================================
  console.log('\n1. Seeding never creates a privileged administrator');
  await test('seed helper: admins are created with adminRole NULL and get no permission in the app', async () => {
    const f = path.join(testRoot, 'seed-fresh.db');
    const d = new DatabaseSync(f);
    const res = seedAuthAccounts(d, [
      { fullName: 'Seed Admin', email: 'seed.admin@test.invalid', passwordHash: scryptHash('SeedAdmin2026x'), role: 'ADMIN' },
      { fullName: 'Seed Student', email: 'seed.student@test.invalid', passwordHash: scryptHash('SeedStu2026x'), role: 'STUDENT' },
    ]);
    d.close();
    assert(res.created.length === 2 && res.adminsWithoutRole.includes('seed.admin@test.invalid'));
    useDb(f);
    const admin = AuthDb.findUserByEmail('seed.admin@test.invalid');
    assert(admin.role === 'ADMIN' && admin.adminRole === null, 'stored role');
    const tok = (await session.createAuthSession(admin, '127.0.0.1', 'p31b')).token;
    for (const m of perms.ADMIN_MODULES) {
      const r = await serverAuth.requireAdmin(req('/api/admin/x', { token: tok }), m, 'READ');
      assert(!r.authenticated && r.errorResponse.status === 403, `module ${m}`);
    }
  });
  await test('seed helper refuses any seed account that specifies a role or privilege (nothing written)', async () => {
    const f = path.join(testRoot, 'seed-refuse.db');
    const d = new DatabaseSync(f);
    for (const extra of [{ adminRole: 'SUPER_ADMIN' }, { adminRole: 'CONTENT_MANAGER' }, { permissions: { ALL: true } }, { isSuperAdmin: true }]) {
      let e = null;
      try { seedAuthAccounts(d, [{ fullName: 'X', email: 'x@test.invalid', passwordHash: 'h', role: 'ADMIN', ...extra }]); } catch (x) { e = x; }
      assert(e && /never privileged/.test(e.message), JSON.stringify(extra));
    }
    assert(Number(d.prepare('SELECT COUNT(*) c FROM users').get().c) === 0, 'rows written');
    d.close();
  });
  await test('re-seeding preserves existing role values (an assigned Super Admin is neither reset nor duplicated)', async () => {
    const f = path.join(testRoot, 'seed-reseed.db');
    let d = new DatabaseSync(f);
    seedAuthAccounts(d, [{ fullName: 'Ops', email: 'ops@test.invalid', passwordHash: scryptHash('Ops2026xx'), role: 'ADMIN' }, { fullName: 'Other', email: 'other@test.invalid', passwordHash: scryptHash('Oth2026xx'), role: 'ADMIN' }]);
    d.exec("CREATE TABLE IF NOT EXISTS admin_activity_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL, action TEXT NOT NULL, module TEXT NOT NULL, entityId TEXT, ipAddress TEXT, userAgent TEXT, details TEXT, timestamp TEXT NOT NULL)");
    d.exec("CREATE TABLE IF NOT EXISTS user_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, sessionId TEXT, userId INTEGER, csrfToken TEXT, expiresAt TEXT, isRevoked INTEGER DEFAULT 0, ipAddress TEXT, userAgent TEXT, createdAt TEXT)");
    d.close();
    const id = q1(f, "SELECT id FROM users WHERE email='ops@test.invalid'").id;
    simulateSuperAdminReadiness(f, id);
    assert(assignAdminRole({ db: f, userId: id, email: 'ops@test.invalid', role: 'SUPER_ADMIN', operator: 'Test Operator', confirm: true, ...READY }).applied, 'explicit assignment');
    d = new DatabaseSync(f);
    const res = seedAuthAccounts(d, [{ fullName: 'Ops renamed', email: 'ops@test.invalid', passwordHash: scryptHash('Ops2026yy'), role: 'ADMIN' }, { fullName: 'Other', email: 'other@test.invalid', passwordHash: scryptHash('Oth2026yy'), role: 'ADMIN' }]);
    let e = null;
    try { seedAuthAccounts(d, [{ fullName: 'Ops', email: 'ops@test.invalid', passwordHash: 'h', role: 'STUDENT' }]); } catch (x) { e = x; }
    d.close();
    assert(res.updated.length === 2 && res.created.length === 0, 'updated in place');
    const rows = qa(f, 'SELECT email, adminRole, isActive FROM users ORDER BY id');
    assert(rows[0].adminRole === 'SUPER_ADMIN' && rows[1].adminRole === null && rows.every((r) => r.isActive === 1), JSON.stringify(rows));
    assert(e && /never changes roles/.test(e.message), 'role change refused');
  });
  await test('seed helper refuses a database with a foreign (legacy) users schema', async () => {
    const d = new DatabaseSync(path.join(testRoot, 'seed-legacy.db'));
    d.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT, password TEXT, role TEXT, is_active INTEGER)');
    let e = null;
    try { seedAuthAccounts(d, [{ fullName: 'A', email: 'a@test.invalid', passwordHash: 'h', role: 'ADMIN' }]); } catch (x) { e = x; }
    d.close();
    assert(e && /application schema/.test(e.message));
  });
  await test('the real staging seeder (run in a temp folder) creates its admin without any role', async () => {
    const work = path.join(testRoot, 'staging-run');
    fs.mkdirSync(work, { recursive: true });
    const sqlite = path.join(work, 'staging-auth.db');
    const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'seed-staging-data.js')], {
      cwd: work, encoding: 'utf8',
      env: { ...process.env, TEST_DATABASE_MODE: 'isolated', TEST_SQLITE_PATH: sqlite, TEST_PGLITE_DIR: path.join(work, 'pg'), DATA_STORE_DIR: '' },
    });
    assert(r.status === 0, (r.stderr || r.stdout).slice(-600));
    const rows = qa(sqlite, 'SELECT email, role, adminRole FROM users ORDER BY id');
    assert(rows.length === 3 && rows.every((x) => x.adminRole === null), JSON.stringify(rows));
    assert(rows.some((x) => x.role === 'ADMIN'), 'admin seeded');
    assert(fs.existsSync(path.join(work, 'scratch', 'STAGING_OPERATOR_CREDENTIALS_SECURE.json')), 'credentials stayed in the temp folder');
    useDb(sqlite);
    const a = AuthDb.findUserByEmail('admin@10qacceptance.local');
    assert(a && a.fullName === 'Staging Administrator' && a.adminRole === null && Object.keys(perms.permissionsForRole(a.adminRole)).length === 0, 'app reads the seeded admin; no permissions');
  });
  await test('seed scripts contain no Super Admin or role assignment for seeded accounts (static)', async () => {
    for (const f of ['prepare-isolated-acceptance-env.js', 'seed-staging-data.js', 'rotate-and-anonymize-isolated.js']) {
      const src = fs.readFileSync(path.join(repo, 'scripts', f), 'utf8');
      const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      assert(!/['"`](SUPER_ADMIN|ACADEMIC_MANAGER|CONTENT_MANAGER|STUDENT_SUPPORT|FINANCE_MANAGER)['"`]/.test(code), `${f} assigns an admin role literal`);
      assert(!/adminRole/.test(code), `${f} sets adminRole`);
      if (f !== 'rotate-and-anonymize-isolated.js') assert(/seedAuthAccounts\(/.test(code) && !/INSERT INTO users/.test(code), `${f} must seed through the guarded helper`);
    }
    const rot = fs.readFileSync(path.join(repo, 'scripts', 'rotate-and-anonymize-isolated.js'), 'utf8');
    assert(!/INSERT INTO users/.test(rot) && !/SET\s+role/i.test(rot), 'rotate script only rotates passwords');
  });
  await test('existing role values on the recovered copy are preserved by initialisation (22 x NULL, unchanged)', async () => {
    useDb(mainDb);
    AuthDb.countAdmins();
    dbMod.closeSqliteDb();
    const roles = qa(mainDb, "SELECT adminRole FROM users WHERE role='ADMIN'");
    assert(roles.length === 22 && roles.every((r) => r.adminRole === null));
  });

  // =====================================================================================
  console.log('\n2. Controlled deactivation of the 21 approved test administrators (byte copies only)');
  const SNAPSHOT_COLS = 'id, fullName, email, mobileNumber, passwordHash, role, targetExam, createdAt';
  await test('roster: exactly 21 distinct accounts, ID 26 excluded and protected', async () => {
    const ids = ROSTER.accounts.map((a) => a.id);
    assert(ids.length === 21 && new Set(ids).size === 21 && !ids.includes(26) && ROSTER.protectedIds.includes(26));
  });
  const depCopy = copyOf(SRC_ROOT_DB, 'deactivate');
  const depHash = sha(depCopy);
  await test('dry run lists all 21 proposed changes, ID 26 untouched, file byte-identical', async () => {
    const p = planDeactivation(depCopy);
    assert(p.ok, p.reason);
    assert(p.plan.length === 21 && p.plan.every((x) => x.action === 'DEACTIVATE' && x.currentIsActive && !x.proposedIsActive), 'plan');
    assert(!p.plan.some((x) => x.id === 26) && p.protectedUnchanged.length === 1 && p.protectedUnchanged[0].isActive, 'protected');
    assert(p.fileSha256 === depHash && sha(depCopy) === depHash, 'dry run wrote');
  });
  await test('apply is refused without the reviewed file hash, with a wrong hash, or without an operator', async () => {
    assert(applyDeactivation(depCopy, { operator: 'T' }).refused, 'no hash');
    assert(applyDeactivation(depCopy, { confirmDbSha256: 'f'.repeat(64), operator: 'Test Operator' }).refused, 'wrong hash');
    assert(applyDeactivation(depCopy, { confirmDbSha256: depHash }).refused, 'no operator');
    assert(sha(depCopy) === depHash, 'refusals wrote');
  });
  await test('roster mismatches refuse the whole operation (changed e-mail, protected ID, role held)', async () => {
    const c1 = copyOf(SRC_ROOT_DB, 'mismatch');
    const d = new DatabaseSync(c1); d.prepare("UPDATE users SET email = 'changed@test.invalid' WHERE id = 7").run(); d.close();
    const h1 = sha(c1);
    const p1 = planDeactivation(c1);
    assert(p1.refused && p1.mismatches.some((m) => /ID 7/.test(m)), 'e-mail mismatch');
    assert(applyDeactivation(c1, { confirmDbSha256: h1, operator: 'Test Operator' }).refused && sha(c1) === h1, 'apply after mismatch');
    const bad = { ...ROSTER, accounts: [...ROSTER.accounts.slice(0, 20), { ...ROSTER.accounts[20], id: 26 }] };
    assert(planDeactivation(depCopy, bad).refused, 'protected ID in target set');
    const c2 = copyOf(SRC_ROOT_DB, 'roleheld');
    const d2 = new DatabaseSync(c2); d2.exec('ALTER TABLE users ADD COLUMN adminRole TEXT'); d2.prepare("UPDATE users SET adminRole='SUPER_ADMIN' WHERE id = 1").run(); d2.close();
    assert(planDeactivation(c2).refused, 'role-holding target');
  });
  const beforeOthers = hashRows(qa(depCopy, `SELECT ${SNAPSHOT_COLS}, isActive, updatedAt FROM users WHERE id NOT IN (${ROSTER.accounts.map((a) => a.id).join(',')}) ORDER BY id`));
  const beforeTargets = hashRows(qa(depCopy, `SELECT ${SNAPSHOT_COLS} FROM users WHERE id IN (${ROSTER.accounts.map((a) => a.id).join(',')}) ORDER BY id`));
  const beforeLogs = qa(depCopy, 'SELECT * FROM admin_activity_logs ORDER BY id');
  const usersBefore = q1(depCopy, 'SELECT COUNT(*) c FROM users').c;
  await test('apply with the reviewed hash deactivates exactly the 21 accounts and nothing else', async () => {
    const r = applyDeactivation(depCopy, { confirmDbSha256: depHash, operator: 'Test Operator' });
    assert(r.ok && r.applied && r.deactivated.length === 21, JSON.stringify(r));
    const st = qa(depCopy, `SELECT id, isActive FROM users WHERE id IN (${ROSTER.accounts.map((a) => a.id).join(',')})`);
    assert(st.length === 21 && st.every((x) => x.isActive === 0), 'not all inactive');
    assert(q1(depCopy, 'SELECT COUNT(*) c FROM users').c === usersBefore, 'accounts deleted');
    assert(hashRows(qa(depCopy, `SELECT ${SNAPSHOT_COLS}, isActive, updatedAt FROM users WHERE id NOT IN (${ROSTER.accounts.map((a) => a.id).join(',')}) ORDER BY id`)) === beforeOthers, 'other accounts (incl. ID 26) changed');
    assert(hashRows(qa(depCopy, `SELECT ${SNAPSHOT_COLS} FROM users WHERE id IN (${ROSTER.accounts.map((a) => a.id).join(',')}) ORDER BY id`)) === beforeTargets, 'IDs / e-mails / hashes changed');
    const logs = qa(depCopy, 'SELECT * FROM admin_activity_logs ORDER BY id');
    assert(hashRows(logs.slice(0, beforeLogs.length)) === hashRows(beforeLogs), 'existing audit rows changed');
    const added = logs.slice(beforeLogs.length);
    assert(added.length === 21 && added.every((l) => l.action === 'TEST_ADMIN_DEACTIVATED' && /Test Operator/.test(l.details)), 'audit rows');
    assert(q1(depCopy, 'SELECT COUNT(*) c FROM user_sessions WHERE userId IN (' + ROSTER.accounts.map((a) => a.id).join(',') + ') AND isRevoked = 0').c === 0, 'sessions left open');
  });
  await test('re-running is idempotent (nothing further changes)', async () => {
    const h = sha(depCopy);
    const r = applyDeactivation(depCopy, { confirmDbSha256: h, operator: 'Test Operator' });
    assert(r.ok && r.deactivated.length === 0 && r.alreadyInactive.length === 21, JSON.stringify(r));
  });
  await test('deactivated test admins cannot log in, and existing sessions are rejected', async () => {
    // Disposable copy only: give account 7 a known password so the login route can be exercised.
    const d = new DatabaseSync(depCopy);
    d.prepare('UPDATE users SET passwordHash = ? WHERE id = 7').run(scryptHash('KnownPass2026x'));
    d.close();
    useDb(depCopy);
    const email7 = q1(depCopy, 'SELECT email FROM users WHERE id = 7').email;
    const res = await loginRoute.POST(req('/api/auth/login', { method: 'POST', body: { email: email7, password: 'KnownPass2026x' } }));
    assert(res.status !== 200, `login status ${res.status}`);
    const u = AuthDb.findUserById(7);
    assert(u && u.isActive === false);
    const s = await session.createAuthSession(u, '127.0.0.1', 'p31b');
    assert((await session.validateSessionAndUser(s.token)).valid === false, 'session accepted');
    const ra = await serverAuth.requireAdmin(req('/api/admin/x', { token: s.token }), 'COURSES', 'READ');
    assert(!ra.authenticated, 'admin access');
    assert(AuthDb.findUserById(26).isActive === true, 'ID 26 must remain active');
  });

  // =====================================================================================
  console.log('\n3. Frontend login database quarantine');
  const withEnv = async (vars, cwd, fn) => {
    const saved = {}; for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
    const oldCwd = process.cwd();
    if (cwd) process.chdir(cwd);
    dbMod.closeSqliteDb();
    try { return await fn(); } finally {
      dbMod.closeSqliteDb(); process.chdir(oldCwd);
      for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
  };
  // Temp layout mirroring the repository: <tmp>/repo/server.js, <tmp>/repo/frontend/database/10q_auth_dev.db
  const fakeRepo = path.join(testRoot, 'repo');
  const fakeFe = path.join(fakeRepo, 'frontend');
  fs.mkdirSync(path.join(fakeFe, 'database'), { recursive: true });
  fs.writeFileSync(path.join(fakeRepo, 'server.js'), '// placeholder for layout detection\n');
  fs.copyFileSync(SRC_FE_DB, path.join(fakeFe, 'database', '10q_auth_dev.db'));
  const feCopyHash = sha(path.join(fakeFe, 'database', '10q_auth_dev.db'));
  await test('frontend workspace as working directory (DATA_STORE_DIR unset): login DB is refused, file untouched', async () => {
    await withEnv({ TEST_DATABASE_MODE: undefined, DATA_STORE_DIR: undefined }, fakeFe, async () => {
      let e = null; try { AuthDb.countAdmins(); } catch (x) { e = x; }
      assert(e && /QUARANTINE GUARD/.test(e.message), e ? e.message : 'opened');
    });
    assert(sha(path.join(fakeFe, 'database', '10q_auth_dev.db')) === feCopyHash, 'quarantined copy changed');
  });
  await test('a byte-identical copy of the quarantined DB is refused wherever it is (DATA_STORE_DIR)', async () => {
    const alt = path.join(testRoot, 'alt-store');
    fs.mkdirSync(path.join(alt, 'database'), { recursive: true });
    fs.copyFileSync(SRC_FE_DB, path.join(alt, 'database', '10q_auth_dev.db'));
    await withEnv({ TEST_DATABASE_MODE: undefined, DATA_STORE_DIR: alt }, null, async () => {
      let e = null; try { AuthDb.countAdmins(); } catch (x) { e = x; }
      assert(e && /byte-identical to quarantined/.test(e.message), e ? e.message : 'opened');
    });
    assert(sha(path.join(alt, 'database', '10q_auth_dev.db')) === sha(SRC_FE_DB));
  });
  await test('the authoritative layout (DATA_STORE_DIR with a recovered copy) still opens normally', async () => {
    const good = path.join(testRoot, 'good-store');
    fs.mkdirSync(path.join(good, 'database'), { recursive: true });
    fs.copyFileSync(SRC_ROOT_DB, path.join(good, 'database', '10q_auth_dev.db'));
    await withEnv({ TEST_DATABASE_MODE: undefined, DATA_STORE_DIR: good }, null, async () => {
      assert(AuthDb.countAdmins() === 22, 'authoritative copy unreadable');
    });
  });
  await test('frontend workspace as working directory: the older commerce directory is refused before it is created/opened', async () => {
    const commerce = await load('lib/commerce/db.ts');
    await withEnv({ TEST_DATABASE_MODE: undefined, DATA_STORE_DIR: undefined, DATABASE_URL: undefined }, fakeFe, async () => {
      let e = null; try { await commerce.getCommerceDb(); } catch (x) { e = x; }
      assert(e && /QUARANTINE GUARD/.test(e.message), e ? e.message : 'opened');
    });
    assert(!fs.existsSync(path.join(fakeFe, 'database', 'pg_commerce_dev')), 'commerce directory was created');
  });
  await test('isolated test mode is unaffected by the guard', async () => {
    assert(quarantine.isFrontendWorkspaceDir(fakeFe) && !quarantine.isFrontendWorkspaceDir(fakeRepo));
    useDb(mainDb);
    assert(AuthDb.countAdmins() === 22);
  });
  await test('the read-only inspector copies the quarantined DB and leaves the original byte-identical', async () => {
    const target = path.join(fakeFe, 'database', '10q_auth_dev.db');
    const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'inspect-quarantined-login-db.js'), '--db', target], { encoding: 'utf8' });
    assert(r.status === 0 && /byte-identical after inspection/.test(r.stdout), r.stderr || r.stdout);
    assert(sha(target) === feCopyHash);
    const r2 = spawnSync(process.execPath, [path.join(repo, 'scripts', 'inspect-quarantined-login-db.js'), '--db', mainDb], { encoding: 'utf8' });
    assert(r2.status === 2, 'non-quarantined DB must be refused');
  });

  // =====================================================================================
  console.log('\n4. Quarantined identities and records cannot receive historical records');
  const ROOT_SHA = R.POLICY.authoritativeLoginDatabase.sha256AtApproval;
  const FE_SHA = R.POLICY.quarantinedLoginDatabases[0].sha256;
  const genuine = { id: 50, email: 'real.student@example.com', fullName: 'Real Student', passwordHash: 'h', createdAt: '2026-11-01T00:00:00Z' };
  await test('records are never proposed for an account of the quarantined frontend login DB', async () => {
    const feUser = q1(SRC_FE_DB, 'SELECT * FROM users WHERE id = 1');
    const p = R.planHistoricalBackfill({ source: 'x', table: 't', recordId: '1', ownerId: 1, snapshotEmail: feUser.email }, { loginDbSha256: FE_SHA, account: feUser });
    assert(!p.eligible && p.decision === 'QUARANTINED_IDENTITY_SOURCE');
    assert(R.planHistoricalBackfill({ source: 'x', table: 't', recordId: '1', ownerId: 1, snapshotEmail: 'a@b.c' }, { account: genuine }).decision === 'QUARANTINED_IDENTITY_SOURCE', 'unidentified source');
  });
  await test('all 10 quarantined records stay quarantined even against a perfectly matching account', async () => {
    assert(R.POLICY.quarantinedRecords.length === 10);
    for (const r of R.POLICY.quarantinedRecords) {
      const p = R.planHistoricalBackfill({ source: r.source, table: r.table, recordId: r.recordId, ownerId: r.legacyOwnerId, snapshotEmail: genuine.email }, { loginDbSha256: ROOT_SHA, account: genuine });
      assert(!p.eligible && p.decision === 'QUARANTINED_RECORD', `${r.table} ${r.recordId}`);
    }
  });
  await test('ID 8 test history is excluded from backfill; a genuine confirmed record is eligible; integer-only match is not', async () => {
    const id8 = q1(mainDb, 'SELECT * FROM users WHERE id = 8');
    const attempts = JSON.parse(fs.readFileSync(SRC_ATTEMPTS, 'utf8')).filter((a) => Number(a.studentId) === 8);
    for (const a of attempts) {
      const p = R.planHistoricalBackfill({ source: 'data/test-attempts.json', table: 'test_attempts', recordId: a.id, ownerId: 8, snapshotEmail: a.studentEmail, createdAt: a.createdAt }, { loginDbSha256: ROOT_SHA, account: id8 });
      assert(!p.eligible && p.decision === 'EXCLUDED_TEST_DATA', a.id);
    }
    assert(R.planHistoricalBackfill({ source: 's', table: 't', recordId: 'r', ownerId: 50, snapshotEmail: genuine.email, createdAt: '2026-11-02T00:00:00Z' }, { loginDbSha256: ROOT_SHA, account: genuine }).eligible, 'genuine confirmed');
    assert(R.planHistoricalBackfill({ source: 's', table: 't', recordId: 'r2', ownerId: 50 }, { loginDbSha256: ROOT_SHA, account: genuine }).decision === 'NOT_CONFIRMED', 'integer-only');
  });

  // =====================================================================================
  console.log('\n5. Test history is excluded from genuine student analytics (preserved unchanged)');
  await test('classification uses the e-mail snapshot, not the integer ID', async () => {
    assert(testData.isDesignatedTestRecord({ studentId: 8, studentEmail: 'TEST.student@10qchallenge.in ' }));
    assert(!testData.isDesignatedTestRecord({ studentId: 8, studentEmail: 'someone.real@example.com' }), 'a different person at ID 8 must count');
    assert(!testData.isDesignatedTestRecord({ studentId: 8 }), 'no snapshot: not classified as test');
    const split = staff.partitionStaffAttempts([
      { studentId: 8, studentEmail: 'test.student@10qchallenge.in' },
      { studentId: 8, studentEmail: 'someone.real@example.com' },
      { studentId: 26, studentEmail: 'x@y.z' },
    ], new Set([26]));
    assert(split.test.length === 1 && split.student.length === 1 && split.staff.length === 1);
  });
  const attemptsBefore = sha(path.join(storeDir, 'test-attempts.json'));
  await test('admin attempted-tests metrics exclude ID 8 test attempts but still list them (real attempts copy)', async () => {
    const c = copyOf(SRC_ROOT_DB, 'analytics');
    const email26 = q1(c, 'SELECT email FROM users WHERE id = 26').email;
    simulateSuperAdminReadiness(c, 26);
    assert(assignAdminRole({ db: c, userId: 26, email: email26, role: 'SUPER_ADMIN', operator: 'Test Operator', confirm: true, ...READY }).applied, 'copy-only role for the reader');
    useDb(c);
    const tok = (await session.createAuthSession(AuthDb.findUserById(26), '127.0.0.1', 'p31b')).token;
    const res = await attemptsRoute.GET(req('/api/admin/attempted-tests', { token: tok }));
    const body = await res.json();
    assert(res.status === 200, `status ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
    assert(body.metrics.testDataAttemptsExcluded === 12 && body.metrics.staffAttemptsExcluded === 1 && body.metrics.total === 0, JSON.stringify(body.metrics));
    assert(body.data.length === 13 && body.data.filter((a) => a.testDataAttempt).length === 12, 'listing');
    const summary = await ops.testActivitySummary();
    const s = summary.data || summary;
    assert(s.testDataAttemptsExcluded === 12 && s.totalAttempts === 0, JSON.stringify(summary));
  });
  await test('the attempt store is unchanged by analytics reads', async () => {
    assert(sha(path.join(storeDir, 'test-attempts.json')) === attemptsBefore);
  });

  // =====================================================================================
  console.log('\n6. Canonical identity design: UUIDv7 and draft schema constraints (disposable PGlite)');
  await test('uuidv7: version/variant correct, 50,000 unique, strictly increasing within a process', async () => {
    const seen = new Set(); let prev = '';
    for (let i = 0; i < 50000; i++) {
      const u = uuidv7();
      assert(isUuidV7(u), u);
      assert(u > prev, `not increasing at ${i}`);
      prev = u; seen.add(u);
    }
    assert(seen.size === 50000);
    const t = Date.now(); assert(Math.abs(uuidV7Timestamp(uuidv7()) - t) < 5000, 'timestamp');
  });
  await test('the draft identity schema is not registered with the application migration runner', async () => {
    const reg = fs.readFileSync(path.join(frontendDir, 'lib', 'commerce', 'db.ts'), 'utf8');
    assert(!/drafts|identity_canonical/.test(reg));
  });
  const { pathToFileURL } = require('url');
  const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite', { paths: [frontendDir] })).href);
  const pg = new PGlite(path.join(testRoot, 'identity-pglite'));
  await pg.waitReady;
  await pg.exec(fs.readFileSync(path.join(repo, 'migrations', 'drafts', 'identity_canonical_accounts.DRAFT.sql'), 'utf8'));
  const rejects = async (sql, params, re) => { let e = null; try { await pg.query(sql, params); } catch (x) { e = x; } assert(e && (!re || re.test(e.message)), `expected rejection: ${sql.slice(0, 80)} -> ${e ? e.message : 'accepted'}`); };
  const A = { g: uuidv7(), t: uuidv7(), q: uuidv7() };
  const S = { rec: uuidv7(), fe: uuidv7() };
  await test('draft schema applies cleanly to a fresh database (twice: idempotent)', async () => {
    await pg.exec(fs.readFileSync(path.join(repo, 'migrations', 'drafts', 'identity_canonical_accounts.DRAFT.sql'), 'utf8'));
    await pg.query(`INSERT INTO identity.accounts (account_uuid, identity_class, created_by) VALUES ($1,'GENUINE','t'),($2,'TEST','t'),($3,'QUARANTINED','t')`, [A.g, A.t, A.q]);
    await pg.query(`INSERT INTO identity.auth_stores (store_uuid, label, status, fingerprint_at_registration, registered_by) VALUES ($1,'recovered','AUTHORITATIVE',$3,'t'),($2,'frontend','QUARANTINED',$4,'t')`, [S.rec, S.fe, ROOT_SHA, FE_SHA]);
  });
  await test('identity keys: only UUIDv7, unique, immutable, never deleted', async () => {
    await rejects(`INSERT INTO identity.accounts (account_uuid, identity_class, created_by) VALUES ($1,'GENUINE','t')`, [crypto.randomUUID()], /accounts_uuid_v7/);
    await rejects(`INSERT INTO identity.accounts (account_uuid, identity_class, created_by) VALUES ($1,'GENUINE','t')`, [A.g], /duplicate key/);
    await rejects(`UPDATE identity.accounts SET account_uuid = $1 WHERE account_uuid = $2`, [uuidv7(), A.g], /immutable/);
    await rejects(`DELETE FROM identity.accounts WHERE account_uuid = $1`, [A.g], /not allowed/);
    await pg.query(`UPDATE identity.accounts SET lifecycle = 'RETIRED' WHERE account_uuid = $1`, [A.t]); // retiring is allowed
  });
  const link = (acct, store, epoch, legacy, status, ev) => pg.query(
    `INSERT INTO identity.auth_account_links (account_uuid, store_uuid, restore_epoch, legacy_sqlite_id, email_at_link, account_created_at_source, link_status, evidence_status, evidence, linked_by) VALUES ($1,$2,$3,$4,'e@x','c',$5,$6,'{}','t')`,
    [acct, store, epoch, legacy, status, ev]);
  await test('auth links: legacy ID unique per store+epoch; same integer in another store is a different identity', async () => {
    await link(A.g, S.rec, 0, 1, 'CONFIRMED', 'CONFIRMED_MATCH');
    await rejects(`INSERT INTO identity.auth_account_links (account_uuid, store_uuid, restore_epoch, legacy_sqlite_id, email_at_link, account_created_at_source, link_status, evidence_status, evidence, linked_by) VALUES ($1,$2,0,1,'e@x','c','QUARANTINED','AMBIGUOUS','{}','t')`, [A.q, S.rec], /links_unique_store_legacy/);
    await link(A.q, S.fe, 0, 1, 'QUARANTINED', 'CONFIRMED_DIFFERENT_PERSON'); // frontend ID 1 coexists, never merged
    await link(A.q, S.rec, 1, 1, 'QUARANTINED', 'NEEDS_OWNER_REVIEW');      // re-issued integer after a restore (epoch 1)
  });
  await test('auth links: CONFIRMED requires CONFIRMED_MATCH; quarantined store cannot confirm; identity columns immutable', async () => {
    await rejects(`INSERT INTO identity.auth_account_links (account_uuid, store_uuid, restore_epoch, legacy_sqlite_id, email_at_link, account_created_at_source, link_status, evidence_status, evidence, linked_by) VALUES ($1,$2,0,77,'e@x','c','CONFIRMED','AMBIGUOUS','{}','t')`, [A.t, S.rec], /links_confirmed_requires_match/);
    await rejects(`INSERT INTO identity.auth_account_links (account_uuid, store_uuid, restore_epoch, legacy_sqlite_id, email_at_link, account_created_at_source, link_status, evidence_status, evidence, linked_by) VALUES ($1,$2,0,78,'e@x','c','CONFIRMED','CONFIRMED_MATCH','{}','t')`, [A.t, S.fe], /QUARANTINED login store/);
    await rejects(`UPDATE identity.auth_account_links SET legacy_sqlite_id = 99 WHERE legacy_sqlite_id = 1 AND store_uuid = $1 AND restore_epoch = 0`, [S.rec], /immutable/);
    await rejects(`DELETE FROM identity.auth_account_links`, [], /not allowed/);
    await rejects(`INSERT INTO identity.auth_account_links (account_uuid, store_uuid, restore_epoch, legacy_sqlite_id, email_at_link, account_created_at_source, link_status, evidence_status, evidence, linked_by) VALUES ($1,$2,0,79,'e@x','c','CONFIRMED','CONFIRMED_MATCH','{}','t')`, [A.g, S.rec], /uq_links_one_confirmed_per_store/);
  });
  const own = (src, id, acct, status, ev) => pg.query(
    `INSERT INTO identity.record_ownership (record_source, record_table, record_id, legacy_owner_id, account_uuid, ownership_status, evidence_status, evidence, decided_by) VALUES ($1,'t',$2,8,$3,$4,$5,'{}','t')`, [src, id, acct, status, ev]);
  await test('record ownership: quarantined identities and records cannot receive records; test data never MAPPED', async () => {
    await own('s', 'ok-1', A.g, 'MAPPED', 'CONFIRMED_MATCH');
    await rejects(`INSERT INTO identity.record_ownership (record_source, record_table, record_id, legacy_owner_id, account_uuid, ownership_status, evidence_status, evidence, decided_by) VALUES ('s','t','q-1',8,$1,'EXCLUDED_TEST_DATA','CONFIRMED_MATCH','{}','t')`, [A.q], /QUARANTINED identity cannot receive/);
    await rejects(`INSERT INTO identity.record_ownership (record_source, record_table, record_id, legacy_owner_id, account_uuid, ownership_status, evidence_status, evidence, decided_by) VALUES ('s','t','q-2',8,$1,'MAPPED','NEEDS_OWNER_REVIEW','{}','t')`, [A.g], /ownership_mapped_requires_confirmed/);
    await rejects(`INSERT INTO identity.record_ownership (record_source, record_table, record_id, legacy_owner_id, account_uuid, ownership_status, evidence_status, evidence, decided_by) VALUES ('s','t','q-3',8,$1,'QUARANTINED','NEEDS_OWNER_REVIEW','{}','t')`, [A.g], /ownership_quarantined_has_no_owner/);
    await rejects(`INSERT INTO identity.record_ownership (record_source, record_table, record_id, legacy_owner_id, account_uuid, ownership_status, evidence_status, evidence, decided_by) VALUES ('s','t','q-4',8,$1,'MAPPED','CONFIRMED_MATCH','{}','t')`, [A.t], /TEST identities/);
    await own('s', 'q-5', null, 'QUARANTINED', 'NEEDS_OWNER_REVIEW');
    await own('s', 'test-1', A.t, 'EXCLUDED_TEST_DATA', 'CONFIRMED_MATCH');
    await rejects(`INSERT INTO identity.record_ownership (record_source, record_table, record_id, legacy_owner_id, account_uuid, ownership_status, evidence_status, evidence, decided_by) VALUES ('s','t','ok-1',8,NULL,'QUARANTINED','AMBIGUOUS','{}','t')`, [], /ownership_unique_record/);
    await rejects(`UPDATE identity.record_ownership SET legacy_owner_id = 9 WHERE record_id = 'ok-1'`, [], /immutable/);
    await rejects(`DELETE FROM identity.record_ownership`, [], /not allowed/);
  });
  await test('quarantine register and audit trail: one open case per subject; audit is append-only', async () => {
    await pg.query(`INSERT INTO identity.quarantine (subject_type, subject_key, reason, evidence_needed, opened_by) VALUES ('LOGIN_STORE','frontend','conflict','owner decision','t')`);
    await rejects(`INSERT INTO identity.quarantine (subject_type, subject_key, reason, evidence_needed, opened_by) VALUES ('LOGIN_STORE','frontend','dup','x','t')`, [], /uq_quarantine_open_subject/);
    await rejects(`UPDATE identity.quarantine SET resolved_at = now() WHERE subject_key = 'frontend'`, [], /quarantine_resolution_complete/);
    await pg.query(`INSERT INTO identity.audit_events (event_type, subject, actor) VALUES ('TEST','x','t')`);
    await rejects(`UPDATE identity.audit_events SET actor = 'y'`, [], /not allowed/);
    await rejects(`DELETE FROM identity.audit_events`, [], /not allowed/);
  });
  await pg.close();

  // =====================================================================================
  console.log('\n7. Protection of the real databases and data files');
  dbMod.closeSqliteDb();
  await test('real login databases, attempts and doubts are byte-identical to the start of the run', async () => {
    protectedFiles.forEach((f, i) => assert(sha(f) === startHashes[i], `${path.relative(repo, f)} changed`));
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
