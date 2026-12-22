#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Student LMS completion: test-series purchase, paid-test enforcement,
// exam-engine integrity, student-route RBAC (R9) and automatic revocation on a confirmed full
// refund (R7).
//
//   A  catalogue / pricing: TS:<paperId> products, published + priced only, server price
//   B  paid-test enforcement: unpaid student 402 PURCHASE_REQUIRED, free paper open, staff preview
//      (SUPER_ADMIN / ACADEMIC_MANAGER) allowed, other staff roles refused
//   C  purchase: checkout -> settlement -> start allowed; order item product_type TEST_SERIES;
//      course views exclude the test-series product; admin views label it
//   D  coupons: unrestricted coupons never apply to TS:, explicitly listed coupons do
//   E  exam engine: resume (idempotent start), mark for review, ownership, duplicate submit,
//      result owner-only, staff read gated by TEST_ATTEMPTS permission
//   F  R7: confirmed FULL refund revokes atomically (audit row + notice); partial refund preserves;
//      checkout allowed again afterwards
//   G  R9: student order / invoice routes - another student 403, CONTENT_MANAGER 403,
//      FINANCE_MANAGER read allowed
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-tspurchase-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, TSP_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.TSP_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.writeFileSync(path.join(store, 'test-attempts.json'), '[]');
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'tsp-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  PAYU_MERCHANT_KEY: 'tsp_test_key', PAYU_MERCHANT_SALT: 'tsp_test_salt', PAYU_ENV: 'test',
});
delete process.env.DATABASE_URL;
delete process.env.EMAIL_PROVIDER;
const PG_MODE = !!process.env.ENTITLE_PG_URL;
if (PG_MODE) {
  let u; try { u = new URL(process.env.ENTITLE_PG_URL); } catch { console.error('[GUARD] ENTITLE_PG_URL is not a valid URL'); process.exit(2); }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !/^\/entitle_[a-z0-9_]+$/.test(u.pathname)) { console.error('[GUARD] ENTITLE_PG_URL must be a local disposable database named entitle_*'); process.exit(2); }
  process.env.DATABASE_URL = process.env.ENTITLE_PG_URL;
}

