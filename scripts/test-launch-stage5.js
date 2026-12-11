#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE: Stage 5 launch readiness (2026-12-12)
//   A. One-time owner bootstrap on the existing account (scripts/owner-bootstrap-existing-account.js)
//      and the setup-link password step (no e-mail verification is claimed).
//   B. Sandbox checkout closed to the public in production builds (PAYU_SANDBOX_TEST_EMAILS).
//   C. Owner Test Enrollment (OWNER_TEST): Super Admin only, no order/payment/invoice, classroom
//      access, distinguishable, revocable, audited, excluded from business figures.
//   D. /llms.txt content, and the backup tool now captures database/INITIALIZATION_COMPLETED.json.
// Isolated: temp SQLite + PGlite + a temp copy of the data store. Repository data is never touched.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const repoRoot = path.join(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');

function hashDir(dir) {
  if (!fs.existsSync(dir)) return 'missing';
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p)); }
  return h.digest('hex');
}

if (!process.argv.includes('--main')) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-stage5-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(repoRoot, 'database'), path.join(frontendDir, 'database')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, S5_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders and databases are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.S5_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
{ // Fixtures: an inactive (not on sale) course and an archived course, cloned from course 2.
  const cf = path.join(store, 'courses.json');
  const base = JSON.parse(fs.readFileSync(cf, 'utf8'));
  const tpl = base.find((c) => String(c.id) === '2') || base[0];
  const clean = { archivedAt: undefined, archiveReason: undefined, expiryDate: undefined, status: undefined };
  fs.writeFileSync(cf, JSON.stringify([...base,
    { ...tpl, ...clean, id: 9301, title: 'S5 Inactive Course', slug: 's5-inactive-course-9301', isActive: false },
    { ...tpl, ...clean, id: 9302, title: 'S5 Archived Course', slug: 's5-archived-course-9302', isActive: false, archivedAt: '2026-12-01T00:00:00.000Z' },
    { ...tpl, ...clean, id: 9303, title: 'S5 Active Course', slug: 's5-active-course-9303', isActive: true },
  ], null, 2));
}
process.chdir(work);
const authDb = path.join(parent, 'auth.db');
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: authDb, DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 's5-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'https://10qchallenge.tech', APP_URL: 'https://10qchallenge.tech',
  PAYU_ENV: 'sandbox',
});
delete process.env.DATABASE_URL;
for (const k of Object.keys(process.env)) if (/^(EMAIL_|SMTP_)/.test(k) || k === 'PAYU_SANDBOX_TEST_EMAILS') delete process.env[k];

