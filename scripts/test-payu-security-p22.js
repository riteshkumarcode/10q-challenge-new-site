#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — PHASE 2.2: PAYU PAYMENT SECURITY TESTS
//
// Exercises the REAL modules: app/api/payment/payu-callback/route.ts,
// lib/commerce/payu.ts, lib/commerce/order-service.ts, the real
// commerce.settle_payment_authoritative stored procedure, RefundService and
// LearningProgressService (classroom access decision) — loaded via jiti.
//
// Isolation & safety:
//  - Disposable PGlite commerce DB in a fresh OS temp root (TEST_DATABASE_MODE=isolated,
//    enforced by lib/db-guard.ts) + temp courses.json (DATA_STORE_DIR). Root deleted at end.
//  - PayU verify_payment is a LOCAL stub HTTP server on 127.0.0.1 that checks the
//    documented request hash sha512(key|command|var1|salt). No real PayU call,
//    no real payment, no remote host.
//  - Merchant key/salt are random per run (never real credentials); the runner
//    fails if the salt appears in any output.
//
// Usage: node scripts/test-payu-security-p22.js
// ==============================================================================

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const CASE = process.env.P22_CASE;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        -> ${err && err.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }
const sha512 = (s) => crypto.createHash('sha512').update(s).digest('hex');

const KEY = process.env.PAYU_MERCHANT_KEY;
const SALT = process.env.PAYU_MERCHANT_SALT;

/** PayU documented reverse (response) hash. */
function reverseHash(p, salt = SALT, key = KEY) {
  const seq = [salt, p.status, '', '', '', '', '', p.udf5 || '', p.udf4 || '', p.udf3 || '', p.udf2 || '', p.udf1 || '',
    p.email || '', p.firstname || '', p.productinfo || '', p.amount, p.txnid, key].join('|');
  return sha512(p.additionalCharges ? `${p.additionalCharges}|${seq}` : seq);
}
/** The pre-fix, NON-documented formula (missing the five empty udf10..udf6 slots). */
function legacyReverseHash(p) {
  return sha512([SALT, p.status, p.udf5 || '', p.udf4 || '', p.udf3 || '', p.udf2 || '', p.udf1 || '',
    p.email || '', p.firstname || '', p.productinfo || '', p.amount, p.txnid, KEY].join('|'));
}

// ------------------------------------------------------------------------------
// Local verify_payment stub (behaviour per txnid)
// ------------------------------------------------------------------------------
const verifyBehaviour = new Map(); // txnid -> fn(txnid) => { httpStatus, body }
let verifyCalls = 0;
let badVerifyRequestHash = 0;
function startVerifyStub() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    verifyCalls++;
    const txnid = form.get('var1');
    const expected = sha512(`${KEY}|verify_payment|${txnid}|${SALT}`);
    if (form.get('key') !== KEY || form.get('command') !== 'verify_payment' || form.get('hash') !== expected) badVerifyRequestHash++;
    const fn = verifyBehaviour.get(txnid) || defaultVerify;
    const out = fn(txnid);
    res.writeHead(out.httpStatus || 200, { 'content-type': 'application/json' });
    res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}
const attemptsByTxn = new Map(); // txnid -> { amount, udf1, udf2, mihpayid }
function defaultVerify(txnid) {
  const a = attemptsByTxn.get(txnid);
  if (!a) return { body: { status: 1, msg: '1 out of 1 Transactions Fetched Successfully', transaction_details: { [txnid]: { mihpayid: 'Not Found', status: 'Not Found' } } } };
  return { body: { status: 1, transaction_details: { [txnid]: { mihpayid: a.mihpayid, txnid, status: 'success', amt: a.amount, udf1: a.udf1, udf2: a.udf2, unmappedstatus: 'captured' } } } };
}
const tx = (txnid, details) => ({ body: { status: 1, transaction_details: { [txnid]: details } } });

// ------------------------------------------------------------------------------
// Child scenarios
// ------------------------------------------------------------------------------
/**
 * Test-harness fix (no effect on the application): under jiti on Windows the SAME source file
 * is cached under two spellings ("D:\...\db.ts" via relative imports, "D:/.../db.ts" via '@/'
 * alias imports), which yields duplicate module instances — e.g. two PGlite engines on one
 * directory and two PayUService mock seams in one process. Next.js bundles never do this.
 * Make both spellings of every frontend source file share one require.cache slot.
 * Verified by harness test 0.
 */
function unifyModuleCacheKeys(root, dirs) {
  const Module = require('module');
  const cache = Module._cache;
  const slots = new Map();
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(e.name)) continue;
      const native = p;
      for (const k of [native, p.split(path.sep).join('/')]) {
        Object.defineProperty(cache, k, {
          configurable: true, enumerable: true,
          get() { return slots.get(native); }, set(v) { slots.set(native, v); },
        });
      }
      n++;
    }
  };
  for (const d of dirs) walk(path.join(root, d));
  return n;
}

