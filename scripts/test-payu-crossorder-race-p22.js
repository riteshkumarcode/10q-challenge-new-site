#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — PAYU CALLBACK CONCURRENCY & CROSS-ORDER ISOLATION (REAL POSTGRESQL)
// (Phase 2.2 race harness, rebuilt in the Phase 4.9 follow-up for W-49-4)
//
// Requires a DISPOSABLE local PostgreSQL 16 (two real concurrent sessions are needed;
// PGlite serialises transactions and cannot exhibit these races).
//
//   P22_RACE_DATABASE_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/p22_race... \
//     node scripts/test-payu-crossorder-race-p22.js
//
// What runs: the RELEASE code paths, unmodified and from this checkout:
//   app/api/payment/payu-callback/route.ts, lib/commerce/payu.ts, lib/commerce/order-service.ts,
//   lib/commerce/db.ts (its own migration registry migrates the empty database), the
//   settle_payment_authoritative procedure and LearningProgressService. No module is copied or
//   substituted (the old harness swapped in a temp copy of HEAD:db.ts, which broke once db.ts
//   gained relative imports).
//
// Safety:
//   * Database URL must be 127.0.0.1/localhost and the database name must start with "p22_race";
//     the run is refused if commerce.orders already holds rows not created by a test harness.
//   * PayU verify_payment is a LOCAL stub on 127.0.0.1 (PAYU_POST_SERVICE_URL). Merchant key/salt
//     are random per run. A fetch guard refuses every non-loopback request and the run fails if
//     any was attempted: no PayU host is ever contacted, no live transaction is possible.
//   * DATA_STORE_DIR is a fresh temp directory removed at the end; no repository data is read
//     or written.
//
// Deterministic interleaving: a third session holds LOCK TABLE commerce.payments IN SHARE MODE
// (reads allowed, inserts blocked). Competing settlements pass every pre-insert check and block
// at the payment INSERT; once pg_stat_activity shows them waiting, the lock is released.
// ==============================================================================

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const url = process.env.P22_RACE_DATABASE_URL || '';
const COURSE_ID = 9101;

function guard() {
  let u;
  try { u = new URL(url); } catch { return 'P22_RACE_DATABASE_URL is not a valid URL'; }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) return 'refusing: host must be 127.0.0.1/localhost';
  if (!u.pathname.slice(1).startsWith('p22_race')) return 'refusing: database name must start with "p22_race"';
  return null;
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        -> ${err && err.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }
const sha512 = (s) => crypto.createHash('sha512').update(s).digest('hex');

const KEY = 'p22race' + crypto.randomBytes(4).toString('hex');
const SALT = crypto.randomBytes(16).toString('hex');
/** PayU documented reverse (response) hash. */
function reverseHash(p) {
  return sha512([SALT, p.status, '', '', '', '', '', p.udf5 || '', p.udf4 || '', p.udf3 || '', p.udf2 || '', p.udf1 || '',
    p.email || '', p.firstname || '', p.productinfo || '', p.amount, p.txnid, KEY].join('|'));
}

// ---- local verify_payment stub -------------------------------------------------------------
const verifyByTxn = new Map(); // txnid -> { amount, udf1, udf2, mihpayid }
let verifyCalls = 0, badVerifyRequestHash = 0;
function startVerifyStub() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    verifyCalls++;
    const txnid = form.get('var1');
    if (form.get('key') !== KEY || form.get('command') !== 'verify_payment' || form.get('hash') !== sha512(`${KEY}|verify_payment|${txnid}|${SALT}`)) badVerifyRequestHash++;
    const a = verifyByTxn.get(txnid);
    const details = a
      ? { mihpayid: a.mihpayid, txnid, status: 'success', amt: a.amount, udf1: a.udf1, udf2: a.udf2, unmappedstatus: 'captured' }
      : { mihpayid: 'Not Found', status: 'Not Found' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 1, transaction_details: { [txnid]: details } }));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

// ---- network guard: loopback only ------------------------------------------------------------
const externalAttempts = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const target = new URL(typeof input === 'string' ? input : input.url || String(input));
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(target.hostname)) {
    externalAttempts.push(target.host);
    throw new Error(`[P22 RACE NETWORK GUARD] refused non-loopback request to ${target.host}`);
  }
  return realFetch(input, init);
};

