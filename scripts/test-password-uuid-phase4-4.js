#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.4 tests: password reuse protection, atomic UUID at account creation,
// legacy bootstrap CLI hardening and restore-record closure of first-time bootstrap.
//
// Everything runs on SYNTHETIC login databases created in a fresh OS temp directory
// (TEST_DATABASE_MODE=isolated). The blocked password used here is a random value generated at run
// time and never printed; the real retired credential is never used, read or reproduced by this
// suite (its digest is only present inside the generated blocklist file, as in production).
// The repository login databases are hashed before and after and must be byte-identical.
// Usage: node scripts/test-password-uuid-phase4-4.js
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

for (const k of Object.keys(process.env)) if (/^(DATABASE_URL|DATA_STORE_DIR|EMAIL_|SMTP_|RESEND|SENDGRID|SETUP_ADMIN_SECRET|PASSWORD_BLOCKLIST_FILE)/.test(k)) delete process.env[k];
if (process.env.NODE_ENV === 'production') { console.error('refusing: NODE_ENV=production'); process.exit(2); }

const PROTECTED = [path.join(repo, 'database', '10q_auth_dev.db'), path.join(repo, 'frontend', 'database', '10q_auth_dev.db')].filter((p) => fs.existsSync(p));
const before = PROTECTED.map(sha);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'p44-pwuuid-'));
Object.assign(process.env, { TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: T, NODE_ENV: 'test', JWT_SECRET: 'p44-' + crypto.randomBytes(24).toString('hex') });

// jiti on Windows: one module instance per .ts file (same shim as scripts/test-identity-admin-safety-phase3-1a.js),
// so the route handlers and this suite share the SAME auth database handle when stores are switched.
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
const { writeBlocklist } = require('./password-blocklist');
const { createOwnerAdmin } = require('./create-owner-admin');
const marker = require('./lib/bootstrap-marker');
const { isUuidV7 } = require('./lib/uuidv7');

let passed = 0; let failed = 0;
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); }
}

// Synthetic secrets (generated, never printed).
const strong = () => `Syn-${crypto.randomBytes(9).toString('base64url')}-7q`;
const BLOCKED = strong();             // stands in for a retired credential
const LATER_BLOCKED = strong();       // a password that is valid at registration and blocked afterwards
const blockDigest = (p) => crypto.createHash('sha256').update(p, 'utf8').digest('hex');
const extraFile = path.join(T, 'extra.txt');
fs.writeFileSync(extraFile, blockDigest(BLOCKED) + '\n');
const BL = path.join(T, 'config', 'password-blocklist.json');
writeBlocklist(BL, { extraHashes: [blockDigest(BLOCKED)] });
const BL2 = path.join(T, 'config', 'password-blocklist-2.json');
writeBlocklist(BL2, { extraHashes: [blockDigest(BLOCKED), blockDigest(LATER_BLOCKED)] });

let dbMod; let AuthDb;
async function freshStore(name, { lms01 = true } = {}) {
  const dir = path.join(T, name, 'database');
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'auth-synthetic.db');
  dbMod.closeSqliteDb();
  process.env.TEST_SQLITE_PATH = dbPath;
  AuthDb.countAdmins();
  dbMod.closeSqliteDb();
  { const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); }
  if (lms01) {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'migrate-auth-lms.js'), '--db', dbPath, '--apply', '--backup-dir', path.join(T, name, 'bk')], { encoding: 'utf8' });
    assert(r.status === 0, `migrate-auth-lms failed: ${r.stderr || r.stdout}`);
    const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close();
  }
  for (const s of ['-wal', '-shm']) if (fs.existsSync(dbPath + s)) fs.rmSync(dbPath + s);
  process.env.TEST_SQLITE_PATH = dbPath;
  return dbPath;
}
const useDb = (p) => { dbMod.closeSqliteDb(); process.env.TEST_SQLITE_PATH = p; };
const q = (sql, ...a) => AuthDb.getDb().prepare(sql).all(...a);