async function setup() {
  unifyModuleCacheKeys(frontendDir, ['lib', 'app']);
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
  const load = (rel) => jiti.import(path.join(frontendDir, rel));
  const stub = await startVerifyStub();
  process.env.PAYU_POST_SERVICE_URL = `http://127.0.0.1:${stub.address().port}/merchant/postservice.php?form=2`;
  const { NextRequest } = await load('node_modules/next/server.js');
  const route = await load('app/api/payment/payu-callback/route.ts');
  const { OrderService } = await load('lib/commerce/order-service.ts');
  const { PayUService } = await load('lib/commerce/payu.ts');
  const { RefundService } = await load('lib/commerce/refund-service.ts');
  const { LearningProgressService } = await load('lib/learning/progress-service.ts');
  const { getCommerceDb, closeCommerceDb } = await load('lib/commerce/db.ts');
  const db = await getCommerceDb();

  // Checkout needs a verified e-mail: each order gets a synthetic, verified student in the suite's
  // throw-away auth database (test-only helper; the application rule is unchanged).
  const { AuthDb } = await load('lib/auth/database.ts');
  const { createVerifiedStudent } = require('./lib/verified-test-students');
  let userSeq = 70000 + Math.floor(Math.random() * 1000);
  const verifiedUid = () => createVerifiedStudent(AuthDb, { fullName: `P22 Student ${++userSeq}`, email: `p22-${userSeq}-${Date.now()}@test.invalid`, passwordHash: 'x' }).id;
  async function newOrder({ courseId = '9001', userId } = {}) {
    const uid = userId || verifiedUid();
    const out = await OrderService.createOrder({
      userId: uid, courseId, billingFullName: 'P22 Student', billingEmail: `p22-${uid}@test.invalid`, billingStateCode: 'DL',
    });
    const p = out.payuParams;
    const mihpayid = `MIH${crypto.randomBytes(6).toString('hex')}`;
    attemptsByTxn.set(p.txnid, { amount: p.amount, udf1: p.udf1, udf2: p.udf2, mihpayid });
    return { ...out, uid, p, mihpayid };
  }
  function callbackPayload(o, { status = 'success', ...over } = {}) {
    const p = {
      key: KEY, txnid: o.p.txnid, amount: o.p.amount, productinfo: o.p.productinfo, firstname: o.p.firstname,
      email: o.p.email, udf1: o.p.udf1, udf2: o.p.udf2, status, mihpayid: o.mihpayid, ...over,
    };
    if (!('hash' in over)) p.hash = reverseHash(p);
    return p;
  }
  async function postCallback(payload) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(payload)) if (v !== undefined) body.append(k, String(v));
    const res = await route.POST(new NextRequest('http://localhost:3000/api/payment/payu-callback', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    }));
    const loc = res.headers.get('location') || '';
    const u = new URL(loc);
    return { status: res.status, path: u.pathname, reason: u.searchParams.get('reason'), loc };
  }
  async function state(o) {
    const q = async (sql, a) => (await db.query(sql, a)).rows;
    const [order] = await q('SELECT status FROM commerce.orders WHERE id = $1', [o.order.id]);
    const [attempt] = await q('SELECT status FROM commerce.payment_attempts WHERE id = $1', [o.paymentAttempt.id]);
    const payments = await q('SELECT id, gateway_payment_id, settlement_status FROM commerce.payments WHERE order_id = $1', [o.order.id]);
    const enrollments = await q('SELECT id, settlement_status, access_state FROM commerce.enrollments WHERE user_id = $1', [o.uid]);
    const invoices = await q('SELECT id FROM commerce.invoices WHERE order_id = $1', [o.order.id]);
    const items = await q('SELECT id FROM commerce.order_items WHERE order_id = $1', [o.order.id]);
    const eligible = await LearningProgressService.isStudentEligibleForCourse(o.uid, Number(o.order.courseId || 9001));
    return { order: order.status, attempt: attempt.status, payments, enrollments, invoices, items, eligible };
  }
  async function assertNotPaid(o, label, { attemptMustBe } = {}) {
    const s = await state(o);
    assert(s.order === 'PENDING_PAYMENT', `${label}: order status ${s.order}`);
    assert(s.payments.length === 0 && s.enrollments.length === 0 && !s.eligible, `${label}: payment/enrollment/access granted`);
    if (attemptMustBe) assert(attemptMustBe.includes(s.attempt), `${label}: attempt status ${s.attempt}`);
    return s;
  }
  return { load, db, stub, route, OrderService, PayUService, RefundService, LearningProgressService, closeCommerceDb, newOrder, callbackPayload, postCallback, state, assertNotPaid };
}
const NOT_TOUCHED = ['INITIATED', 'SUBMITTED_TO_GATEWAY'];

