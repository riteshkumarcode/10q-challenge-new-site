#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — owner-approved business rules (2026-12-04) + staff-attempt exclusion
//   Rule 1  new verified purchase after revocation -> NEW enrolment; revoked row untouched
//   Rule 2  unresolved chargeback keeps access suspended (a payment never lifts it)
//   Rule 3  chargeback won -> Super Admin reinstates after verification
//   C2      chargeback lost -> Super Admin revokes
//   Rule 4/5 full confirmed refund revokes; partial / pending preserve (regression)
//   A3      (supersedes Rule 6, owner decision 2026-12-04) an order for a course archived after
//           ordering is cancelled; its verified payment is recorded (RECEIVED_LATE), no access
//   Rule 7  new checkout for an archived course is blocked
//   Rule 8  complimentary access: Super Admin only, reason, audit
//   R1 / R3 checkout blocked while access is current or suspended
//   Staff   ADMIN attempts excluded from student statistics; attempts preserved unchanged
// Real route handlers (jiti); isolated SQLite / PGlite / JSON store in a temp directory.
// The repository's data folders are hashed before and after and must be byte-identical.
// ==============================================================================
const path = require('path');
const { markVerified } = require('./lib/verified-test-students');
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-entitle-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, ENTITLE_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.ENTITLE_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
const OUTBOX = path.join(parent, 'outbox.jsonl');
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'entitle-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;
delete process.env.EMAIL_PROVIDER;
// Optional REAL PostgreSQL mode (disposable database only):
//   ENTITLE_PG_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/entitle_<name> node scripts/test-entitlement-rules-phase2.js
const PG_MODE = !!process.env.ENTITLE_PG_URL;
if (PG_MODE) {
  let u; try { u = new URL(process.env.ENTITLE_PG_URL); } catch { console.error('[GUARD] ENTITLE_PG_URL is not a valid URL'); process.exit(2); }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !/^\/entitle_[a-z0-9_]+$/.test(u.pathname)) { console.error('[GUARD] ENTITLE_PG_URL must be a local disposable database named entitle_*'); process.exit(2); }
  process.env.DATABASE_URL = process.env.ENTITLE_PG_URL;
}
Object.assign(process.env, { PAYU_MERCHANT_KEY: 'entitle_test_key', PAYU_MERCHANT_SALT: 'entitle_test_salt', PAYU_ENV: 'test' });
// Explicit fixture: every course in the sandbox store starts ACTIVE (the development store has
// Course 1 archived on purpose); the archive rules below archive a course inside the sandbox only.
{
  const cf = path.join(store, 'courses.json');
  const cs = JSON.parse(fs.readFileSync(cf, 'utf8')).map((c) => ({ ...c, isActive: true }));
  fs.writeFileSync(cf, JSON.stringify(cs, null, 2));
}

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
  const { OrderService } = await load('@/lib/commerce/order-service');
  const { LearningProgressService } = await load('@/lib/learning/progress-service');
  const { testActivitySummary } = await load('@/lib/admin/operations-summary');
  const R = {
    corrections: await load('@/app/api/admin/enrollments/corrections/route'),
    createOrder: await load('@/app/api/checkout/create-order/route'),
    studentCourses: await load('@/app/api/student/courses/route'),
    notices: await load('@/app/api/student/access-notices/route'),
    attempted: await load('@/app/api/admin/attempted-tests/route'),
    reports: await load('@/app/api/admin/reports/route'),
  };
  const pw = await hashPassword('Entitle-Test-2026x');
  const stamp = Date.now().toString(36);
  const mkAdmin = (n, adminRole) => AuthDb.createUser({ fullName: n, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole, isActive: true });
  // Checkout needs a verified e-mail: this suite's synthetic students are verified (test-only helper).
  const mkStudent = (n) => { const u = AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, u); return u; };
  const admins = { super: mkAdmin('super', 'SUPER_ADMIN'), finance: mkAdmin('finance', 'FINANCE_MANAGER'), academic: mkAdmin('academic', 'ACADEMIC_MANAGER') };
  const tok = {};
  for (const [k, u] of Object.entries(admins)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
  const S = {}; for (const n of ['rebuy', 'active', 'susp', 'won', 'lost', 'refunded', 'nocb', 'arch', 'presusp']) S[n] = mkStudent(n);
  for (const n of Object.keys(S)) tok[`s_${n}`] = (await session.createAuthSession(S[n], '127.0.0.1', 't')).token;

  const call = async (handler, url, { method = 'GET', body, token } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const correct = (body, token = tok.super) => call(R.corrections.POST, '/api/admin/enrollments/corrections', { method: 'POST', token, body });
  const checkout = (who, courseId) => call(R.createOrder.POST, '/api/checkout/create-order', { method: 'POST', token: tok[`s_${who}`], body: { courseId, billingFullName: `Student ${who}`, billingEmail: `${who}-${stamp}@test.invalid`, billingStateCode: 'KA' } });

  const db = await getCommerceDb();
  const courseFile = path.join(store, 'courses.json');
  const courses = JSON.parse(fs.readFileSync(courseFile, 'utf8'));
  const C = String(courses[0].id);
  const C2 = String(courses[1].id);
  const orderCount = async (u) => (await db.query(`SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1`, [u.id])).rows[0].c;
  // R4 (migration 09): at most one PENDING_PAYMENT order per student + course. Fixture housekeeping:
  // a new seeded pending order first marks the student's earlier pending order for that course
  // EXPIRED (as checkout does once it has expired). `status` lets a test seed a non-pending order.
  const seedOrder = async (userId, courseId, amount, tag, status = 'PENDING_PAYMENT') => {
    if (status === 'PENDING_PAYMENT') await db.query(`UPDATE commerce.orders SET status = 'EXPIRED', expired_at = NOW() WHERE user_id = $1 AND course_id = $2 AND status = 'PENDING_PAYMENT'`, [userId, courseId]);
    const o = (await db.query(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status, tax_inclusive_amount) VALUES ($1,$2,$3,$4,0,$4,'Seed','seed@test.invalid','KA',$5,$4) RETURNING id`, [`ER-${tag}-${stamp}`, userId, courseId, amount, status])).rows[0].id;
    const a = (await db.query(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status) VALUES ($1,$2,$3,'SUBMITTED_TO_GATEWAY') RETURNING id`, [o, `ERTXN-${tag}-${stamp}`, amount])).rows[0].id;
    return { orderId: o, attemptId: a, amount, tag };
  };
  const settle = async (ord) => (await db.query(`SELECT * FROM commerce.settle_payment_authoritative($1,$2,$3,$4,NOW(),'{}'::jsonb)`, [ord.orderId, ord.attemptId, `erpay-${ord.tag}-${stamp}`, ord.amount])).rows[0];
  const buy = async (userId, courseId, amount, tag) => { const o = await seedOrder(userId, courseId, amount, tag); const s = await settle(o); const e = (await db.query(`SELECT * FROM commerce.enrollments WHERE order_id = $1`, [o.orderId])).rows[0]; return { ...o, settle: s, paymentId: s.payment_id, enrollmentId: e && e.id }; };
  const refund = (orderId, paymentId, amount, status) => db.query(`INSERT INTO commerce.refunds (order_id, payment_id, refund_reference, amount, reason, status, initiated_by) VALUES ($1,$2,$3,$4,'Seeded refund',$5,1)`, [orderId, paymentId, `RF-${crypto.randomUUID().slice(0, 12)}`, amount, status]);
  const enrolments = async (u, c) => (await db.query(`SELECT * FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2 ORDER BY enrolled_at`, [u.id, c])).rows;
  const eligible = (u, c) => LearningProgressService.isStudentEligibleForCourse(u.id, Number(c));
  const suspend = (enrollmentId, ref = 'CB-ER-0001') => correct({ action: 'SUSPEND_CHARGEBACK', enrollmentId, chargebackReference: ref, reason: 'Chargeback raised by the issuing bank', idempotencyKey: key() });
  const resolve = (enrollmentId, outcome, extra = {}, token) => correct({ action: 'RESOLVE_CHARGEBACK', enrollmentId, outcome, resolutionReference: 'PAYU-CBR-7781', reason: outcome === 'WON' ? 'Bank ruled in favour of the merchant' : 'Bank ruled for the cardholder; funds returned', idempotencyKey: key(), ...extra }, token);
  const P = {};

  console.log(`\nEngine: ${PG_MODE ? 'REAL PostgreSQL ' + (await db.query('SHOW server_version')).rows[0].server_version : 'PGlite (isolated)'}`);
  console.log('\n0. Migration 08');
  await test('08_entitlement_lifecycle applied; single-row constraint replaced by current-enrolment unique index', async () => {
    assert((await db.query(`SELECT 1 FROM commerce.schema_migrations WHERE version = '08_entitlement_lifecycle'`)).rows.length === 1, 'recorded');
    assert(!(await db.query(`SELECT 1 FROM pg_constraint WHERE conname = 'uq_enrollment_user_course'`)).rows.length, 'old constraint dropped');
    const idx = (await db.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_enrollment_user_course_current'`)).rows[0];
    assert(idx && /UNIQUE/i.test(idx.indexdef) && /REVOKED/.test(idx.indexdef), JSON.stringify(idx));
  });
  await test('two CURRENT enrolments for one student + course are still impossible', async () => {
    await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state) VALUES (NULL,$1,$2,'NOT_APPLICABLE','COMPLIMENTARY_GRANT','ACTIVE')`, [S.nocb.id, C2]);
    let refused = false;
    try { await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state) VALUES (NULL,$1,$2,'NOT_APPLICABLE','COMPLIMENTARY_GRANT','ACTIVE')`, [S.nocb.id, C2]); } catch { refused = true; }
    assert(refused, 'duplicate current enrolment accepted');
  });

  console.log('\n1. R1 / R3 checkout guards');
  await test('R1: student with ACTIVE access cannot start a new order (409 ALREADY_ENROLLED, no order written)', async () => {
    P.active = await buy(S.active.id, C, 2500, 'active');
    assert(await eligible(S.active, C), 'eligible');
    const n = await orderCount(S.active);
    const r = await checkout('active', C);
    assert(r.status === 409 && r.body.error === 'ALREADY_ENROLLED', `${r.status} ${r.text.slice(0, 200)}`);
    assert((await orderCount(S.active)) === n, 'order written');
  });
  await test('checkout for a course without an enrolment still works (201)', async () => {
    const r = await checkout('active', C2);
    assert(r.status === 201 && r.body.success, `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('R3: SUSPENDED student cannot start a new order (409 ACCESS_SUSPENDED, no order written)', async () => {
    P.susp = await buy(S.susp.id, C, 2500, 'susp');
    assert((await suspend(P.susp.enrollmentId)).status === 200, 'suspended');
    const n = await orderCount(S.susp);
    const r = await checkout('susp', C);
    assert(r.status === 409 && r.body.error === 'ACCESS_SUSPENDED', `${r.status} ${r.text.slice(0, 200)}`);
    assert((await orderCount(S.susp)) === n, 'order written');
  });
  await test('Rule 2: an order created before the suspension and paid after it does not lift the suspension; anomaly recorded', async () => {
    const first = await buy(S.presusp.id, C, 2500, 'presusp1');
    const early = await seedOrder(S.presusp.id, C, 2500, 'presusp2');
    assert((await suspend(first.enrollmentId, 'CB-ER-0002')).status === 200);
    const s = await settle(early);
    assert(s.success === true, JSON.stringify(s));
    const rows = await enrolments(S.presusp, C);
    assert(rows.length === 1 && rows[0].access_state === 'SUSPENDED' && !(await eligible(S.presusp, C)), JSON.stringify(rows.map((r) => r.access_state)));
    const link = (await db.query(`SELECT relation_type FROM commerce.enrollment_payment_orders WHERE order_id = $1`, [early.orderId])).rows[0];
    const an = (await db.query(`SELECT anomaly_type FROM commerce.payment_anomalies WHERE order_id = $1`, [early.orderId])).rows.map((r) => r.anomaly_type);
    assert(link && link.relation_type === 'REPEAT_PURCHASE_WHILE_SUSPENDED' && an.includes('PAYMENT_WHILE_ACCESS_SUSPENDED'), JSON.stringify({ link, an }));
  });

  console.log('\n2. Rule 1: new verified purchase after revocation creates a NEW enrolment');
  await test('full confirmed refund revokes (Rule 4); checkout is then allowed again', async () => {
    P.rebuy1 = await buy(S.rebuy.id, C, 2000, 'rebuy1');
    await refund(P.rebuy1.orderId, P.rebuy1.paymentId, 2000, 'CONFIRMED');
    const r = await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: P.rebuy1.enrollmentId, reason: 'Full refund confirmed by PayU', idempotencyKey: key() });
    assert(r.status === 200 && r.body.correction.newAccessState === 'REVOKED', JSON.stringify(r.body));
    P.revokedRow = JSON.stringify((await db.query(`SELECT * FROM commerce.enrollments WHERE id = $1`, [P.rebuy1.enrollmentId])).rows[0]);
    const c = await checkout('rebuy', C);
    assert(c.status === 201, `${c.status} ${c.text.slice(0, 200)}`);
  });
  await test('verified settlement creates a new PROVISIONED enrolment; revoked row byte-identical; provenance links it', async () => {
    P.rebuy2 = await buy(S.rebuy.id, C, 2000, 'rebuy2');
    const rows = await enrolments(S.rebuy, C);
    assert(rows.length === 2, `rows=${rows.length}`);
    const fresh = rows.find((r) => r.id !== P.rebuy1.enrollmentId);
    assert(fresh.access_state === 'PROVISIONED' && String(fresh.order_id) === String(P.rebuy2.orderId), JSON.stringify(fresh));
    assert((fresh.provenance_metadata || {}).previousRevokedEnrollmentIds?.includes(P.rebuy1.enrollmentId), JSON.stringify(fresh.provenance_metadata));
    assert(JSON.stringify((await db.query(`SELECT * FROM commerce.enrollments WHERE id = $1`, [P.rebuy1.enrollmentId])).rows[0]) === P.revokedRow, 'revoked row changed');
    assert(await eligible(S.rebuy, C), 'eligible again');
  });
  await test('duplicate callback for the new order creates no third enrolment and no second payment', async () => {
    await settle(P.rebuy2);
    assert((await enrolments(S.rebuy, C)).length === 2);
    assert((await db.query(`SELECT COUNT(*)::int c FROM commerce.payments WHERE order_id = $1`, [P.rebuy2.orderId])).rows[0].c === 1);
  });
  await test('student course list shows the course once (current entitlement)', async () => {
    const r = await call(R.studentCourses.GET, '/api/student/courses', { token: tok.s_rebuy });
    const list = r.body.data?.courses || r.body.courses || r.body.data || [];
    const forC = (Array.isArray(list) ? list : []).filter((x) => String(x.courseId ?? x.id) === C);
    assert(r.status === 200 && forC.length === 1, `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  });

  console.log('\n3. Rule 3 / C2: chargeback resolution (Super Admin, verified, ledger, notice)');
  await test('non-Super-Admin cannot resolve (403); missing reference (400); invalid outcome (400)', async () => {
    P.won = await buy(S.won.id, C, 3000, 'won');
    assert((await suspend(P.won.enrollmentId, 'CB-ER-0003')).status === 200);
    for (const t of ['finance', 'academic']) assert((await resolve(P.won.enrollmentId, 'WON', {}, tok[t])).status === 403, t);
    assert((await resolve(P.won.enrollmentId, 'WON', { resolutionReference: '' })).status === 400);
    assert((await resolve(P.won.enrollmentId, 'MAYBE')).status === 400);
    assert(!(await eligible(S.won, C)), 'still suspended');
  });
  await test('WON: SUSPENDED -> ACTIVE, ledger evidence references the chargeback, REINSTATED notice, eligible', async () => {
    P.wonKey = key();
    const r = await resolve(P.won.enrollmentId, 'WON', { idempotencyKey: P.wonKey });
    assert(r.status === 200 && r.body.correction.newAccessState === 'ACTIVE' && r.body.notice.type === 'REINSTATED', JSON.stringify(r.body));
    const c = (await db.query(`SELECT action, evidence FROM commerce.enrollment_corrections WHERE enrollment_id = $1 ORDER BY id DESC LIMIT 1`, [P.won.enrollmentId])).rows[0];
    assert(c.action === 'REINSTATE_CHARGEBACK_WON' && c.evidence.chargebackReference === 'CB-ER-0003' && c.evidence.resolutionReference === 'PAYU-CBR-7781', JSON.stringify(c));
    assert(await eligible(S.won, C));
    const n = await call(R.notices.GET, '/api/student/access-notices', { token: tok.s_won });
    assert(n.body.data.some((x) => x.type === 'REINSTATED'), JSON.stringify(n.body));
  });
  await test('duplicate WON request is idempotent; a second resolution is refused (NOT_SUSPENDED)', async () => {
    const d = await resolve(P.won.enrollmentId, 'WON', { idempotencyKey: P.wonKey });
    assert(d.status === 200 && d.body.duplicate === true, JSON.stringify(d.body));
    assert((await resolve(P.won.enrollmentId, 'WON')).body.code === 'NOT_SUSPENDED');
  });
  await test('WON is refused when the payment has been fully refunded (verification)', async () => {
    P.refunded = await buy(S.refunded.id, C, 1000, 'refunded');
    assert((await suspend(P.refunded.enrollmentId, 'CB-ER-0004')).status === 200);
    await refund(P.refunded.orderId, P.refunded.paymentId, 1000, 'CONFIRMED');
    const r = await resolve(P.refunded.enrollmentId, 'WON');
    assert(r.status === 409 && r.body.code === 'FULLY_REFUNDED' && !(await eligible(S.refunded, C)), JSON.stringify(r.body));
  });
  await test('WON is refused for a suspension that has no recorded chargeback', async () => {
    const e = (await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state) VALUES (NULL,$1,$2,'UNVERIFIED_HISTORICAL','LEGACY_MIGRATION','SUSPENDED') RETURNING id`, [S.nocb.id, C])).rows[0].id;
    const r = await resolve(e, 'WON');
    assert(r.status === 409 && r.body.code === 'NO_CHARGEBACK_SUSPENSION', JSON.stringify(r.body));
  });
  await test('LOST: SUSPENDED -> REVOKED with REVOKED notice; resolving again / reinstating a revoked enrolment is refused', async () => {
    P.lost = await buy(S.lost.id, C, 3000, 'lost');
    assert((await suspend(P.lost.enrollmentId, 'CB-ER-0005')).status === 200);
    const r = await resolve(P.lost.enrollmentId, 'LOST');
    assert(r.status === 200 && r.body.correction.newAccessState === 'REVOKED' && r.body.notice.type === 'REVOKED', JSON.stringify(r.body));
    assert(!(await eligible(S.lost, C)));
    for (const o of ['WON', 'LOST']) assert((await resolve(P.lost.enrollmentId, o)).body.code === 'NOT_SUSPENDED', o);
  });
  await test('after a lost chargeback a new verified purchase creates a new enrolment (Rule 1)', async () => {
    assert((await checkout('lost', C)).status === 201, 'checkout allowed');
    await buy(S.lost.id, C, 3000, 'lost2');
    const rows = await enrolments(S.lost, C);
    assert(rows.length === 2 && rows.filter((x) => x.access_state === 'REVOKED').length === 1 && (await eligible(S.lost, C)), JSON.stringify(rows.map((x) => x.access_state)));
  });
  await test('corrections are audited (admin audit log)', async () => {
    const acts = AuthDb.getDb().prepare(`SELECT details FROM admin_activity_logs WHERE action = 'ENROLMENT_RESOLVE_CHARGEBACK'`).all().map((r) => JSON.parse(r.details));
    assert(acts.some((d) => d.result === 'SUCCESS') && acts.some((d) => d.result === 'REJECTED'), `audit rows=${acts.length}`);
  });

  console.log('\n4. Rules 6 / 7: archived courses');
  await test('A3 (supersedes Rule 6): order placed before archival, paid after it -> cancelled, payment recorded, no access', async () => {
    const early = await seedOrder(S.arch.id, C2, 1500, 'arch');
    courses.find((c) => String(c.id) === C2).isActive = false;
    fs.writeFileSync(courseFile, JSON.stringify(courses, null, 2));
    const s = await OrderService.settlePayment({ orderId: early.orderId, paymentAttemptId: early.attemptId, gatewayPaymentId: `erpay-arch-${stamp}`, verifiedAmount: 1500, rawPayload: {}, merchantTxnId: `ERTXN-arch-${stamp}` });
    assert(s.latePayment === true && s.reconciliationCaseType === 'LATE_PAYMENT_COURSE_ARCHIVED' && !(await eligible(S.arch, C2)), JSON.stringify(s));
    const o = (await db.query(`SELECT status, cancellation_reason FROM commerce.orders WHERE id = $1`, [early.orderId])).rows[0];
    assert(o.status === 'CANCELLED' && o.cancellation_reason === 'COURSE_ARCHIVED', JSON.stringify(o));
  });
  await test('Rule 7: new checkout for the archived course is blocked (409 COURSE_NOT_PURCHASABLE, no order written)', async () => {
    const n = await orderCount(S.rebuy);
    const r = await checkout('rebuy', C2);
    assert(r.status === 409 && r.body.error === 'COURSE_NOT_PURCHASABLE', `${r.status} ${r.text.slice(0, 200)}`);
    assert((await orderCount(S.rebuy)) === n);
  });
  await test('Rule 8: complimentary access to the archived course is refused; non-Super-Admin refused', async () => {
    const r = await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.rebuy.id, courseId: C2, reason: 'Goodwill access for a long-time student', idempotencyKey: key() });
    assert(r.status === 409 && r.body.code === 'COURSE_NOT_ACTIVE', JSON.stringify(r.body));
    const f = await correct({ action: 'COMPLIMENTARY_GRANT', userId: S.rebuy.id, courseId: C, reason: 'Goodwill access for a long-time student', idempotencyKey: key() }, tok.finance);
    assert(f.status === 403, JSON.stringify(f.body));
  });

  console.log('\n5. Staff (ADMIN) attempts excluded from student statistics, preserved unchanged');
  await test('metrics, reports and dashboard count student attempts only; the list and the store keep the admin attempt', async () => {
    const af = path.join(store, 'test-attempts.json');
    const base = { paperId: 1, paperTitle: 'Fixture paper', examTag: 'BITSAT', durationMinutes: 180, totalQuestions: 5, totalMarks: 15, startedAt: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), responses: [], visitedQuestionIds: [] };
    const fixture = [
      { ...base, id: `att_staff_${stamp}`, studentId: admins.super.id, studentName: 'Staff', studentEmail: 'staff@test.invalid', status: 'COMPLETED', submittedAt: new Date().toISOString(), result: { finalScore: 15, maximumMarks: 15, accuracy: 100 } },
      { ...base, id: `att_student_${stamp}`, studentId: S.active.id, studentName: 'Student', studentEmail: 's@test.invalid', status: 'COMPLETED', submittedAt: new Date().toISOString(), result: { finalScore: 6, maximumMarks: 15, accuracy: 40 } },
    ];
    fs.writeFileSync(af, JSON.stringify(fixture, null, 2));
    const before = crypto.createHash('sha256').update(fs.readFileSync(af)).digest('hex');
    const m = await call(R.attempted.GET, '/api/admin/attempted-tests', { token: tok.super });
    assert(m.status === 200, `${m.status} ${m.text.slice(0, 200)}`);
    assert(m.body.metrics.total === 1 && m.body.metrics.completedCount === 1 && m.body.metrics.topScore === 6 && m.body.metrics.avgScore === 6 && m.body.metrics.staffAttemptsExcluded === 1, JSON.stringify(m.body.metrics));
    assert(m.body.data.length === 2 && m.body.data.find((a) => a.id === `att_staff_${stamp}`).staffAttempt === true, 'admin attempt still listed and flagged');
    const rep = await call(R.reports.GET, '/api/admin/reports?report=tests', { token: tok.super });
    const sum = Object.fromEntries((rep.body.data?.summary || []).map((s) => [s.label, s.value]));
    assert(rep.status === 200 && sum['Attempts started'] === 1 && sum['Students participating'] === 1, `${rep.status} ${JSON.stringify(rep.body).slice(0, 300)}`);
    const dash = await testActivitySummary();
    const t = dash.data || dash;
    assert(t.totalAttempts === 1 && t.staffAttemptsExcluded === 1, JSON.stringify(dash));
    assert(crypto.createHash('sha256').update(fs.readFileSync(af)).digest('hex') === before, 'attempt store modified');
  });

  console.log('\n6. Concurrency (meaningful on real PostgreSQL: separate connections)');
  // R4 (migration 09) makes two simultaneous PENDING orders impossible (asserted below). To keep the
  // step-7 per-student lock covered, the second order is a synthetic PAID order whose payment row
  // is not yet written (a state the procedure accepts).
  const assertSecondPendingRefused = async (userId) => {
    let refused = false;
    try { await db.query(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status) VALUES ($1,$2,$3,1,0,1,'x','x@test.invalid','KA','PENDING_PAYMENT')`, [`ER-2ND-${userId}-${stamp}`, userId, C]); } catch { refused = true; }
    assert(refused, 'a second pending order for the same student + course was accepted');
  };
  await test('two orders for a REVOKED student settle concurrently -> exactly one new current enrolment, other payment linked', async () => {
    const u = mkStudent('concrev');
    const first = await buy(u.id, C, 1200, 'concrev0');
    await refund(first.orderId, first.paymentId, 1200, 'CONFIRMED');
    assert((await correct({ action: 'REVOKE_FULL_REFUND', enrollmentId: first.enrollmentId, reason: 'Full refund confirmed by PayU', idempotencyKey: key() })).status === 200);
    const a = await seedOrder(u.id, C, 1200, 'concrevA');
    await assertSecondPendingRefused(u.id);
    const b = await seedOrder(u.id, C, 1200, 'concrevB', 'PAID');
    const [ra, rb] = await Promise.all([settle(a), settle(b)]);
    assert(ra.success === true && rb.success === true, JSON.stringify({ ra, rb }));
    const rows = await enrolments(u, C);
    const current = rows.filter((r) => r.access_state !== 'REVOKED');
    assert(rows.length === 2 && current.length === 1, JSON.stringify(rows.map((r) => r.access_state)));
    const links = (await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollment_payment_orders WHERE enrollment_id = $1`, [current[0].id])).rows[0].c;
    assert(links === 1, `links=${links}`);
  });
  await test('two orders for a NEW student settle concurrently -> exactly one enrolment, no unique-violation failure', async () => {
    const u = mkStudent('concnew');
    const a = await seedOrder(u.id, C, 1300, 'concnewA');
    await assertSecondPendingRefused(u.id);
    const b = await seedOrder(u.id, C, 1300, 'concnewB', 'PAID');
    const [ra, rb] = await Promise.all([settle(a), settle(b)]);
    assert(ra.success === true && rb.success === true, JSON.stringify({ ra, rb }));
    assert((await enrolments(u, C)).length === 1, 'duplicate enrolment');
  });
  await test('concurrent duplicate callbacks for one order -> one payment, one enrolment', async () => {
    const u = mkStudent('concdup');
    const a = await seedOrder(u.id, C, 1400, 'concdup');
    const rs = await Promise.all([settle(a), settle(a), settle(a)]);
    assert(rs.every((r) => r.success === true), JSON.stringify(rs));
    assert((await db.query(`SELECT COUNT(*)::int c FROM commerce.payments WHERE order_id = $1`, [a.orderId])).rows[0].c === 1);
    assert((await enrolments(u, C)).length === 1);
  });

  console.log('\n7. Integrity after all scenarios');
  await test('no student has two current enrolments for one course; every FK has zero orphans; all indexes valid; 12 migrations once (Phase 4.3 adds 10_student_uuid; 2026-12-12 adds 11_owner_test_enrollment; academic libraries add 12_topic_progress_context)', async () => {
    const dup = (await db.query(`SELECT user_id, course_id, COUNT(*)::int c FROM commerce.enrollments WHERE access_state <> 'REVOKED' GROUP BY 1,2 HAVING COUNT(*) > 1`)).rows;
    assert(dup.length === 0, JSON.stringify(dup));
    const fks = (await db.query(`SELECT con.conname, n.nspname||'.'||cl.relname AS child, rn.nspname||'.'||rc.relname AS parent,
      (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum=k.attnum) AS ccols,
      (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(con.confkey) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=con.confrelid AND a.attnum=k.attnum) AS pcols
      FROM pg_constraint con JOIN pg_class cl ON cl.oid=con.conrelid JOIN pg_namespace n ON n.oid=cl.relnamespace JOIN pg_class rc ON rc.oid=con.confrelid JOIN pg_namespace rn ON rn.oid=rc.relnamespace
      WHERE con.contype='f' AND n.nspname IN ('commerce','learning')`)).rows;
    const orphans = [];
    for (const f of fks) {
      const cc = f.ccols.split(','), pc = f.pcols.split(',');
      const n = (await db.query(`SELECT COUNT(*)::int c FROM ${f.child} c WHERE ${cc.map((c) => `c.${c} IS NOT NULL`).join(' AND ')} AND NOT EXISTS (SELECT 1 FROM ${f.parent} p WHERE ${cc.map((c, i) => `p.${pc[i]} = c.${c}`).join(' AND ')})`)).rows[0].c;
      if (n) orphans.push(`${f.conname}:${n}`);
    }
    assert(fks.length >= 20 && orphans.length === 0, `fks=${fks.length} orphans=${orphans.join(',')}`);
    const bad = (await db.query(`SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('commerce','learning') AND NOT (i.indisvalid AND i.indisready)`)).rows;
    assert(bad.length === 0, JSON.stringify(bad));
    const v = (await db.query(`SELECT version FROM commerce.schema_migrations ORDER BY version`)).rows.map((r) => r.version);
    assert(v.length === 12 && v[7] === '08_entitlement_lifecycle' && v[8] === '09_order_lifecycle' && v[9] === '10_student_uuid' && v[10] === '11_owner_test_enrollment' && v[11] === '12_topic_progress_context' && new Set(v).size === 12, JSON.stringify(v));
  });

  console.log(`\nENTITLEMENT RULES SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack); process.exit(1); });