(async () => {
  dbMod = await load('lib/auth/database.ts');
  AuthDb = dbMod.AuthDb;
  const policy = await load('lib/auth/password-policy.ts');
  const session = await load('lib/auth/session.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const PR = await load('lib/auth/password-reset.ts');
  const inv = await load('lib/auth/invitations.ts');
  const { resolveStudentUuid } = await load('lib/identity/student-uuid.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  const registerRoute = await load('app/api/auth/register/route.ts');
  const loginRoute = await load('app/api/auth/login/route.ts');
  const resetRoute = await load('app/api/auth/password-reset/confirm/route.ts');
  const acceptRoute = await load('app/api/auth/invitations/accept/route.ts');
  const changeRoute = await load('app/api/auth/change-password/route.ts');
  const rolesRoute = await load('app/api/admin/roles/route.ts');
  const bootstrapRoute = await load('app/api/auth/bootstrap-admin/route.ts');

  let ipN = 0;
  const req = (url, { method = 'POST', token, body, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    ipN++; h.set('x-forwarded-for', `10.44.${Math.floor(ipN / 250)}.${ipN % 250}`);
    return new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  };
  const json = async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) });
  const setBlocklist = (file) => { if (file) process.env.PASSWORD_BLOCKLIST_FILE = file; else delete process.env.PASSWORD_BLOCKLIST_FILE; policy.resetPasswordBlocklistCache(); };
  let mailN = 0;
  const mail = (tag) => `p44-${tag}-${++mailN}-${crypto.randomBytes(3).toString('hex')}@test.invalid`;
  const register = (email, password) => registerRoute.POST(req('/api/auth/register', { body: { fullName: 'Synthetic Student', email, password, mobileNumber: '9000000000', targetExam: 'BITSAT' } })).then(json);
  const login = (email, password) => loginRoute.POST(req('/api/auth/login', { body: { email, password } })).then(json);

  // ===========================================================================================
  console.log('\n1. Password policy module (strength, private blocklist, disclosure, configuration)');
  await test('blocklist file holds digests only: the synthetic blocked value is not in it; format validated by the generator', async () => {
    const txt = fs.readFileSync(BL, 'utf8');
    assert(!txt.includes(BLOCKED), 'plaintext present');
    const j = JSON.parse(txt);
    assert(j.format === policy.BLOCKLIST_FORMAT && j.algorithm === 'sha256' && j.hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
    assert(j.hashes.length >= 2, 'retired digest(s) + synthetic digest');
  });
  await test('a blocklisted password is refused with exactly the response of a common password (no disclosure)', async () => {
    setBlocklist(BL);
    const a = policy.checkNewPassword(BLOCKED);
    const b = policy.checkNewPassword('Password123');
    assert(!a.valid && !b.valid && a.status === 400 && a.code === 'PASSWORD_NOT_ALLOWED', JSON.stringify(a));
    assert(JSON.stringify(a) === JSON.stringify(b), 'responses differ');
    assert(!/blocklist|retired|breach|leak/i.test(a.reason), 'reason reveals the list');
  });
  await test('weak passwords keep the strength message (WEAK_PASSWORD), checked before the list', async () => {
    const r = policy.checkNewPassword('short1');
    assert(!r.valid && r.code === 'WEAK_PASSWORD' && r.status === 400);
  });
  await test('production without PASSWORD_BLOCKLIST_FILE: every new password is refused with 503 (fails closed)', async () => {
    const r = policy.checkNewPassword(strong(), { NODE_ENV: 'production' });
    assert(!r.valid && r.status === 503 && r.code === 'PASSWORD_POLICY_UNAVAILABLE', JSON.stringify(r));
  });
  await test('configured but missing / relative / malformed file: refused with 503 in any environment', async () => {
    for (const file of [path.join(T, 'config', 'absent.json'), 'relative/blocklist.json']) {
      policy.resetPasswordBlocklistCache();
      const r = policy.checkNewPassword(strong(), { NODE_ENV: 'test', PASSWORD_BLOCKLIST_FILE: file });
      assert(!r.valid && r.status === 503, file);
    }
    const bad = path.join(T, 'config', 'malformed.json');
    fs.writeFileSync(bad, JSON.stringify({ format: 'x', algorithm: 'sha256', hashes: ['nothex'] }));
    policy.resetPasswordBlocklistCache();
    const r = policy.checkNewPassword(strong(), { NODE_ENV: 'production', PASSWORD_BLOCKLIST_FILE: bad });
    assert(!r.valid && r.status === 503);
  });
  await test('outside production an unset variable means no private list (a strong value passes)', async () => {
    policy.resetPasswordBlocklistCache();
    assert(policy.checkNewPassword(strong(), { NODE_ENV: 'test' }).valid);
  });
  await test('error messages name the variable only, never a password or digest', async () => {
    const msgs = []; const orig = console.error; console.error = (...a) => msgs.push(a.join(' '));
    try { policy.resetPasswordBlocklistCache(); policy.checkNewPassword(BLOCKED, { NODE_ENV: 'production' }); } finally { console.error = orig; }
    const all = msgs.join('\n');
    assert(/PASSWORD_BLOCKLIST_FILE/.test(all) && !all.includes(BLOCKED) && !all.includes(blockDigest(BLOCKED)), 'log content');
  });
  await test('application source contains no plaintext retired credential (only scripts/assign-admin-role.js digests)', async () => {
    const { scriptsContainRetiredPasswords } = require('./assign-admin-role');
    const hits = scriptsContainRetiredPasswords(repo);
    assert(Array.isArray(hits) && hits.length === 0, `hits: ${hits.length}`);
  });

  // ===========================================================================================
  console.log('\n2. Every password-setting path refuses a blocklisted password');
  const S = await freshStore('paths');
  setBlocklist(BL);

  await test('registration: blocked -> 400 PASSWORD_NOT_ALLOWED, no account; same body as a common password', async () => {
    const e1 = mail('reg'); const e2 = mail('reg');
    const a = await register(e1, BLOCKED); const b = await register(e2, 'Password123');
    assert(a.status === 400 && a.body.code === 'PASSWORD_NOT_ALLOWED', JSON.stringify(a));
    assert(JSON.stringify(a) === JSON.stringify(b), 'responses differ');
    assert(q('SELECT COUNT(*) n FROM users WHERE email IN (?, ?)', e1, e2)[0].n === 0, 'account created');
  });
  let student; let studentPw;
  await test('registration: a strong, non-blocked password -> 200 and a UUIDv7 publicId stored in the same row', async () => {
    const e = mail('reg-ok'); studentPw = strong();
    const r = await register(e, studentPw);
    assert(r.status === 200 && r.body.success, JSON.stringify(r.body));
    student = AuthDb.findUserByEmail(e);
    assert(student && isUuidV7(student.publicId), 'publicId');
  });
  await test('password reset confirm: blocked -> 400 and the token stays usable; then a strong password succeeds', async () => {
    const t = PR.issuePasswordResetToken(student.id);
    const a = await resetRoute.POST(req('/api/auth/password-reset/confirm', { body: { token: t, password: BLOCKED } })).then(json);
    assert(a.status === 400 && a.body.code === 'PASSWORD_NOT_ALLOWED', JSON.stringify(a));
    studentPw = strong();
    const b = await resetRoute.POST(req('/api/auth/password-reset/confirm', { body: { token: t, password: studentPw } })).then(json);
    assert(b.status === 200, JSON.stringify(b));
  });
  await test('authenticated change: blocked -> 400, password unchanged; a strong new password succeeds', async () => {
    const u = AuthDb.findUserById(student.id);
    const tok = (await session.createAuthSession(u, '127.0.0.1', 'p44')).token;
    const hashBefore = u.passwordHash;
    const a = await changeRoute.POST(req('/api/auth/change-password', { token: tok, body: { currentPassword: studentPw, newPassword: BLOCKED } })).then(json);
    assert(a.status === 400 && a.body.code === 'PASSWORD_NOT_ALLOWED', JSON.stringify(a));
    assert(AuthDb.findUserById(student.id).passwordHash === hashBefore, 'hash changed');
    const next = strong();
    const b = await changeRoute.POST(req('/api/auth/change-password', { token: tok, body: { currentPassword: studentPw, newPassword: next } })).then(json);
    assert(b.status === 200, JSON.stringify(b));
    studentPw = next;
  });
  let superTok;
  await test('administrator creation (Roles API): blocked -> 400, no account; strong -> 201', async () => {
    const sup = AuthDb.createUser({ fullName: 'Synthetic Super', email: mail('super'), passwordHash: await hashPassword(strong()), role: 'ADMIN', adminRole: 'SUPER_ADMIN' });
    superTok = (await session.createAuthSession(AuthDb.findUserById(sup.id), '127.0.0.1', 'p44')).token;
    const e = mail('cm');
    const a = await rolesRoute.POST(req('/api/admin/roles', { token: superTok, body: { fullName: 'Synthetic CM', email: e, password: BLOCKED, adminRole: 'CONTENT_MANAGER' } })).then(json);
    assert(a.status === 400 && a.body.code === 'PASSWORD_NOT_ALLOWED', JSON.stringify(a));
    assert(!AuthDb.findUserByEmail(e), 'account created');
    const b = await rolesRoute.POST(req('/api/admin/roles', { token: superTok, body: { fullName: 'Synthetic CM', email: e, password: strong(), adminRole: 'CONTENT_MANAGER' } })).then(json);
    assert(b.status === 201, JSON.stringify(b));
    assert(isUuidV7(AuthDb.findUserByEmail(e).publicId), 'admin publicId');
  });
  await test('invitation acceptance: blocked -> 400 and the invitation stays pending; strong -> 200; imported account has a publicId', async () => {
    const OUTBOX = path.join(T, 'outbox.jsonl');
    Object.assign(process.env, { EMAIL_PROVIDER: 'test-outbox', EMAIL_FROM: 'no-reply@10qchallenge.in', EMAIL_TEST_OUTBOX: OUTBOX });
    const e = mail('inv');
    const imp = await inv.importStudentsWithInvitations([{ fullName: 'Synthetic Invitee', email: e }], { id: 1 });
    assert(imp.createdCount === 1, JSON.stringify(imp));
    const msgs = fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const m = msgs.filter((x) => x.to === e && /setup-password\?token=/.test(x.text)).pop();
    const token = m ? decodeURIComponent(/token=([^\s]+)/.exec(m.text)[1]) : null;
    assert(typeof token === 'string', `no invitation token in the test outbox (${msgs.length} message(s))`);
    const u = AuthDb.findUserByEmail(e);
    assert(u && isUuidV7(u.publicId), 'imported account publicId');
    const a = await acceptRoute.POST(req('/api/auth/invitations/accept', { body: { token, password: BLOCKED } })).then(json);
    assert(a.status === 400 && a.body.code === 'PASSWORD_NOT_ALLOWED', JSON.stringify(a));
    const b = await acceptRoute.POST(req('/api/auth/invitations/accept', { body: { token, password: strong() } })).then(json);
    assert(b.status === 200, JSON.stringify(b));
  });
  await test('first-administrator bootstrap route: blocked -> 400, no administrator created', async () => {
    const B = await freshStore('bootstrap-route');
    process.env.SETUP_ADMIN_SECRET = 'p44-setup-' + crypto.randomBytes(16).toString('hex');
    const a = await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', { headers: { 'x-setup-secret': process.env.SETUP_ADMIN_SECRET }, body: { fullName: 'Synthetic First', email: mail('boot'), password: BLOCKED } })).then(json);
    assert(a.status === 400 && a.body.code === 'PASSWORD_NOT_ALLOWED', JSON.stringify(a));
    assert(AuthDb.countAdmins() === 0);
    useDb(S);
  });
  await test('a configured but unreadable blocklist makes registration fail closed (503), no account', async () => {
    setBlocklist(path.join(T, 'config', 'does-not-exist.json'));
    const e = mail('closed');
    const r = await register(e, strong());
    assert(r.status === 503 && r.body.code === 'PASSWORD_POLICY_UNAVAILABLE', JSON.stringify(r));
    assert(!AuthDb.findUserByEmail(e));
    setBlocklist(BL);
  });

  // ===========================================================================================
  console.log('\n3. Login: a blocklisted credential no longer authenticates (stored accounts are not modified)');
  let victim;
  await test('control: an account whose password is later blocklisted logs in before the list changes', async () => {
    const e = mail('later');
    assert((await register(e, LATER_BLOCKED)).status === 200);
    victim = AuthDb.findUserByEmail(e);
    const r = await login(e, LATER_BLOCKED);
    assert(r.status === 200 && r.body.success, JSON.stringify(r.body));
  });
  await test('with the password on the list: login refused with exactly the wrong-password response; account row unchanged', async () => {
    setBlocklist(BL2);
    const rowBefore = JSON.stringify(q('SELECT passwordHash, isActive, credentialStatus FROM users WHERE id = ?', victim.id));
    const blocked = await login(victim.email, LATER_BLOCKED);
    const wrong = await login(victim.email, strong());
    assert(blocked.status === 401 && wrong.status === 401, `${blocked.status}/${wrong.status}`);
    assert(JSON.stringify(blocked.body) === JSON.stringify(wrong.body), 'login responses differ');
    assert(JSON.stringify(q('SELECT passwordHash, isActive, credentialStatus FROM users WHERE id = ?', victim.id)) === rowBefore, 'row modified');
  });
  await test('a different (non-blocked) password still logs in normally; the blocked user can recover via reset', async () => {
    const r = await login(student.email, studentPw);
    assert(r.status === 200, JSON.stringify(r.body));
    const t = PR.issuePasswordResetToken(victim.id);
    const np = strong();
    assert((await resetRoute.POST(req('/api/auth/password-reset/confirm', { body: { token: t, password: np } }))).status === 200);
    assert((await login(victim.email, np)).status === 200);
  });

  // ===========================================================================================
  console.log('\n4. UUID: assigned in the same INSERT; failure -> no account; retry; duplicates');
  setBlocklist(BL);
  await test('success: the returned publicId equals the stored one and resolveStudentUuid (the PostgreSQL student_uuid source)', async () => {
    const u = AuthDb.createUser({ fullName: 'Synthetic U', email: mail('u'), passwordHash: 'scrypt$synthetic', role: 'STUDENT' });
    assert(isUuidV7(u.publicId) && AuthDb.findUserById(u.id).publicId === u.publicId && resolveStudentUuid(u.id) === u.publicId);
  });
  await test('generator failure (invalid value): registration -> 500, NO account row; a retry then succeeds', async () => {
    const e = mail('genfail');
    dbMod.__setPublicIdFactoryForTests(() => 'not-a-uuid');
    try { const r = await register(e, strong()); assert(r.status === 500, JSON.stringify(r)); } finally { dbMod.__setPublicIdFactoryForTests(null); }
    assert(!AuthDb.findUserByEmail(e), 'account created without a UUID');
    const r2 = await register(e, strong());
    assert(r2.status === 200 && isUuidV7(AuthDb.findUserByEmail(e).publicId), JSON.stringify(r2));
  });
  await test('generator throws: registration -> 500, no row', async () => {
    const e = mail('genthrow');
    dbMod.__setPublicIdFactoryForTests(() => { throw new Error('synthetic generator outage'); });
    try { assert((await register(e, strong())).status === 500); } finally { dbMod.__setPublicIdFactoryForTests(null); }
    assert(!AuthDb.findUserByEmail(e));
  });
  await test('publicId collision: retried with a NEW UUID inside createUser; the existing account is untouched', async () => {
    const existing = AuthDb.findUserById(student.id).publicId;
    let n = 0;
    dbMod.__setPublicIdFactoryForTests(() => (++n === 1 ? existing : require('./lib/uuidv7').uuidv7()));
    let u; try { u = AuthDb.createUser({ fullName: 'Synthetic C', email: mail('coll'), passwordHash: 'scrypt$synthetic', role: 'STUDENT' }); } finally { dbMod.__setPublicIdFactoryForTests(null); }
    assert(n === 2 && isUuidV7(u.publicId) && u.publicId !== existing, `attempts ${n}`);
    assert(AuthDb.findUserById(student.id).publicId === existing);
    assert(q('SELECT COUNT(*) n FROM users WHERE publicId = ?', existing)[0].n === 1);
  });
  await test('persistent collision: fails after 3 attempts, nothing written', async () => {
    const existing = AuthDb.findUserById(student.id).publicId;
    const e = mail('coll3'); let n = 0;
    dbMod.__setPublicIdFactoryForTests(() => { n++; return existing; });
    let threw = false;
    try { AuthDb.createUser({ fullName: 'Synthetic C3', email: e, passwordHash: 'scrypt$synthetic', role: 'STUDENT' }); } catch { threw = true; } finally { dbMod.__setPublicIdFactoryForTests(null); }
    assert(threw && n === 3 && !AuthDb.findUserByEmail(e), `threw ${threw} attempts ${n}`);
  });
  await test('duplicate registration: second attempt refused (400), one row, publicId unchanged', async () => {
    const e = mail('dup');
    assert((await register(e, strong())).status === 200);
    const id1 = AuthDb.findUserByEmail(e).publicId;
    const r = await register(e, strong());
    assert(r.status === 400, JSON.stringify(r));
    assert(q('SELECT COUNT(*) n FROM users WHERE email = ?', e)[0].n === 1 && AuthDb.findUserByEmail(e).publicId === id1);
  });
  await test('bulk invitation import: a UUID failure rolls the WHOLE import back', async () => {
    const e1 = mail('bulk'); const e2 = mail('bulk'); let n = 0;
    dbMod.__setPublicIdFactoryForTests(() => (++n >= 3 ? 'broken' : require('./lib/uuidv7').uuidv7()));
    let threw = false;
    try { await inv.importStudentsWithInvitations([{ fullName: 'Bulk One', email: e1 }, { fullName: 'Bulk Two', email: e2 }], { id: 1 }); } catch { threw = true; } finally { dbMod.__setPublicIdFactoryForTests(null); }
    assert(threw && !AuthDb.findUserByEmail(e1) && !AuthDb.findUserByEmail(e2), `threw ${threw}`);
  });
  await test('no NULL publicId was created by any path in this store (no backfill needed, none performed)', async () => {
    assert(q('SELECT COUNT(*) n FROM users WHERE publicId IS NULL')[0].n === 0);
  });
  await test('store without the publicId column: development keeps working (legacy); production refuses account creation', async () => {
    const L = await freshStore('legacy', { lms01: false });
    const u = AuthDb.createUser({ fullName: 'Legacy', email: mail('legacy'), passwordHash: 'scrypt$synthetic', role: 'STUDENT' });
    assert(u.publicId === null && AuthDb.findUserById(u.id));
    const e = mail('legacy-prod');
    const prev = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
    let threw = false;
    try { AuthDb.createUser({ fullName: 'Legacy Prod', email: e, passwordHash: 'scrypt$synthetic', role: 'STUDENT' }); } catch (err) { threw = /publicId is missing/.test(err.message); } finally { process.env.NODE_ENV = prev; }
    assert(threw && !AuthDb.findUserByEmail(e), 'production created an account without the column');
    assert(fs.existsSync(L));
    useDb(S);
  });
  await test('the UUID test seam is refused in production', async () => {
    const prev = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
    let threw = false; try { dbMod.__setPublicIdFactoryForTests(() => 'x'); } catch { threw = true; } finally { process.env.NODE_ENV = prev; }
    assert(threw);
  });

  // ===========================================================================================
  console.log('\n5. First-time bootstrap closure: marker and restore record (route, offline tool, legacy CLI)');
  await test('bootstrap route: a restore record (no marker, no admin) closes first-time bootstrap (403)', async () => {
    const R = await freshStore('restored-route');
    fs.writeFileSync(path.join(path.dirname(R), 'RESTORED_FROM_BACKUP_tenq-20261209T000000Z-abcdef.json'), JSON.stringify({ kind: 'RESTORED_FROM_BACKUP' }));
    const r = await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', { headers: { 'x-setup-secret': process.env.SETUP_ADMIN_SECRET }, body: { fullName: 'Synthetic First', email: mail('boot'), password: strong() } })).then(json);
    assert(r.status === 403 && AuthDb.countAdmins() === 0, JSON.stringify(r));
    useDb(S);
  });
  await test('create-owner-admin: a restore record refuses first-time bootstrap but allows the audited recovery', async () => {
    const R = await freshStore('restored-tool');
    dbMod.closeSqliteDb();
    fs.writeFileSync(path.join(path.dirname(R), 'RESTORED_FROM_BACKUP_tenq-20261209T000000Z-abcdef.json'), JSON.stringify({ kind: 'RESTORED_FROM_BACKUP' }));
    const base = { db: R, email: 'owner.p44@test.invalid', fullName: 'Owner P44', operator: 'P44 Test', allowTestDomain: true, confirm: true };
    const a = createOwnerAdmin(base);
    assert(a.refused && /data restored from a backup/.test(a.reason), a.reason);
    const b = createOwnerAdmin({ ...base, recovery: true, incident: 'INC-P44-SYNTH' });
    assert(b.ok && b.applied && b.plan.mode === 'RECOVERY', b.reason);
    assert(fs.readdirSync(path.dirname(R)).some((f) => /^BOOTSTRAP_RECOVERY_/.test(f)), 'recovery record');
    useDb(S);
  });
  await test('assessMarker: absent / corrupt / inconsistent / consistent', async () => {
    const M = await freshStore('assess');
    const d = new DatabaseSync(M);
    try {
      assert(marker.assessMarker(M, d).state === 'absent');
      fs.writeFileSync(marker.markerPath(M), '{not json');
      assert(marker.assessMarker(M, d).state === 'corrupt');
      fs.writeFileSync(marker.markerPath(M), JSON.stringify({ kind: 'BOOTSTRAP_COMPLETED', at: new Date().toISOString(), userId: 999 }));
      assert(marker.assessMarker(M, d).state === 'inconsistent');
      const pid = require('./lib/uuidv7').uuidv7();
      const id = Number(d.prepare("INSERT INTO users (fullName, email, passwordHash, role, isActive, createdAt, updatedAt, publicId, adminRole) VALUES ('A', 'a.p44@test.invalid', 'x', 'ADMIN', 1, 'now', 'now', ?, 'SUPER_ADMIN')").run(pid).lastInsertRowid);
      const log = Number(d.prepare("INSERT INTO admin_activity_logs (userId, action, module, timestamp) VALUES (?, 'ROLE_ASSIGNED', 'ROLES', 'now')").run(id).lastInsertRowid);
      fs.writeFileSync(marker.markerPath(M), JSON.stringify({ kind: 'BOOTSTRAP_COMPLETED', at: new Date().toISOString(), userId: id, publicId: pid, auditLogId: log }));
      assert(marker.assessMarker(M, d).state === 'consistent');
      fs.writeFileSync(marker.markerPath(M), JSON.stringify({ kind: 'BOOTSTRAP_COMPLETED', at: new Date().toISOString(), userId: id, publicId: require('./lib/uuidv7').uuidv7(), auditLogId: log }));
      const s = marker.assessMarker(M, d);
      assert(s.state === 'inconsistent' && /publicId/.test(s.problems.join()), JSON.stringify(s));
    } finally { d.close(); }
    useDb(S);
  });

  console.log('\n6. Legacy CLI scripts/bootstrap-admin.js (development only)');
  const cli = (tree, args, env = {}) => spawnSync(process.execPath, [path.join(tree, 'scripts', 'bootstrap-admin.js'), ...args], { env: { ...process.env, SETUP_ADMIN_SECRET: 'p44-cli-' + crypto.randomBytes(12).toString('hex'), NODE_ENV: 'development', ...env }, encoding: 'utf8' });
  const mkTree = (name) => { const t = path.join(T, name); fs.mkdirSync(path.join(t, 'scripts'), { recursive: true }); fs.copyFileSync(path.join(__dirname, 'bootstrap-admin.js'), path.join(t, 'scripts', 'bootstrap-admin.js')); return t; };
  await test('refused in production', async () => {
    const t = mkTree('cli-prod');
    const r = cli(t, ['cli.p44@test.invalid', 'CLI', strong()], { NODE_ENV: 'production' });
    assert(r.status !== 0 && /development-only/.test(r.stderr) && !fs.existsSync(path.join(t, 'database')), r.stderr);
  });
  await test('a blocklisted password is refused with the generic message; nothing created', async () => {
    const t = mkTree('cli-block');
    const r = cli(t, ['cli.p44@test.invalid', 'CLI', BLOCKED], { PASSWORD_BLOCKLIST_FILE: BL });
    assert(r.status !== 0 && r.stderr.includes(policy.PASSWORD_NOT_ALLOWED_MESSAGE) && !fs.existsSync(path.join(t, 'database')), r.stderr);
    assert(!(r.stdout + r.stderr).includes(BLOCKED), 'password echoed');
  });
  await test('refused when the bootstrap marker or a restore record exists', async () => {
    for (const f of ['BOOTSTRAP_COMPLETED.json', 'RESTORED_FROM_BACKUP_tenq-20261209T000000Z-abcdef.json']) {
      const t = mkTree(`cli-closed-${f.slice(0, 8)}`);
      fs.mkdirSync(path.join(t, 'database')); fs.writeFileSync(path.join(t, 'database', f), '{}');
      const r = cli(t, ['cli.p44@test.invalid', 'CLI', strong()]);
      assert(r.status !== 0 && /permanently closed/.test(r.stderr) && !fs.existsSync(path.join(t, 'database', '10q_auth_dev.db')), r.stderr);
    }
  });
  await test('an existing database without users.publicId is refused (no silent schema change)', async () => {
    const t = mkTree('cli-legacy');
    fs.mkdirSync(path.join(t, 'database'));
    const d = new DatabaseSync(path.join(t, 'database', '10q_auth_dev.db'));
    d.exec("CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, fullName TEXT NOT NULL, email TEXT UNIQUE NOT NULL, mobileNumber TEXT, passwordHash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'STUDENT', targetExam TEXT, isActive INTEGER NOT NULL DEFAULT 1, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)");
    d.close();
    const r = cli(t, ['cli.p44@test.invalid', 'CLI', strong()]);
    assert(r.status !== 0 && /publicId is missing/.test(r.stderr), r.stderr);
  });
  await test('success on a fresh tree: SUPER_ADMIN with a UUIDv7 publicId; a second run (any admin) is refused', async () => {
    const t = mkTree('cli-ok');
    const r = cli(t, ['cli.p44@test.invalid', 'CLI', strong()], { PASSWORD_BLOCKLIST_FILE: BL });
    assert(r.status === 0, r.stderr || r.stdout);
    const d = new DatabaseSync(path.join(t, 'database', '10q_auth_dev.db'), { readOnly: true });
    try { const u = d.prepare("SELECT adminRole, publicId FROM users WHERE role = 'ADMIN'").get(); assert(u.adminRole === 'SUPER_ADMIN' && isUuidV7(u.publicId), JSON.stringify(u)); } finally { d.close(); }
    { const d2 = new DatabaseSync(path.join(t, 'database', '10q_auth_dev.db')); d2.exec("UPDATE users SET isActive = 0 WHERE role = 'ADMIN'"); d2.close(); }
    const again = cli(t, ['cli2.p44@test.invalid', 'CLI 2', strong()]);
    assert(again.status !== 0 && /already exists/.test(again.stderr), 'a deactivated admin must still close the bootstrap');
  });

  dbMod.closeSqliteDb();
})().catch((e) => { failed++; console.log(`  FAIL  harness: ${e && e.stack}`); }).finally(() => {
  const untouched = PROTECTED.map(sha).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository login databases are byte-identical after the run`);
  if (untouched) passed++; else failed++;
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