const scenarios = {
  async main() {
    const c = await setup();
    try {
      await test('0 harness: test, OrderService and route share ONE module graph (one PGlite engine, one PayUService)', async () => {
        const o = await c.newOrder();                                     // written by OrderService
        const own = await c.db.query('SELECT 1 FROM commerce.orders WHERE id = $1', [o.order.id]);
        assert(own.rows.length === 1, 'test DB handle must see the order written by OrderService');
        const viaRoute = await c.postCallback(c.callbackPayload(o, { hash: 'b'.repeat(128) }));
        assert(viaRoute.reason === 'INVALID_CALLBACK_HASH', `route must find the order (got ${viaRoute.reason})`);
        const seen = await c.db.query(`SELECT COUNT(*)::int AS n FROM commerce.payment_anomalies WHERE order_id = $1`, [o.order.id]);
        assert(seen.rows[0].n === 1, 'route anomaly write must be visible through the test DB handle');
        c.PayUService.setMockVerifyPayment(async () => { throw new Error('seam probe'); });
        const probe = await c.postCallback(c.callbackPayload(o));
        c.PayUService.setMockVerifyPayment(null);
        assert(probe.reason === 'SERVER_ERROR', `route must use the test's PayUService instance (got ${probe.reason})`);
        await c.assertNotPaid(o, 'harness probe', { attemptMustBe: NOT_TOUCHED });
      });

      await test('20 order + attempt created; no enrollment/access before settlement', async () => {
        const o = await c.newOrder();
        await c.assertNotPaid(o, 'pre-settlement', { attemptMustBe: NOT_TOUCHED });
        const s = await c.state(o);
        assert(s.items.length === 1, 'order snapshot item created once');
      });

      await test('1/8/21 valid documented PayU hash + verify success -> settled, PAID, SUCCESS, enrollment, access, invoice', async () => {
        const o = await c.newOrder();
        const r = await c.postCallback(c.callbackPayload(o));
        assert(r.status === 303 && r.path === '/payment-success', `redirect ${r.loc}`);
        const s = await c.state(o);
        assert(s.order === 'PAID' && s.attempt === 'SUCCESS', `order ${s.order} attempt ${s.attempt}`);
        assert(s.payments.length === 1 && s.payments[0].gateway_payment_id === o.mihpayid && s.payments[0].settlement_status === 'SETTLED', 'one settled payment with verified mihpayid');
        assert(s.enrollments.length === 1 && s.enrollments[0].settlement_status === 'SETTLED' && s.eligible, 'enrollment + classroom access');
        assert(s.invoices.length === 1, 'invoice generated');
        assert(badVerifyRequestHash === 0, 'server-to-server verify request must use the documented hash');
      });

      await test('1b hash conformance: legacy (non-documented) reverse-hash formula is rejected', async () => {
        const o = await c.newOrder();
        const p = c.callbackPayload(o);
        p.hash = legacyReverseHash(p);
        const r = await c.postCallback(p);
        assert(r.path === '/payment-failure' && r.reason === 'INVALID_CALLBACK_HASH', `got ${r.reason}`);
        await c.assertNotPaid(o, 'legacy hash', { attemptMustBe: NOT_TOUCHED });
      });

      await test('1c additional charges variant (additional_charges|SALT|...) verifies', async () => {
        const o = await c.newOrder();
        const p = c.callbackPayload(o, { additionalCharges: '0.00' });
        p.hash = reverseHash(p);
        const r = await c.postCallback(p);
        assert(r.path === '/payment-success', `got ${r.reason}`);
      });

      await test('2 invalid hash -> rejected; attempt NOT marked failed; no access', async () => {
        const o = await c.newOrder();
        const calls = verifyCalls;
        const r = await c.postCallback(c.callbackPayload(o, { hash: 'a'.repeat(128) }));
        assert(r.reason === 'INVALID_CALLBACK_HASH', `got ${r.reason}`);
        assert(verifyCalls === calls, 'no gateway verification for a forged callback');
        await c.assertNotPaid(o, 'invalid hash', { attemptMustBe: NOT_TOUCHED });
      });

      await test('2b tampered fields (status/amount/udf/email) under the original hash -> rejected', async () => {
        const o = await c.newOrder();
        const good = c.callbackPayload(o, { status: 'failure' });
        for (const over of [{ status: 'success' }, { amount: '1.00' }, { email: 'x@y.z' }, { productinfo: 'other' }]) {
          const r = await c.postCallback({ ...good, ...over });
          assert(r.reason === 'INVALID_CALLBACK_HASH', `tamper ${JSON.stringify(over)} -> ${r.reason}`);
        }
        await c.assertNotPaid(o, 'tampered', { attemptMustBe: NOT_TOUCHED });
      });

      await test('3 missing / malformed hash -> rejected', async () => {
        const o = await c.newOrder();
        for (const h of [undefined, '', 'zz', reverseHash(c.callbackPayload(o)).slice(0, 64)]) {
          const p = c.callbackPayload(o);
          if (h === undefined) delete p.hash; else p.hash = h;
          const r = await c.postCallback(p);
          assert(r.reason === 'INVALID_CALLBACK_HASH', `hash ${JSON.stringify(h && h.slice(0, 8))} -> ${r.reason}`);
        }
        await c.assertNotPaid(o, 'missing hash', { attemptMustBe: NOT_TOUCHED });
      });

      await test('4 missing txnid -> rejected (MISSING_CORRELATION_KEYS); other txnid -> TXNID_ATTEMPT_MISMATCH', async () => {
        const o = await c.newOrder();
        const p = c.callbackPayload(o); delete p.txnid;
        assert((await c.postCallback(p)).reason === 'MISSING_CORRELATION_KEYS', 'missing txnid');
        const r = await c.postCallback(c.callbackPayload(o, { txnid: '10QTXN-NOT-THIS-ATTEMPT' }));
        assert(r.reason === 'TXNID_ATTEMPT_MISMATCH', `got ${r.reason}`);
        await c.assertNotPaid(o, 'txnid', { attemptMustBe: NOT_TOUCHED });
      });

      await test('5/22 incorrect order ID / callback belonging to another order -> rejected for both orders', async () => {
        const a = await c.newOrder();
        const b = await c.newOrder();
        assert((await c.postCallback(c.callbackPayload(a, { udf2: '00000000-0000-0000-0000-000000000000' }))).reason === 'ORDER_NOT_FOUND', 'unknown order');
        const r = await c.postCallback(c.callbackPayload(a, { udf2: b.order.id }));            // attempt A + order B
        assert(r.reason === 'ATTEMPT_ORDER_MISMATCH', `got ${r.reason}`);
        const r2 = await c.postCallback(c.callbackPayload(b, { udf1: a.paymentAttempt.id }));  // order B + attempt A
        assert(r2.reason === 'ATTEMPT_ORDER_MISMATCH', `got ${r2.reason}`);
        await c.assertNotPaid(a, 'order A'); await c.assertNotPaid(b, 'order B');
      });

      await test('6 amount mismatch (callback vs verified, verified vs order) -> rejected', async () => {
        const o = await c.newOrder();
        assert((await c.postCallback(c.callbackPayload(o, { amount: '1.00' }))).reason === 'CALLBACK_VERIFIED_AMOUNT_MISMATCH', 'callback amount');
        verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: o.mihpayid, txnid: t, status: 'success', amt: '1.00', udf1: o.p.udf1, udf2: o.p.udf2 }));
        assert((await c.postCallback(c.callbackPayload(o, { amount: '1.00' }))).reason === 'ORDER_AMOUNT_MISMATCH', 'verified amount vs order');
        verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: o.mihpayid, txnid: t, status: 'success', udf1: o.p.udf1, udf2: o.p.udf2 }));
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'VERIFIED_AMOUNT_MISSING', 'verify without amt must not fall back to callback amount');
        verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: o.mihpayid, txnid: t, status: 'success', amt: 'abc', udf1: o.p.udf1, udf2: o.p.udf2 }));
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'INVALID_AMOUNT_FORMAT', 'garbage amount');
        await c.assertNotPaid(o, 'amount');
      });

      await test('7 currency mismatch (order not INR) -> rejected at verification AND at the settlement guard', async () => {
        const o = await c.newOrder();
        await c.db.query(`UPDATE commerce.orders SET currency = 'USD' WHERE id = $1`, [o.order.id]);
        const calls = verifyCalls;
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'CURRENCY_MISMATCH', 'route');
        assert(verifyCalls === calls, 'no gateway call for a non-INR order');
        const direct = await c.OrderService.settlePayment({ orderId: o.order.id, paymentAttemptId: o.paymentAttempt.id, gatewayPaymentId: o.mihpayid, verifiedAmount: Number(o.p.amount), rawPayload: {}, merchantTxnId: o.p.txnid });
        assert(!direct.success && direct.statusCode === 'CURRENCY_MISMATCH', `direct settle: ${direct.statusCode}`);
        await c.assertNotPaid(o, 'currency');
      });

      await test('9/13 verify returns failure -> rejected; attempt marked FAILED (PayU-confirmed)', async () => {
        const o = await c.newOrder();
        verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: o.mihpayid, txnid: t, status: 'failure', amt: o.p.amount, unmappedstatus: 'failed' }));
        const r = await c.postCallback(c.callbackPayload(o, { status: 'failure' }));
        assert(r.reason === 'GATEWAY_NON_SUCCESS', `got ${r.reason}`);
        await c.assertNotPaid(o, 'failed', { attemptMustBe: ['FAILED'] });
        // forged "success" callback for the same txn while PayU says failure:
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'GATEWAY_NON_SUCCESS', 'forged success over PayU failure');
        await c.assertNotPaid(o, 'failed+forged');
      });

      await test('10 verify returns empty / status 0 / missing details / "Not Found" -> not verified', async () => {
        const o = await c.newOrder();
        const bodies = [{}, { status: 0, msg: 'fail' }, { status: 1 }, { status: 1, transaction_details: {} }, { status: 1, transaction_details: { [o.p.txnid]: null } }, ''];
        for (const b of bodies) {
          verifyBehaviour.set(o.p.txnid, () => ({ body: b }));
          const r = await c.postCallback(c.callbackPayload(o));
          assert(r.reason === 'POSTSERVICE_VERIFICATION_FAILED', `body ${JSON.stringify(b)} -> ${r.reason}`);
        }
        verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: 'Not Found', status: 'Not Found' }));
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'GATEWAY_NON_SUCCESS', 'Not Found');
        await c.assertNotPaid(o, 'empty', { attemptMustBe: NOT_TOUCHED });
      });

      await test('11 verify throws (HTTP 500, invalid JSON, unreachable, mock throws) -> not verified; state untouched', async () => {
        const o = await c.newOrder();
        verifyBehaviour.set(o.p.txnid, () => ({ httpStatus: 500, body: 'oops' }));
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'POSTSERVICE_VERIFICATION_FAILED', 'http 500');
        verifyBehaviour.set(o.p.txnid, () => ({ body: '{not json' }));
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'POSTSERVICE_VERIFICATION_FAILED', 'bad json');
        const saved = process.env.PAYU_POST_SERVICE_URL;
        process.env.PAYU_POST_SERVICE_URL = 'http://127.0.0.1:1/merchant/postservice.php?form=2';
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'POSTSERVICE_VERIFICATION_FAILED', 'unreachable');
        process.env.PAYU_POST_SERVICE_URL = saved;
        c.PayUService.setMockVerifyPayment(async () => { throw new Error('mock network failure'); });
        const rm = await c.postCallback(c.callbackPayload(o));
        // SERVER_ERROR proves the route used the mock (shared module instance) and that the
        // thrown verification error fails closed.
        assert(rm.path === '/payment-failure' && rm.reason === 'SERVER_ERROR', `mock throws -> ${rm.loc}`);
        c.PayUService.setMockVerifyPayment(null);
        verifyBehaviour.delete(o.p.txnid);
        await c.assertNotPaid(o, 'exceptions', { attemptMustBe: NOT_TOUCHED });
      });

      for (const [num, st] of [['12', 'pending'], ['14', 'userCancelled'], ['14b', 'cancelled'], ['15', 'weird-status'], ['15b', ''], ['15c', 'SUCCESS ']]) {
        await test(`${num} verify status ${JSON.stringify(st)} -> ${st.trim().toLowerCase() === 'success' ? 'normalises to success; all other checks still apply' : 'no enrollment; attempt NOT marked failed'}`, async () => {
          const o = await c.newOrder();
          verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: o.mihpayid, txnid: t, status: st, amt: o.p.amount, udf1: o.p.udf1, udf2: o.p.udf2 }));
          const r = await c.postCallback(c.callbackPayload(o));
          if (st.trim().toLowerCase() === 'success') {
            // "SUCCESS " normalises to success; must still pass every other check
            assert(r.path === '/payment-success', `normalised success: ${r.reason}`);
            return;
          }
          assert(r.reason === 'GATEWAY_NON_SUCCESS', `got ${r.reason}`);
          await c.assertNotPaid(o, st, { attemptMustBe: NOT_TOUCHED });
        });
      }

      await test('12b pending then genuine success later -> settles once (pending never forced to FAILED)', async () => {
        const o = await c.newOrder();
        verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: o.mihpayid, txnid: t, status: 'pending', amt: o.p.amount }));
        await c.postCallback(c.callbackPayload(o, { status: 'pending' }));
        verifyBehaviour.delete(o.p.txnid);
        const r = await c.postCallback(c.callbackPayload(o));
        assert(r.path === '/payment-success', `got ${r.reason}`);
        const s = await c.state(o);
        assert(s.order === 'PAID' && s.payments.length === 1 && s.enrollments.length === 1, 'settled once');
      });

      await test('16/18 duplicate & replayed success callbacks -> exactly one payment/enrollment/invoice/item', async () => {
        const o = await c.newOrder();
        const p = c.callbackPayload(o);
        for (let i = 0; i < 4; i++) {
          const r = await c.postCallback(p);
          assert(r.path === '/payment-success', `replay ${i}: ${r.reason}`);
        }
        const s = await c.state(o);
        assert(s.payments.length === 1 && s.enrollments.length === 1 && s.invoices.length === 1 && s.items.length === 1, JSON.stringify({ p: s.payments.length, e: s.enrollments.length, i: s.invoices.length, it: s.items.length }));
      });

      await test('18b replayed genuine FAILURE callback after settlement never downgrades the SUCCESS attempt', async () => {
        const o = await c.newOrder();
        await c.postCallback(c.callbackPayload(o));
        verifyBehaviour.set(o.p.txnid, (t) => tx(t, { mihpayid: o.mihpayid, txnid: t, status: 'failure', amt: o.p.amount }));
        await c.postCallback(c.callbackPayload(o, { status: 'failure' }));
        verifyBehaviour.delete(o.p.txnid);
        const s = await c.state(o);
        assert(s.order === 'PAID' && s.attempt === 'SUCCESS' && s.eligible, `order ${s.order} attempt ${s.attempt}`);
      });

      await test('17 duplicate transaction/payment IDs: different mihpayid after settlement; mihpayid reused by another order; callback mihpayid tampered', async () => {
        const a = await c.newOrder();
        await c.postCallback(c.callbackPayload(a));
        // (a) same order, PayU now reports a different payment id -> conflict, no second payment
        verifyBehaviour.set(a.p.txnid, (t) => tx(t, { mihpayid: 'MIH-OTHER', txnid: t, status: 'success', amt: a.p.amount, udf1: a.p.udf1, udf2: a.p.udf2 }));
        const r1 = await c.postCallback(c.callbackPayload(a, { mihpayid: 'MIH-OTHER' }));
        assert(r1.reason === 'DUPLICATE_PAYMENT_CONFLICT', `got ${r1.reason}`);
        verifyBehaviour.delete(a.p.txnid);
        assert((await c.state(a)).payments.length === 1, 'still one payment');
        // (b) order B "verified" with order A's PayU payment id -> rejected
        const b = await c.newOrder();
        attemptsByTxn.get(b.p.txnid).mihpayid = a.mihpayid;
        const r2 = await c.postCallback(c.callbackPayload({ ...b, mihpayid: a.mihpayid }));
        assert(r2.reason === 'GATEWAY_PAYMENT_ID_REUSED', `got ${r2.reason}`);
        await c.assertNotPaid(b, 'reused mihpayid');
        // (c) callback mihpayid is not hash-protected: tampering is detected against verify_payment
        const d = await c.newOrder();
        const r3 = await c.postCallback(c.callbackPayload(d, { mihpayid: 'MIH-TAMPERED' }));
        assert(r3.reason === 'MIHPAYID_MISMATCH', `got ${r3.reason}`);
        await c.assertNotPaid(d, 'tampered mihpayid');
      });

      await test('23 concurrent duplicate settlement (8 identical + 4 conflicting callbacks) -> exactly one settlement', async () => {
        const o = await c.newOrder();
        const same = c.callbackPayload(o);
        const results = await Promise.all([
          ...Array.from({ length: 8 }, () => c.postCallback(same)),
          ...Array.from({ length: 4 }, (_, i) => c.OrderService.settlePayment({ orderId: o.order.id, paymentAttemptId: o.paymentAttempt.id, gatewayPaymentId: `MIH-RACE-${i}`, verifiedAmount: Number(o.p.amount), rawPayload: {}, merchantTxnId: o.p.txnid })),
        ]);
        const s = await c.state(o);
        assert(s.payments.length === 1 && s.enrollments.length === 1 && s.invoices.length === 1, JSON.stringify({ p: s.payments.length, e: s.enrollments.length }));
        const okCallbacks = results.slice(0, 8).filter((r) => r.path === '/payment-success').length;
        assert(okCallbacks + results.slice(8).filter((r) => r.success).length >= 1, 'at least one settlement path succeeded');
      });

      await test('24 refund: full refund -> REFUNDED; replayed success callback cannot re-PAY or re-settle', async () => {
        const o = await c.newOrder();
        await c.postCallback(c.callbackPayload(o));
        const ref = await c.RefundService.initiateRefund({ orderId: o.order.id, reason: 'P22 test refund', adminUserId: 1 });
        assert(ref.success, `refund failed: ${ref.error}`);
        const r = await c.postCallback(c.callbackPayload(o));
        assert(r.reason === 'ORDER_NOT_PAYABLE', `got ${r.reason}`);
        const s = await c.state(o);
        assert(s.order === 'REFUNDED' && s.payments.length === 1, `order ${s.order}, payments ${s.payments.length}`);
        console.log(`  INFO  24 after full refund: enrollment access_state=${s.enrollments[0]?.access_state}, classroom eligible=${s.eligible} (refunds do not revoke access — unchanged existing behaviour)`);
      });

      await test('24b partial refund: PARTIALLY_REFUNDED; replay cannot re-settle (access behaviour recorded, unchanged)', async () => {
        const o = await c.newOrder();
        await c.postCallback(c.callbackPayload(o));
        const ref = await c.RefundService.initiateRefund({ orderId: o.order.id, amount: 100, reason: 'P22 partial refund', adminUserId: 1 });
        assert(ref.success, `partial refund failed: ${ref.error}`);
        const r = await c.postCallback(c.callbackPayload(o));
        assert(r.reason === 'ORDER_NOT_PAYABLE', `got ${r.reason}`);
        const s = await c.state(o);
        assert(s.order === 'PARTIALLY_REFUNDED' && s.payments.length === 1 && s.payments[0].settlement_status === 'SETTLED', `order ${s.order}`);
        console.log(`  INFO  24b after partial refund: order=${s.order}, payment settlement_status=${s.payments[0].settlement_status}, enrollment access_state=${s.enrollments[0]?.access_state}, classroom eligible=${s.eligible} (unchanged existing behaviour)`);
      });

      await test('19 success redirect alone grants nothing: success page performs no API/enrollment calls; unverified "success" -> failure', async () => {
        const page = fs.readFileSync(path.join(frontendDir, 'app/(public)/payment-success/page.tsx'), 'utf8');
        assert(!/fetch\(|\/api\/|enroll|settle/i.test(page), 'payment-success page must not call APIs');
        const o = await c.newOrder();
        verifyBehaviour.set(o.p.txnid, () => ({ body: { status: 0 } }));
        const r = await c.postCallback(c.callbackPayload(o));
        assert(r.path === '/payment-failure', 'unverified success must redirect to failure');
        await c.assertNotPaid(o, 'unverified success');
      });

      await test('OTHER: no PayU salt in any logged anomaly payload; mock hook refused outside isolated mode', async () => {
        const rows = (await c.db.query('SELECT raw_payload::text AS t FROM commerce.payment_anomalies')).rows;
        assert(rows.length > 0 && rows.every((x) => !x.t.includes(SALT)), 'anomaly payloads must not contain the salt');
        process.env.TEST_DATABASE_MODE = 'not-isolated';
        let threw = false;
        try { c.PayUService.setMockVerifyPayment(async () => ({ status: 'success' })); } catch { threw = true; }
        process.env.TEST_DATABASE_MODE = 'isolated';
        assert(threw, 'setMockVerifyPayment must refuse outside TEST_DATABASE_MODE=isolated');
      });
    } finally {
      await new Promise((r) => c.stub.close(r));
      await c.closeCommerceDb();
    }
  },

  // A: sandbox fail-open removed even with the public sandbox credentials + legacy bypass flags.
  async 'sandbox-no-fabrication'() {
    const c = await setup();
    try {
      await test('A sandbox + public test key gtKFFx + PAYU_SANDBOX_MOCK/BYPASS flags: status-0 / unreachable verify is NOT a success', async () => {
        const o = await c.newOrder();
        verifyBehaviour.set(o.p.txnid, () => ({ body: { status: 0, msg: 'Invalid' } }));
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'POSTSERVICE_VERIFICATION_FAILED', 'status 0');
        process.env.PAYU_POST_SERVICE_URL = 'http://127.0.0.1:1/merchant/postservice.php?form=2';
        assert((await c.postCallback(c.callbackPayload(o))).reason === 'POSTSERVICE_VERIFICATION_FAILED', 'unreachable');
        await c.assertNotPaid(o, 'sandbox fabrication', { attemptMustBe: NOT_TOUCHED });
      });
    } finally {
      await new Promise((r) => c.stub.close(r));
      await c.closeCommerceDb();
    }
  },

  // Production must not fall into sandbox implicitly; mock hook refused outside isolated mode.
  async 'prod-env'() {
    const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
    const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
    const { PayUService } = await jiti.import(path.join(frontendDir, 'lib/commerce/payu.ts'));
    await test('F production without PAYU_ENV -> configuration error (no implicit sandbox)', async () => {
      let err = null;
      try { PayUService.getEnvironment(); } catch (e) { err = e; }
      assert(err && /PAYU_ENV must be set explicitly/.test(err.message), `got ${err && err.message}`);
      let hashErr = null;
      try { PayUService.verifyCallbackHash({ hash: 'a'.repeat(128), status: 'success', txnid: 't', amount: '1.00' }); } catch (e) { hashErr = e; }
      assert(hashErr, 'callback verification must not proceed without explicit PAYU_ENV');
    });
    await test('F production + PAYU_ENV=production refuses sandbox credentials (existing guard preserved)', async () => {
      process.env.PAYU_ENV = 'production';
      process.env.PAYU_MERCHANT_KEY = 'gtKFFx';
      let threw = false;
      try { PayUService.getKey(); } catch { threw = true; }
      assert(threw, 'public sandbox key must be refused in production');
    });
    await test('F mock verify hook refused when not in TEST_DATABASE_MODE=isolated', async () => {
      let threw = false;
      try { PayUService.setMockVerifyPayment(async () => ({ status: 'success' })); } catch { threw = true; }
      assert(threw, 'mock must be refused');
    });
  },
};

