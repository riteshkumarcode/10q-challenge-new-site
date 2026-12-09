#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — PHASE 2.2: CROSS-ORDER PAYU PAYMENT-ID RACE (REAL POSTGRESQL)
//
// Requires a DISPOSABLE local PostgreSQL 16 (two real concurrent sessions are needed;
// PGlite serialises transactions and cannot exhibit this race).
//
//   P22_RACE_DATABASE_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/p22_race... \
//     node scripts/test-payu-crossorder-race-p22.js
//
// Safety guard: refuses to run unless the URL points at 127.0.0.1/localhost and the
// database name starts with "p22_race". Uses a temp DATA_STORE_DIR (courses.json),
// never touches repository databases, never calls PayU.
//
// Deterministic interleaving: a third session holds LOCK TABLE commerce.payments IN
// SHARE MODE (reads allowed, inserts blocked). Both settlements pass every pre-insert
// check and block at the payment INSERT; once pg_stat_activity shows both waiting the
// lock is released. Exactly one order may then settle.
// ==============================================================================

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const url = process.env.P22_RACE_DATABASE_URL || '';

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

let root = null;
function removeRoot() { if (root) { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} } }

(async () => {
  const problem = guard();
  if (problem) { console.error(`[P22 RACE GUARD] ${problem}`); process.exit(2); }

  root = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), '10q-p22-race-'));
  const dataStore = path.join(root, 'data_store');
  fs.mkdirSync(dataStore, { recursive: true });
  fs.writeFileSync(path.join(dataStore, 'courses.json'), JSON.stringify([
    { id: 9101, slug: 'p22-race-course', title: 'P22 Race Course', price: 999, discountedPrice: 999, originalPrice: 1499, exam: 'TEST', status: 'Published' },
  ]));
  for (const k of Object.keys(process.env)) if (/^(PAYU_|TEST_|ALLOW_PGLITE|CONTENT_DATA_STORE_DIR)/.test(k)) delete process.env[k];
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: url, DATA_STORE_DIR: dataStore, PAYU_ENV: 'sandbox',
    PAYU_MERCHANT_KEY: 'p22race' + crypto.randomBytes(3).toString('hex'), PAYU_MERCHANT_SALT: crypto.randomBytes(16).toString('hex'),
    NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  });

  // Same module-identity fix as test-payu-security-p22.js (jiti on Windows).
  const Module = require('module');
  const slots = new Map();
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p); continue; }
    if (!/\.(ts|tsx)$/.test(e.name)) continue;
    for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
  } };
  walk(path.join(frontendDir, 'lib'));

  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), {
    alias: {
      '@': frontendDir,
      // drivers must resolve from the project even for the temp copy of the HEAD DB layer
      pg: require.resolve('pg', { paths: [frontendDir] }),
      '@electric-sql/pglite': require.resolve('@electric-sql/pglite', { paths: [frontendDir] }),
    },
    interopDefault: true,
    moduleCache: true,
  });
  const load = (rel) => jiti.import(path.join(frontendDir, rel));
  const { Client } = require(require.resolve('pg', { paths: [frontendDir] }));

  // Use the COMMITTED (HEAD) commerce DB layer — the base a Phase 2.2 commit sits on. The
  // uncommitted P0 working-tree version of lib/commerce/db.ts cannot initialise against real
  // PostgreSQL (its migration runner sends multi-statement SQL through pool.query, which returns
  // an array of results). The P0 file is not modified; only this test process substitutes it.
  const { execFileSync } = require('child_process');
  const headDb = execFileSync('git', ['show', 'HEAD:frontend/lib/commerce/db.ts'], { cwd: frontendDir }).toString('utf8')
    .replace(/from '\.\.\/db-guard'/, `from '${path.join(frontendDir, 'lib', 'db-guard.ts').split(path.sep).join('/')}'`)
    .replace(/from '\.\.\/db-engine-policy'/, `from '${path.join(frontendDir, 'lib', 'db-engine-policy.ts').split(path.sep).join('/')}'`);
  const headDbPath = path.join(root, 'head-commerce-db.ts');
  fs.writeFileSync(headDbPath, headDb);
  slots.set(path.join(frontendDir, 'lib', 'commerce', 'db.ts'), undefined);
  const headDbModule = await jiti.import(headDbPath);
  const realDbKey = path.join(frontendDir, 'lib', 'commerce', 'db.ts');
  slots.set(realDbKey, { id: realDbKey, filename: realDbKey, loaded: true, exports: headDbModule, children: [], paths: [] });

  // Apply the commerce + learning migrations directly (simple-query protocol, multi-statement).
  const mig = new Client({ connectionString: url });
  await mig.connect();
  for (const f of ['commerce/01_init_commerce_schema.sql', 'commerce/02_settlement_procedure.sql', 'commerce/03_orders_coupons_settlement_schema.sql', 'commerce/04_invoices_schema.sql', 'learning/01_init_learning_schema.sql', 'learning/02_doubts_and_notes_schema.sql',
    // registry versions 07-09 (enrolment corrections, entitlement lifecycle, order lifecycle), in registry order
    'commerce/05_enrolment_corrections.sql', 'commerce/06_entitlement_lifecycle.sql', 'commerce/07_order_lifecycle.sql',
    // Phase 4.3: registry version 10_student_uuid (OrderService now writes orders.student_uuid)
    'commerce/08_student_uuid.sql']) {
    await mig.query(fs.readFileSync(path.join(frontendDir, '..', 'migrations', f), 'utf8'));
  }
  await mig.end();

  const { OrderService } = await load('lib/commerce/order-service.ts');
  const { getCommerceDb, closeCommerceDb } = await load('lib/commerce/db.ts');
  const { LearningProgressService } = await load('lib/learning/progress-service.ts');
  assert(getCommerceDb === headDbModule.getCommerceDb, 'test must use the committed HEAD commerce DB layer');

  console.log('10Q Phase 2.2 — Cross-order PayU payment-ID race (real PostgreSQL)');
  const db = await getCommerceDb();
  const ver = (await db.query('SHOW server_version;')).rows[0].server_version;
  console.log(`Disposable PostgreSQL ${ver}; migrations applied; DB layer = committed HEAD lib/commerce/db.ts.\n`);

  let uid = 81000 + Math.floor(Math.random() * 1000);
  const newOrder = async () => {
    const o = await OrderService.createOrder({ userId: ++uid, courseId: '9101', billingFullName: 'P22 Race', billingEmail: `race-${uid}@test.invalid`, billingStateCode: 'DL' });
    return { o, uid };
  };
  const settle = (x, gid) => OrderService.settlePayment({
    orderId: x.o.order.id, paymentAttemptId: x.o.paymentAttempt.id, gatewayPaymentId: gid,
    verifiedAmount: Number(x.o.payuParams.amount), rawPayload: { test: 'p22-race' }, merchantTxnId: x.o.payuParams.txnid,
  });

  async function raceWithBarrier(work) {
    const locker = new Client({ connectionString: url });
    await locker.connect();
    await locker.query('BEGIN');
    await locker.query('LOCK TABLE commerce.payments IN SHARE MODE;');
    const pending = work();
    // wait until two OTHER sessions are blocked on a lock
    const deadline = Date.now() + 15000;
    let waiting = 0;
    while (Date.now() < deadline) {
      const r = await locker.query(`SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock';`);
      waiting = r.rows[0].n;
      if (waiting >= 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await locker.query('COMMIT');
    await locker.end();
    return { results: await pending, waiting };
  }

  try {
    await test('X1 two payable orders, two valid attempts, SAME PayU payment id, settled concurrently -> exactly ONE order settles', async () => {
      const a = await newOrder();
      const b = await newOrder();
      const gid = `MIH-RACE-${crypto.randomBytes(5).toString('hex')}`;
      const { results, waiting } = await raceWithBarrier(() => Promise.all([settle(a, gid), settle(b, gid)]));
      const settledCount = (await db.query(`SELECT COUNT(*)::int AS n FROM commerce.payments WHERE gateway_payment_id = $1 AND settlement_status = 'SETTLED';`, [gid])).rows[0].n;
      const paid = (await db.query(`SELECT COUNT(*)::int AS n FROM commerce.orders WHERE id = ANY($1::uuid[]) AND status = 'PAID';`, [[a.o.order.id, b.o.order.id]])).rows[0].n;
      const eligible = [await LearningProgressService.isStudentEligibleForCourse(a.uid, 9101), await LearningProgressService.isStudentEligibleForCourse(b.uid, 9101)].filter(Boolean).length;
      console.log(`  INFO  X1 sessions blocked at barrier=${waiting}; results=${JSON.stringify(results.map((r) => r.statusCode))}; settled payments=${settledCount}; PAID orders=${paid}; students with access=${eligible}`);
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
        const n = (await db.query(`SELECT COUNT(*)::int AS n FROM commerce.payments WHERE gateway_payment_id = $1;`, [gid])).rows[0].n;
        if (n > 1) doubles++;
      }
      assert(doubles === 0, `${doubles}/20 rounds settled the same PayU id twice`);
    });

    await test('X3 same order, 8 concurrent identical settlements (real PG, existing row lock) -> exactly one payment & enrollment', async () => {
      const a = await newOrder();
      const gid = `MIH-SAME-${crypto.randomBytes(5).toString('hex')}`;
      const { results } = await raceWithBarrier(() => Promise.all(Array.from({ length: 8 }, () => settle(a, gid))));
      const pay = (await db.query(`SELECT COUNT(*)::int AS n FROM commerce.payments WHERE order_id = $1;`, [a.o.order.id])).rows[0].n;
      const enr = (await db.query(`SELECT COUNT(*)::int AS n FROM commerce.enrollments WHERE user_id = $1;`, [a.uid])).rows[0].n;
      assert(pay === 1 && enr === 1, `payments=${pay} enrollments=${enr}`);
      assert(results.every((r) => r.success) && results.filter((r) => r.statusCode === 'SETTLEMENT_SUCCESS').length === 1, `codes ${JSON.stringify(results.map((r) => r.statusCode))}`);
    });
  } finally {
    await closeCommerceDb();
    removeRoot();
  }
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e && e.message); removeRoot(); process.exit(1); });
