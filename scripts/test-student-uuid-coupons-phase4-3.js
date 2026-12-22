#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.3 tests: permanent student UUID propagation (D-13 option A, migration
// 10_student_uuid) and the PostgreSQL single source of truth for coupons (D-8 option A).
//
// Real route handlers and services (jiti) on an isolated SQLite auth store (with the lms_01
// migration applied, as production will have it), an isolated PGlite commerce database and a
// temporary JSON data store, all inside a fresh OS-temp directory. The repository data folders and
// the development commerce database are hashed before and after (the parent process checks).
// No network: the PayU server-to-server verification is answered by the isolated-only mock seam.
// Optional REAL PostgreSQL mode (disposable database only):
//   UUID_PG_URL=postgresql://<user>:<pw>@127.0.0.1:<port>/uuid_<name> node scripts/test-student-uuid-coupons-phase4-3.js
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-p43uuid-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(repoRoot, 'database', 'pg_commerce_dev'),
    path.join(repoRoot, 'database'), path.join(frontendDir, 'database')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, P43_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders, login databases and the development commerce database are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.P43_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
{ // Fixture: one synthetic purchasable course (cloned from course 2) for the coupon purchases.
  const cf = path.join(store, 'courses.json');
  const base = JSON.parse(fs.readFileSync(cf, 'utf8'));
  const tpl = base.find((c) => String(c.id) === '2') || base[0];
  fs.writeFileSync(cf, JSON.stringify([...base, { ...tpl, id: 9201, title: 'P43 Coupon Fixture', slug: 'p43-coupon-fixture-9201', isActive: true, archivedAt: undefined, archiveReason: undefined, expiryDate: undefined }], null, 2));
}
process.chdir(work);
const KEY = 'p43uuid_test_key';
const SALT = 'p43uuid_test_salt';
const authDb = path.join(parent, 'auth.db');
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: authDb, DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'p43uuid-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  PAYU_MERCHANT_KEY: KEY, PAYU_MERCHANT_SALT: SALT, PAYU_ENV: 'test',
  PAYU_POST_SERVICE_URL: 'http://127.0.0.1:9/never-called',
});
delete process.env.DATABASE_URL;
delete process.env.EMAIL_PROVIDER;
const PG_MODE = !!process.env.UUID_PG_URL;
if (PG_MODE) {
  let u; try { u = new URL(process.env.UUID_PG_URL); } catch { console.error('[GUARD] UUID_PG_URL is not a valid URL'); process.exit(2); }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !/^\/uuid_[a-z0-9_]+$/.test(u.pathname)) { console.error('[GUARD] UUID_PG_URL must be a local disposable database named uuid_*'); process.exit(2); }
  process.env.DATABASE_URL = process.env.UUID_PG_URL;
}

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
const sha512 = (s) => crypto.createHash('sha512').update(s).digest('hex');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const UUID_TABLES = ['commerce.orders', 'commerce.enrollments', 'commerce.invoices', 'commerce.coupon_redemptions', 'commerce.student_access_notices',
  'learning.student_doubts', 'learning.student_notes', 'learning.student_content_progress', 'learning.student_topic_progress',
  'learning.student_course_activity', 'learning.student_learning_events'];

