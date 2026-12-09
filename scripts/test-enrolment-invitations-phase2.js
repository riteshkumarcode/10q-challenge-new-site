#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PHASE 2 FINALIZATION: enrolment corrections + student invitations
// Real route handlers (jiti), isolated SQLite / PGlite / JSON store / e-mail test outbox.
// The repository's data folders are hashed before and after and must be byte-identical.
// Usage: node scripts/test-enrolment-invitations-phase2.js
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');

function hashDir(dir) {
  if (!fs.existsSync(dir)) return 'missing';
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p)); }
  return h.digest('hex');
}

if (!process.argv.includes('--main')) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-enrol-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, ENROL_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.ENROL_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });

// Explicit fixture: every course in the sandbox store starts ACTIVE and un-archived. The
// development store has Course 1 archived on purpose (owner decision 2026-12-04); the suite
// archives inside the sandbox only.
{
  const cf = path.join(store, 'courses.json');
  const cs = JSON.parse(fs.readFileSync(cf, 'utf8')).map(({ archivedAt, archiveReason, ...c }) => ({ ...c, isActive: true }));
  fs.writeFileSync(cf, JSON.stringify(cs, null, 2));
}
process.chdir(work);
const OUTBOX = path.join(parent, 'outbox.jsonl');
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'enrol-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;
delete process.env.EMAIL_PROVIDER;