// ------------------------------------------------------------------------------
// Runner
// ------------------------------------------------------------------------------
const plan = [
  { name: 'main', env: { NODE_ENV: 'test', PAYU_ENV: 'sandbox', ISO: 1 } },
  { name: 'sandbox-no-fabrication', env: { NODE_ENV: 'test', PAYU_ENV: 'sandbox', ISO: 1, PUBLIC_SANDBOX: 1, PAYU_SANDBOX_MOCK: 'true', PAYU_BYPASS_VERIFY_POSTSERVICE: 'true' } },
  { name: 'prod-env', env: { NODE_ENV: 'production' } },
];

function runRunner() {
  const root = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), '10q-p22-payu-'));
  const key = 'p22k' + crypto.randomBytes(4).toString('hex');
  const salt = 'p22s' + crypto.randomBytes(16).toString('hex');
  console.log('10Q Phase 2.2 — PayU Payment Security Tests');
  console.log(`Disposable root: ${root}\n`);
  let tp = 0, tf = 0;
  for (const sc of plan) {
    const caseDir = path.join(root, sc.name);
    const dataStore = path.join(caseDir, 'data_store');
    fs.mkdirSync(dataStore, { recursive: true });
    fs.writeFileSync(path.join(dataStore, 'courses.json'), JSON.stringify([
      { id: 9001, slug: 'p22-test-course', title: 'P22 Disposable Test Course', price: 999, discountedPrice: 999, originalPrice: 1499, exam: 'TEST', status: 'Published' },
    ], null, 2));
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(PAYU_|DATABASE_URL|DATA_STORE_DIR|CONTENT_DATA_STORE_DIR|TEST_|ALLOW_PGLITE|NEXT_PUBLIC_)/.test(k)) delete env[k];
    Object.assign(env, { NODE_ENV: sc.env.NODE_ENV, P22_CASE: sc.name, P22_ROOT: root, DATA_STORE_DIR: dataStore, NEXT_PUBLIC_APP_URL: 'http://localhost:3000' });
    if (sc.env.PAYU_ENV) env.PAYU_ENV = sc.env.PAYU_ENV;
    if (sc.env.ISO) Object.assign(env, { TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: caseDir, TEST_PGLITE_DIR: path.join(caseDir, 'pg_commerce_isolated'), TEST_SQLITE_PATH: path.join(caseDir, 'auth_suite.db') });
    if (sc.env.PUBLIC_SANDBOX) Object.assign(env, { PAYU_MERCHANT_KEY: 'gtKFFx', PAYU_MERCHANT_SALT: '4R38IvwiV57FwVpsgOvTXBdLE4tHUXFW', PAYU_SANDBOX_MOCK: 'true', PAYU_BYPASS_VERIFY_POSTSERVICE: 'true' });
    else Object.assign(env, { PAYU_MERCHANT_KEY: key, PAYU_MERCHANT_SALT: salt });
    console.log(`[${sc.name}] NODE_ENV=${env.NODE_ENV} PAYU_ENV=${env.PAYU_ENV || '(unset)'}${sc.env.PUBLIC_SANDBOX ? ' (public sandbox credentials + legacy bypass flags)' : ''}`);
    const child = spawnSync(process.execPath, [__filename], { cwd: frontendDir, env, encoding: 'utf8', timeout: 480000 });
    const out = `${child.stdout || ''}${child.stderr || ''}`;
    const lines = out.split(/\r?\n/).filter((l) => /^\s+(PASS|FAIL|INFO)\s/.test(l) || /^\s+->/.test(l));
    lines.forEach((l) => console.log(l));
    const p = lines.filter((l) => /^\s+PASS\s/.test(l)).length, f = lines.filter((l) => /^\s+FAIL\s/.test(l)).length;
    tp += p; tf += f;
    if (child.status !== 0 && f === 0) { tf++; console.log(`  FAIL  child exited ${child.status}:\n${out.split(/\r?\n/).filter((l) => !/^\s+at /.test(l)).slice(-20).join('\n')}`); }
    if (out.includes(salt)) { tf++; console.log('  FAIL  output contained the merchant salt'); }
  }
  let removed = false;
  try { fs.rmSync(root, { recursive: true, force: true }); removed = !fs.existsSync(root); } catch (e) { console.log(`[cleanup] ${e.message}`); }
  console.log(`\nResult: ${tp} passed, ${tf} failed`);
  console.log(`Disposable root removed: ${removed}`);
  process.exit(tf === 0 && removed ? 0 : 1);
}

if (CASE) {
  const root = process.env.P22_ROOT && path.resolve(process.env.P22_ROOT);
  if (!root || !root.startsWith(path.resolve(os.tmpdir())) || !path.resolve(process.env.DATA_STORE_DIR || '').startsWith(root)
      || (process.env.TEST_PGLITE_DIR && !path.resolve(process.env.TEST_PGLITE_DIR).startsWith(root))) {
    console.error('[P22 TEST GUARD] all data dirs must be inside the disposable temp root.');
    process.exit(2);
  }
  scenarios[CASE]().then(() => process.exit(failed === 0 ? 0 : 1)).catch((e) => { console.error('FATAL', e && e.stack); process.exit(1); });
} else {
  runRunner();
}
