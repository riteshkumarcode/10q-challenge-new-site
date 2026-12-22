#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — owner-approved order lifecycle (2026-12-04): R4, A2, A3 + migration 09
//   R4  one active pending order per student + course (app check + partial unique index),
//       30-minute expiry, verified late payments recorded (RECEIVED_LATE) + reconciliation case,
//       duplicate payments flagged, idempotent callbacks, no duplicate enrolments
//   A2  order created before normal course expiry is honoured after verified payment
//   A3  archiving cancels unpaid open orders; late verified payment recorded, no access
// Real route handlers (jiti): checkout, PayU callback (verify_payment via the isolated-only
// mock seam), admin course update, reconciliation API. Isolated SQLite / PGlite / JSON store
// in a temp directory; repository data folders are hashed before and after.
// Optional REAL PostgreSQL mode (disposable database only):
//   ORDER_PG_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/order_<name> node scripts/test-order-lifecycle-phase2.js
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-orderlc-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data'), path.join(repoRoot, 'database', 'pg_commerce_dev')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, ORDER_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders and the development commerce database are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.ORDER_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
const KEY = 'orderlc_test_key';
const SALT = 'orderlc_test_salt';
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'orderlc-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  PAYU_MERCHANT_KEY: KEY, PAYU_MERCHANT_SALT: SALT, PAYU_ENV: 'test',
  PAYU_POST_SERVICE_URL: 'http://127.0.0.1:9/never-called', // the mock seam answers; a real call would fail closed
});
delete process.env.DATABASE_URL;
delete process.env.EMAIL_PROVIDER;
const PG_MODE = !!process.env.ORDER_PG_URL;
if (PG_MODE) {
  let u; try { u = new URL(process.env.ORDER_PG_URL); } catch { console.error('[GUARD] ORDER_PG_URL is not a valid URL'); process.exit(2); }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !/^\/order_[a-z0-9_]+$/.test(u.pathname)) { console.error('[GUARD] ORDER_PG_URL must be a local disposable database named order_*'); process.exit(2); }
  process.env.DATABASE_URL = process.env.ORDER_PG_URL;
}

// Explicit fixture: sandbox courses. Courses 1 and 2 are kept as they are in the working tree;
// four synthetic courses (cloned from course 2) are added for the R4 / A2 / A3 scenarios.
const courseFile = path.join(store, 'courses.json');
const baseCourses = JSON.parse(fs.readFileSync(courseFile, 'utf8'));
const template = baseCourses.find((c) => String(c.id) === '2') || baseCourses[0];
const mk = (id, extra = {}) => ({ ...template, id, title: `Order Lifecycle Fixture ${id}`, slug: `order-lifecycle-fixture-${id}`, isActive: true, archivedAt: undefined, archiveReason: undefined, expiryDate: undefined, ...extra });
const CA = 9101, CB = 9102, CC = 9103, CD = 9104;
fs.writeFileSync(courseFile, JSON.stringify([...baseCourses, mk(CA), mk(CB, { expiryDate: new Date(Date.now() + 86400000).toISOString() }), mk(CC), mk(CD)], null, 2));
const setCourse = (id, patch) => {
  const all = JSON.parse(fs.readFileSync(courseFile, 'utf8'));
  const c = all.find((x) => Number(x.id) === Number(id));
  Object.assign(c, patch);
  fs.writeFileSync(courseFile, JSON.stringify(all, null, 2));
};