// jiti on Windows: one module instance per .ts file even when imported via different specifiers
// ('../commerce/db' vs '@/lib/commerce/db'), so every caller shares ONE PGlite instance
// (same technique as scripts/test-contact-enquiry-pg.js).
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
const load = (spec) => jiti.import(spec.startsWith('@/') ? spec : path.join(frontendDir, spec));
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const key = () => crypto.randomUUID();

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const { LearningProgressService } = await load('@/lib/learning/progress-service');
  const R = {
    corrections: await load('@/app/api/admin/enrollments/corrections/route'),
    review: await load('@/app/api/admin/enrollments/review/route'),
    enrollments: await load('@/app/api/admin/enrollments/route'),
    notices: await load('@/app/api/student/access-notices/route'),
    studentCourses: await load('@/app/api/student/courses/route'),
    importStudents: await load('@/app/api/admin/students/import/route'),
    invitations: await load('@/app/api/admin/students/invitations/route'),
    resend: await load('@/app/api/admin/students/[id]/invitation/route'),
    emailTest: await load('@/app/api/admin/settings/email-test/route'),
    accept: await load('@/app/api/auth/invitations/accept/route'),
    login: await load('@/app/api/auth/login/route'),
    exportData: await load('@/app/api/admin/data-transfer/export/route'),
  };

  const pw = await hashPassword('Enrol-Test-2026x');
  const stamp = Date.now().toString(36);
  const mkAdmin = (n, adminRole) => AuthDb.createUser({ fullName: n, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole, isActive: true });
  const mkStudent = (n) => AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
  const admins = { super: mkAdmin('super', 'SUPER_ADMIN'), academic: mkAdmin('academic', 'ACADEMIC_MANAGER'), finance: mkAdmin('finance', 'FINANCE_MANAGER'), support: mkAdmin('support', 'STUDENT_SUPPORT'), content: mkAdmin('content', 'CONTENT_MANAGER') };
  const tok = {};
  for (const [k, u] of Object.entries(admins)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
  const S = {}; for (const n of ['paid', 'legacy', 'partial', 'pending', 'charge', 'comp', 'other']) S[n] = mkStudent(n);
  for (const n of Object.keys(S)) tok[`s_${n}`] = (await session.createAuthSession(S[n], '127.0.0.1', 't')).token;

  const call = async (handler, url, { method = 'GET', body, token, params, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const res = params ? await handler(req, { params: Promise.resolve(params) }) : await handler(req);
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const correct = (body, token = tok.super) => call(R.corrections.POST, '/api/admin/enrollments/corrections', { method: 'POST', token, body });

  const db = await getCommerceDb();
  const courses = JSON.parse(fs.readFileSync(path.join(store, 'courses.json'), 'utf8'));
  const activeCourse = courses.find((c) => c.isActive !== false);
  const C = String(activeCourse.id);
  const C2 = String(courses.find((c) => c.isActive !== false && String(c.id) !== C).id);
  const seedPurchase = async (userId, courseId, amount, tag) => {
    const o = (await db.query(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status, tax_inclusive_amount) VALUES ($1,$2,$3,$4,0,$4,'Seed','seed@test.invalid','KA','PENDING_PAYMENT',$4) RETURNING id`, [`EI-${tag}-${stamp}`, userId, courseId, amount])).rows[0].id;
    const a = (await db.query(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status) VALUES ($1,$2,$3,'SUBMITTED_TO_GATEWAY') RETURNING id`, [o, `EITXN-${tag}-${stamp}`, amount])).rows[0].id;
    const s = (await db.query(`SELECT * FROM commerce.settle_payment_authoritative($1,$2,$3,$4,NOW(),'{}'::jsonb)`, [o, a, `eipay-${tag}-${stamp}`, amount])).rows[0];
    const e = (await db.query(`SELECT * FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2`, [userId, courseId])).rows[0];
    return { orderId: o, attemptId: a, settle: s, enrollmentId: e && e.id, paymentId: s.payment_id };
  };
  const refund = (orderId, paymentId, amount, status) => db.query(`INSERT INTO commerce.refunds (order_id, payment_id, refund_reference, amount, reason, status, initiated_by) VALUES ($1,$2,$3,$4,'Seeded refund',$5,1)`, [orderId, paymentId, `RF-${crypto.randomUUID().slice(0, 12)}`, amount, status]);
  const eligible = (u, c) => LearningProgressService.isStudentEligibleForCourse(u.id, Number(c));
  const P = {};

  console.log('\n1. Settlement pipeline: entitlement and duplicate callbacks');
  await test('migration 07 applied; ledger and notice tables exist; existing enrolment rows still valid', async () => {
    const m = (await db.query(`SELECT version FROM commerce.schema_migrations WHERE version = '07_enrolment_corrections'`)).rows;
    assert(m.length === 1, 'migration recorded');
    for (const t of ['commerce.enrollment_corrections', 'commerce.student_access_notices']) assert((await db.query(`SELECT to_regclass($1) t`, [t])).rows[0].t, t);
  });
  await test('verified settled payment = entitled (PROVISIONED, eligible)', async () => {
    P.paid = await seedPurchase(S.paid.id, C, 2500, 'paid');
    assert(P.paid.settle.success === true && P.paid.enrollmentId, JSON.stringify(P.paid.settle));
    assert(await eligible(S.paid, C), 'eligible');
  });
  await test('duplicate payment callback: no second payment and no second enrolment', async () => {
    const again = (await db.query(`SELECT * FROM commerce.settle_payment_authoritative($1,$2,$3,$4,NOW(),'{}'::jsonb)`, [P.paid.orderId, P.paid.attemptId, `eipay-paid-${stamp}`, 2500])).rows[0];
    const pays = (await db.query(`SELECT COUNT(*)::int c FROM commerce.payments WHERE order_id = $1`, [P.paid.orderId])).rows[0].c;
    const enr = (await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2`, [S.paid.id, C])).rows[0].c;
    assert(pays === 1 && enr === 1, `payments=${pays} enrolments=${enr} second=${JSON.stringify(again)}`);
  });
  await test('pending / failed payment = no entitlement', async () => {
    const o = (await db.query(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status) VALUES ($1,$2,$3,1000,0,1000,'Seed','s@test.invalid','KA','PENDING_PAYMENT') RETURNING id`, [`EI-pend-${stamp}`, S.other.id, C])).rows[0].id;
    await db.query(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status) VALUES ($1,$2,1000,'FAILED')`, [o, `EITXN-pend-${stamp}`]);
    assert(!(await eligible(S.other, C)), 'not eligible');
  });

  console.log('\n2. Historical quarantine (review only; access preserved)');
  await test('unverified historical enrolment keeps existing access and appears in the review queue with evidence', async () => {
    P.legacy = (await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state) VALUES (NULL,$1,$2,'UNVERIFIED_HISTORICAL','LEGACY_MIGRATION','ACTIVE') RETURNING id`, [S.legacy.id, C])).rows[0].id;
    assert(await eligible(S.legacy, C), 'existing historical access preserved');
    const r = await call(R.review.GET, '/api/admin/enrollments/review', { token: tok.finance });
    const row = (r.body.data || []).find((x) => x.enrollmentId === P.legacy);
    assert(r.status === 200 && row && row.accessPreserved && row.evidence.classification === 'NO_PAYMENT_EVIDENCE', JSON.stringify(r.body).slice(0, 300));
  });
  await test('review note is recorded and never changes access', async () => {
    const r = await correct({ action: 'REVIEW_NOTE', enrollmentId: P.legacy, reason: 'Checked legacy ledger; no receipt found yet.', idempotencyKey: key() });
    assert(r.status === 201, JSON.stringify(r.body));
    const e = (await db.query(`SELECT access_state FROM commerce.enrollments WHERE id = $1`, [P.legacy])).rows[0];
    assert(e.access_state === 'ACTIVE' && (await eligible(S.legacy, C)));
  });

  console.log('\n3. Complimentary access (Super Admin only, reason, immutable record, idempotent)');
  await test('non-Super-Admin roles cannot grant (403); nothing written', async () => {
    for (const t of ['academic', 'finance', 'support', 'content']) {
      const r = await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: C, reason: 'Scholarship winner 2026', idempotencyKey: key() }, tok[t]);
      assert(r.status === 403, `${t} -> ${r.status}`);
    }
    assert(!(await eligible(S.comp, C)), 'no access');
  });
  await test('missing / short reason rejected; missing idempotency key rejected', async () => {
    assert((await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: C, reason: 'short', idempotencyKey: key() })).status === 400);
    assert((await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: C, reason: 'Scholarship winner 2026' })).status === 400);
  });
  await test('Super Admin grant succeeds; student becomes eligible; course list says Complimentary', async () => {
    P.compKey = key();
    const r = await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: C, reason: 'Scholarship winner 2026 — board approval #17', idempotencyKey: P.compKey });
    assert(r.status === 201 && r.body.correction.newAccessState === 'ACTIVE', JSON.stringify(r.body));
    assert(await eligible(S.comp, C), 'eligible');
    const sc = await call(R.studentCourses.GET, '/api/student/courses', { token: tok.s_comp });
    assert(sc.text.includes('Enrolled (Complimentary)'), sc.text.slice(0, 300));
  });
  await test('duplicate request (same key) returns the original; same key + different payload = 409; second grant = 409', async () => {
    const dup = await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: C, reason: 'Scholarship winner 2026 — board approval #17', idempotencyKey: P.compKey });
    assert(dup.status === 200 && dup.body.duplicate === true, JSON.stringify(dup.body));
    const reuse = await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: C2, reason: 'Another reason entirely here', idempotencyKey: P.compKey });
    assert(reuse.status === 409 && reuse.body.code === 'IDEMPOTENCY_KEY_REUSED', JSON.stringify(reuse.body));
    const again = await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: C, reason: 'Scholarship winner 2026 — repeat', idempotencyKey: key() });
    assert(again.status === 409 && again.body.code === 'ENROLMENT_EXISTS', JSON.stringify(again.body));
    const n = (await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollments WHERE user_id = $1`, [S.comp.id])).rows[0].c;
    const k = (await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollment_corrections WHERE idempotency_key = $1`, [P.compKey])).rows[0].c;
    assert(n === 1 && k === 1, `enrolments=${n} corrections=${k}`);
  });
  await test('concurrent identical requests produce exactly one grant', async () => {
    const k = key();
    const body = { action: 'COMPLIMENTARY_GRANT', userId: S.other.id, courseId: C2, reason: 'Teacher account for content review', idempotencyKey: k };
    const [a, b] = await Promise.all([correct(body), correct(body)]);
    const statuses = [a.status, b.status].sort();
    const n = (await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2`, [S.other.id, C2])).rows[0].c;
    assert(n === 1 && statuses.includes(201), `statuses=${statuses} enrolments=${n}`);
  });
  await test('granting an existing paid enrolment or an unknown student/course is refused', async () => {
    assert((await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.paid.id, courseId: C, reason: 'Should not overwrite purchase', idempotencyKey: key() })).body.code === 'ENROLMENT_EXISTS');
    assert((await correct({ action: 'COMPLIMENTARY_GRANT', userId: 999999, courseId: C, reason: 'Unknown student account', idempotencyKey: key() })).status === 404);
    assert((await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.comp.id, courseId: '999999', reason: 'Unknown course identifier', idempotencyKey: key() })).status === 404);
  });

  console.log('\n4. Refunds: pending / partial preserve access; full confirmed refund revokes');
  await test('pending refund request: revoke refused, access preserved', async () => {
    P.pending = await seedPurchase(S.pending.id, C, 2000, 'pending');
    await refund(P.pending.orderId, P.pending.paymentId, 2000, 'REQUESTED');
    const r = await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: P.pending.enrollmentId, reason: 'Refund requested by student', idempotencyKey: key() });
    assert(r.status === 409 && r.body.code === 'REFUND_PENDING' && (await eligible(S.pending, C)), JSON.stringify(r.body));
  });
  await test('partial confirmed refund: revoke refused, access preserved', async () => {
    P.partial = await seedPurchase(S.partial.id, C, 2000, 'partial');
    await refund(P.partial.orderId, P.partial.paymentId, 500, 'CONFIRMED');
    const r = await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: P.partial.enrollmentId, reason: 'Partial refund processed', idempotencyKey: key() });
    assert(r.status === 409 && r.body.code === 'PARTIAL_REFUND' && (await eligible(S.partial, C)), JSON.stringify(r.body));
  });
  await test('no refund at all: revoke refused', async () => {
    const r = await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: P.paid.enrollmentId, reason: 'Attempting revoke without a refund', idempotencyKey: key() });
    assert(r.status === 409 && r.body.code === 'NO_CONFIRMED_REFUND' && (await eligible(S.paid, C)));
  });
  await test('full confirmed refund: access REVOKED, notice with reason/date/support, e-mail status tracked', async () => {
    await refund(P.partial.orderId, P.partial.paymentId, 1500, 'CONFIRMED');
    P.revokeKey = key();
    const r = await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: P.partial.enrollmentId, reason: 'Full refund of ₹2000 confirmed by PayU', idempotencyKey: P.revokeKey });
    assert(r.status === 200 && r.body.correction.newAccessState === 'REVOKED', JSON.stringify(r.body));
    assert(r.body.notice && r.body.notice.type === 'REVOKED' && r.body.notice.emailStatus === 'NOT_CONFIGURED', JSON.stringify(r.body.notice));
    assert(!(await eligible(S.partial, C)), 'access removed');
    const n = await call(R.notices.GET, '/api/student/access-notices', { token: tok.s_partial });
    const notice = n.body.data[0];
    assert(notice && notice.type === 'REVOKED' && notice.reason.includes('Full refund') && notice.effectiveAt && /contact/.test(notice.supportRoute), JSON.stringify(n.body));
  });
  await test('duplicate revoke request returns the original; a new revoke is refused (already revoked)', async () => {
    const d = await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: P.partial.enrollmentId, reason: 'Full refund of ₹2000 confirmed by PayU', idempotencyKey: P.revokeKey });
    assert(d.status === 200 && d.body.duplicate === true);
    assert((await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: P.partial.enrollmentId, reason: 'Full refund of ₹2000 confirmed by PayU', idempotencyKey: key() })).body.code === 'ALREADY_REVOKED');
    const notices = (await db.query(`SELECT COUNT(*)::int c FROM commerce.student_access_notices WHERE user_id = $1`, [S.partial.id])).rows[0].c;
    assert(notices === 1, `notices=${notices}`);
  });
  await test('duplicate settlement callback after revocation does not restore access', async () => {
    await db.query(`SELECT * FROM commerce.settle_payment_authoritative($1,$2,$3,$4,NOW(),'{}'::jsonb)`, [P.partial.orderId, P.partial.attemptId, `eipay-partial-${stamp}`, 2000]);
    const e = (await db.query(`SELECT access_state FROM commerce.enrollments WHERE id = $1`, [P.partial.enrollmentId])).rows[0];
    assert(e.access_state === 'REVOKED' && !(await eligible(S.partial, C)));
  });

  console.log('\n5. Confirmed chargeback suspends access pending investigation');
  await test('chargeback without a reference is refused; with a reference access is SUSPENDED and the student notified', async () => {
    P.charge = await seedPurchase(S.charge.id, C, 3000, 'charge');
    assert((await correct({ action: 'SUSPEND_CHARGEBACK', enrollmentId: P.charge.enrollmentId, reason: 'Chargeback raised by issuing bank', idempotencyKey: key() })).status === 400);
    const r = await correct({ action: 'SUSPEND_CHARGEBACK', enrollmentId: P.charge.enrollmentId, chargebackReference: 'CB-2026-00042', reason: 'Chargeback raised by issuing bank', idempotencyKey: key() });
    assert(r.status === 200 && r.body.correction.newAccessState === 'SUSPENDED', JSON.stringify(r.body));
    assert(!(await eligible(S.charge, C)));
    const c = (await db.query(`SELECT evidence FROM commerce.enrollment_corrections WHERE enrollment_id = $1 AND action = 'SUSPEND_CHARGEBACK'`, [P.charge.enrollmentId])).rows[0];
    assert(c.evidence.chargebackReference === 'CB-2026-00042');
  });
  await test('chargeback on a historical enrolment without payment is refused (access preserved)', async () => {
    const r = await correct({ action: 'SUSPEND_CHARGEBACK', enrollmentId: P.legacy, chargebackReference: 'CB-X-1', reason: 'Testing chargeback on legacy', idempotencyKey: key() });
    assert(r.status === 409 && r.body.code === 'NO_SETTLED_PAYMENT' && (await eligible(S.legacy, C)));
  });

  console.log('\n6. Isolation, immutability and audit');
  await test('students only ever see their own notices; marking another student\'s notice fails', async () => {
    const mine = await call(R.notices.GET, '/api/student/access-notices', { token: tok.s_charge });
    assert(mine.body.data.length === 1 && mine.body.data[0].type === 'SUSPENDED');
    const other = await call(R.notices.GET, '/api/student/access-notices', { token: tok.s_paid });
    assert(other.body.data.length === 0, 'no leakage');
    const r = await call(R.notices.PATCH, '/api/student/access-notices', { method: 'PATCH', token: tok.s_paid, body: { id: mine.body.data[0].id } });
    assert(r.status === 404);
  });
  await test('correction ledger is append-only and notice content immutable (database triggers)', async () => {
    let u = false, d = false, n = false;
    try { await db.query(`UPDATE commerce.enrollment_corrections SET reason = 'tampered reason text'`); } catch { u = true; }
    try { await db.query(`DELETE FROM commerce.enrollment_corrections`); } catch { d = true; }
    try { await db.query(`UPDATE commerce.student_access_notices SET reason = 'tampered reason text'`); } catch { n = true; }
    assert(u && d && n, `update=${u} delete=${d} notice=${n}`);
  });
  await test('every correction is in the admin audit log with result; history API lists them', async () => {
    const rows = AuthDb.getDb().prepare(`SELECT action, details FROM admin_activity_logs WHERE action LIKE 'ENROLMENT_%'`).all();
    const acts = new Set(rows.map((r) => r.action));
    for (const a of ['ENROLMENT_COMPLIMENTARY_GRANT', 'ENROLMENT_REVOKE_FULL_REFUND', 'ENROLMENT_SUSPEND_CHARGEBACK', 'ENROLMENT_REVIEW_NOTE']) assert(acts.has(a), a);
    assert(rows.some((r) => JSON.parse(r.details).result === 'REJECTED'), 'rejections audited');
    const h = await call(R.corrections.GET, '/api/admin/enrollments/corrections', { token: tok.support });
    assert(h.status === 200 && h.body.total >= 5, JSON.stringify(h.body).slice(0, 200));
    assert((await call(R.corrections.GET, '/api/admin/enrollments/corrections', { token: tok.content })).status === 403);
  });
  await test('read-only register still exports no write handlers', async () => {
    assert(!Object.keys(R.enrollments).some((k) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(k)));
  });

  console.log('\n7. Student import with invitations');
  const header = 'fullName,email,mobileNumber,targetExam';
  const imp = (csv, mode, token = tok.super) => call(R.importStudents.POST, '/api/admin/students/import', { method: 'POST', token, body: { csv, mode } });
  const outbox = () => (fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const tokenFor = (email) => { const m = outbox().filter((x) => x.to === email && /setup-password\?token=/.test(x.text)).pop(); return m ? decodeURIComponent(/token=([^\s]+)/.exec(m.text)[1]) : null; };
  const accept = (token, password) => call(R.accept.POST, '/api/auth/invitations/accept', { method: 'POST', body: { token, password }, headers: { origin: 'http://localhost:3000', 'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 200) + 1}` } });
  const loginAs = (email, password) => call(R.login.POST, '/api/auth/login', { method: 'POST', body: { email, password }, headers: { 'x-forwarded-for': `203.0.113.${Math.floor(Math.random() * 200) + 1}` } });
  const E = { a: `inv-a-${stamp}@example.com`, b: `inv-b-${stamp}@example.com`, fail: `inv-fail-${stamp}@example.com` };

  await test('import disabled while no e-mail provider is configured (503) — preview and commit', async () => {
    const g = await call(R.importStudents.GET, '/api/admin/students/import', { token: tok.super });
    assert(g.status === 200 && g.body.enabled === false, JSON.stringify(g.body));
    assert((await imp(`${header}\nA,${E.a},,`, 'preview')).status === 503);
  });
  Object.assign(process.env, { EMAIL_PROVIDER: 'test-outbox', EMAIL_FROM: 'no-reply@10qchallenge.in', EMAIL_TEST_OUTBOX: OUTBOX, EMAIL_TEST_FAIL_TO: E.fail });
  await test('configured but untested provider keeps import disabled; only Super Admin can send the test', async () => {
    assert((await imp(`${header}\nA,${E.a},,`, 'preview')).status === 503);
    assert((await call(R.emailTest.POST, '/api/admin/settings/email-test', { method: 'POST', token: tok.support, body: {} })).status === 403);
    const t = await call(R.emailTest.POST, '/api/admin/settings/email-test', { method: 'POST', token: tok.super, body: {} });
    assert(t.status === 200 && outbox().some((m) => m.to === admins.super.email), JSON.stringify(t.body));
    const g = await call(R.importStudents.GET, '/api/admin/students/import', { token: tok.super });
    assert(g.body.enabled === true);
  });
  await test('only Super Admin can import (support 403); invalid rows reported, nothing written', async () => {
    assert((await imp(`${header}\nA,${E.a},,`, 'preview', tok.support)).status === 403);
    const before = AuthDb.getDb().prepare("SELECT COUNT(*) c FROM users WHERE role = 'STUDENT'").get().c;
    const bad = await imp([header, `Valid Name,${E.a},,BITSAT`, 'X,not-an-email,,', `Dup,${E.a},,`, `Existing,${S.paid.email},,`].join('\n'), 'commit');
    assert(bad.status === 422 && bad.body.written === false && JSON.stringify([...new Set(bad.body.errors.map((e) => e.row))]) === JSON.stringify([2, 3, 4]), JSON.stringify(bad.body));
    assert(AuthDb.getDb().prepare("SELECT COUNT(*) c FROM users WHERE role = 'STUDENT'").get().c === before, 'nothing written');
    const cols = await imp('name,email\nA,b@c.de', 'preview');
    assert(cols.status === 400 && cols.body.columnErrors.missingRequiredColumns.includes('fullName'));
  });
  await test('valid import creates inactive accounts, sends invitations, tracks a delivery failure, grants no course access', async () => {
    const csv = [header, `Invitee A,${E.a},9876543210,BITSAT`, `Invitee B,${E.b},,COMEDK`, `Invitee Fail,${E.fail},,`].join('\n');
    assert((await imp(csv, 'preview')).body.success === true);
    const r = await imp(csv, 'commit');
    assert(r.status === 200 && r.body.createdCount === 3 && r.body.invitationsSent === 2 && r.body.invitationsFailed === 1, JSON.stringify(r.body));
    for (const e of Object.values(E)) {
      const u = AuthDb.findUserByEmail(e);
      assert(u && u.role === 'STUDENT' && u.isActive === false, `${e} inactive`);
      const n = (await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollments WHERE user_id = $1`, [u.id])).rows[0].c;
      assert(n === 0, 'no entitlement');
    }
    const failedList = await call(R.invitations.GET, '/api/admin/students/invitations?status=FAILED', { token: tok.support }); // read: support allowed
    assert(failedList.body.data.length === 1 && failedList.body.data[0].email === E.fail && failedList.body.data[0].deliveryError, JSON.stringify(failedList.body));
  });
  await test('tokens are stored only as hashes and never appear in the database, audit log or API responses', async () => {
    const t = tokenFor(E.a);
    assert(t && t.length >= 40, 'token delivered by e-mail');
    const dbFile = fs.readFileSync(process.env.TEST_SQLITE_PATH);
    assert(!dbFile.includes(Buffer.from(t)), 'raw token in SQLite file');
    const rows = AuthDb.getDb().prepare('SELECT tokenHash FROM student_invitations').all();
    assert(rows.some((r) => r.tokenHash === crypto.createHash('sha256').update(t).digest('hex')));
    const logs = AuthDb.getDb().prepare('SELECT details FROM admin_activity_logs').all().map((r) => r.details || '').join('\n');
    assert(!logs.includes(t), 'token in audit log');
    const list = await call(R.invitations.GET, '/api/admin/students/invitations', { token: tok.super });
    assert(!list.text.includes(t) && !/tokenHash/.test(list.text), 'token in API');
  });
  await test('cannot log in before setting a password', async () => {
    const r = await loginAs(E.a, 'Whatever-2026x');
    assert(r.status === 401, `login -> ${r.status}`);
  });
  await test('accept: wrong token and weak password refused; valid token activates; token is single-use', async () => {
    assert((await accept('x'.repeat(43), 'Strong-Pass-2026')).status === 400);
    const t = tokenFor(E.a);
    assert((await accept(t, 'weak')).status === 400);
    const ok = await accept(t, 'Strong-Pass-2026');
    assert(ok.status === 200, JSON.stringify(ok.body));
    assert(AuthDb.findUserByEmail(E.a).isActive === true);
    assert((await loginAs(E.a, 'Strong-Pass-2026')).status === 200, 'login works');
    assert((await accept(t, 'Another-Pass-2026')).status === 400, 'reuse refused');
  });
  await test('expired token (older than 24 h) is refused', async () => {
    const t = tokenFor(E.b);
    AuthDb.getDb().prepare('UPDATE student_invitations SET expiresAt = ? WHERE tokenHash = ?').run(new Date(Date.now() - 1000).toISOString(), crypto.createHash('sha256').update(t).digest('hex'));
    assert((await accept(t, 'Strong-Pass-2026')).status === 400);
    assert(AuthDb.findUserByEmail(E.b).isActive === false);
  });
  await test('resend: new token works, old token is dead, audited; accepted students and other roles refused', async () => {
    const u = AuthDb.findUserByEmail(E.b);
    const old = tokenFor(E.b);
    assert((await call(R.resend.POST, `/api/admin/students/${u.id}/invitation`, { method: 'POST', token: tok.support, params: { id: String(u.id) }, body: {} })).status === 403, 'resend is Super Admin only');
    const r = await call(R.resend.POST, `/api/admin/students/${u.id}/invitation`, { method: 'POST', token: tok.super, params: { id: String(u.id) }, body: {} });
    assert(r.status === 200 && r.body.delivered === true, JSON.stringify(r.body));
    const fresh = tokenFor(E.b);
    assert(fresh && fresh !== old);
    assert((await accept(old, 'Strong-Pass-2026')).status === 400, 'old token dead');
    assert((await accept(fresh, 'Strong-Pass-2026')).status === 200, 'new token works');
    const a = AuthDb.findUserByEmail(E.a);
    assert((await call(R.resend.POST, `/api/admin/students/${a.id}/invitation`, { method: 'POST', token: tok.super, params: { id: String(a.id) }, body: {} })).status === 409);
    assert((await call(R.resend.POST, `/api/admin/students/${a.id}/invitation`, { method: 'POST', token: tok.content, params: { id: String(a.id) }, body: {} })).status === 403);
    const audit = AuthDb.getDb().prepare("SELECT details FROM admin_activity_logs WHERE action = 'RESEND_INVITATION'").all();
    assert(audit.length >= 2 && !audit.some((x) => x.details.includes(fresh)), 'audited without token');
  });
  await test('failed delivery can be resent after the address is fixed (delivery status updates)', async () => {
    delete process.env.EMAIL_TEST_FAIL_TO;
    const u = AuthDb.findUserByEmail(E.fail);
    const r = await call(R.resend.POST, `/api/admin/students/${u.id}/invitation`, { method: 'POST', token: tok.super, params: { id: String(u.id) }, body: {} });
    assert(r.status === 200 && r.body.delivered === true);
    const l = await call(R.invitations.GET, '/api/admin/students/invitations?status=FAILED', { token: tok.super });
    assert(!l.body.data.some((x) => x.email === E.fail));
  });
  await test('student export still works and contains no password or token data', async () => {
    const r = await call(R.exportData.GET, '/api/admin/data-transfer/export?dataset=students', { token: tok.support });
    assert(r.status === 200 && r.text.includes(E.a) && !/INVITATION_PENDING|scrypt|tokenHash/.test(r.text));
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