/** jiti on Windows: one module instance per .ts file (same harness fix as test-payu-security-p22.js). */
function unifyModuleCacheKeys(root, dirs) {
  const Module = require('module');
  const slots = new Map();
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p); continue; }
    if (!/\.(ts|tsx)$/.test(e.name)) continue;
    for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
  } };
  for (const d of dirs) walk(path.join(root, d));
}

let root = null;
function removeRoot() { if (root) { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} } }

(async () => {
  const problem = guard();
  if (problem) { console.error(`[P22 RACE GUARD] ${problem}`); process.exit(2); }
  const { Client } = require(require.resolve('pg', { paths: [frontendDir] }));

  // Refuse a database that holds anything but harness-created orders.
  {
    const c = new Client({ connectionString: url }); await c.connect();
    const has = (await c.query(`SELECT to_regclass('commerce.orders') IS NOT NULL AS t`)).rows[0].t;
    if (has) {
      const foreign = (await c.query(`SELECT COUNT(*)::int AS n FROM commerce.orders WHERE billing_email NOT LIKE '%@test.invalid'`)).rows[0].n;
      if (foreign > 0) { await c.end(); console.error('[P22 RACE GUARD] refusing: commerce.orders holds rows not created by a test harness'); process.exit(2); }
    }
    await c.end();
  }

  root = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), '10q-p22-race-'));
  const dataStore = path.join(root, 'data_store');
  fs.mkdirSync(dataStore, { recursive: true });
  fs.writeFileSync(path.join(dataStore, 'courses.json'), JSON.stringify([
    { id: COURSE_ID, slug: 'p22-race-course', title: 'P22 Race Course', price: 999, discountedPrice: 999, originalPrice: 1499, exam: 'TEST', status: 'Published' },
  ]));
  for (const k of Object.keys(process.env)) if (/^(PAYU_|TEST_|ALLOW_PGLITE|CONTENT_DATA_STORE_DIR)/.test(k)) delete process.env[k];
  const stub = await startVerifyStub();
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: url, DATA_STORE_DIR: dataStore, PAYU_ENV: 'sandbox',
    PAYU_MERCHANT_KEY: KEY, PAYU_MERCHANT_SALT: SALT, NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
    PAYU_POST_SERVICE_URL: `http://127.0.0.1:${stub.address().port}/merchant/postservice.php?form=2`,
  });

  unifyModuleCacheKeys(frontendDir, ['lib', 'app']);
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
  const load = (rel) => jiti.import(path.join(frontendDir, rel));
  const { NextRequest } = await load('node_modules/next/server.js');
  const route = await load('app/api/payment/payu-callback/route.ts');
  const { OrderService } = await load('lib/commerce/order-service.ts');
  const { getCommerceDb, closeCommerceDb } = await load('lib/commerce/db.ts');
  const { LearningProgressService } = await load('lib/learning/progress-service.ts');

  console.log('10Q — PayU callback concurrency & cross-order isolation (real PostgreSQL, release code paths)');
  const db = await getCommerceDb(); // the application's own migration registry migrates the empty database
  const q = async (sql, a) => (await db.query(sql, a)).rows;
  const ver = (await q('SHOW server_version;'))[0].server_version;
  const migrations = (await q('SELECT version FROM commerce.schema_migrations ORDER BY version')).map((r) => r.version);
  console.log(`Disposable PostgreSQL ${ver}; ${migrations.length} migrations applied by lib/commerce/db.ts: ${migrations.join(', ')}\n`);

  let uid = 81000 + Math.floor(Math.random() * 1000);
  const newOrder = async () => {
    const id = ++uid;
    const o = await OrderService.createOrder({ userId: id, courseId: String(COURSE_ID), billingFullName: 'P22 Race', billingEmail: `race-${id}@test.invalid`, billingStateCode: 'DL' });
    const mihpayid = `MIH${crypto.randomBytes(6).toString('hex')}`;
    verifyByTxn.set(o.payuParams.txnid, { amount: o.payuParams.amount, udf1: o.payuParams.udf1, udf2: o.payuParams.udf2, mihpayid });
    return { o, uid: id, p: o.payuParams, mihpayid };
  };
  const settle = (x, gid) => OrderService.settlePayment({
    orderId: x.o.order.id, paymentAttemptId: x.o.paymentAttempt.id, gatewayPaymentId: gid,
    verifiedAmount: Number(x.o.payuParams.amount), rawPayload: { test: 'p22-race' }, merchantTxnId: x.o.payuParams.txnid,
  });
  const callbackPayload = (x, over = {}) => {
    const p = { key: KEY, txnid: x.p.txnid, amount: x.p.amount, productinfo: x.p.productinfo, firstname: x.p.firstname,
      email: x.p.email, udf1: x.p.udf1, udf2: x.p.udf2, status: 'success', mihpayid: x.mihpayid, ...over };
    p.hash = reverseHash(p);
    return p;
  };
  const postCallback = async (payload) => {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(payload)) if (v !== undefined) body.append(k, String(v));
    const res = await route.POST(new NextRequest('http://localhost:3000/api/payment/payu-callback', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    }));
    const loc = res.headers.get('location') || '';
    const u = loc ? new URL(loc) : null;
    return { status: res.status, path: u ? u.pathname : '', reason: u ? u.searchParams.get('reason') : null };
  };
  const state = async (x) => ({
    order: (await q('SELECT status FROM commerce.orders WHERE id = $1', [x.o.order.id]))[0].status,
    payments: await q('SELECT id, order_id, gateway_payment_id, settlement_status FROM commerce.payments WHERE order_id = $1', [x.o.order.id]),
    enrollments: await q('SELECT id FROM commerce.enrollments WHERE user_id = $1', [x.uid]),
    invoices: await q('SELECT id FROM commerce.invoices WHERE order_id = $1', [x.o.order.id]),
    eligible: await LearningProgressService.isStudentEligibleForCourse(x.uid, COURSE_ID),
  });

  async function raceWithBarrier(work, expectWaiting = 2) {
    const locker = new Client({ connectionString: url });
    await locker.connect();
    await locker.query('BEGIN');
    await locker.query('LOCK TABLE commerce.payments IN SHARE MODE;');
    const pending = work();
    const deadline = Date.now() + 15000;
    let waiting = 0;
    while (Date.now() < deadline) {
      const r = await locker.query(`SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock';`);
      waiting = r.rows[0].n;
      if (waiting >= expectWaiting) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await locker.query('COMMIT');
    await locker.end();
    return { results: await pending, waiting };
  }

  try {
    await test('H0 harness: release db.ts migrated the empty database (registry complete) and the route resolves orders through it', async () => {
      assert(migrations.length >= 10, `only ${migrations.length} migrations recorded`);
      const x = await newOrder();
      const r = await postCallback({ ...callbackPayload(x), hash: 'b'.repeat(128) });
      assert(r.reason === 'INVALID_CALLBACK_HASH', `route did not see the order (got ${r.reason})`);
      const s = await state(x);
      assert(s.order === 'PENDING_PAYMENT' && s.payments.length === 0, 'invalid hash changed the order');
    });

    // ---------------- service-level races (kept from Phase 2.2) ----------------
    await test('X1 two payable orders, SAME PayU payment id, settled concurrently -> exactly ONE order settles', async () => {
      const a = await newOrder(); const b = await newOrder();
      const gid = `MIH-RACE-${crypto.randomBytes(5).toString('hex')}`;
      const { results, waiting } = await raceWithBarrier(() => Promise.all([settle(a, gid), settle(b, gid)]));
      const settledCount = (await q(`SELECT COUNT(*)::int AS n FROM commerce.payments WHERE gateway_payment_id = $1 AND settlement_status = 'SETTLED';`, [gid]))[0].n;
      const paid = (await q(`SELECT COUNT(*)::int AS n FROM commerce.orders WHERE id = ANY($1::uuid[]) AND status = 'PAID';`, [[a.o.order.id, b.o.order.id]]))[0].n;
      const eligible = [await LearningProgressService.isStudentEligibleForCourse(a.uid, COURSE_ID), await LearningProgressService.isStudentEligibleForCourse(b.uid, COURSE_ID)].filter(Boolean).length;
      console.log(`  INFO  X1 blocked at barrier=${waiting}; results=${JSON.stringify(results.map((r) => r.statusCode))}; settled=${settledCount}; PAID=${paid}; access=${eligible}`);
      assert(waiting >= 1, 'barrier did not engage (test inconclusive)');
      assert(settledCount === 1 && paid === 1 && eligible === 1, `expected exactly one settlement, got payments=${settledCount} paid=${paid} access=${eligible}`);
      assert(results.filter((r) => r.success).length === 1 && results.some((r) => r.statusCode === 'GATEWAY_PAYMENT_ID_REUSED'), 'loser must be rejected as GATEWAY_PAYMENT_ID_REUSED');
    });

    await test('X2 20 rounds of the same race without a barrier (natural timing) -> never more than one settlement per PayU id', async () => {
      let doubles = 0;
      for (let i = 0; i < 20; i++) {
        const a = await newOrder(); const b = await newOrder();
        const gid = `MIH-NAT-${i}-${crypto.randomBytes(4).toString('hex')}`;
        await Promise.all([settle(a, gid), settle(b, gid)]);
        if ((await q(`SELECT COUNT(*)::int AS n FROM commerce.payments WHERE gateway_payment_id = $1;`, [gid]))[0].n > 1) doubles++;
      }
      assert(doubles === 0, `${doubles}/20 rounds settled the same PayU id twice`);
    });

    await test('X3 same order, 8 concurrent identical settlements -> exactly one payment & enrolment', async () => {
      const a = await newOrder();
      const gid = `MIH-SAME-${crypto.randomBytes(5).toString('hex')}`;
      const { results } = await raceWithBarrier(() => Promise.all(Array.from({ length: 8 }, () => settle(a, gid))), 1);
      const s = await state(a);
      assert(s.payments.length === 1 && s.enrollments.length === 1, `payments=${s.payments.length} enrollments=${s.enrollments.length}`);
      assert(results.every((r) => r.success) && results.filter((r) => r.statusCode === 'SETTLEMENT_SUCCESS').length === 1, `codes ${JSON.stringify(results.map((r) => r.statusCode))}`);
    });

    // ---------------- callback-level (real route) ----------------
    await test('C1 duplicate callbacks: the same valid success callback delivered 3 times in sequence -> one payment, one enrolment, one invoice; every reply is the success page', async () => {
      const x = await newOrder();
      const replies = [];
      for (let i = 0; i < 3; i++) replies.push(await postCallback(callbackPayload(x)));
      const s = await state(x);
      assert(replies.every((r) => r.status === 303 && r.path === '/payment-success'), `replies ${JSON.stringify(replies)}`);
      assert(s.order === 'PAID' && s.payments.length === 1 && s.enrollments.length === 1 && s.invoices.length === 1 && s.eligible, `state ${JSON.stringify({ order: s.order, p: s.payments.length, e: s.enrollments.length, i: s.invoices.length })}`);
    });

    await test('C2 concurrent callbacks: 8 identical valid callbacks for one order at once (barrier) -> one payment, one enrolment, one invoice; no server error', async () => {
      const x = await newOrder();
      const { results, waiting } = await raceWithBarrier(() => Promise.all(Array.from({ length: 8 }, () => postCallback(callbackPayload(x)))), 1);
      const s = await state(x);
      console.log(`  INFO  C2 blocked at barrier=${waiting}; replies=${JSON.stringify([...new Set(results.map((r) => `${r.status} ${r.path} ${r.reason || ''}`.trim()))])}`);
      assert(results.every((r) => r.status === 303 && r.reason !== 'SERVER_ERROR'), `replies ${JSON.stringify(results)}`);
      assert(results.some((r) => r.path === '/payment-success'), 'no success reply');
      assert(s.order === 'PAID' && s.payments.length === 1 && s.enrollments.length === 1 && s.invoices.length === 1 && s.eligible, `state ${JSON.stringify({ order: s.order, p: s.payments.length, e: s.enrollments.length, i: s.invoices.length })}`);
    });

    await test('C3 cross-order: two orders whose PayU verification reports the SAME mihpayid, callbacks concurrent -> exactly one order PAID; the other gets no payment and no access', async () => {
      const a = await newOrder(); const b = await newOrder();
      const shared = `MIH-SHARED-${crypto.randomBytes(5).toString('hex')}`;
      a.mihpayid = shared; b.mihpayid = shared;
      verifyByTxn.get(a.p.txnid).mihpayid = shared; verifyByTxn.get(b.p.txnid).mihpayid = shared;
      const { results, waiting } = await raceWithBarrier(() => Promise.all([postCallback(callbackPayload(a)), postCallback(callbackPayload(b))]));
      const sa = await state(a), sb = await state(b);
      const paidCount = [sa, sb].filter((s) => s.order === 'PAID').length;
      const accessCount = [sa, sb].filter((s) => s.eligible).length;
      const total = (await q('SELECT COUNT(*)::int AS n FROM commerce.payments WHERE gateway_payment_id = $1', [shared]))[0].n;
      console.log(`  INFO  C3 blocked at barrier=${waiting}; replies=${JSON.stringify(results.map((r) => `${r.path} ${r.reason || ''}`.trim()))}; PAID=${paidCount}; payments with id=${total}; access=${accessCount}`);
      assert(paidCount === 1 && total === 1 && accessCount === 1, `PAID=${paidCount} payments=${total} access=${accessCount}`);
      const loser = sa.order === 'PAID' ? sb : sa;
      assert(loser.payments.length === 0 && loser.enrollments.length === 0 && !loser.eligible, 'losing order received a payment, enrolment or access');
    });

    await test('C4 forged cross-order callback: order A\'s txnid with order B\'s correlation fields, concurrent with A\'s genuine callback -> A settles once; B untouched', async () => {
      const a = await newOrder(); const b = await newOrder();
      const { results } = await raceWithBarrier(() => Promise.all([
        postCallback(callbackPayload(a)),
        postCallback(callbackPayload(a, { udf1: b.p.udf1, udf2: b.p.udf2 })),
      ]), 1);
      const sa = await state(a), sb = await state(b);
      console.log(`  INFO  C4 replies=${JSON.stringify(results.map((r) => `${r.path} ${r.reason || ''}`.trim()))}`);
      assert(sa.order === 'PAID' && sa.payments.length === 1 && sa.enrollments.length === 1, `A: ${sa.order}, payments ${sa.payments.length}`);
      assert(sb.order === 'PENDING_PAYMENT' && sb.payments.length === 0 && sb.enrollments.length === 0 && !sb.eligible, `B changed: ${sb.order}, payments ${sb.payments.length}`);
    });

    await test('C5 order isolation: 10 students, 10 orders, distinct PayU ids, all callbacks concurrent -> 10 PAID; each payment, enrolment and invoice belongs to its own order and student only', async () => {
      const xs = [];
      for (let i = 0; i < 10; i++) xs.push(await newOrder());
      const { results } = await raceWithBarrier(() => Promise.all(xs.map((x) => postCallback(callbackPayload(x)))), 2);
      assert(results.every((r) => r.path === '/payment-success'), `replies ${JSON.stringify(results.map((r) => r.reason))}`);
      for (const x of xs) {
        const s = await state(x);
        assert(s.order === 'PAID' && s.payments.length === 1 && s.enrollments.length === 1 && s.invoices.length === 1 && s.eligible, `order ${x.o.order.id}: ${JSON.stringify({ order: s.order, p: s.payments.length, e: s.enrollments.length })}`);
        assert(s.payments[0].gateway_payment_id === x.mihpayid && s.payments[0].order_id === x.o.order.id, 'payment attached to the wrong order or PayU id');
      }
      const ids = xs.map((x) => x.o.order.id);
      const cross = (await q(`SELECT COUNT(*)::int AS n FROM commerce.payments p JOIN commerce.orders o ON o.id = p.order_id
                               WHERE p.order_id = ANY($1::uuid[]) AND p.gateway_payment_id <> ALL($2::text[])`, [ids, xs.map((x) => x.mihpayid)]))[0].n;
      assert(cross === 0, `${cross} payments carry another order's PayU id`);
    });

    await test('N no live PayU: every verify_payment went to the local stub with the documented request hash; no non-loopback request was attempted', async () => {
      assert(verifyCalls > 0, 'the stub was never called (callbacks were not verified)');
      assert(badVerifyRequestHash === 0, `${badVerifyRequestHash} verify requests had a wrong hash`);
      assert(externalAttempts.length === 0, `non-loopback requests attempted: ${externalAttempts.join(', ')}`);
      assert(new URL(process.env.PAYU_POST_SERVICE_URL).hostname === '127.0.0.1', 'PAYU_POST_SERVICE_URL is not the local stub');
    });
  } finally {
    await closeCommerceDb();
    stub.close();
    removeRoot();
  }
  console.log(`\n  INFO  verify_payment calls answered by the local stub: ${verifyCalls}; non-loopback attempts: ${externalAttempts.length}`);
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e && (e.stack || e.message)); removeRoot(); process.exit(1); });