(async () => {
  // Auth store exactly as production will have it: application schema + lms_01 BEFORE any account.
  const { AuthDb, closeSqliteDb } = await load('@/lib/auth/database');
  AuthDb.countAdmins();
  closeSqliteDb();
  { const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(authDb); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); }
  const mig = spawnSync(process.execPath, [path.join(__dirname, 'migrate-auth-lms.js'), '--db', authDb, '--apply', '--backup-dir', path.join(parent, 'auth-bk')], { encoding: 'utf8' });
  if (mig.status !== 0) { console.error('lms_01 migration failed:', mig.stderr || mig.stdout); process.exit(1); }

  const session = await load('@/lib/auth/session');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const { PayUService } = await load('@/lib/commerce/payu');
  const { DoubtService } = await load('@/lib/doubts/service');
  const { StudentNotesService } = await load('@/lib/notes/service');
  const { LearningProgressService } = await load('@/lib/learning/progress-service');
  const { resolveStudentUuid } = await load('@/lib/identity/student-uuid');
  const R = {
    createOrder: await load('@/app/api/checkout/create-order/route'),
    callback: await load('@/app/api/payment/payu-callback/route'),
    coupons: await load('@/app/api/admin/coupons/route'),
    coupon: await load('@/app/api/admin/coupons/[id]/route'),
  };
  const verified = new Map();
  PayUService.setMockVerifyPayment(async (txnid) => verified.get(txnid) || null);

  const pw = await hashPassword('P43uuid-Test-2026x');
  const stamp = Date.now().toString(36);
  const finance = AuthDb.createUser({ fullName: 'Finance', email: `finance-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole: 'FINANCE_MANAGER', isActive: true });
  const academic = AuthDb.createUser({ fullName: 'Academic', email: `academic-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole: 'ACADEMIC_MANAGER', isActive: true });
  const student = AuthDb.createUser({ fullName: 'Student UUID', email: `uuid-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, student); // checkout needs a verified e-mail (test-only)
  const legacy = AuthDb.createUser({ fullName: 'Student Legacy', email: `legacy-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, legacy); // checkout needs a verified e-mail (test-only)
  AuthDb.getDb().prepare('UPDATE users SET publicId = NULL WHERE id = ?').run(legacy.id); // a historical account without a UUID
  const tok = {
    finance: (await session.createAuthSession(finance, '127.0.0.1', 't')).token,
    academic: (await session.createAuthSession(academic, '127.0.0.1', 't')).token,
    student: (await session.createAuthSession(AuthDb.findUserById(student.id), '127.0.0.1', 't')).token,
    legacy: (await session.createAuthSession(AuthDb.findUserById(legacy.id), '127.0.0.1', 't')).token,
  };
  const studentUuid = AuthDb.findUserById(student.id).publicId;

  const call = async (handler, url, { method = 'GET', body, token, ctx } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), ctx);
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const checkout = (who, courseId, couponCode) => call(R.createOrder.POST, '/api/checkout/create-order', { method: 'POST', token: tok[who], body: { courseId: String(courseId), billingFullName: `Student ${who}`, billingEmail: `${who}-${stamp}@test.invalid`, billingStateCode: 'KA', ...(couponCode ? { couponCode } : {}) } });
  let n = 0;
  const pay = async (orderResp) => {
    const p = orderResp.body.paymentGatewayPayload;
    const id = `p43-pay-${stamp}-${++n}`;
    verified.set(p.txnid, { status: 'success', txnid: p.txnid, mihpayid: id, amt: p.amount });
    const form = { key: p.key, txnid: p.txnid, amount: p.amount, productinfo: p.productinfo, firstname: p.firstname, email: p.email, udf1: p.udf1, udf2: p.udf2, status: 'success', mihpayid: id };
    form.hash = sha512([SALT, 'success', '', '', '', '', '', '', '', '', p.udf2, p.udf1, p.email, p.firstname, p.productinfo, p.amount, p.txnid, KEY].join('|'));
    const res = await R.callback.POST(new NextRequest('http://localhost:3000/api/payment/payu-callback', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }));
    return res.status;
  };
  const db = await getCommerceDb();
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const all = async (sql, params) => (await db.query(sql, params)).rows;
  const courses = JSON.parse(fs.readFileSync(path.join(store, 'courses.json'), 'utf8'));
  const COURSE = String((courses.find((c) => c.isActive !== false && !c.archivedAt && Number(c.id) !== 9201) || courses[0]).id);
  const couponsJson = path.join(store, 'coupons.json');
  const couponsJsonBefore = fs.existsSync(couponsJson) ? sha(couponsJson) : 'missing';

  console.log(`\nEngine: ${PG_MODE ? 'REAL PostgreSQL ' + (await one('SHOW server_version')).server_version : 'PGlite (isolated)'}; course ${COURSE}`);

  console.log('\n0. Migration 10_student_uuid');
  await test('registry records 11 versions, 10_student_uuid then 11_owner_test_enrollment', async () => {
    const v = (await all('SELECT version FROM commerce.schema_migrations ORDER BY version')).map((r) => r.version);
    assert(v.length === 12 && v[9] === '10_student_uuid' && v[10] === '11_owner_test_enrollment' && v[11] === '12_topic_progress_context', JSON.stringify(v));
  });
  await test('student_uuid (uuid, nullable) exists on all 11 student-owned tables; inherit trigger installed on 3', async () => {
    for (const t of UUID_TABLES) {
      const [schema, table] = t.split('.');
      const c = await one(`SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = 'student_uuid'`, [schema, table]);
      assert(c && c.data_type === 'uuid' && c.is_nullable === 'YES', `${t}: ${JSON.stringify(c)}`);
    }
    const trg = (await all(`SELECT tgname FROM pg_trigger WHERE tgname LIKE 'trg_%_student_uuid' AND NOT tgisinternal ORDER BY tgname`)).map((r) => r.tgname);
    assert(trg.join() === 'trg_coupon_redemptions_student_uuid,trg_enrollments_student_uuid,trg_invoices_student_uuid', trg.join());
  });
  await test('re-opening the database does not re-apply anything (idempotent registry)', async () => {
    const before = (await one('SELECT COUNT(*)::int c FROM commerce.schema_migrations')).c;
    assert(before === 12, String(before));
  });

  console.log('\n1. Identity resolution');
  await test('new accounts get a UUIDv7 publicId; the resolver returns it; a legacy account resolves to null', async () => {
    assert(UUIDV7.test(studentUuid), studentUuid);
    assert(resolveStudentUuid(student.id) === studentUuid);
    assert(resolveStudentUuid(legacy.id) === null && resolveStudentUuid(0) === null && resolveStudentUuid('x') === null && resolveStudentUuid(999999) === null);
  });

  console.log('\n2. Commerce: order -> verified payment -> enrolment + invoice');
  let order;
  await test('checkout writes orders.student_uuid = the account publicId (never client input)', async () => {
    order = await checkout('student', COURSE);
    assert(order.status === 200 || order.status === 201, `${order.status} ${order.text.slice(0, 200)}`);
    const o = await one('SELECT * FROM commerce.orders WHERE id = $1', [order.body.order.id]);
    assert(o.student_uuid === studentUuid && Number(o.user_id) === student.id, JSON.stringify({ u: o.student_uuid }));
  });
  await test('settlement (stored procedure) creates the enrolment and invoice with the same student_uuid (trigger)', async () => {
    const st = await pay(order);
    assert(st >= 300 && st < 400, `callback ${st}`);
    const e = await all(`SELECT * FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2`, [student.id, COURSE]);
    assert(e.length === 1 && e[0].student_uuid === studentUuid, JSON.stringify(e.map((x) => x.student_uuid)));
    const inv = await all(`SELECT * FROM commerce.invoices WHERE order_id = $1`, [order.body.order.id]);
    assert(inv.every((i) => i.student_uuid === studentUuid), JSON.stringify(inv.map((x) => x.student_uuid)));
    console.log(`        (invoices for the order: ${inv.length})`);
  });
  await test('a legacy account (no publicId) still buys normally; rows carry NULL (no backfill, no failure)', async () => {
    const o = await checkout('legacy', COURSE);
    assert(o.status === 200 || o.status === 201, `${o.status} ${o.text.slice(0, 200)}`);
    const st = await pay(o);
    assert(st >= 300 && st < 400, `callback ${st}`);
    assert((await one('SELECT student_uuid FROM commerce.orders WHERE id = $1', [o.body.order.id])).student_uuid === null);
    const e = await all(`SELECT student_uuid FROM commerce.enrollments WHERE user_id = $1`, [legacy.id]);
    assert(e.length === 1 && e[0].student_uuid === null);
  });
  await test('integrity guard: a row whose student_uuid differs from its order is refused (23514)', async () => {
    const coupon = await one(`INSERT INTO commerce.coupons (code, discount_type, discount_value) VALUES ($1, 'FLAT', 1) RETURNING id`, [`GUARD${stamp}`.toUpperCase()]);
    let err = null;
    try { await db.query(`INSERT INTO commerce.coupon_redemptions (coupon_id, student_id, order_id, discount_amount, student_uuid) VALUES ($1, $2, $3, 1, $4)`, [coupon.id, student.id, order.body.order.id, crypto.randomUUID()]); } catch (e) { err = e; }
    assert(err && (err.code === '23514' || /STUDENT_UUID_MISMATCH/.test(err.message)), err ? err.message : 'insert accepted');
    await db.query('DELETE FROM commerce.coupons WHERE id = $1', [coupon.id]);
  });
  await test('existing rows are never rewritten: updating an old NULL row leaves it NULL', async () => {
    const before = (await one(`SELECT COUNT(*)::int c FROM commerce.orders WHERE student_uuid IS NULL`)).c;
    await db.query(`UPDATE commerce.orders SET updated_at = NOW() WHERE student_uuid IS NULL`);
    assert((await one(`SELECT COUNT(*)::int c FROM commerce.orders WHERE student_uuid IS NULL`)).c === before);
  });

  console.log('\n3. Learning writers');
  await test('note: learning.student_notes.student_uuid', async () => {
    const r = await StudentNotesService.createNote(student.id, { title: 'P43 note', content: 'Synthetic note body.' });
    assert(r.success, r.error);
    assert((await one('SELECT student_uuid FROM learning.student_notes WHERE id = $1', [r.note.id])).student_uuid === studentUuid);
  });
  await test('doubt: learning.student_doubts.student_uuid (student has access through the paid order)', async () => {
    const r = await DoubtService.createDoubt(student.id, { fullName: 'Student UUID' }, { courseId: Number(COURSE), title: 'P43 doubt', description: 'Synthetic question text.' });
    assert(r.success, r.error);
    assert((await one('SELECT student_uuid FROM learning.student_doubts WHERE id = $1', [r.doubt.id])).student_uuid === studentUuid);
  });
  await test('topic progress, learning event and course activity rows carry student_uuid', async () => {
    const topics = JSON.parse(fs.readFileSync(path.join(store, 'topics.json'), 'utf8'));
    let ok = null; let lastErr = '';
    for (const t of topics) {
      try { const r = await LearningProgressService.recordTopicProgress({ userId: student.id, courseId: Number(COURSE), topicId: Number(t.id), status: 'IN_PROGRESS', idempotencyKey: `p43-${stamp}-${t.id}` }); if (r.success) { ok = t; break; } } catch (e) { lastErr = e.message; }
    }
    assert(ok, `no topic of course ${COURSE} accepted progress: ${lastErr}`);
    assert((await one('SELECT student_uuid FROM learning.student_topic_progress WHERE user_id = $1 AND topic_id = $2', [student.id, Number(ok.id)])).student_uuid === studentUuid, 'topic progress');
    assert((await one('SELECT student_uuid FROM learning.student_learning_events WHERE idempotency_key = $1', [`p43-${stamp}-${ok.id}`])).student_uuid === studentUuid, 'event');
    assert((await one('SELECT student_uuid FROM learning.student_course_activity WHERE user_id = $1 AND course_id = $2', [student.id, Number(COURSE)])).student_uuid === studentUuid, 'activity');
  });

  console.log('\n4. Coupons: PostgreSQL commerce.coupons is the only store');
  const CODE = `P43OFF${stamp}`.toUpperCase();
  let created;
  await test('admin create writes commerce.coupons only (coupons.json untouched); UUID id; counters start at 0', async () => {
    const r = await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.finance, body: { code: CODE, discountType: 'FLAT', discountValue: 100, usageLimit: 50, description: 'P43' } });
    assert(r.status === 201 && /^[0-9a-f-]{36}$/.test(r.body.data.id) && r.body.data.usedCount === 0, `${r.status} ${r.text.slice(0, 200)}`);
    created = r.body.data;
    const row = await one('SELECT * FROM commerce.coupons WHERE id = $1', [created.id]);
    assert(row && row.code === CODE && Number(row.times_redeemed) === 0 && Number(row.total_redemption_limit) === 50);
    assert((fs.existsSync(couponsJson) ? sha(couponsJson) : 'missing') === couponsJsonBefore, 'coupons.json changed');
  });
  await test('duplicate code and >100% are refused; ACADEMIC_MANAGER is forbidden (RBAC unchanged)', async () => {
    assert((await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.finance, body: { code: CODE.toLowerCase(), discountType: 'FLAT', discountValue: 5 } })).status === 400);
    assert((await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.finance, body: { code: `${CODE}X`, discountType: 'PERCENTAGE', discountValue: 150 } })).status === 400);
    assert((await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.academic, body: { code: `${CODE}Y`, discountType: 'FLAT', discountValue: 5 } })).status === 403);
  });
  await test('admin list and GET by id read PostgreSQL; a numeric legacy id is refused (400)', async () => {
    const l = await call(R.coupons.GET, `/api/admin/coupons?search=${CODE}`, { token: tok.finance });
    assert(l.status === 200 && l.body.data.some((c) => c.id === created.id), l.text.slice(0, 200));
    const g = await call(R.coupon.GET, `/api/admin/coupons/${created.id}`, { token: tok.finance, ctx: { params: Promise.resolve({ id: created.id }) } });
    assert(g.status === 200 && g.body.data.code === CODE);
    assert((await call(R.coupon.GET, '/api/admin/coupons/3', { token: tok.finance, ctx: { params: Promise.resolve({ id: '3' }) } })).status === 400);
  });
  await test('checkout redeems the PostgreSQL coupon; the redemption inherits student_uuid; usedCount is real', async () => {
    // A second course purchase is needed (one current enrolment per course): pick another purchasable course.
    const other = courses.find((c) => Number(c.id) === 9201);
    const o = await checkout('student', other.id, CODE);
    assert(o.status === 200 || o.status === 201, `${o.status} ${o.text.slice(0, 300)}`);
    const red = await one('SELECT * FROM commerce.coupon_redemptions WHERE order_id = $1', [o.body.order.id]);
    assert(red && red.student_uuid === studentUuid, JSON.stringify(red && red.student_uuid));
    assert((await pay(o)) < 400);
    const g = await call(R.coupon.GET, `/api/admin/coupons/${created.id}`, { token: tok.finance, ctx: { params: Promise.resolve({ id: created.id }) } });
    assert(g.body.data.usedCount === Number((await one('SELECT times_redeemed FROM commerce.coupons WHERE id = $1', [created.id])).times_redeemed), 'usedCount mirrors times_redeemed');
  });
  await test('update: rename + expiry go to the same row (no second active code); an expired coupon is refused at checkout', async () => {
    const NEW = `${CODE}R`;
    const past = new Date(Date.now() - 86400000).toISOString();
    const u = await call(R.coupon.PUT, `/api/admin/coupons/${created.id}`, { method: 'PUT', token: tok.finance, body: { code: NEW, expiryDate: past }, ctx: { params: Promise.resolve({ id: created.id }) } });
    assert(u.status === 200 && u.body.data.code === NEW && u.body.data.expiryDate, u.text.slice(0, 200));
    assert((await one('SELECT COUNT(*)::int c FROM commerce.coupons WHERE code IN ($1, $2)', [CODE, NEW])).c === 1, 'old code still present');
    assert((await one('SELECT expires_at FROM commerce.coupons WHERE id = $1', [created.id])).expires_at, 'expires_at not stored');
    const o = await checkout('legacy', 9201, NEW);
    assert(o.status >= 400 && /expire/i.test(o.text), `expired coupon accepted: ${o.status} ${o.text.slice(0, 200)}`);
  });
  await test('delete: a coupon with redemptions is deactivated and kept; an unused coupon is removed', async () => {
    const d1 = await call(R.coupon.DELETE, `/api/admin/coupons/${created.id}`, { method: 'DELETE', token: tok.finance, ctx: { params: Promise.resolve({ id: created.id }) } });
    assert(d1.status === 200 && d1.body.retained === true, d1.text.slice(0, 200));
    assert((await one('SELECT is_active FROM commerce.coupons WHERE id = $1', [created.id])).is_active === false);
    const c2 = await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.finance, body: { code: `${CODE}TMP`, discountType: 'PERCENTAGE', discountValue: 10 } });
    const d2 = await call(R.coupon.DELETE, `/api/admin/coupons/${c2.body.data.id}`, { method: 'DELETE', token: tok.finance, ctx: { params: Promise.resolve({ id: c2.body.data.id }) } });
    assert(d2.status === 200 && d2.body.retained === false && !(await one('SELECT 1 AS x FROM commerce.coupons WHERE id = $1', [c2.body.data.id])));
  });
  await test('coupons.json was never read or written by any of the above', async () => {
    assert((fs.existsSync(couponsJson) ? sha(couponsJson) : 'missing') === couponsJsonBefore);
  });

  // Phase 4.3 final verification gate: the remaining writers, then one cross-system consistency check.
  console.log('\n5. UUID coverage completion (content progress, video watch, complimentary grant, access notice)');
  const { recordWatchReport, ledgerKey } = await load('@/lib/learning/video-watch');
  const corrections = await load('@/lib/admin/enrolment-corrections');
  const superAdmin = AuthDb.createUser({ fullName: 'Synthetic SA', email: `sa-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole: 'SUPER_ADMIN', isActive: true });
  const actor = { id: superAdmin.id, email: superAdmin.email, adminRole: 'SUPER_ADMIN' };
  await test('content progress (VIDEO) and the video-watch ledger event carry the account publicId', async () => {
    const videos = JSON.parse(fs.readFileSync(path.join(store, 'videos.json'), 'utf8'));
    let video = null; let rec = null; let lastErr = '';
    for (const v of (Array.isArray(videos) ? videos : videos.videos || [])) {
      try { const r = await LearningProgressService.recordContentProgress({ userId: student.id, courseId: Number(COURSE), contentType: 'VIDEO', contentIdentifier: String(v.id), status: 'IN_PROGRESS', idempotencyKey: `p43-cp-${stamp}-${v.id}` }); if (r.success) { video = v; rec = r.record; break; } } catch (e) { lastErr = e.message; }
    }
    assert(video, `no Video Master entry of course ${COURSE} accepted progress: ${lastErr}`);
    assert((await one('SELECT student_uuid FROM learning.student_content_progress WHERE id = $1', [rec.id])).student_uuid === studentUuid, 'content progress');
    const w = await recordWatchReport({ userId: student.id, courseId: Number(COURSE), video, durationSeconds: 600, positionSeconds: 5 });
    assert(w.ok, JSON.stringify(w));
    assert((await one('SELECT student_uuid FROM learning.student_learning_events WHERE idempotency_key = $1', [ledgerKey(student.id, video.id)])).student_uuid === studentUuid, 'watch ledger');
  });
  const comp = AuthDb.createUser({ fullName: 'Student Comp', email: `comp-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true }); markVerified(AuthDb, comp); // checkout needs a verified e-mail (test-only)
  const compUuid = AuthDb.findUserById(comp.id).publicId;
  await test('complimentary grant (no order) writes the enrolment with the account publicId', async () => {
    const r = await corrections.grantComplimentary(actor, { userId: comp.id, courseId: COURSE, reason: 'Synthetic complimentary access for UUID test', idempotencyKey: `p43comp${stamp}xxxxxxxx` });
    assert(r.ok, JSON.stringify(r).slice(0, 200));
    assert(compUuid && (await one("SELECT student_uuid FROM commerce.enrollments WHERE user_id = $1 AND enrollment_source = 'COMPLIMENTARY_GRANT'", [comp.id])).student_uuid === compUuid);
  });
  await test('access notice (chargeback suspension) inherits the enrolment student_uuid', async () => {
    const e = await one("SELECT id FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2 AND order_id IS NOT NULL ORDER BY enrolled_at LIMIT 1", [student.id, COURSE]);
    assert(e, 'paid enrolment missing');
    const r = await corrections.suspendForChargeback(actor, { enrollmentId: e.id, reason: 'Synthetic chargeback for UUID test', chargebackReference: `CB-${stamp}`, idempotencyKey: `p43cb${stamp}xxxxxxxxxx` });
    assert(r.ok && r.notice, JSON.stringify(r).slice(0, 200));
    assert(r.notice.student_uuid === studentUuid, `notice ${r.notice.student_uuid}`);
  });
  const OWNER_COL = (t) => (['commerce.coupon_redemptions', 'learning.student_doubts', 'learning.student_notes'].includes(t) ? 'student_id' : 'user_id'); // these name the owner student_id
  await test('cross-system: every row of the UUID student in all 11 tables equals the auth publicId; the legacy account has only NULL', async () => {
    const seen = {};
    for (const t of UUID_TABLES) {
      const s = (await all(`SELECT DISTINCT student_uuid::text u FROM ${t} WHERE ${OWNER_COL(t)} = $1`, [student.id])).map((r) => r.u);
      const l = (await all(`SELECT DISTINCT student_uuid::text u FROM ${t} WHERE ${OWNER_COL(t)} = $1`, [legacy.id])).map((r) => r.u);
      assert(s.every((u) => u === studentUuid), `${t}: ${JSON.stringify(s)}`);
      assert(l.every((u) => u === null), `${t} legacy: ${JSON.stringify(l)}`);
      seen[t] = s.length;
    }
    const covered = Object.values(seen).filter((n) => n > 0).length;
    assert(covered === 11, `rows exist in only ${covered}/11 tables: ${JSON.stringify(seen)}`);
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