// jiti on Windows: one module instance per .ts file (see scripts/test-entitlement-rules-phase2.js).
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
const sha512 = (s) => crypto.createHash('sha512').update(s).digest('hex');

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const { PayUService } = await load('@/lib/commerce/payu');
  const { OrderService } = await load('@/lib/commerce/order-service');
  const { LearningProgressService } = await load('@/lib/learning/progress-service');
  const R = {
    createOrder: await load('@/app/api/checkout/create-order/route'),
    callback: await load('@/app/api/payment/payu-callback/route'),
    adminCourse: await load('@/app/api/admin/courses/[id]/route'),
    recon: await load('@/app/api/admin/payments/reconciliation/route'),
  };

  // PayU verify_payment answers (isolated-only seam): txnid -> details. Unknown txnid -> not verified.
  const verified = new Map();
  PayUService.setMockVerifyPayment(async (txnid) => verified.get(txnid) || null);

  const pw = await hashPassword('OrderLc-Test-2026x');
  const stamp = Date.now().toString(36);
  const mkAdmin = (n, adminRole) => AuthDb.createUser({ fullName: n, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole, isActive: true });
  // Checkout needs a verified e-mail: this suite's synthetic students are verified (test-only helper).
  const mkStudent = (n) => { const u = AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, u); return u; };
  const admins = { super: mkAdmin('super', 'SUPER_ADMIN'), finance: mkAdmin('finance', 'FINANCE_MANAGER') };
  const tok = {};
  for (const [k, u] of Object.entries(admins)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
  const S = {};
  for (const n of ['first', 'race', 'dup', 'cbrace', 'renew', 'parallel', 'forged', 'sweep', 'a2', 'a2late', 'paidx', 'pendy', 'pendz', 'backstop']) {
    S[n] = mkStudent(n);
    tok[`s_${n}`] = (await session.createAuthSession(S[n], '127.0.0.1', 't')).token;
  }

  const call = async (handler, url, { method = 'GET', body, token, ctx } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), ctx);
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const checkout = (who, courseId) => call(R.createOrder.POST, '/api/checkout/create-order', { method: 'POST', token: tok[`s_${who}`], body: { courseId: String(courseId), billingFullName: `Student ${who}`, billingEmail: `${who}-${stamp}@test.invalid`, billingStateCode: 'KA' } });
  let payCounter = 0;
  // PayU-style callback (reverse hash) for an order created through checkout. `verify` controls
  // what the server-to-server verify_payment returns (default: success with the order amount).
  const callback = async (orderResp, { mihpayid, verify = 'success', forgeHash = false } = {}) => {
    const p = orderResp.body.paymentGatewayPayload;
    const id = mihpayid || `olc-pay-${stamp}-${++payCounter}`;
    if (verify === 'success') verified.set(p.txnid, { status: 'success', txnid: p.txnid, mihpayid: id, amt: p.amount });
    else if (verify === 'none') verified.delete(p.txnid);
    else verified.set(p.txnid, { status: verify, txnid: p.txnid, mihpayid: id, amt: p.amount });
    const form = { key: p.key, txnid: p.txnid, amount: p.amount, productinfo: p.productinfo, firstname: p.firstname, email: p.email, udf1: p.udf1, udf2: p.udf2, status: 'success', mihpayid: id };
    form.hash = forgeHash ? 'f'.repeat(128) : sha512([SALT, 'success', '', '', '', '', '', '', '', '', p.udf2, p.udf1, p.email, p.firstname, p.productinfo, p.amount, p.txnid, KEY].join('|'));
    const res = await R.callback.POST(new NextRequest('http://localhost:3000/api/payment/payu-callback', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }));
    return { status: res.status, location: res.headers.get('location') || '', mihpayid: id };
  };

  const db = await getCommerceDb();
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const all = async (sql, params) => (await db.query(sql, params)).rows;
  const orderOf = (resp) => one(`SELECT * FROM commerce.orders WHERE id = $1`, [resp.body.order.id]);
  const expireNow = (resp) => db.query(`UPDATE commerce.orders SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [resp.body.order.id]);
  const paymentsOf = (resp) => all(`SELECT * FROM commerce.payments WHERE order_id = $1`, [resp.body.order.id]);
  const casesOf = (resp) => all(`SELECT * FROM commerce.payment_reconciliation_cases WHERE order_id = $1`, [resp.body.order.id]);
  const currentEnrolments = (u, c) => all(`SELECT * FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2 AND access_state <> 'REVOKED'`, [u.id, String(c)]);
  const eligible = (u, c) => LearningProgressService.isStudentEligibleForCourse(u.id, Number(c));
  const events = async (resp, type) => all(`SELECT * FROM commerce.payment_events WHERE order_id = $1 AND event_type = $2`, [resp.body.order.id, type]);
  const P = {};

  console.log(`\nEngine: ${PG_MODE ? 'REAL PostgreSQL ' + (await one('SHOW server_version')).server_version : 'PGlite (isolated)'}`);
  console.log('\n0. Migration 09');
  await test('09_order_lifecycle recorded after 01-08; pending-order unique index, reconciliation table and TTL (30 minutes) exist', async () => {
    const v = (await all(`SELECT version FROM commerce.schema_migrations ORDER BY version`)).map((r) => r.version);
    assert(v.length === 12 && v[8] === '09_order_lifecycle' && v[9] === '10_student_uuid' && v[10] === '11_owner_test_enrollment' && v[11] === '12_topic_progress_context', JSON.stringify(v)); // Phase 4.3: 10_student_uuid follows; 2026-12-12: 11_owner_test_enrollment
    const idx = await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_orders_one_pending_per_student_course'`);
    assert(idx && /UNIQUE/i.test(idx.indexdef) && /PENDING_PAYMENT/.test(idx.indexdef), JSON.stringify(idx));
    assert((await one(`SELECT to_regclass('commerce.payment_reconciliation_cases')::text AS t`)).t, 'table');
    assert((await one(`SELECT EXTRACT(EPOCH FROM commerce.pending_order_ttl())::int AS s`)).s === 1800, 'ttl');
  });

  console.log('\n0. A verified e-mail address is required before checkout');
  await test('unverified student: checkout refused (409 EMAIL_NOT_VERIFIED) and no order is written', async () => {
    const u = AuthDb.createUser({ fullName: 'Student unverified', email: `unverified-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
    tok.s_unverified = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
    const r = await checkout('unverified', CA);
    assert(r.status === 409 && r.body.error === 'EMAIL_NOT_VERIFIED', `${r.status} ${r.text.slice(0, 200)}`);
    const n = await one(`SELECT COUNT(*)::int AS n FROM commerce.orders WHERE user_id = $1`, [u.id]);
    assert(n.n === 0, `orders written: ${n.n}`);
    markVerified(AuthDb, u);
    const ok = await checkout('unverified', CA);
    assert(ok.status === 201, `after verification: ${ok.status} ${ok.text.slice(0, 200)}`);
  });
  console.log('\n1. R4: one active pending order per student + course');
  await test('first checkout succeeds; expiry = creation + 30 minutes (database clock); course context stored', async () => {
    P.first = await checkout('first', CA);
    assert(P.first.status === 201, `${P.first.status} ${P.first.text.slice(0, 200)}`);
    const o = await orderOf(P.first);
    const secs = (new Date(o.expires_at) - new Date(o.created_at)) / 1000;
    assert(o.status === 'PENDING_PAYMENT' && Math.abs(secs - 1800) < 1, `status=${o.status} ttl=${secs}`);
    assert(o.course_context && String(o.course_context.courseId) === String(CA) && o.course_context.isActive === true, JSON.stringify(o.course_context));
  });
  await test('second checkout for the same student + course is refused (409 PENDING_ORDER_EXISTS, identifies the existing order, nothing written)', async () => {
    const n = (await one(`SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1`, [S.first.id])).c;
    const r = await checkout('first', CA);
    assert(r.status === 409 && r.body.error === 'PENDING_ORDER_EXISTS', `${r.status} ${r.text.slice(0, 200)}`);
    assert(r.body.existingOrder && r.body.existingOrder.orderNumber === P.first.body.order.orderNumber && r.body.existingOrder.expiresAt, JSON.stringify(r.body));
    assert((await one(`SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1`, [S.first.id])).c === n, 'order written');
  });
  await test('database backstop: a second PENDING_PAYMENT row for the same student + course violates the unique index', async () => {
    let err = null;
    try {
      await db.query(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status) VALUES ($1,$2,$3,100,0,100,'x','x@test.invalid','KA','PENDING_PAYMENT')`, [`OLC-BACKSTOP-${stamp}`, S.first.id, String(CA)]);
    } catch (e) { err = e; }
    assert(err && /uq_orders_one_pending_per_student_course|duplicate key/i.test(String(err.message)), String(err && err.message));
  });
  await test('concurrency: 6 simultaneous checkouts -> exactly one order (one 201, five 409 PENDING_ORDER_EXISTS)', async () => {
    const rs = await Promise.all(Array.from({ length: 6 }, () => checkout('race', CA)));
    const ok = rs.filter((r) => r.status === 201).length;
    const refused = rs.filter((r) => r.status === 409 && r.body.error === 'PENDING_ORDER_EXISTS').length;
    assert(ok === 1 && refused === 5, JSON.stringify(rs.map((r) => `${r.status}:${r.body.error || ''}`)));
    assert((await one(`SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1 AND status = 'PENDING_PAYMENT'`, [S.race.id])).c === 1, 'pending count');
  });

  console.log('\n2. R4: expiry, late payment, idempotency, duplicate payment');
  await test('an expired order does not grant access: verified late payment is RECORDED (RECEIVED_LATE) with a LATE_PAYMENT_EXPIRED_ORDER case', async () => {
    await expireNow(P.first);
    const cb = await callback(P.first);
    assert(cb.status === 303 && cb.location.includes('reason=LATE_PAYMENT_UNDER_REVIEW'), cb.location);
    const o = await orderOf(P.first);
    const pays = await paymentsOf(P.first);
    const cases = await casesOf(P.first);
    assert(o.status === 'EXPIRED' && o.expired_at, `order ${o.status}`);
    assert(pays.length === 1 && pays[0].settlement_status === 'RECEIVED_LATE' && pays[0].gateway_payment_id === cb.mihpayid, JSON.stringify(pays.map((p) => p.settlement_status)));
    assert(cases.length === 1 && cases[0].case_type === 'LATE_PAYMENT_EXPIRED_ORDER' && cases[0].status === 'OPEN' && Number(cases[0].amount) === Number(pays[0].amount), JSON.stringify(cases));
    assert((await currentEnrolments(S.first, CA)).length === 0 && !(await eligible(S.first, CA)), 'access granted');
    assert((await events(P.first, 'ORDER_EXPIRED')).length === 1 && (await events(P.first, 'LATE_PAYMENT_RECORDED')).length === 1, 'audit events');
    assert(!(await one(`SELECT 1 AS x FROM commerce.invoices WHERE order_id = $1`, [P.first.body.order.id])), 'invoice issued for a late payment');
    P.firstMihpayid = cb.mihpayid;
  });
  await test('duplicate callback for the late payment is idempotent (one payment, one case, no access)', async () => {
    const cb = await callback(P.first, { mihpayid: P.firstMihpayid });
    assert(cb.location.includes('reason=LATE_PAYMENT_UNDER_REVIEW'), cb.location);
    assert((await paymentsOf(P.first)).length === 1 && (await casesOf(P.first)).length === 1 && (await currentEnrolments(S.first, CA)).length === 0);
  });
  await test('after expiry a new checkout succeeds; the stale order is expired by checkout with an audit event', async () => {
    const a1 = await checkout('dup', CA);
    await expireNow(a1);
    const a2 = await checkout('dup', CA);
    assert(a2.status === 201, `${a2.status} ${a2.text.slice(0, 200)}`);
    const o1 = await orderOf(a1);
    const ev = await events(a1, 'ORDER_EXPIRED');
    assert(o1.status === 'EXPIRED' && ev.length === 1 && ev[0].source === 'CHECKOUT', `${o1.status} ${JSON.stringify(ev.map((e) => e.source))}`);
    const att = await one(`SELECT status FROM commerce.payment_attempts WHERE order_id = $1`, [a1.body.order.id]);
    assert(att.status === 'EXPIRED', att.status);
    P.dup1 = a1; P.dup2 = a2;
  });
  await test('late payment for the expired order while the student already has access -> DUPLICATE_PAYMENT_EXISTING_ACCESS; one enrolment', async () => {
    const ok = await callback(P.dup2);
    assert(ok.location.includes('/payment-success'), ok.location);
    assert(await eligible(S.dup, CA), 'paid order grants access');
    const late = await callback(P.dup1);
    assert(late.location.includes('reason=LATE_PAYMENT_UNDER_REVIEW'), late.location);
    const cur = await currentEnrolments(S.dup, CA);
    const cases = await casesOf(P.dup1);
    assert(cur.length === 1 && String(cur[0].order_id) === String(P.dup2.body.order.id), `enrolments=${cur.length}`);
    assert(cases.length === 1 && cases[0].case_type === 'DUPLICATE_PAYMENT_EXISTING_ACCESS' && String(cases[0].existing_enrollment_id) === String(cur[0].id), JSON.stringify(cases));
    assert((await paymentsOf(P.dup1))[0].settlement_status === 'RECEIVED_LATE' && (await paymentsOf(P.dup2))[0].settlement_status === 'SETTLED');
  });
  await test('3 concurrent duplicate callbacks for an expired order -> one payment, one case', async () => {
    const o = await checkout('cbrace', CA);
    await expireNow(o);
    const id = `olc-cbrace-${stamp}`;
    const rs = await Promise.all([callback(o, { mihpayid: id }), callback(o, { mihpayid: id }), callback(o, { mihpayid: id })]);
    assert(rs.every((r) => r.location.includes('reason=LATE_PAYMENT_UNDER_REVIEW')), JSON.stringify(rs.map((r) => r.location)));
    assert((await paymentsOf(o)).length === 1 && (await casesOf(o)).length === 1 && (await currentEnrolments(S.cbrace, CA)).length === 0);
  });
  await test('two successful payments (late expired + valid) settling concurrently -> exactly one current enrolment', async () => {
    const old = await checkout('parallel', CA);
    await expireNow(old);
    const fresh = await checkout('parallel', CA);
    assert(fresh.status === 201, fresh.text.slice(0, 200));
    const rs = await Promise.all([callback(old), callback(fresh)]);
    const cur = await currentEnrolments(S.parallel, CA);
    const pays = [...(await paymentsOf(old)), ...(await paymentsOf(fresh))].map((p) => p.settlement_status).sort();
    assert(cur.length === 1 && JSON.stringify(pays) === '["RECEIVED_LATE","SETTLED"]', `enrolments=${cur.length} pays=${pays} ${JSON.stringify(rs.map((r) => r.location.slice(0, 60)))}`);
    assert((await casesOf(old)).length === 1, 'late case');
  });
  await test('payment for a valid order while access already exists is linked (no second enrolment) and flagged DUPLICATE_PAYMENT_EXISTING_ACCESS', async () => {
    const paid = await checkout('renew', CA);
    await callback(paid);
    // An order that bypassed checkout (e.g. created before a complimentary grant).
    const o = await one(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, tax_inclusive_amount, billing_full_name, billing_email, billing_state_code, status, expires_at) VALUES ($1,$2,$3,500,0,500,500,'Seed','seed@test.invalid','KA','PENDING_PAYMENT', NOW() + INTERVAL '30 minutes') RETURNING id`, [`OLC-RENEW-${stamp}`, S.renew.id, String(CA)]);
    const a = await one(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status) VALUES ($1,$2,500,'SUBMITTED_TO_GATEWAY') RETURNING id`, [o.id, `OLCRENEW${stamp}`]);
    const r = await OrderService.settlePayment({ orderId: o.id, paymentAttemptId: a.id, gatewayPaymentId: `olc-renew-${stamp}`, verifiedAmount: 500, rawPayload: {}, merchantTxnId: `OLCRENEW${stamp}` });
    assert(r.success && r.reconciliationCaseType === 'DUPLICATE_PAYMENT_EXISTING_ACCESS', JSON.stringify(r));
    assert((await currentEnrolments(S.renew, CA)).length === 1, 'second enrolment');
    const link = await one(`SELECT relation_type FROM commerce.enrollment_payment_orders WHERE order_id = $1`, [o.id]);
    assert(link && link.relation_type === 'REPEAT_PURCHASE_ACTIVE_RENEWAL', JSON.stringify(link));
  });
  await test('unverified callbacks never count as payment (forged hash; PayU says pending; PayU has no record)', async () => {
    const o = await checkout('forged', CA);
    for (const opt of [{ forgeHash: true }, { verify: 'pending' }, { verify: 'none' }]) {
      const cb = await callback(o, opt);
      assert(cb.location.includes('/payment-failure') && !cb.location.includes('LATE_PAYMENT'), cb.location);
    }
    assert((await paymentsOf(o)).length === 0 && (await casesOf(o)).length === 0 && (await currentEnrolments(S.forged, CA)).length === 0, 'state changed');
    assert((await orderOf(o)).status === 'PENDING_PAYMENT', 'order changed');
    assert((await all(`SELECT 1 FROM commerce.payment_anomalies WHERE order_id = $1`, [o.body.order.id])).length >= 3, 'anomalies recorded');
  });
  await test('expiry sweep (OrderService.expireStaleOrders) expires stale pending orders with an audit event; fresh ones untouched', async () => {
    const stale = await checkout('sweep', CA);
    const freshOther = await checkout('sweep', CC);
    await expireNow(stale);
    const n = await OrderService.expireStaleOrders('TEST_SWEEP');
    assert(n >= 1 && (await orderOf(stale)).status === 'EXPIRED' && (await orderOf(freshOther)).status === 'PENDING_PAYMENT', `n=${n}`);
    assert((await events(stale, 'ORDER_EXPIRED'))[0].source === 'TEST_SWEEP');
    P.sweepFreshCC = freshOther;
  });

  console.log('\n3. A2: course expiry between order and payment');
  await test('order created before normal course expiry settles after expiry (access granted, A2 event)', async () => {
    const o = await checkout('a2', CB);
    assert(o.status === 201, o.text.slice(0, 200));
    const created = new Date((await orderOf(o)).created_at).getTime();
    assert((await orderOf(o)).course_context.expiryDate, 'expiry context stored');
    // Normal expiry strictly AFTER the order was created and before payment arrives.
    await new Promise((r) => setTimeout(r, 300));
    setCourse(CB, { expiryDate: new Date(created + 100).toISOString() });
    const cb = await callback(o);
    assert(cb.location.includes('/payment-success'), cb.location);
    assert(await eligible(S.a2, CB), 'not eligible');
    assert((await events(o, 'COURSE_EXPIRED_AFTER_ORDER_HONOURED')).length === 1, 'A2 event');
  });
  await test('order after the course expired is refused (409 COURSE_NOT_PURCHASABLE, nothing written)', async () => {
    const r = await checkout('a2late', CB);
    assert(r.status === 409 && r.body.error === 'COURSE_NOT_PURCHASABLE', `${r.status} ${r.text.slice(0, 200)}`);
    assert((await one(`SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1`, [S.a2late.id])).c === 0);
  });

  console.log('\n4. A3: archiving a course cancels unpaid open orders');
  await test('archive via the admin course update cancels the unpaid open orders; paid order, payment, invoice and access unchanged', async () => {
    const paid = await checkout('paidx', CC);
    await callback(paid);
    assert(await eligible(S.paidx, CC), 'paid access');
    P.y = await checkout('pendy', CC);
    P.z = await checkout('pendz', CC);
    const snap = async () => JSON.stringify({
      o: await orderOf(paid), p: await paymentsOf(paid), e: await currentEnrolments(S.paidx, CC),
      i: await all(`SELECT id, invoice_number, status FROM commerce.invoices WHERE order_id = $1`, [paid.body.order.id]),
    });
    const before = await snap();
    const r = await call(R.adminCourse.PUT, `/api/admin/courses/${CC}`, { method: 'PUT', token: tok.super, body: { isActive: false }, ctx: { params: Promise.resolve({ id: String(CC) }) } });
    assert(r.status === 200 && r.body.openOrderCancellation && r.body.openOrderCancellation.status === 'DONE', `${r.status} ${r.text.slice(0, 300)}`);
    const cancelled = r.body.openOrderCancellation.cancelledOrders.sort();
    const expected = [P.y.body.order.orderNumber, P.z.body.order.orderNumber, P.sweepFreshCC.body.order.orderNumber].sort();
    assert(JSON.stringify(cancelled) === JSON.stringify(expected), JSON.stringify({ cancelled, expected }));
    for (const o of [P.y, P.z]) {
      const row = await orderOf(o);
      assert(row.status === 'CANCELLED' && row.cancellation_reason === 'COURSE_ARCHIVED' && row.cancelled_at, JSON.stringify(row.status));
      assert((await events(o, 'ORDER_CANCELLED')).length === 1, 'cancel event');
    }
    assert((await snap()) === before, 'paid order / payment / invoice / enrolment changed');
    assert(await eligible(S.paidx, CC), 'existing access lost');
  });
  await test('verified late payment for the cancelled order is recorded, grants no access, LATE_PAYMENT_COURSE_ARCHIVED; duplicate callback idempotent', async () => {
    const cb = await callback(P.y);
    assert(cb.location.includes('reason=LATE_PAYMENT_UNDER_REVIEW'), cb.location);
    await callback(P.y, { mihpayid: cb.mihpayid });
    const pays = await paymentsOf(P.y);
    const cases = await casesOf(P.y);
    assert(pays.length === 1 && pays[0].settlement_status === 'RECEIVED_LATE', JSON.stringify(pays.map((p) => p.settlement_status)));
    assert(cases.length === 1 && cases[0].case_type === 'LATE_PAYMENT_COURSE_ARCHIVED' && cases[0].context.lateReason === 'COURSE_ARCHIVED', JSON.stringify(cases));
    assert((await currentEnrolments(S.pendy, CC)).length === 0 && !(await eligible(S.pendy, CC)), 'access granted');
    assert((await orderOf(P.y)).status === 'CANCELLED', 'order status changed');
  });
  await test('new checkout for the archived course is refused (409 COURSE_NOT_PURCHASABLE)', async () => {
    const r = await checkout('pendz', CC);
    assert(r.status === 409 && r.body.error === 'COURSE_NOT_PURCHASABLE', `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('backstop: course archived without order cancellation (script path) -> settlement cancels the order and records the payment, no access', async () => {
    const o = await checkout('backstop', CD);
    setCourse(CD, { isActive: false, archivedAt: new Date().toISOString() });
    const cb = await callback(o);
    assert(cb.location.includes('reason=LATE_PAYMENT_UNDER_REVIEW'), cb.location);
    const row = await orderOf(o);
    assert(row.status === 'CANCELLED' && row.cancellation_reason === 'COURSE_ARCHIVED', row.status);
    assert((await casesOf(o))[0].case_type === 'LATE_PAYMENT_COURSE_ARCHIVED' && (await currentEnrolments(S.backstop, CD)).length === 0);
  });

  console.log('\n5. Reconciliation status (auditable; no automatic refund, no access change)');
  await test('list cases (admin); non-Super-Admin cannot change status (403); validation (400); transitions audited', async () => {
    const list = await call(R.recon.GET, '/api/admin/payments/reconciliation?status=OPEN', { token: tok.super });
    assert(list.status === 200 && list.body.total >= 6, `${list.status} total=${list.body.total}`);
    const c = (await casesOf(P.first))[0];
    const post = (body, token = tok.super) => call(R.recon.POST, '/api/admin/payments/reconciliation', { method: 'POST', token, body });
    assert((await post({ caseId: c.id, status: 'REFUND_INITIATED', note: 'Refund raised in PayU dashboard', reference: 'PAYU-RF-1001' }, tok.finance)).status === 403, 'finance');
    assert((await post({ caseId: c.id, status: 'REFUNDED', note: 'Refund raised in PayU dashboard' })).body.code === 'REFERENCE_REQUIRED');
    assert((await post({ caseId: c.id, status: 'CLOSED', note: 'short' })).body.code === 'NOTE_REQUIRED');
    const r1 = await post({ caseId: c.id, status: 'REFUND_INITIATED', note: 'Refund raised in PayU dashboard', reference: 'PAYU-RF-1001' });
    const r2 = await post({ caseId: c.id, status: 'REFUNDED', note: 'PayU confirmed the refund to source', reference: 'PAYU-RF-1001' });
    assert(r1.status === 200 && r2.status === 200 && r2.body.case.status === 'REFUNDED', JSON.stringify([r1.body, r2.body]));
    const again = await post({ caseId: c.id, status: 'REFUNDED', note: 'PayU confirmed the refund to source', reference: 'PAYU-RF-1001' });
    assert(again.body.duplicate === true, JSON.stringify(again.body));
    assert((await post({ caseId: c.id, status: 'CLOSED', note: 'Trying to reopen a refunded case' })).body.code === 'INVALID_TRANSITION');
    const ev = await all(`SELECT payload FROM commerce.payment_events WHERE event_type = 'RECONCILIATION_STATUS_CHANGED' AND order_id = $1 ORDER BY created_at`, [c.order_id]);
    assert(ev.length === 2 && ev[1].payload.to === 'REFUNDED', JSON.stringify(ev));
    assert((await currentEnrolments(S.first, CA)).length === 0, 'reconciliation changed access');
    const audit = AuthDb.getDb().prepare(`SELECT COUNT(*) AS n FROM admin_activity_logs WHERE action = 'RECONCILIATION_STATUS_CHANGE'`).get().n;
    assert(audit >= 5, `admin audit rows=${audit}`);
  });

  console.log('\n6. Migration 09 re-run: idempotent; existing duplicate pending orders resolved by the audited policy');
  await test('re-executing 07_order_lifecycle.sql with two pre-existing pending orders keeps the newest, expires the older (event), recreates the index', async () => {
    const u = 900000 + Math.floor(Math.random() * 99999);
    await db.query(`DROP INDEX commerce.uq_orders_one_pending_per_student_course`);
    const older = await one(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status, created_at, expires_at) VALUES ($1,$2,'9101',100,0,100,'x','x@test.invalid','KA','PENDING_PAYMENT', NOW() - INTERVAL '2 minutes', NOW() + INTERVAL '28 minutes') RETURNING id`, [`OLC-MIG-A-${stamp}`, u]);
    const newer = await one(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status, created_at, expires_at) VALUES ($1,$2,'9101',100,0,100,'x','x@test.invalid','KA','PENDING_PAYMENT', NOW() - INTERVAL '1 minute', NOW() + INTERVAL '29 minutes') RETURNING id`, [`OLC-MIG-B-${stamp}`, u]);
    const settledBefore = JSON.stringify(await all(`SELECT * FROM commerce.payments WHERE settlement_status = 'SETTLED' ORDER BY id`));
    await db.query(`CREATE OR REPLACE FUNCTION public.olc_test_exec(p text) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN EXECUTE p; END $f$`);
    try { await db.query(`SELECT public.olc_test_exec($1)`, [fs.readFileSync(path.join(repoRoot, 'migrations', 'commerce', '07_order_lifecycle.sql'), 'utf8')]); }
    finally { await db.query(`DROP FUNCTION public.olc_test_exec(text)`); }
    const a = await one(`SELECT status FROM commerce.orders WHERE id = $1`, [older.id]);
    const b = await one(`SELECT status FROM commerce.orders WHERE id = $1`, [newer.id]);
    const ev = await all(`SELECT source, payload FROM commerce.payment_events WHERE order_id = $1 AND event_type = 'ORDER_EXPIRED'`, [older.id]);
    assert(a.status === 'EXPIRED' && b.status === 'PENDING_PAYMENT', `${a.status} ${b.status}`);
    assert(ev.length === 1 && ev[0].source === 'MIGRATION_09' && ev[0].payload.reason === 'DUPLICATE_PENDING_ORDER_RESOLUTION', JSON.stringify(ev));
    assert(await one(`SELECT 1 AS x FROM pg_indexes WHERE indexname = 'uq_orders_one_pending_per_student_course'`), 'index recreated');
    assert(JSON.stringify(await all(`SELECT * FROM commerce.payments WHERE settlement_status = 'SETTLED' ORDER BY id`)) === settledBefore, 'settled payments changed by migration re-run');
  });

  console.log('\n7. Integrity');
  await test('no duplicate current enrolments; <=1 pending order per student + course; every late payment has exactly one case; no enrolment on a late payment', async () => {
    assert((await all(`SELECT user_id, course_id FROM commerce.enrollments WHERE access_state <> 'REVOKED' GROUP BY 1,2 HAVING COUNT(*) > 1`)).length === 0, 'dup enrolments');
    assert((await all(`SELECT user_id, course_id FROM commerce.orders WHERE status = 'PENDING_PAYMENT' GROUP BY 1,2 HAVING COUNT(*) > 1`)).length === 0, 'dup pending');
    assert((await all(`SELECT p.id FROM commerce.payments p LEFT JOIN commerce.payment_reconciliation_cases c ON c.payment_id = p.id WHERE p.settlement_status = 'RECEIVED_LATE' GROUP BY p.id HAVING COUNT(c.id) <> 1`)).length === 0, 'late payment without exactly one case');
    assert((await all(`SELECT e.id FROM commerce.enrollments e JOIN commerce.orders o ON o.id = e.order_id WHERE o.status IN ('EXPIRED','CANCELLED')`)).length === 0, 'enrolment on expired/cancelled order');
    assert((await all(`SELECT version FROM commerce.schema_migrations GROUP BY 1 HAVING COUNT(*) > 1`)).length === 0, 'migration recorded twice');
  });
  await test('foreign keys: zero orphans across commerce foreign keys', async () => {
    const fks = await all(`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent, (SELECT array_agg(a.attname ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, n) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS ccols, (SELECT array_agg(a.attname ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, n) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS pcols FROM pg_constraint c JOIN pg_namespace ns ON ns.oid = c.connamespace WHERE c.contype = 'f' AND ns.nspname = 'commerce'`);
    let orphans = 0;
    for (const f of fks) {
      const cc = (Array.isArray(f.ccols) ? f.ccols : String(f.ccols).replace(/[{}]/g, '').split(','));
      const pc = (Array.isArray(f.pcols) ? f.pcols : String(f.pcols).replace(/[{}]/g, '').split(','));
      const notNull = cc.map((c) => `ch.${c} IS NOT NULL`).join(' AND ');
      const join = cc.map((c, i) => `p.${pc[i]} = ch.${c}`).join(' AND ');
      orphans += (await one(`SELECT COUNT(*)::int n FROM ${f.child} ch WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${f.parent} p WHERE ${join})`)).n;
    }
    assert(fks.length >= 20 && orphans === 0, `fks=${fks.length} orphans=${orphans}`);
  });

  PayUService.setMockVerifyPayment(null);
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
