#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 2 operational close-out: late-payment timestamps + Super Admin
// payment reconciliation console.
//   1  Timestamps: PayU verify_payment is unsigned and has no documented completion time, so no
//      gateway- or browser-supplied time (e.g. `addedon`) may change the late-payment outcome.
//      Callback receipt time (server clock) is kept separately on the case.
//   2  Role restrictions: list, detail and actions are Super Admin only (Finance, Academic,
//      Content, Support, students and anonymous callers refused; refusals logged).
//   3  Server-side validation of every action; rejected requests change nothing.
//   4  Audit records (actor, timestamp, reason, previous + new status) and idempotency
//      (repeats and concurrent duplicates write exactly one transition).
//   5  No reconciliation action grants or removes access or changes orders / payments.
//   6  Search, filters, pagination; detail history exposes whitelisted fields only.
// Real route handlers (jiti): checkout, PayU callback (verify_payment via the isolated-only mock
// seam) and the reconciliation API. Isolated SQLite / PGlite / JSON store in a temp directory;
// repository data folders and the development commerce database are hashed before and after.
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
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else h.update(path.relative(dir, p)).update(fs.readFileSync(p));
    }
  })(dir);
  return h.digest('hex');
}

if (!process.argv.includes('--main')) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-recon-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(repoRoot, 'database', 'pg_commerce_dev'), path.join(frontendDir, 'database', 'pg_commerce_dev')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, RECON_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders and both development commerce databases are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.RECON_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
const KEY = 'recon_test_key';
const SALT = 'recon_test_salt';
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'recon-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  PAYU_MERCHANT_KEY: KEY, PAYU_MERCHANT_SALT: SALT, PAYU_ENV: 'test',
  PAYU_POST_SERVICE_URL: 'http://127.0.0.1:9/never-called', // the mock seam answers; a real call would fail closed
});
delete process.env.DATABASE_URL;
delete process.env.EMAIL_PROVIDER;