// Sandbox fixture: paper 1 paid (published), paper 6 free, paper 901 = paid DRAFT copy of paper 1.
const PAID = 1, FREE = 6, DRAFT = 901;
{
  const tf = path.join(store, 'test-series.json');
  const ts = JSON.parse(fs.readFileSync(tf, 'utf8'));
  const p1 = ts.find((p) => p.id === PAID); p1.price = 499; p1.status = 'Published'; delete p1.endDate; delete p1.startDate; delete p1.maxAttempts;
  // Final LMS rule: an independent series is free only when marked free explicitly (isFree).
  const p6 = ts.find((p) => p.id === FREE); p6.price = 0; p6.isFree = true; p6.courseId = null; p6.status = 'Published'; delete p6.endDate; delete p6.startDate;
  ts.push({ ...p1, id: DRAFT, title: 'Draft paid paper', status: 'Draft' });
  fs.writeFileSync(tf, JSON.stringify(ts, null, 2));
}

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

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const { PricingEngine } = await load('@/lib/commerce/pricing');
  const { CouponService } = await load('@/lib/commerce/coupon-service');
  const { RefundService } = await load('@/lib/commerce/refund-service');
  const products = await load('@/lib/commerce/products');
  const R = {
    createOrder: await load('@/app/api/checkout/create-order/route'),
    start: await load('@/app/api/student/tests/[paperId]/start/route'),
    testsList: await load('@/app/api/student/tests/route'),
    testDetail: await load('@/app/api/student/tests/[paperId]/route'),
    attempt: await load('@/app/api/student/tests/attempts/[attemptId]/route'),
    answers: await load('@/app/api/student/tests/attempts/[attemptId]/answers/route'),
    submit: await load('@/app/api/student/tests/attempts/[attemptId]/submit/route'),
    result: await load('@/app/api/student/tests/attempts/[attemptId]/result/route'),
    studentCourses: await load('@/app/api/student/courses/route'),
    adminOrders: await load('@/app/api/admin/orders/route'),
    adminEnrolments: await load('@/app/api/admin/enrollments/route'),
    studentOrder: await load('@/app/api/student/orders/[id]/route'),
    refunds: await load('@/app/api/admin/refunds/route'),
  };
  const pw = await hashPassword('TsPurchase-Test-2026x');
  const stamp = Date.now().toString(36);
  const mkAdmin = (n, adminRole) => AuthDb.createUser({ fullName: n, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole, isActive: true });
  // Checkout needs a verified e-mail: this suite's synthetic students are verified (test-only helper).
  const mkStudent = (n) => { const u = AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, u); return u; };
  const U = {
    super: mkAdmin('super', 'SUPER_ADMIN'), academic: mkAdmin('academic', 'ACADEMIC_MANAGER'), content: mkAdmin('content', 'CONTENT_MANAGER'),
    finance: mkAdmin('finance', 'FINANCE_MANAGER'), support: mkAdmin('support', 'STUDENT_SUPPORT'),
    buyer: mkStudent('buyer'), unpaid: mkStudent('unpaid'), other: mkStudent('other'), refundee: mkStudent('refundee'), partial: mkStudent('partial'),
  };
  const tok = {};
  for (const [k, u] of Object.entries(U)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;

  const call = async (handler, url, { method = 'GET', body, token, params } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), params ? { params: Promise.resolve(params) } : undefined);
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const start = (who, paperId) => call(R.start.POST, `/api/student/tests/${paperId}/start`, { method: 'POST', token: tok[who], params: { paperId: String(paperId) } });
  const checkout = (who, courseId, couponCode) => call(R.createOrder.POST, '/api/checkout/create-order', { method: 'POST', token: tok[who], body: { courseId, couponCode, billingFullName: `Student ${who}`, billingEmail: `${who}-${stamp}@test.invalid`, billingStateCode: 'KA' } });

  const db = await getCommerceDb();
  // Same verified-settlement path PayU verification uses (commerce.settle_payment_authoritative).
  const settleOrder = async (orderId, amount, tag) => {
    const a = (await db.query(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status) VALUES ($1,$2,$3,'SUBMITTED_TO_GATEWAY') RETURNING id`, [orderId, `TSPTXN-${tag}-${stamp}`, amount])).rows[0].id;
    return (await db.query(`SELECT * FROM commerce.settle_payment_authoritative($1,$2,$3,$4,NOW(),'{}'::jsonb)`, [orderId, a, `tsppay-${tag}-${stamp}`, amount])).rows[0];
  };
  const buyViaCheckout = async (who, key, tag) => {
    const c = await checkout(who, key);
    assert(c.status === 201 && c.body.success, `checkout ${c.status} ${c.text.slice(0, 300)}`);
    const orderId = c.body.data?.orderId || c.body.data?.order?.id || c.body.orderId;
    assert(orderId, 'order id in checkout response: ' + c.text.slice(0, 300));
    const order = (await db.query('SELECT * FROM commerce.orders WHERE id = $1', [orderId])).rows[0];
    const s = await settleOrder(orderId, Number(order.net_payable_amount), tag);
    assert(s && s.success === true, 'settle ' + JSON.stringify(s));
    return { orderId, order, settle: s };
  };
  const P = {};
  const KEY = products.testSeriesProductKey(PAID);

  console.log(`\nEngine: ${PG_MODE ? 'REAL PostgreSQL ' + (await db.query('SHOW server_version')).rows[0].server_version : 'PGlite (isolated)'}`);

  console.log('\nA. Catalogue and pricing');
  await test('product keys: TS:<id> parses as TEST_SERIES, numeric as COURSE, junk rejected', async () => {
    assert(products.parseProductKey('TS:1').type === 'TEST_SERIES' && products.parseProductKey('2').type === 'COURSE', 'parse');
    for (const bad of ['TS:', 'TS:-1', 'ts:1', '1;DROP', 'TS:01x', '0', '', 'TS:1:2', '../1']) assert(products.parseProductKey(bad) === null, `accepted ${JSON.stringify(bad)}`);
  });
  await test('authoritative price for TS:1 comes from the test-series store (₹499), not the browser', async () => {
    const c = PricingEngine.getAuthoritativeCourse(KEY);
    assert(c && c.price === 499 && c.isActive === true && /Test Series/.test(c.title), JSON.stringify(c));
  });
  await test('free and draft papers are not purchasable (checkout refused, no order written)', async () => {
    for (const id of [FREE, DRAFT]) {
      const before = (await db.query('SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1', [U.unpaid.id])).rows[0].c;
      const r = await checkout('unpaid', `TS:${id}`);
      assert(r.status >= 400 && r.status < 500, `TS:${id} -> ${r.status} ${r.text.slice(0, 200)}`);
      assert((await db.query('SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1', [U.unpaid.id])).rows[0].c === before, 'order written');
    }
  });

  console.log('\nB. Paid-test enforcement (the former bypass)');
  await test('unpaid student: start on a paid paper -> 402 PURCHASE_REQUIRED with server price; no attempt written', async () => {
    const r = await start('unpaid', PAID);
    assert(r.status === 402 && r.body.error === 'PURCHASE_REQUIRED' && r.body.price === 499 && r.body.productKey === KEY, `${r.status} ${r.text.slice(0, 200)}`);
    const attempts = JSON.parse(fs.readFileSync(path.join(store, 'test-attempts.json'), 'utf8'));
    assert(!attempts.some((a) => a.studentId === U.unpaid.id), 'attempt written');
  });
  await test('free paper: any signed-in student may start (200/201)', async () => {
    const r = await start('unpaid', FREE);
    assert(r.status === 200 || r.status === 201, `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('unauthenticated start -> 401', async () => {
    const r = await call(R.start.POST, `/api/student/tests/${PAID}/start`, { method: 'POST', params: { paperId: String(PAID) } });
    assert(r.status === 401, String(r.status));
  });
  await test('staff preview: SUPER_ADMIN and ACADEMIC_MANAGER may start a paid paper', async () => {
    for (const who of ['super', 'academic']) { const r = await start(who, PAID); assert(r.status === 200 || r.status === 201, `${who} ${r.status} ${r.text.slice(0, 200)}`); }
  });
  await test('other staff roles (CONTENT_MANAGER, FINANCE_MANAGER) are refused like unpaid students', async () => {
    for (const who of ['content', 'finance']) { const r = await start(who, PAID); assert(r.status === 402, `${who} ${r.status}`); }
  });
  await test('student test list and detail report access (canStart false, price shown) for unpaid', async () => {
    const l = await call(R.testsList.GET, '/api/student/tests', { token: tok.unpaid });
    const items = l.body.data || l.body.tests || [];
    const it = (Array.isArray(items) ? items : []).find((x) => Number(x.id) === PAID);
    assert(it && it.access && it.access.canStart === false && it.access.purchased === false, JSON.stringify(it && it.access));
    const d = await call(R.testDetail.GET, `/api/student/tests/${PAID}`, { token: tok.unpaid, params: { paperId: String(PAID) } });
    assert(d.status === 200 && (d.body.data || d.body).access?.canStart === false, d.text.slice(0, 200));
  });

  console.log('\nC. Purchase -> settlement -> access');
  await test('checkout TS:1 creates an order at the server price with order item product_type TEST_SERIES', async () => {
    P.buy = await buyViaCheckout('buyer', KEY, 'buy');
    assert(Number(P.buy.order.net_payable_amount) === 499 && P.buy.order.course_id === KEY, JSON.stringify(P.buy.order));
    const item = (await db.query('SELECT product_type FROM commerce.order_items WHERE order_id = $1', [P.buy.orderId])).rows[0];
    assert(item && item.product_type === 'TEST_SERIES', JSON.stringify(item));
  });
  await test('verified settlement creates an access-granting entitlement; start is now allowed', async () => {
    assert(await products.hasProductEntitlement(U.buyer.id, KEY), 'entitlement');
    const r = await start('buyer', PAID);
    assert(r.status === 200 || r.status === 201, `${r.status} ${r.text.slice(0, 200)}`);
    P.attemptId = r.body.data?.attempt?.id || r.body.attempt?.id || r.body.data?.id;
    assert(P.attemptId, 'attempt id: ' + r.text.slice(0, 200));
  });
  await test('second purchase of an owned test series is refused (409 ALREADY_ENROLLED)', async () => {
    const r = await checkout('buyer', KEY);
    assert(r.status === 409 && r.body.error === 'ALREADY_ENROLLED', `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('My Courses excludes the test-series product (never shown as a course)', async () => {
    const r = await call(R.studentCourses.GET, '/api/student/courses', { token: tok.buyer });
    assert(r.status === 200 && !JSON.stringify(r.body).includes('"TS:'), r.text.slice(0, 300));
  });
  await test('admin orders and enrolments label the product "Test Series: …"', async () => {
    const o = await call(R.adminOrders.GET, '/api/admin/orders', { token: tok.super });
    const row = (o.body.data || o.body.orders || []).find((x) => x.id === P.buy.orderId);
    assert(row && /^Test Series: /.test(row.courseTitle) && row.productType === 'TEST_SERIES', JSON.stringify(row));
    const e = await call(R.adminEnrolments.GET, '/api/admin/enrollments', { token: tok.super });
    const er = (e.body.data || []).find((x) => x.course && x.course.id === KEY);
    assert(er && /^Test Series: /.test(er.course.title), JSON.stringify(er && er.course));
  });

  console.log('\nD. Coupons');
  await test('an unrestricted course coupon never applies to a test series; an explicitly listed one does', async () => {
    await db.query(`INSERT INTO commerce.coupons (code, discount_type, discount_value, applicable_courses, per_student_redemption_limit) VALUES ('TSPGLOBAL', 'PERCENTAGE', 10, '[]'::jsonb, 5), ('TSPONLY', 'FLAT', 100, $1::jsonb, 5)`, [JSON.stringify([KEY])]);
    const g = await CouponService.validateCoupon({ code: 'TSPGLOBAL', courseId: KEY, orderAmount: 499, studentId: U.unpaid.id });
    const o = await CouponService.validateCoupon({ code: 'TSPONLY', courseId: KEY, orderAmount: 499, studentId: U.unpaid.id });
    const course = await CouponService.validateCoupon({ code: 'TSPGLOBAL', courseId: '2', orderAmount: 5000, studentId: U.unpaid.id });
    assert(!g.valid && o.valid && o.netPayableAmount === 399 && course.valid, JSON.stringify({ g: g.valid, o: [o.valid, o.netPayableAmount], course: course.valid }));
  });

  console.log('\nE. Exam engine integrity');
  await test('resume: starting again returns the SAME in-progress attempt', async () => {
    const r = await start('buyer', PAID);
    const id = r.body.data?.attempt?.id || r.body.attempt?.id || r.body.data?.id;
    assert(id === P.attemptId, `${id} vs ${P.attemptId}`);
  });
  const attempt = () => JSON.parse(fs.readFileSync(path.join(store, 'test-attempts.json'), 'utf8')).find((a) => a.id === P.attemptId);
  await test('answer save with mark-for-review is persisted server-side', async () => {
    const a = attempt(); const qid = Number(Object.keys(a.questionSnapshots || {})[0] || a.questionIds?.[0]);
    P.qid = qid;
    const r = await call(R.answers.POST, `/api/student/tests/attempts/${P.attemptId}/answers`, { method: 'POST', token: tok.buyer, params: { attemptId: P.attemptId }, body: { questionId: qid, questionType: 'objective', selectedOption: 'A', isMarkedForReview: true } });
    assert(r.status === 200 && r.body.response?.isMarkedForReview === true, `${r.status} ${r.text.slice(0, 200)}`);
    assert(attempt().responses[String(qid)].selectedOption === 'A', 'persisted');
  });
  await test('in-progress questions never expose answers (no correctOption / explanation / numeric range); subjects returned as sections', async () => {
    const questions = await load('@/app/api/student/tests/attempts/[attemptId]/questions/route');
    const r = await call(questions.GET, `/api/student/tests/attempts/${P.attemptId}/questions`, { token: tok.buyer, params: { attemptId: P.attemptId } });
    assert(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
    assert(!/correctOption|explanation|rangeFrom|rangeTo|tolerance/.test(r.text), 'answer data leaked');
    const subjects = r.body.data?.subjects || r.body.subjects || r.body.data?.subjectList;
    assert(Array.isArray(subjects) && subjects.length >= 1, 'subjects/sections: ' + r.text.slice(0, 200));
  });
  await test('another student cannot save answers to, read, or submit this attempt', async () => {
    const s = await call(R.answers.POST, `/api/student/tests/attempts/${P.attemptId}/answers`, { method: 'POST', token: tok.other, params: { attemptId: P.attemptId }, body: { questionId: P.qid, selectedOption: 'B' } });
    const g = await call(R.attempt.GET, `/api/student/tests/attempts/${P.attemptId}`, { token: tok.other, params: { attemptId: P.attemptId } });
    const sub = await call(R.submit.POST, `/api/student/tests/attempts/${P.attemptId}/submit`, { method: 'POST', token: tok.other, params: { attemptId: P.attemptId }, body: {} });
    assert([403, 404].includes(s.status) && g.status === 403 && [403, 404].includes(sub.status), `${s.status} ${g.status} ${sub.status}`);
    assert(attempt().responses[String(P.qid)].selectedOption === 'A' && attempt().status === 'IN_PROGRESS', 'attempt changed');
  });
  await test('R9: staff read of an attempt needs TEST_ATTEMPTS permission (STUDENT_SUPPORT yes, CONTENT_MANAGER/FINANCE no)', async () => {
    const ok = await call(R.attempt.GET, `/api/student/tests/attempts/${P.attemptId}`, { token: tok.support, params: { attemptId: P.attemptId } });
    const no1 = await call(R.attempt.GET, `/api/student/tests/attempts/${P.attemptId}`, { token: tok.content, params: { attemptId: P.attemptId } });
    const no2 = await call(R.attempt.GET, `/api/student/tests/attempts/${P.attemptId}`, { token: tok.finance, params: { attemptId: P.attemptId } });
    assert(ok.status === 200 && no1.status === 403 && no2.status === 403, `${ok.status} ${no1.status} ${no2.status}`);
  });
  await test('submit is idempotent: a duplicate submit returns the same result, evaluated once', async () => {
    const a = await call(R.submit.POST, `/api/student/tests/attempts/${P.attemptId}/submit`, { method: 'POST', token: tok.buyer, params: { attemptId: P.attemptId }, body: {} });
    const b = await call(R.submit.POST, `/api/student/tests/attempts/${P.attemptId}/submit`, { method: 'POST', token: tok.buyer, params: { attemptId: P.attemptId }, body: {} });
    assert(a.status === 200 && b.status === 200, `${a.status} ${b.status} ${a.text.slice(0, 200)}`);
    const at = attempt();
    assert(at.status === 'COMPLETED' && at.result, 'completed');
    const ra = JSON.stringify(a.body.data?.result || a.body.result), rb = JSON.stringify(b.body.data?.result || b.body.result);
    assert(ra === rb, 'results differ');
  });
  await test('answers cannot be changed after submission', async () => {
    const r = await call(R.answers.POST, `/api/student/tests/attempts/${P.attemptId}/answers`, { method: 'POST', token: tok.buyer, params: { attemptId: P.attemptId }, body: { questionId: P.qid, selectedOption: 'C' } });
    assert(r.status >= 400 && attempt().responses[String(P.qid)].selectedOption === 'A', `${r.status}`);
  });
  await test('result: owner 200, another student 403', async () => {
    const o = await call(R.result.GET, `/api/student/tests/attempts/${P.attemptId}/result`, { token: tok.buyer, params: { attemptId: P.attemptId } });
    const x = await call(R.result.GET, `/api/student/tests/attempts/${P.attemptId}/result`, { token: tok.other, params: { attemptId: P.attemptId } });
    assert(o.status === 200 && x.status === 403, `${o.status} ${x.status}`);
  });

  console.log('\nG. R9 student order route');
  await test('order detail: owner 200, another student 403, CONTENT_MANAGER 403, FINANCE_MANAGER 200', async () => {
    const g = (who) => call(R.studentOrder.GET, `/api/student/orders/${P.buy.orderId}`, { token: tok[who], params: { id: P.buy.orderId } });
    const [a, b, c, d] = [await g('buyer'), await g('other'), await g('content'), await g('finance')];
    assert(a.status === 200 && b.status === 403 && c.status === 403 && d.status === 200, `${a.status} ${b.status} ${c.status} ${d.status}`);
  });

  console.log('\nF. R7 automatic revocation on a confirmed full refund');
  await test('partial refund: access preserved, no revocation, order PARTIALLY_REFUNDED', async () => {
    P.part = await buyViaCheckout('partial', KEY, 'part');
    const r = await call(R.refunds.POST, '/api/admin/refunds', { method: 'POST', token: tok.finance, body: { orderId: P.part.orderId, amount: 100, reason: 'Goodwill partial refund' } });
    assert(r.status === 201 && (r.body.revokedEnrollmentIds || []).length === 0, `${r.status} ${r.text.slice(0, 300)}`);
    assert(await products.hasProductEntitlement(U.partial.id, KEY), 'access lost on partial refund');
  });
  await test('completing the refund (remaining amount) revokes atomically; audit row + notice written', async () => {
    const r = await call(R.refunds.POST, '/api/admin/refunds', { method: 'POST', token: tok.finance, body: { orderId: P.part.orderId, reason: 'Remaining amount refunded' } });
    assert(r.status === 201 && r.body.revokedEnrollmentIds.length === 1, `${r.status} ${r.text.slice(0, 300)}`);
    assert(!(await products.hasProductEntitlement(U.partial.id, KEY)), 'still entitled');
    const c = (await db.query(`SELECT * FROM commerce.enrollment_corrections WHERE enrollment_id = $1`, [r.body.revokedEnrollmentIds[0]])).rows;
    assert(c.length === 1 && c[0].action === 'REVOKE_FULL_REFUND' && c[0].evidence.automatic === true && c[0].actor_admin_role === 'FINANCE_MANAGER', JSON.stringify(c));
    const n = (await db.query(`SELECT * FROM commerce.student_access_notices WHERE correction_id = $1`, [c[0].id])).rows[0];
    assert(n && n.notice_type === 'REVOKED' && n.email_status !== 'SENT', JSON.stringify(n));
    const s = await start('partial', PAID);
    assert(s.status === 402, `start after revoke ${s.status}`);
  });
  await test('single full refund revokes immediately; checkout is allowed again afterwards', async () => {
    P.full = await buyViaCheckout('refundee', KEY, 'full');
    const r = await RefundService.initiateRefund({ orderId: P.full.orderId, reason: 'Full refund requested', adminUserId: U.finance.id, adminRole: 'FINANCE_MANAGER' });
    assert(r.success && r.revokedEnrollmentIds.length === 1, JSON.stringify(r));
    assert(!(await products.hasProductEntitlement(U.refundee.id, KEY)), 'still entitled');
    const c = await checkout('refundee', KEY);
    assert(c.status === 201, `${c.status} ${c.text.slice(0, 200)}`);
  });
  await test('atomicity: if the revocation fails, the refund and order status roll back too', async () => {
    const o = await buyViaCheckout('other', KEY, 'atomic');
    // Force a failure inside the refund transaction: a trigger that rejects the revocation update.
    await db.query(`CREATE OR REPLACE FUNCTION commerce.tsp_block_revoke() RETURNS trigger AS $$ BEGIN IF NEW.access_state = 'REVOKED' THEN RAISE EXCEPTION 'tsp forced failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await db.query(`CREATE TRIGGER tsp_block_revoke BEFORE UPDATE ON commerce.enrollments FOR EACH ROW EXECUTE FUNCTION commerce.tsp_block_revoke()`);
    let threw = false;
    try { await RefundService.initiateRefund({ orderId: o.orderId, reason: 'Full refund requested', adminUserId: U.finance.id, adminRole: 'FINANCE_MANAGER' }); } catch { threw = true; }
    await db.query(`DROP TRIGGER tsp_block_revoke ON commerce.enrollments`);
    const refunds = (await db.query('SELECT COUNT(*)::int c FROM commerce.refunds WHERE order_id = $1', [o.orderId])).rows[0].c;
    const status = (await db.query('SELECT status FROM commerce.orders WHERE id = $1', [o.orderId])).rows[0].status;
    assert(threw && refunds === 0 && status === 'PAID' && (await products.hasProductEntitlement(U.other.id, KEY)), JSON.stringify({ threw, refunds, status }));
  });

  console.log('\nH. Admin learning analytics (genuine data only, RBAC)');
  const analytics = await load('@/app/api/admin/analytics/learning/route');
  await test('designated test identity and staff are excluded; counts reported transparently', async () => {
    const testId = AuthDb.createUser({ fullName: 'Verified Test Student', email: 'test.student@10qchallenge.in', passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, testId);
    tok.testId = (await session.createAuthSession(testId, '127.0.0.1', 't')).token;
    const s = await start('testId', FREE);
    assert(s.status === 200 || s.status === 201, 'test identity start');
    const r = await call(analytics.GET, '/api/admin/analytics/learning', { token: tok.super });
    assert(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
    const d = r.body.data;
    assert(d.population.excludedTestIdentities === 1 && d.population.excludedStaffAccounts === 5, JSON.stringify(d.population));
    const paid = d.tests.find((t) => t.paperId === PAID), free = d.tests.find((t) => t.paperId === FREE);
    // Paper 1: only the buyer's attempt is genuine (SUPER_ADMIN / ACADEMIC_MANAGER previews excluded).
    assert(paid && paid.uniqueStudents === 1 && paid.completed === 1, JSON.stringify(paid));
    // Free paper: the unpaid student counts, the designated test identity does not.
    assert(free && free.uniqueStudents === 1, JSON.stringify(free));
    // Purchasers with CURRENT access only (refunded / revoked buyers are not counted).
    assert(paid.purchasers === 2, `purchasers ${paid.purchasers}`);
    assert(!JSON.stringify(d).includes('test.student@'), 'test identity e-mail leaked');
  });
  // Changed expectation (Phase 3.15 mandate, documented in 10Q_STUDENT_LMS_FINAL_CLOSURE_REPORT.md §15):
  // the WS7 rule let any REPORTS reader see learning analytics. Phase 3.15 requires that the Finance
  // Manager has NO student-learning access; the rule is now REPORTS:read AND TEST_ATTEMPTS:read
  // (Super Admin, Academic Manager, Student Support). Finance / Content are refused; access for the
  // permitted roles is still asserted (stricter, not weaker).
  await test('analytics RBAC: REPORTS + TEST_ATTEMPTS read (SUPER_ADMIN, ACADEMIC_MANAGER, STUDENT_SUPPORT yes; FINANCE_MANAGER, CONTENT_MANAGER no); students 403; anonymous 401', async () => {
    const get = (who) => call(analytics.GET, '/api/admin/analytics/learning', who ? { token: tok[who] } : {});
    const st = {};
    for (const w of ['super', 'academic', 'support', 'finance', 'content', 'buyer', null]) st[w || 'anon'] = (await get(w)).status;
    assert(st.super === 200 && st.academic === 200 && st.support === 200 && st.finance === 403 && st.content === 403 && st.buyer === 403 && st.anon === 401, JSON.stringify(st));
  });

  console.log(`\nTest-series purchase / exam / R7 / R9: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