{ // jiti on Windows: one module instance per .ts file (same shim as the other suites).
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
const load = (spec) => jiti.import(spec.startsWith('@/') ? spec : path.join(frontendDir, spec));
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const bootstrap = require('./owner-bootstrap-existing-account.js');

(async () => {
  const { AuthDb, closeSqliteDb } = await load('@/lib/auth/database');
  AuthDb.countAdmins();
  closeSqliteDb();
  { const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(authDb); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); }
  const mig = spawnSync(process.execPath, [path.join(__dirname, 'migrate-auth-lms.js'), '--db', authDb, '--apply', '--backup-dir', path.join(parent, 'auth-bk')], { encoding: 'utf8' });
  if (mig.status !== 0) { console.error('lms_01 migration failed:', mig.stderr || mig.stdout); process.exit(1); }

  const { NextRequest } = await load('node_modules/next/server.js');
  const { hashPassword } = await load('@/lib/auth/password');
  const session = await load('@/lib/auth/session');
  const R = {
    login: await load('@/app/api/auth/login/route'),
    resetConfirm: await load('@/app/api/auth/password-reset/confirm/route'),
    corrections: await load('@/app/api/admin/enrollments/corrections/route'),
    createOrder: await load('@/app/api/checkout/create-order/route'),
  };
  const call = async (handler, url, { method = 'POST', body, token } = {}) => {
    const h = new Headers({ origin: 'https://10qchallenge.tech' });
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`https://10qchallenge.tech${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const sql = () => { const { DatabaseSync } = require('node:sqlite'); return new DatabaseSync(authDb); };
  const stamp = Date.now().toString(36);
  const ownerEmail = `owner-${stamp}@example.com`;
  const OLD_PW = 'Owner-Old-Password-2026x!';
  const owner = AuthDb.createUser({ fullName: 'Owner Person', email: ownerEmail, passwordHash: await hashPassword(OLD_PW), role: 'STUDENT', isActive: true });
  const ownerSession = (await session.createAuthSession(AuthDb.findUserById(owner.id), '127.0.0.1', 't')).token;
  closeSqliteDb();
  const base = { db: authDb, 'user-id': String(owner.id), email: ownerEmail, operator: 'Stage5 Operator', 'identity-reference': 'owner present on SSH session 2026-12-12', 'link-base': 'https://10qchallenge.tech' };

  console.log('--- A. owner bootstrap on the existing account ---');
  await test('A1 dry run plans the promotion and writes nothing', async () => {
    const before = fs.readFileSync(authDb);
    const r = bootstrap.run({ ...base });
    assert(r.ok && r.applied === false && r.plan.mode === 'PROMOTE_EXISTING_ACCOUNT', JSON.stringify(r));
    assert(Buffer.compare(before, fs.readFileSync(authDb)) === 0, 'database changed');
    assert(!r.setupLink, 'a dry run must not issue a link');
  });
  await test('A2 refusals: wrong e-mail, missing identity reference, bad ttl, http link base, -wal present', async () => {
    assert(bootstrap.run({ ...base, email: 'other@example.com', confirm: true }).refused, 'wrong e-mail accepted');
    assert(bootstrap.run({ ...base, 'identity-reference': '', confirm: true }).refused, 'missing identity accepted');
    assert(bootstrap.run({ ...base, 'ttl-minutes': '600', confirm: true }).refused, 'ttl 600 accepted');
    assert(bootstrap.run({ ...base, 'link-base': 'http://10qchallenge.tech', confirm: true }).refused, 'http link accepted');
    fs.writeFileSync(authDb + '-wal', '');
    const w = bootstrap.run({ ...base, confirm: true });
    fs.unlinkSync(authDb + '-wal');
    assert(w.refused && /wal/.test(w.reason), 'wal not detected');
  });
  let link = '';
  await test('A3 --confirm promotes to Super Admin, blocks the old password, revokes sessions, writes audit row and marker', async () => {
    const r = bootstrap.run({ ...base, confirm: true });
    assert(r.ok && r.applied, JSON.stringify(r));
    link = r.setupLink;
    assert(/^https:\/\/10qchallenge\.tech\/reset-password\?token=[A-Za-z0-9_-]{40,}$/.test(link), 'link format');
    const d = sql();
    const u = d.prepare('SELECT role, adminRole, credentialStatus, credentialStatusReason, emailVerifiedAt, passwordHash FROM users WHERE id = ?').get(owner.id);
    assert(u.role === 'ADMIN' && u.adminRole === 'SUPER_ADMIN' && u.credentialStatus === 'RESET_REQUIRED', JSON.stringify({ ...u, passwordHash: '-' }));
    assert(u.passwordHash.startsWith('CREDENTIAL_REVOKED$'), 'old password hash not neutralised');
    assert(u.emailVerifiedAt === null, 'e-mail must stay unverified');
    const s = d.prepare('SELECT COUNT(*) AS c FROM user_sessions WHERE userId = ? AND isRevoked = 0').get(owner.id).c;
    assert(Number(s) === 0, 'open session not revoked');
    const tok = d.prepare('SELECT tokenHash FROM password_reset_tokens WHERE userId = ? AND usedAt IS NULL AND revokedAt IS NULL').all(owner.id);
    const raw = decodeURIComponent(link.split('token=')[1]);
    assert(tok.length === 1 && tok[0].tokenHash === crypto.createHash('sha256').update(raw).digest('hex'), 'only the token hash is stored');
    const a = d.prepare("SELECT details FROM admin_activity_logs WHERE action = 'OWNER_BOOTSTRAP_EXISTING_ACCOUNT'").all();
    assert(a.length === 1 && !a[0].details.includes(raw) && JSON.parse(a[0].details).identityReference, 'audit row (without the token)');
    d.close();
    const marker = JSON.parse(fs.readFileSync(path.join(path.dirname(authDb), 'BOOTSTRAP_COMPLETED.json'), 'utf8'));
    assert(marker.userId === owner.id && !JSON.stringify(marker).includes(ownerEmail), 'marker without e-mail');
  });
  await test('A4 a second bootstrap is refused (administrator exists, marker present)', async () => {
    const r = bootstrap.run({ ...base, confirm: true });
    assert(r.refused && /administrator/.test(r.reason), JSON.stringify(r));
  });
  await test('A5 the old password and the old session no longer work', async () => {
    const r = await call(R.login.POST, '/api/auth/login', { body: { email: ownerEmail, password: OLD_PW } });
    assert(r.status === 401 || r.status === 403, `login status ${r.status}`);
    const v = await session.validateSessionAndUser(ownerSession);
    assert(!v || !v.valid, 'old session still valid');
  });
  const token = () => decodeURIComponent(link.split('token=')[1]);
  await test('A6 a weak password is refused by the normal policy and the link stays usable', async () => {
    const r = await call(R.resetConfirm.POST, '/api/auth/password-reset/confirm', { body: { token: token(), password: 'short' } });
    assert(r.status === 400 || r.status === 422, `status ${r.status}`);
  });
  const NEW_PW = 'Owner-Strong-Setup-2026x!' + stamp;
  await test('A7 a strong password completes setup: status cleared, e-mail NOT marked verified, audited as OWNER_BOOTSTRAP_PASSWORD_SET', async () => {
    const r = await call(R.resetConfirm.POST, '/api/auth/password-reset/confirm', { body: { token: token(), password: NEW_PW } });
    assert(r.status === 200 && r.body.success, r.text.slice(0, 200));
    const d = sql();
    const u = d.prepare('SELECT credentialStatus, emailVerifiedAt, role, adminRole FROM users WHERE id = ?').get(owner.id);
    assert(u.credentialStatus === null && u.emailVerifiedAt === null && u.adminRole === 'SUPER_ADMIN', JSON.stringify(u));
    assert(d.prepare("SELECT COUNT(*) AS c FROM admin_activity_logs WHERE action = 'OWNER_BOOTSTRAP_PASSWORD_SET'").get().c === 1, 'audit row');
    d.close();
  });
  await test('A8 the setup link is single-use', async () => {
    const r = await call(R.resetConfirm.POST, '/api/auth/password-reset/confirm', { body: { token: token(), password: NEW_PW + 'b' } });
    assert(r.status === 400, `status ${r.status}`);
  });
  let superToken = '';
  await test('A9 the owner signs in with the new password as Super Admin', async () => {
    const r = await call(R.login.POST, '/api/auth/login', { body: { email: ownerEmail, password: NEW_PW } });
    assert(r.status === 200, `login ${r.status} ${r.text.slice(0, 160)}`);
    superToken = (await session.createAuthSession(AuthDb.findUserById(owner.id), '127.0.0.1', 't')).token;
    const v = await session.validateSessionAndUser(superToken);
    assert(v && v.valid && v.user.adminRole === 'SUPER_ADMIN', 'session is Super Admin');
  });
  await test('A10 reissue is refused once setup is complete', async () => {
    closeSqliteDb();
    const r = bootstrap.run({ ...base, reissue: true, confirm: true });
    assert(r.refused, JSON.stringify(r));
  });
  await test('A11 regression: a normal e-mailed reset still marks the e-mail verified', async () => {
    const pr = await load('@/lib/auth/password-reset');
    const s = AuthDb.createUser({ fullName: 'Normal Student', email: `normal-${stamp}@example.com`, passwordHash: await hashPassword('Normal-Old-2026x!'), role: 'STUDENT', isActive: true });
    const t = pr.issuePasswordResetToken(s.id);
    const r = pr.resetPasswordWithToken(t, await hashPassword('Normal-New-Strong-2026x!'));
    assert(r.ok && !r.ownerBootstrap, JSON.stringify(r));
    const u = AuthDb.getDb().prepare('SELECT emailVerifiedAt FROM users WHERE id = ?').get(s.id);
    assert(!!u.emailVerifiedAt, 'normal reset should verify');
  });

  console.log('--- B. sandbox checkout closed to the public in production builds ---');
  const { sandboxCheckoutAllowed } = await load('@/lib/commerce/payu');
  await test('B1 production + sandbox: closed by default, open only for listed test accounts (case-insensitive)', async () => {
    const env = { NODE_ENV: 'production', PAYU_ENV: 'sandbox' };
    assert(sandboxCheckoutAllowed('student@example.com', env) === false, 'open by default');
    assert(sandboxCheckoutAllowed('', { ...env, PAYU_SANDBOX_TEST_EMAILS: '' }) === false, 'empty email');
    const listed = { ...env, PAYU_SANDBOX_TEST_EMAILS: ' Tester@Example.com , other@example.com' };
    assert(sandboxCheckoutAllowed('tester@example.com', listed) === true, 'listed account refused');
    assert(sandboxCheckoutAllowed('student@example.com', listed) === false, 'unlisted account allowed');
  });
  await test('B2 live mode and non-production builds are unaffected', async () => {
    assert(sandboxCheckoutAllowed('x@example.com', { NODE_ENV: 'production', PAYU_ENV: 'production' }) === true, 'live blocked');
    assert(sandboxCheckoutAllowed('x@example.com', { NODE_ENV: 'test', PAYU_ENV: 'sandbox' }) === true, 'tests blocked');
  });
  let studentToken = '';
  let student;
  await test('B3 create-order on a production build refuses an unlisted student with PAYMENTS_NOT_OPEN and creates no order', async () => {
    student = AuthDb.createUser({ fullName: 'Test Student', email: `test-student-${stamp}@example.com`, passwordHash: await hashPassword('Test-Student-2026x!'), role: 'STUDENT', isActive: true });
    studentToken = (await session.createAuthSession(AuthDb.findUserById(student.id), '127.0.0.1', 't')).token;
    const { getCommerceDb } = await load('@/lib/commerce/db');
    const db = await getCommerceDb();
    const before = Number((await db.query('SELECT COUNT(*)::int AS n FROM commerce.orders')).rows[0].n);
    process.env.NODE_ENV = 'production';
    let r;
    try { r = await call(R.createOrder.POST, '/api/checkout/create-order', { token: studentToken, body: { courseId: '9303', billingFullName: 'Test Student', billingEmail: student.email, billingStateCode: 'MP' } }); }
    finally { process.env.NODE_ENV = 'test'; }
    assert(r.status === 503 && r.body.error === 'PAYMENTS_NOT_OPEN' && /not open yet/.test(r.body.message), `${r.status} ${r.text.slice(0, 200)}`);
    const after = Number((await db.query('SELECT COUNT(*)::int AS n FROM commerce.orders')).rows[0].n);
    assert(after === before, 'an order was created');
  });

  console.log('--- C. owner Test Enrollment ---');
  const C = await load('@/lib/admin/enrolment-corrections');
  const { LearningProgressService } = await load('@/lib/learning/progress-service');
  const { getStudentCoursesData } = await load('@/lib/db/student-courses');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const db = await getCommerceDb();
  const superActor = { id: owner.id, email: ownerEmail, adminRole: 'SUPER_ADMIN' };
  const key = () => 'k' + crypto.randomBytes(12).toString('hex');
  const counts = async () => {
    const q = async (t) => Number((await db.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n);
    return { orders: await q('commerce.orders'), payments: await q('commerce.payments'), invoices: await q('commerce.invoices') };
  };
  const before = await counts();
  let testEnrolmentId = '';
  await test('C1 migration applied: OWNER_TEST source and actions allowed, marker view present', async () => {
    const v = (await db.query("SELECT to_regclass('commerce.owner_test_enrollments') AS v")).rows[0].v;
    assert(v, 'view missing');
  });
  await test('C2 only a Super Admin can give test access; reason and key are required', async () => {
    const a = await C.grantTestEnrolment({ id: 99, email: 'x', adminRole: 'ACADEMIC_MANAGER' }, { userId: student.id, courseId: '9301', reason: 'Owner testing the classroom', idempotencyKey: key() });
    assert(!a.ok && a.code === 'SUPER_ADMIN_ONLY', JSON.stringify(a));
    const b = await C.grantTestEnrolment(superActor, { userId: student.id, courseId: '9301', reason: 'short', idempotencyKey: key() });
    assert(!b.ok && b.code === 'REASON_REQUIRED', JSON.stringify(b));
  });
  await test('C3 refused for an archived course and for a non-student account', async () => {
    const a = await C.grantTestEnrolment(superActor, { userId: student.id, courseId: '9302', reason: 'Owner testing the classroom', idempotencyKey: key() });
    assert(!a.ok && a.code === 'COURSE_ARCHIVED', JSON.stringify(a));
    const b = await C.grantTestEnrolment(superActor, { userId: owner.id, courseId: '9301', reason: 'Owner testing the classroom', idempotencyKey: key() });
    assert(!b.ok && b.code === 'STUDENT_NOT_FOUND', JSON.stringify(b));
  });
  await test('C4 Super Admin gives test access to an INACTIVE course through the audited route', async () => {
    const r = await call(R.corrections.POST, '/api/admin/enrollments/corrections', { token: superToken, body: { action: 'TEST_ENROLMENT_GRANT', userId: student.id, courseId: '9301', reason: 'Owner testing the classroom before launch', idempotencyKey: key() } });
    assert(r.status === 201 && r.body.success, `${r.status} ${r.text.slice(0, 200)}`);
    testEnrolmentId = r.body.correction.enrollmentId;
    const e = (await db.query('SELECT * FROM commerce.enrollments WHERE id = $1', [testEnrolmentId])).rows[0];
    assert(e.enrollment_source === 'OWNER_TEST' && e.settlement_status === 'NOT_APPLICABLE' && e.order_id === null && e.access_state === 'ACTIVE', JSON.stringify(e));
    assert(e.provenance_metadata && e.provenance_metadata.testEnrolment === true, 'provenance marks test');
    const audit = AuthDb.getDb().prepare("SELECT details FROM admin_activity_logs WHERE action = 'ENROLMENT_TEST_ENROLMENT_GRANT'").all();
    const det = audit.length === 1 ? JSON.parse(audit[0].details) : null;
    assert(det && det.extra && det.extra.testEnrolment === true && det.result === 'SUCCESS', 'audit row: ' + (audit[0] && audit[0].details).slice(0, 300));
  });
  await test('C5 no order, payment or invoice was created', async () => {
    const now = await counts();
    assert(JSON.stringify(now) === JSON.stringify(before), `${JSON.stringify(before)} -> ${JSON.stringify(now)}`);
  });
  await test('C6 the test account can open the classroom and sees "Test access (no payment)"', async () => {
    assert(await LearningProgressService.isStudentEligibleForCourse(student.id, 9301), 'not eligible');
    const d = await getStudentCoursesData(student.id);
    const c = d.courses.find((x) => x.courseId === '9301');
    assert(c && c.statusLabel === 'Test access (no payment)' && c.statusCategory === 'ACTIVE', JSON.stringify(c));
  });
  await test('C7 checkout for the same course is refused as already enrolled', async () => {
    const { assertCheckoutAllowed } = await load('@/lib/commerce/entitlement-policy');
    let code = '';
    try { await assertCheckoutAllowed(student.id, '9301'); } catch (e) { code = e.code; }
    assert(code === 'ALREADY_ENROLLED', code);
  });
  await test('C8 duplicate request (same key) returns the original result; a second grant is refused', async () => {
    const k = key();
    const a = await C.grantTestEnrolment(superActor, { userId: student.id, courseId: '9303', reason: 'Owner testing an active course', idempotencyKey: k });
    const b = await C.grantTestEnrolment(superActor, { userId: student.id, courseId: '9303', reason: 'Owner testing an active course', idempotencyKey: k });
    assert(a.ok && b.ok && b.duplicate && a.correction.id === b.correction.id, 'idempotency');
    const c = await C.grantTestEnrolment(superActor, { userId: student.id, courseId: '9303', reason: 'Owner testing an active course', idempotencyKey: key() });
    assert(!c.ok && c.code === 'ENROLMENT_EXISTS', JSON.stringify(c));
  });
  await test('C9 business figures (operations summary) exclude test enrolments', async () => {
    const { enrolmentSummary } = await load('@/lib/admin/operations-summary');
    const s = await enrolmentSummary();
    const data = s && (s.data || s);
    const active = (data.activeByCourse || []).reduce((n, x) => n + x.active, 0);
    assert(active === 0, JSON.stringify(data.activeByCourse));
  });
  await test('C10 revoke applies only to test enrolments; revoked test access closes the classroom; record kept', async () => {
    const comp = await C.grantComplimentary(superActor, { userId: student.id, courseId: '2', reason: 'Complimentary for revoke-guard test', idempotencyKey: key() });
    if (comp.ok) {
      const x = await C.revokeTestEnrolment(superActor, { enrollmentId: comp.correction.enrollment_id, reason: 'Must not revoke a real grant', idempotencyKey: key() });
      assert(!x.ok && x.code === 'NOT_TEST_ENROLMENT', JSON.stringify(x));
    }
    const r = await call(R.corrections.POST, '/api/admin/enrollments/corrections', { token: superToken, body: { action: 'TEST_ENROLMENT_REVOKE', enrollmentId: testEnrolmentId, reason: 'Owner finished testing', idempotencyKey: key() } });
    assert(r.status === 200 && r.body.correction.newAccessState === 'REVOKED', `${r.status} ${r.text.slice(0, 200)}`);
    assert(!(await LearningProgressService.isStudentEligibleForCourse(student.id, 9301)), 'still eligible');
    const e = (await db.query('SELECT access_state FROM commerce.enrollments WHERE id = $1', [testEnrolmentId])).rows[0];
    assert(e.access_state === 'REVOKED', 'record kept as REVOKED');
    const n = (await db.query("SELECT COUNT(*)::int AS n FROM commerce.student_access_notices WHERE user_id = $1 AND course_id = '9301'", [student.id])).rows[0].n;
    assert(Number(n) === 0, 'no student notice for test access');
  });
  await test('C11 a student cannot use the Test Enrollment route', async () => {
    const r = await call(R.corrections.POST, '/api/admin/enrollments/corrections', { token: studentToken, body: { action: 'TEST_ENROLMENT_GRANT', userId: student.id, courseId: '9303', reason: 'Trying to self-enrol for free', idempotencyKey: key() } });
    assert(r.status === 401 || r.status === 403, `status ${r.status}`);
  });

  console.log('--- D. llms.txt and backup capture ---');
  await test('D1 llms.txt lists only public products, no admin/student/API paths, no inactive course', async () => {
    const { buildLlmsTxt } = await load('@/lib/site/llms');
    const t = buildLlmsTxt();
    assert(t.startsWith('# 10Q Challenge\n') && t.includes('\n> '), 'llms.txt header');
    assert(!/\/admin|\/student\/|\/api\//.test(t), 'internal path exposed');
    assert(!t.includes('S5 Inactive Course') && !t.includes('S5 Archived Course'), 'inactive/archived course listed');
    assert(t.includes('https://10qchallenge.tech/test-series'), 'test series link');
  });
  await test('D2 backup tool classifies database/INITIALIZATION_COMPLETED.json as captured (init-marker), not unsupported', async () => {
    const b = require('./backup/tenq-backup.js');
    assert(b.classify('database/INITIALIZATION_COMPLETED.json') === 'init-marker', b.classify('database/INITIALIZATION_COMPLETED.json'));
    assert(b.GROUPS.identity.includes('init-marker'), 'restore group');
    assert(b.classify('database/something-else.bin') === 'unsupported', 'other files still unsupported');
    assert(b.classify('database/10q_auth_dev.db') === 'sqlite', 'sqlite');
  });
  await test('D3 backup tool knows every migration the application registers (verify would otherwise refuse new backups)', async () => {
    const b = require('./backup/tenq-backup.js');
    const reg = (await db.query('SELECT version FROM commerce.schema_migrations ORDER BY version')).rows.map((r) => r.version);
    assert(JSON.stringify(reg) === JSON.stringify(b.KNOWN_MIGRATIONS), `${JSON.stringify(reg)} vs ${JSON.stringify(b.KNOWN_MIGRATIONS)}`);
  });

  console.log(`Stage 5 launch: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