// Fixture: synthetic sandbox courses cloned from course 2.
const courseFile = path.join(store, 'courses.json');
const baseCourses = JSON.parse(fs.readFileSync(courseFile, 'utf8'));
const template = baseCourses.find((c) => String(c.id) === '2') || baseCourses[0];
const mk = (id) => ({ ...template, id, title: `Reconciliation Fixture ${id}`, slug: `reconciliation-fixture-${id}`, isActive: true, archivedAt: undefined, archiveReason: undefined, expiryDate: undefined });
const CA = 9201, CB = 9202;
fs.writeFileSync(courseFile, JSON.stringify([...baseCourses, mk(CA), mk(CB)], null, 2));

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
const SECRET_RE = /recon_test_salt|"hash"|"salt"|merchant_?key|raw_?payload|card_?(no|num)|"bank_ref_num"/i;

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const { PayUService } = await load('@/lib/commerce/payu');
  const { LearningProgressService } = await load('@/lib/learning/progress-service');
  const R = {
    createOrder: await load('@/app/api/checkout/create-order/route'),
    callback: await load('@/app/api/payment/payu-callback/route'),
    recon: await load('@/app/api/admin/payments/reconciliation/route'),
  };

  const verified = new Map();
  PayUService.setMockVerifyPayment(async (txnid) => verified.get(txnid) || null);

  const pw = await hashPassword('Recon-Test-2026x');
  const stamp = Date.now().toString(36);
  const mkAdmin = (n, adminRole) => AuthDb.createUser({ fullName: `Admin ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole, isActive: true });
  // Checkout needs a verified e-mail: this suite's synthetic students are verified (test-only helper).
  const mkStudent = (n) => { const u = AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, u); return u; };
  const admins = {
    super: mkAdmin('super', 'SUPER_ADMIN'), finance: mkAdmin('finance', 'FINANCE_MANAGER'), academic: mkAdmin('academic', 'ACADEMIC_MANAGER'),
    content: mkAdmin('content', 'CONTENT_MANAGER'), support: mkAdmin('support', 'STUDENT_SUPPORT'),
  };
  const tok = {};
  for (const [k, u] of Object.entries(admins)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
  const S = {};
  for (const n of ['late1', 'late2', 'late3', 'late4', 'ontime', 'forged', 'unverified']) {
    S[n] = mkStudent(n);
    tok[`s_${n}`] = (await session.createAuthSession(S[n], '127.0.0.1', 't')).token;
  }

  const call = async (handler, url, { method = 'GET', body, rawBody, token } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined || rawBody !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const RECON = '/api/admin/payments/reconciliation';
  const list = (qs = '', token = tok.super) => call(R.recon.GET, `${RECON}${qs}`, { token });
  const post = (body, token = tok.super) => call(R.recon.POST, RECON, { method: 'POST', token, body });
  const checkout = (who, courseId) => call(R.createOrder.POST, '/api/checkout/create-order', { method: 'POST', token: tok[`s_${who}`], body: { courseId: String(courseId), billingFullName: `Student ${who}`, billingEmail: `${who}-${stamp}@test.invalid`, billingStateCode: 'KA' } });
  let payCounter = 0;
  // PayU-style callback. `addedon` (an unsigned PayU field) can be supplied both in the browser
  // form and in the verify_payment answer: it must never influence the outcome.
  const callback = async (orderResp, { verify = 'success', forgeHash = false, addedon, verifyAddedon } = {}) => {
    const p = orderResp.body.paymentGatewayPayload;
    const id = `recon-pay-${stamp}-${++payCounter}`;
    if (verify === 'success') verified.set(p.txnid, { status: 'success', txnid: p.txnid, mihpayid: id, amt: p.amount, ...(verifyAddedon ? { addedon: verifyAddedon } : {}) });
    else verified.delete(p.txnid);
    const form = { key: p.key, txnid: p.txnid, amount: p.amount, productinfo: p.productinfo, firstname: p.firstname, email: p.email, udf1: p.udf1, udf2: p.udf2, status: 'success', mihpayid: id };
    if (addedon) form.addedon = addedon;
    form.hash = forgeHash ? 'f'.repeat(128) : sha512([SALT, 'success', '', '', '', '', '', '', '', '', p.udf2, p.udf1, p.email, p.firstname, p.productinfo, p.amount, p.txnid, KEY].join('|'));
    const res = await R.callback.POST(new NextRequest('http://localhost:3000/api/payment/payu-callback', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }));
    return { status: res.status, location: res.headers.get('location') || '', mihpayid: id };
  };

  const db = await getCommerceDb();
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const all = async (sql, params) => (await db.query(sql, params)).rows;
  const orderOf = (resp) => one(`SELECT * FROM commerce.orders WHERE id = $1`, [resp.body.order.id]);
  const expireAgo = (resp, minutes) => db.query(`UPDATE commerce.orders SET expires_at = NOW() - make_interval(mins => $2::int) WHERE id = $1`, [resp.body.order.id, minutes]);
  const paymentsOf = (resp) => all(`SELECT * FROM commerce.payments WHERE order_id = $1`, [resp.body.order.id]);
  const casesOf = (resp) => all(`SELECT * FROM commerce.payment_reconciliation_cases WHERE order_id = $1`, [resp.body.order.id]);
  const currentEnrolments = (u, c) => all(`SELECT * FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2 AND access_state <> 'REVOKED'`, [u.id, String(c)]);
  const eligible = (u, c) => LearningProgressService.isStudentEligibleForCourse(u.id, Number(c));
  // PayU `addedon` format ("YYYY-MM-DD HH:MM:SS", no time zone): a time BEFORE the order expiry.
  const payuTime = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
  const P = {};

  console.log('\n1. Late-payment timestamps (no trustworthy PayU completion time exists)');
  await test('verified payment with gateway/browser "addedon" BEFORE expiry, callback AFTER expiry -> still late: RECEIVED_LATE + case, no access, no invoice', async () => {
    P.late1 = await checkout('late1', CA);
    assert(P.late1.status === 201, P.late1.text.slice(0, 200));
    const created = new Date((await orderOf(P.late1)).created_at);
    await expireAgo(P.late1, 5);
    const claimed = payuTime(new Date(created.getTime() + 60000)); // "paid" 1 minute after creation
    const cb = await callback(P.late1, { addedon: claimed, verifyAddedon: claimed });
    assert(cb.status === 303 && cb.location.includes('reason=LATE_PAYMENT_UNDER_REVIEW'), cb.location);
    const o = await orderOf(P.late1);
    const pays = await paymentsOf(P.late1);
    const cases = await casesOf(P.late1);
    assert(o.status === 'EXPIRED', o.status);
    assert(pays.length === 1 && pays[0].settlement_status === 'RECEIVED_LATE', JSON.stringify(pays.map((p) => p.settlement_status)));
    assert(cases.length === 1 && cases[0].case_type === 'LATE_PAYMENT_EXPIRED_ORDER' && cases[0].status === 'OPEN', JSON.stringify(cases));
    assert((await currentEnrolments(S.late1, CA)).length === 0 && !(await eligible(S.late1, CA)), 'access granted on an unverified timestamp');
    assert(!(await one(`SELECT 1 AS x FROM commerce.invoices WHERE order_id = $1`, [P.late1.body.order.id])), 'invoice issued');
    P.late1Case = cases[0];
  });
  await test('stored times are server-clock times: payment settled_at and case created_at are after expiry, not the claimed addedon', async () => {
    const o = await orderOf(P.late1);
    const pay = (await paymentsOf(P.late1))[0];
    const exp = new Date(o.expires_at).getTime();
    assert(new Date(pay.settled_at).getTime() > exp, `settled_at ${pay.settled_at} <= expires_at ${o.expires_at}`);
    assert(new Date(P.late1Case.created_at).getTime() > exp, 'case created_at');
    assert(Math.abs(new Date(pay.settled_at).getTime() - Date.now()) < 120000, 'settled_at is not the server time');
  });
  await test('the console reports the callback receipt time (server clock) separately from the order expiry time', async () => {
    const r = await list(`?search=${encodeURIComponent(P.late1.body.order.orderNumber)}&status=ALL`);
    const c = r.body.data && r.body.data[0];
    assert(r.status === 200 && c && c.callbackReceivedAt && c.orderExpiresAt, JSON.stringify(r.body).slice(0, 300));
    assert(new Date(c.callbackReceivedAt).getTime() > new Date(c.orderExpiresAt).getTime(), 'callback time not after expiry');
    assert(new Date(c.callbackReceivedAt).getTime() === new Date(P.late1Case.created_at).getTime(), 'callback time is not the case receipt time');
  });
  await test('forged callback (bad hash) carrying an early addedon is rejected: no payment, no case, no access', async () => {
    const o = await checkout('forged', CA);
    await expireAgo(o, 5);
    const cb = await callback(o, { forgeHash: true, addedon: payuTime(new Date(Date.now() - 3600000)) });
    assert(!cb.location.includes('payment-success'), cb.location);
    assert((await paymentsOf(o)).length === 0 && (await casesOf(o)).length === 0 && (await currentEnrolments(S.forged, CA)).length === 0, 'forged callback recorded');
  });
  await test('valid hash but verify_payment does not confirm (unverified) with an early addedon: no payment, no case, no access', async () => {
    const o = await checkout('unverified', CA);
    const cb = await callback(o, { verify: 'none', addedon: payuTime(new Date(Date.now() - 60000)) });
    assert(!cb.location.includes('payment-success'), cb.location);
    assert((await paymentsOf(o)).length === 0 && (await casesOf(o)).length === 0 && (await currentEnrolments(S.unverified, CA)).length === 0, 'unverified callback recorded');
    assert((await orderOf(o)).status !== 'PAID', 'order marked paid');
  });
  await test('regression: verified callback BEFORE expiry still grants access once (PAID, SETTLED, one enrolment, no case)', async () => {
    const o = await checkout('ontime', CA);
    const cb = await callback(o, { addedon: payuTime(new Date(Date.now() + 86400000)) /* a late claim must not hurt either */ });
    assert(cb.location.includes('payment-success'), cb.location);
    assert((await orderOf(o)).status === 'PAID' && (await paymentsOf(o))[0].settlement_status === 'SETTLED', 'not settled');
    assert((await currentEnrolments(S.ontime, CA)).length === 1 && (await eligible(S.ontime, CA)) && (await casesOf(o)).length === 0, 'access');
  });

  // More cases for list / action tests.
  for (const [who, course] of [['late2', CA], ['late3', CB], ['late4', CB]]) {
    P[who] = await checkout(who, course);
    await expireAgo(P[who], 2);
    const cb = await callback(P[who]);
    P[`${who}Pay`] = cb.mihpayid;
    P[`${who}Case`] = (await casesOf(P[who]))[0];
  }

  console.log('\n2. Role restrictions (Super Admin only)');
  for (const who of ['finance', 'academic', 'content', 'support']) {
    await test(`${who} admin: list, case detail and every action refused (403); case unchanged; refusal logged`, async () => {
      const id = P.late2Case.id;
      const logsBefore = AuthDb.getDb().prepare(`SELECT COUNT(*) AS n FROM admin_activity_logs WHERE userId = ? AND action = 'PERMISSION_DENIED'`).get(admins[who].id).n;
      assert((await list('', tok[who])).status === 403, 'list');
      assert((await list(`?caseId=${id}`, tok[who])).status === 403, 'detail');
      for (const body of [
        { caseId: id, status: 'REFUND_INITIATED', note: 'Refund raised in PayU dashboard', reference: 'PAYU-RF-X1' },
        { caseId: id, status: 'REFUNDED', note: 'Refund confirmed by PayU support', reference: 'PAYU-RF-X1' },
        { caseId: id, status: 'CLOSED', note: 'Resolved with the student directly' },
      ]) assert((await post(body, tok[who])).status === 403, `post ${body.status}`);
      assert((await one(`SELECT status FROM commerce.payment_reconciliation_cases WHERE id = $1`, [id])).status === 'OPEN', 'case changed');
      const logsAfter = AuthDb.getDb().prepare(`SELECT COUNT(*) AS n FROM admin_activity_logs WHERE userId = ? AND action = 'PERMISSION_DENIED'`).get(admins[who].id).n;
      assert(logsAfter >= logsBefore + 5, `denials logged ${logsBefore} -> ${logsAfter}`);
    });
  }
  await test('student token and anonymous caller are refused (403 / 401)', async () => {
    assert((await list('', tok.s_late2)).status === 403, 'student list');
    assert((await post({ caseId: P.late2Case.id, status: 'CLOSED', note: 'Student trying to close' }, tok.s_late2)).status === 403, 'student post');
    assert((await list('', null)).status === 401, 'anonymous list');
    assert((await post({ caseId: P.late2Case.id, status: 'CLOSED', note: 'Anonymous trying to close' }, null)).status === 401, 'anonymous post');
  });
  await test('admin page /admin/reconciliation is visible to Super Admin only (unmapped module => Super Admin)', async () => {
    const { canReadAdminPath } = await load('@/lib/auth/adminAccess');
    const { permissionsForRole } = await load('@/lib/auth/permissions');
    assert(canReadAdminPath(permissionsForRole('SUPER_ADMIN'), '/admin/reconciliation') === true, 'super');
    for (const r of ['FINANCE_MANAGER', 'ACADEMIC_MANAGER', 'CONTENT_MANAGER', 'STUDENT_SUPPORT']) assert(canReadAdminPath(permissionsForRole(r), '/admin/reconciliation') === false, r);
  });

  console.log('\n3. Server-side validation (rejected requests change nothing)');
  await test('invalid inputs are rejected with specific codes and no case row or audit event changes', async () => {
    const id = P.late2Case.id;
    const snap = async () => JSON.stringify([await one(`SELECT * FROM commerce.payment_reconciliation_cases WHERE id = $1`, [id]), (await one(`SELECT COUNT(*)::int n FROM commerce.payment_events WHERE event_type = 'RECONCILIATION_STATUS_CHANGED'`)).n]);
    const before = await snap();
    const cases = [
      [{ status: 'CLOSED', note: 'Missing the case identifier' }, 400, 'INVALID_CASE_ID'],
      [{ caseId: 'not-a-uuid', status: 'CLOSED', note: 'Malformed case identifier' }, 400, 'INVALID_CASE_ID'],
      [{ caseId: "' OR 1=1 --", status: 'CLOSED', note: 'SQL injection attempt here' }, 400, 'INVALID_CASE_ID'],
      [{ caseId: crypto.randomUUID(), status: 'CLOSED', note: 'Case that does not exist' }, 404, 'CASE_NOT_FOUND'],
      [{ caseId: id, status: 'OPEN', note: 'Re-opening is not an action' }, 400, 'INVALID_STATUS'],
      [{ caseId: id, status: 'PAID', note: 'Trying to mark the order paid' }, 400, 'INVALID_STATUS'],
      [{ caseId: id, status: 'GRANT_ACCESS', note: 'Trying to grant course access' }, 400, 'INVALID_STATUS'],
      [{ caseId: id, status: 'CLOSED' }, 400, 'NOTE_REQUIRED'],
      [{ caseId: id, status: 'CLOSED', note: '   short   ' }, 400, 'NOTE_REQUIRED'],
      [{ caseId: id, status: 'CLOSED', note: 'x'.repeat(2001) }, 400, 'NOTE_TOO_LONG'],
      [{ caseId: id, status: 'CLOSED', note: 12345678901 }, 400, 'NOTE_REQUIRED'],
      [{ caseId: id, status: 'REFUND_INITIATED', note: 'Refund raised in PayU dashboard' }, 400, 'REFERENCE_REQUIRED'],
      [{ caseId: id, status: 'REFUNDED', note: 'Refund confirmed by PayU support' }, 400, 'REFERENCE_REQUIRED'],
      [{ caseId: id, status: 'REFUNDED', note: 'Refund confirmed by PayU support', reference: 'ab' }, 400, 'REFERENCE_REQUIRED'],
      [{ caseId: id, status: 'REFUNDED', note: 'Refund confirmed by PayU support', reference: '<script>x</script>' }, 400, 'REFERENCE_REQUIRED'],
      [{ caseId: id, status: 'CLOSED', note: 'Resolved with a bad reference', reference: 'bad ref with spaces' }, 400, 'INVALID_REFERENCE'],
    ];
    for (const [body, st, code] of cases) {
      const r = await post(body);
      assert(r.status === st && r.body.code === code, `${JSON.stringify(body).slice(0, 80)} -> ${r.status} ${r.body.code}`);
    }
    for (const raw of ['not json', '[]', 'null']) {
      const r = await call(R.recon.POST, RECON, { method: 'POST', token: tok.super, rawBody: raw });
      assert(r.status === 400, `${raw} -> ${r.status}`);
    }
    assert((await snap()) === before, 'a rejected request changed state');
  });
  await test('rejected attempts are recorded in the admin change audit (result REJECTED)', async () => {
    const n = AuthDb.getDb().prepare(`SELECT COUNT(*) AS n FROM admin_activity_logs WHERE userId = ? AND action = 'RECONCILIATION_STATUS_CHANGE' AND details LIKE '%REJECTED%'`).get(admins.super.id).n;
    assert(n >= 16, `rejected audit rows=${n}`);
  });

  console.log('\n4. Actions: audit records and idempotency; 5. no access change');
  const accessSnapshot = async () => JSON.stringify({
    enr: await all(`SELECT id, user_id, course_id, access_state, order_id FROM commerce.enrollments ORDER BY id`),
    ord: await all(`SELECT id, status FROM commerce.orders ORDER BY id`),
    pay: await all(`SELECT id, settlement_status, amount FROM commerce.payments ORDER BY id`),
    inv: (await one(`SELECT COUNT(*)::int n FROM commerce.invoices`)).n,
    ref: (await one(`SELECT COUNT(*)::int n FROM commerce.refunds`)).n,
  });
  const accessBefore = await accessSnapshot();
  await test('refund initiated -> refund completed (PayU reference): each transition records actor, time, reason, previous and new status', async () => {
    const id = P.late2Case.id;
    const r1 = await post({ caseId: id, status: 'REFUND_INITIATED', note: 'Refund raised in the PayU dashboard', reference: 'PAYU-RQ-77001' });
    assert(r1.status === 200 && r1.body.duplicate === false && r1.body.previousStatus === 'OPEN' && r1.body.case.status === 'REFUND_INITIATED', JSON.stringify(r1.body));
    const r2 = await post({ caseId: id, status: 'REFUNDED', note: 'PayU confirmed the refund to source', reference: 'PAYU-RF-77002' });
    assert(r2.status === 200 && r2.body.previousStatus === 'REFUND_INITIATED' && r2.body.case.status === 'REFUNDED' && r2.body.case.resolutionReference === 'PAYU-RF-77002', JSON.stringify(r2.body));
    const row = await one(`SELECT * FROM commerce.payment_reconciliation_cases WHERE id = $1`, [id]);
    assert(Number(row.resolved_by) === admins.super.id && row.resolved_at && row.resolution_note === 'PayU confirmed the refund to source', JSON.stringify(row));
    const ev = await all(`SELECT payload, created_at, source FROM commerce.payment_events WHERE event_type = 'RECONCILIATION_STATUS_CHANGED' AND payload->>'caseId' = $1 ORDER BY created_at, id`, [id]);
    assert(ev.length === 2, `events=${ev.length}`);
    assert(ev[0].payload.from === 'OPEN' && ev[0].payload.to === 'REFUND_INITIATED' && ev[0].payload.actorId === admins.super.id && ev[0].payload.note && ev[0].payload.reference === 'PAYU-RQ-77001' && ev[0].created_at && ev[0].source === 'ADMIN', JSON.stringify(ev[0]));
    assert(ev[1].payload.from === 'REFUND_INITIATED' && ev[1].payload.to === 'REFUNDED' && ev[1].payload.reference === 'PAYU-RF-77002', JSON.stringify(ev[1]));
    const audit = AuthDb.getDb().prepare(`SELECT details FROM admin_activity_logs WHERE userId = ? AND action = 'RECONCILIATION_STATUS_CHANGE' AND entityId = ? AND details LIKE '%SUCCESS%' ORDER BY id`).all(admins.super.id, id);
    assert(audit.length === 2 && audit[1].details.includes('REFUND_INITIATED') && audit[1].details.includes('REFUNDED'), JSON.stringify(audit));
  });
  await test('idempotency: repeating the completed transition is a no-op (duplicate=true, no new event); terminal state cannot move', async () => {
    const id = P.late2Case.id;
    const n0 = (await all(`SELECT 1 FROM commerce.payment_events WHERE payload->>'caseId' = $1`, [id])).length;
    const again = await post({ caseId: id, status: 'REFUNDED', note: 'PayU confirmed the refund to source', reference: 'PAYU-RF-77002' });
    assert(again.status === 200 && again.body.duplicate === true, JSON.stringify(again.body));
    const other = await post({ caseId: id, status: 'REFUNDED', note: 'Different reference on a refunded case', reference: 'PAYU-RF-99999' });
    assert(other.status === 409 && other.body.code === 'INVALID_TRANSITION', JSON.stringify(other.body));
    assert((await post({ caseId: id, status: 'CLOSED', note: 'Trying to close a refunded case' })).body.code === 'INVALID_TRANSITION');
    assert((await post({ caseId: id, status: 'REFUND_INITIATED', note: 'Trying to go backwards here', reference: 'PAYU-RQ-1' })).body.code === 'INVALID_TRANSITION');
    assert((await all(`SELECT 1 FROM commerce.payment_events WHERE payload->>'caseId' = $1`, [id])).length === n0, 'new event written');
  });
  await test('resolution without refund (mandatory reason): OPEN -> CLOSED; 6 concurrent identical requests write exactly one transition', async () => {
    const id = P.late3Case.id;
    const body = { caseId: id, status: 'CLOSED', note: 'Student asked to keep payment as credit; handled offline' };
    const rs = await Promise.all(Array.from({ length: 6 }, () => post(body)));
    assert(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status)));
    assert(rs.filter((r) => r.body.duplicate === false).length === 1 && rs.filter((r) => r.body.duplicate === true).length === 5, JSON.stringify(rs.map((r) => r.body.duplicate)));
    const ev = await all(`SELECT payload FROM commerce.payment_events WHERE event_type = 'RECONCILIATION_STATUS_CHANGED' AND payload->>'caseId' = $1`, [id]);
    assert(ev.length === 1 && ev[0].payload.from === 'OPEN' && ev[0].payload.to === 'CLOSED' && ev[0].payload.reference === null, JSON.stringify(ev));
    const row = await one(`SELECT * FROM commerce.payment_reconciliation_cases WHERE id = $1`, [id]);
    assert(row.status === 'CLOSED' && row.resolution_reference === null && Number(row.resolved_by) === admins.super.id, JSON.stringify(row));
  });
  await test('database constraint backstop: a non-OPEN case without actor / reason cannot be written directly', async () => {
    let err = null;
    try { await db.query(`UPDATE commerce.payment_reconciliation_cases SET status = 'CLOSED', resolved_by = NULL, resolution_note = NULL WHERE id = $1`, [P.late4Case.id]); } catch (e) { err = e; }
    assert(err && /chk_reconciliation_resolution/.test(String(err.message)), String(err && err.message));
  });
  await test('no reconciliation action granted or removed access, or changed orders, payments, invoices or refunds', async () => {
    assert((await accessSnapshot()) === accessBefore, 'access / commerce state changed');
    for (const who of ['late1', 'late2', 'late3']) assert(!(await eligible(S[who], who === 'late3' ? CB : CA)), `${who} gained access`);
    assert(await eligible(S.ontime, CA), 'on-time student lost access');
  });

  console.log('\n6. Search, filters, pagination, detail view, no secrets');
  await test('list: required columns present; counts by status; filters by status and case type', async () => {
    const r = await list('?status=ALL&pageSize=100');
    assert(r.status === 200 && r.body.total === 4 && r.body.data.length === 4, `total=${r.body.total}`);
    const c = r.body.data.find((x) => x.id === P.late2Case.id);
    for (const k of ['student', 'course', 'orderNumber', 'gatewayPaymentId', 'merchantTxnId', 'verifiedAmount', 'orderExpiresAt', 'callbackReceivedAt', 'reason', 'caseType', 'status']) assert(c[k] !== undefined && c[k] !== null, `missing ${k}`);
    assert(c.student.name === 'Student late2' && c.student.email === `late2-${stamp}@test.invalid` && c.course.title === `Reconciliation Fixture ${CA}`, JSON.stringify(c));
    assert(c.gatewayPaymentId === P.late2Pay && c.verifiedAmount > 0, JSON.stringify(c));
    assert(r.body.counts.OPEN === 2 && r.body.counts.REFUNDED === 1 && r.body.counts.CLOSED === 1, JSON.stringify(r.body.counts));
    assert((await list('?status=OPEN')).body.total === 2 && (await list('?status=REFUNDED')).body.data[0].id === P.late2Case.id, 'status filter');
    assert((await list('?status=ALL&caseType=LATE_PAYMENT_EXPIRED_ORDER')).body.total === 4 && (await list('?status=ALL&caseType=DUPLICATE_PAYMENT_EXISTING_ACCESS')).body.total === 0, 'case type filter');
    assert((await list('?status=BOGUS&caseType=BOGUS')).body.total === 4, 'unknown filter values must be ignored, not error');
  });
  await test('search by order number, PayU reference, merchant txn ID, student email and name; LIKE wildcards are literal', async () => {
    const one1 = async (q) => (await list(`?status=ALL&search=${encodeURIComponent(q)}`)).body;
    assert((await one1(P.late3.body.order.orderNumber)).data[0].id === P.late3Case.id, 'order number');
    assert((await one1(P.late4Pay)).data[0].id === P.late4Case.id, 'PayU id');
    const txn = P.late2.body.paymentGatewayPayload.txnid;
    assert((await one1(txn)).data[0].id === P.late2Case.id, 'merchant txn');
    assert((await one1(`late1-${stamp}@test.invalid`)).total === 1, 'email');
    assert((await one1('Student late4')).total === 1, 'name');
    assert((await one1('%')).total === 0 && (await one1('_')).total === 0, 'wildcards not escaped');
    assert((await one1('zzz-no-such-thing')).total === 0, 'no match');
  });
  await test('pagination: pageSize and page are honoured and clamped', async () => {
    const p1 = await list('?status=ALL&pageSize=3&page=1');
    const p2 = await list('?status=ALL&pageSize=3&page=2');
    assert(p1.body.data.length === 3 && p2.body.data.length === 1 && p1.body.total === 4, `${p1.body.data.length} ${p2.body.data.length}`);
    assert(!p1.body.data.some((a) => p2.body.data.some((b) => b.id === a.id)), 'pages overlap');
    const big = await list('?status=ALL&pageSize=100000&page=-5');
    assert(big.status === 200 && big.body.pageSize === 100 && big.body.page === 1, JSON.stringify({ ps: big.body.pageSize, p: big.body.page }));
  });
  await test('detail view: case fields plus audit history with actor names; only whitelisted fields; invalid / unknown id rejected', async () => {
    const r = await list(`?caseId=${P.late2Case.id}`);
    assert(r.status === 200 && r.body.case.id === P.late2Case.id && Array.isArray(r.body.history), r.text.slice(0, 200));
    const types = r.body.history.map((h) => h.eventType);
    assert(types.includes('LATE_PAYMENT_RECORDED') && types.filter((t) => t === 'RECONCILIATION_STATUS_CHANGED').length === 2, JSON.stringify(types));
    const tr = r.body.history.filter((h) => h.eventType === 'RECONCILIATION_STATUS_CHANGED');
    assert(tr[0].actor && tr[0].actor.name === 'Admin super' && tr[0].details.from === 'OPEN' && tr[1].details.to === 'REFUNDED', JSON.stringify(tr));
    assert(r.body.case.resolvedBy && r.body.case.resolvedBy.name === 'Admin super', JSON.stringify(r.body.case.resolvedBy));
    assert((await list('?caseId=nope')).status === 400 && (await list(`?caseId=${crypto.randomUUID()}`)).status === 404, 'bad ids');
  });
  await test('no secret, hash, salt, key or raw gateway payload in any list / detail / action response', async () => {
    const texts = [
      (await list('?status=ALL&pageSize=100')).text,
      ...(await Promise.all([P.late1Case, P.late2Case, P.late3Case, P.late4Case].map((c) => list(`?caseId=${c.id}`)))).map((r) => r.text),
      (await post({ caseId: P.late4Case.id, status: 'REFUND_INITIATED', note: 'Refund raised in PayU dashboard', reference: 'PAYU-RQ-88001' })).text,
    ];
    for (const t of texts) assert(!SECRET_RE.test(t) && !t.includes(KEY), `sensitive data exposed: ${(t.match(SECRET_RE) || [])[0]}`);
    // the payment_events table itself may hold richer payloads; the API must not pass them through
    await db.query(`INSERT INTO commerce.payment_events (order_id, payment_id, event_type, severity, source, payload) VALUES ($1, $2, 'TEST_RAW_EVENT', 'INFO', 'TEST', $3)`, [P.late4Case.order_id, P.late4Case.payment_id, JSON.stringify({ hash: 'abc', salt: SALT, key: KEY, raw_payload: { card_no: '4111' }, reason: 'visible reason' })]);
    const d = await list(`?caseId=${P.late4Case.id}`);
    const ev = d.body.history.find((h) => h.eventType === 'TEST_RAW_EVENT');
    assert(ev && JSON.stringify(ev.details) === JSON.stringify({ reason: 'visible reason' }), JSON.stringify(ev));
    assert(!SECRET_RE.test(d.text) && !d.text.includes(KEY) && !d.text.includes('4111'), 'raw payload leaked');
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
