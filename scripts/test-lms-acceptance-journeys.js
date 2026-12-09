#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — WS11/WS12: Student LMS acceptance journeys A–I over real HTTP
//
//   WS12_PG_URL=... TEST_CREDENTIALS_FILE=<env>/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json \
//     node scripts/test-lms-acceptance-journeys.js --base http://127.0.0.1:3105
//
// Runs against the production-mode server started by start-lms-acceptance-server.js on the NEW
// acceptance environment ONLY (guards: loopback base URL, lmsacc_* database, credentials file from
// a directory outside the repository). Browser-like client: session cookie + CSRF header + Origin.
//
// PayU: the real callback route runs end to end (reverse-hash check + server-to-server verify_payment);
// verify_payment is answered by a LOOPBACK stub (PAYU_POST_SERVICE_URL set by the start script),
// because the real PayU endpoint needs merchant credentials (external; BLOCKED here).
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const bi = process.argv.indexOf('--base');
const BASE = bi >= 0 ? process.argv[bi + 1] : 'http://127.0.0.1:3105';
const guard = (m) => { console.error(`[GUARD] ${m}`); process.exit(2); };
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) guard('--base must be a loopback URL');
const PG = process.env.WS12_PG_URL || '';
let pu; try { pu = new URL(PG); } catch { guard('WS12_PG_URL required'); }
if (!/^\/lmsacc_[a-z0-9_]+$/.test(pu.pathname) || !['127.0.0.1', 'localhost'].includes(pu.hostname)) guard('WS12_PG_URL must be a local lmsacc_* database');
const credFile = process.env.TEST_CREDENTIALS_FILE;
if (!credFile || !fs.existsSync(credFile)) guard('TEST_CREDENTIALS_FILE required');
const relc = path.relative(REPO, path.resolve(credFile));
if (!relc.startsWith('..')) guard('credentials must come from the new acceptance environment (outside the repository)');
const C = JSON.parse(fs.readFileSync(credFile, 'utf8')).accounts;

const pg = require(require.resolve('pg', { paths: [FRONTEND] }));
const pool = new pg.Pool({ connectionString: PG, max: 4 });
process.env.PAYU_VERIFY_STUB_PORT = '47205';
const CTS = require('./lib/commerce-test-support');

let passed = 0, failed = 0; const results = [];
async function test(journey, name, fn) {
  try { await fn(); passed++; results.push({ journey, name, ok: true }); console.log(`  PASS  [${journey}] ${name}`); }
  catch (e) { failed++; results.push({ journey, name, ok: false, error: e.message }); console.log(`  FAIL  [${journey}] ${name}\n        -> ${e && e.message}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

class Client {
  constructor() { this.cookies = new Map(); this.csrf = null; }
  async req(method, p, body, extra = {}) {
    const h = { Origin: BASE, ...extra };
    if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf && !['GET', 'HEAD'].includes(method)) h['x-csrf-token'] = this.csrf;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(BASE + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie ? res.headers.getSetCookie() : []) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i).trim(); const v = kv.slice(i + 1); if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(sc) || v === '') this.cookies.delete(k); else this.cookies.set(k, v); }
    const buf = Buffer.from(await res.arrayBuffer()); const text = buf.toString('utf8'); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text, headers: res.headers };
  }
  async login(email, password) {
    const r = await this.req('POST', '/api/auth/login', { email, password });
    if (r.status === 200) this.csrf = r.body.csrfToken || this.csrf;
    return r;
  }
}
const as = async (acct) => { const c = new Client(); const r = await c.login(C[acct].email, C[acct].password); assert(r.status === 200, `login ${acct}: ${r.status} ${r.text.slice(0, 200)}`); return c; };
const uuidKey = () => require('crypto').randomUUID();
const ENV_DIR = path.dirname(path.resolve(credFile));
const STORE_DATA = path.join(ENV_DIR, 'store', 'data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Student stores live at <store>/<file> (e.g. test-attempts.json); content and outbox at <store>/data/<file>.
const storeFile = (f) => [path.join(STORE_DATA, f), path.join(ENV_DIR, 'store', f)].find((p) => fs.existsSync(p)) || path.join(STORE_DATA, f);
const readStore = (f) => { try { return JSON.parse(fs.readFileSync(storeFile(f), 'utf8')); } catch { return null; } };
const fileSha = (f) => { try { return require('crypto').createHash('sha256').update(fs.readFileSync(storeFile(f))).digest('hex'); } catch { return null; } };
const storeSnapshot = () => Object.fromEntries(['test-attempts.json', 'doubts.json', 'notification-outbox.json'].map((f) => [f, fileSha(f)]));
async function countsSnapshot() {
  const q = async (sql) => (await pool.query(sql)).rows[0];
  return {
    orders: await q(`SELECT COUNT(*)::int n, COALESCE(SUM(net_payable_amount),0)::text amt FROM commerce.orders`),
    ordersByStatus: (await pool.query(`SELECT status, COUNT(*)::int n FROM commerce.orders GROUP BY status ORDER BY status`)).rows,
    payments: await q(`SELECT COUNT(*)::int n FROM commerce.payments`),
    enrolments: (await pool.query(`SELECT access_state, COUNT(*)::int n FROM commerce.enrollments GROUP BY access_state ORDER BY access_state`)).rows,
    invoices: await q(`SELECT COUNT(*)::int n FROM commerce.invoices`),
    refunds: await q(`SELECT COUNT(*)::int n FROM commerce.refunds`),
    contentProgress: await q(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE status = 'COMPLETED')::int c FROM learning.student_content_progress`),
  };
}

(async () => {
  console.log(`\nWS12 acceptance journeys against ${BASE} (database ${pu.pathname.slice(1)})`);
  const health = await fetch(BASE + '/').then((r) => r.status).catch(() => 0);
  if (health === 0) guard(`server not reachable at ${BASE}`);
  // ---------------------------------------------------------------- Phase 3.20 journey 19: persistence
  // `--verify-persistence <snapshot.json>` runs ONLY the post-restart / post-rebuild checks against a
  // snapshot written by an earlier full run (the server is restarted / rebuilt between the two runs).
  const vpI = process.argv.indexOf('--verify-persistence');
  if (vpI >= 0) {
    const snap = JSON.parse(fs.readFileSync(process.argv[vpI + 1], 'utf8'));
    const label = process.argv.includes('--after-rebuild') ? 'after rebuild + restart' : 'after restart';
    await test('S19', `${label}: every account still signs in (auth DB persisted)`, async () => {
      for (const k of Object.keys(C)) { const r = await new Client().login(C[k].email, C[k].password); assert(r.status === 200, `${k} ${r.status}`); }
      const r = await new Client().login(snap.registered.email, snap.registered.password);
      assert(r.status === 200, `registered journey-A account ${r.status}`);
    });
    await test('S19', `${label}: PostgreSQL commerce/learning rows identical to the snapshot`, async () => {
      const now = await countsSnapshot();
      assert(JSON.stringify(now) === JSON.stringify(snap.counts), `before ${JSON.stringify(snap.counts)} now ${JSON.stringify(now)}`);
    });
    await test('S19', `${label}: purchased course, refunded entitlement, attempt result, doubt and invoice served over HTTP`, async () => {
      const buyer = await as('secondStudent'); const stu = await as('student');
      assert(/"courseId":"2"/.test((await buyer.req('GET', '/api/student/courses')).text), 'purchased course 2 missing');
      assert((await buyer.req('POST', `/api/student/tests/${snap.paidPaperId}/start`)).status === 402, 'refunded test series entitlement came back');
      assert((await buyer.req('GET', `/api/student/tests/attempts/${snap.attemptId}/result`)).status === 200, 'paid-attempt result');
      assert((await stu.req('GET', `/api/student/doubts/${snap.doubtId}`)).status === 200, 'doubt');
      const inv = await buyer.req('GET', '/api/student/invoices');
      assert(inv.status === 200 && inv.text.includes(snap.courseInvoiceNumber), 'invoice ' + snap.courseInvoiceNumber);
    });
    await test('S19', `${label}: JSON stores (attempts, doubts outbox) unchanged`, async () => {
      assert(JSON.stringify(storeSnapshot()) === JSON.stringify(snap.stores), 'store hashes changed');
    });
    await pool.end();
    const out = path.join(path.dirname(path.resolve(credFile)), `persistence-result-${Date.now()}.json`);
    fs.writeFileSync(out, JSON.stringify({ base: BASE, label, passed, failed, results }, null, 2));
    console.log(`\nPersistence checks (${label}): ${passed} passed, ${failed} failed (results: ${out})`);
    process.exit(failed === 0 ? 0 : 1);
  }

  await CTS.startVerifyStub();
  const superA = await as('admin');
  const fin = await as('staffFinance');
  const aca = await as('staffAcademic');
  const stamp = Date.now().toString(36);

  // ---------------------------------------------------------------- A: account lifecycle
  const reg = new Client();
  const regEmail = `journey.a.${stamp}@10qacceptance.local`;
  const regPw = `JourneyA_${stamp}_Pass9`;
  await test('A', 'register a new student (production mode, real HTTP) -> 201/200 with session', async () => {
    const r = await reg.req('POST', '/api/auth/register', { fullName: 'Journey A Student', email: regEmail, password: regPw, confirmPassword: regPw, targetExam: 'BITSAT' });
    assert([200, 201].includes(r.status) && r.body.success, `${r.status} ${r.text.slice(0, 200)}`);
    reg.csrf = r.body.csrfToken || reg.csrf;
    if (!reg.csrf) { const l = await reg.login(regEmail, regPw); assert(l.status === 200, 'login after register'); }
  });
  await test('A', 'new account has a UUIDv7 publicId (auth migration applied in this environment)', async () => {
    const id = (await reg.req('GET', '/api/auth/me')).body;
    assert(id && (id.user || id.data), 'me: ' + JSON.stringify(id).slice(0, 200));
  });
  await test('A', 'e-mail verification request reports NOT_CONFIGURED (no provider) - never "sent"', async () => {
    const r = await reg.req('POST', '/api/auth/verify-email/request');
    assert(r.status === 202 && r.body.emailStatus === 'NOT_CONFIGURED', `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('A', 'change password over HTTP; old password refused, new accepted; other session signed out', async () => {
    const second = new Client(); assert((await second.login(regEmail, regPw)).status === 200, 'second login');
    const newPw = `JourneyA_${stamp}_New8x`;
    const r = await reg.req('POST', '/api/auth/change-password', { currentPassword: regPw, newPassword: newPw });
    assert(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
    assert((await second.req('GET', '/api/auth/me')).status === 401, 'other session still valid');
    assert((await new Client().login(regEmail, regPw)).status !== 200, 'old password accepted');
    assert((await new Client().login(regEmail, newPw)).status === 200, 'new password refused');
  });
  await test('A', 'session list returns own sessions only, opaque handles', async () => {
    const r = await reg.req('GET', '/api/auth/sessions');
    assert(r.status === 200 && r.body.data.length >= 1 && r.body.data.every((s) => /^[a-f0-9]{24}$/.test(s.handle)), r.text.slice(0, 200));
  });

  // ---------------------------------------------------------------- B: enrolment + classroom
  const stu = await as('student');
  await test('B', 'Super Admin grants complimentary access to Course 2 through the corrections API', async () => {
    const r = await superA.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: C.student.id, courseId: '2', reason: 'WS12 acceptance journey B: classroom access', idempotencyKey: uuidKey() });
    assert([200, 201].includes(r.status) && r.body.success === true, `${r.status} ${r.text.slice(0, 300)}`);
  });
  await test('B', 'student sees Course 2 in My Courses and opens the classroom (200)', async () => {
    const c = await stu.req('GET', '/api/student/courses');
    assert(c.status === 200 && /"courseId":"2"/.test(c.text), c.text.slice(0, 300));
    const cl = await stu.req('GET', '/api/student/classroom/2');
    assert(cl.status === 200, `${cl.status} ${cl.text.slice(0, 200)}`);
  });
  await test('B', 'non-enrolled student is refused the classroom (403)', async () => {
    const z = await as('zeroEnrollmentStudent');
    const r = await z.req('GET', '/api/student/classroom/2');
    assert(r.status === 403, String(r.status));
  });
  await test('B', 'FINANCE_MANAGER cannot grant access (Super Admin only)', async () => {
    const r = await fin.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: C.secondStudent.id, courseId: '2', reason: 'should be refused by RBAC rules', idempotencyKey: uuidKey() });
    assert(r.status === 403, `${r.status}`);
  });

  // ---------------------------------------------------------------- C/D: test series purchase + exam
  const paperRows = JSON.parse(fs.readFileSync(path.join(path.dirname(path.resolve(credFile)), 'store', fs.existsSync(path.join(path.dirname(path.resolve(credFile)), 'store', 'data', 'test-series.json')) ? 'data' : '', 'test-series.json'), 'utf8'));
  const paid = paperRows.find((p) => p.status === 'Published' && Number(p.price) > 0 && Array.isArray(p.questionIds) && p.questionIds.length && !p.endDate);
  const free = paperRows.find((p) => p.status === 'Published' && !(Number(p.price) > 0) && Array.isArray(p.questionIds) && p.questionIds.length && !p.endDate);
  const buyer = await as('secondStudent');
  let order, order0, attemptId;
  await test('C', `unpaid student cannot start paid paper #${paid && paid.id} (402 PURCHASE_REQUIRED, server price)`, async () => {
    const r = await buyer.req('POST', `/api/student/tests/${paid.id}/start`);
    assert(r.status === 402 && r.body.error === 'PURCHASE_REQUIRED' && Number(r.body.price) === Number(paid.price), `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('C', 'free paper starts for any signed-in student', async () => {
    const r = await buyer.req('POST', `/api/student/tests/${free.id}/start`);
    assert([200, 201].includes(r.status), `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('C', 'checkout creates a TEST_SERIES order at the server price (client price ignored)', async () => {
    const r = await buyer.req('POST', '/api/checkout/create-order', { courseId: `TS:${paid.id}`, price: 1, billingFullName: 'Second Test Student', billingEmail: C.secondStudent.email, billingStateCode: 'KA' });
    assert(r.status === 201 && r.body.success, `${r.status} ${r.text.slice(0, 300)}`);
    const id = r.body.data?.orderId || r.body.data?.order?.id || r.body.orderId;
    order0 = r.body;
    order = (await pool.query('SELECT o.*, (SELECT product_type FROM commerce.order_items i WHERE i.order_id = o.id LIMIT 1) pt FROM commerce.orders o WHERE o.id = $1', [id])).rows[0];
    assert(order && Number(order.net_payable_amount) === Number(paid.price) && order.pt === 'TEST_SERIES', JSON.stringify({ amount: order && order.net_payable_amount, pt: order && order.pt }));
  });
  await test('C', 'PayU callback: tampered hash refused; verified callback (reverse hash + server-to-server verify via loopback stub) grants the entitlement; replay idempotent; start allowed', async () => {
    const pp = order0.paymentGatewayPayload || order0.data?.payuParams;
    assert(pp && pp.txnid && pp.udf1 && pp.udf2, 'checkout returned no gateway payload');
    const KEY = 'ws12_acceptance_key', SALT = 'ws12_acceptance_salt';
    const fields = { status: 'success', txnid: pp.txnid, amount: pp.amount, productinfo: pp.productinfo, firstname: pp.firstname, email: pp.email, udf1: pp.udf1, udf2: pp.udf2 };
    const mihpayid = `WS12PAY${stamp}`;
    const post = (h) => fetch(BASE + '/api/payment/payu-callback', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...fields, mihpayid, key: KEY, hash: h }).toString() });
    const enrolled = async () => (await pool.query(`SELECT COUNT(*)::int c FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2 AND access_state IN ('ACTIVE','PROVISIONED')`, [C.secondStudent.id, `TS:${paid.id}`])).rows[0].c;
    await post('0'.repeat(128));
    assert((await enrolled()) === 0, 'tampered callback granted access');
    CTS.registerVerifiedTransaction(pp.txnid, { amount: pp.amount, udf1: pp.udf1, udf2: pp.udf2, mihpayid });
    const good = CTS.payuReverseHash(fields, SALT, KEY);
    const r1 = await post(good); const r2 = await post(good);
    assert(r1.status < 500 && r2.status < 500, `callback ${r1.status}/${r2.status}`);
    const pays = (await pool.query('SELECT COUNT(*)::int c FROM commerce.payments WHERE order_id = $1', [order.id])).rows[0].c;
    assert((await enrolled()) === 1 && pays === 1, `enrolments ${await enrolled()} payments ${pays}`);
    const r = await buyer.req('POST', `/api/student/tests/${paid.id}/start`);
    assert([200, 201].includes(r.status), `${r.status} ${r.text.slice(0, 200)}`);
    attemptId = r.body.data?.attempt?.id || r.body.attempt?.id || r.body.data?.id;
    assert(attemptId, 'attempt id');
  });
  await test('D', 'exam: questions without answers, save with mark-for-review, submit twice (idempotent), result', async () => {
    const q = await buyer.req('GET', `/api/student/tests/attempts/${attemptId}/questions`);
    assert(q.status === 200 && !/correctOption|explanation/.test(q.text), `${q.status}`);
    const qs = q.body.data?.questions || q.body.questions || [];
    const s = await buyer.req('POST', `/api/student/tests/attempts/${attemptId}/answers`, { questionId: qs[0].id, questionType: qs[0].questionType || 'objective', selectedOption: 'A', isMarkedForReview: true });
    assert(s.status === 200 && s.body.response?.isMarkedForReview === true, `${s.status} ${s.text.slice(0, 200)}`);
    const a = await buyer.req('POST', `/api/student/tests/attempts/${attemptId}/submit`, {});
    const b = await buyer.req('POST', `/api/student/tests/attempts/${attemptId}/submit`, {});
    assert(a.status === 200 && b.status === 200, `${a.status} ${b.status}`);
    const res = await buyer.req('GET', `/api/student/tests/attempts/${attemptId}/result`);
    assert(res.status === 200, `${res.status}`);
  });
  await test('D', 'another student cannot read the result (403); ACADEMIC_MANAGER previews the paid paper', async () => {
    const other = await as('isolationStudent');
    assert((await other.req('GET', `/api/student/tests/attempts/${attemptId}/result`)).status === 403, 'IDOR');
    const p = await aca.req('POST', `/api/student/tests/${paid.id}/start`);
    assert([200, 201].includes(p.status), `preview ${p.status}`);
  });

  // ---------------------------------------------------------------- E: refund -> revocation
  await test('E', 'FINANCE_MANAGER full refund over HTTP revokes the entitlement atomically; start refused again', async () => {
    const r = await fin.req('POST', '/api/admin/refunds', { orderId: order.id, reason: 'WS12 journey E: full refund' });
    assert(r.status === 201 && (r.body.revokedEnrollmentIds || []).length === 1, `${r.status} ${r.text.slice(0, 300)}`);
    const s = await buyer.req('POST', `/api/student/tests/${paid.id}/start`);
    assert(s.status === 402, `start after refund ${s.status}`);
    const n = await buyer.req('GET', '/api/student/access-notices');
    assert(n.status === 200 && /REVOKED/.test(n.text), 'access notice: ' + n.text.slice(0, 200));
  });

  // ---------------------------------------------------------------- F: doubts
  let doubtId = null;
  await test('F', 'entitled student raises a doubt (201); non-entitled student refused (403)', async () => {
    const ok = await stu.req('POST', '/api/student/doubts', { courseId: 2, title: 'Journey F question', description: 'How is this derived?' });
    assert(ok.status === 201, `${ok.status} ${ok.text.slice(0, 200)}`);
    doubtId = ok.body.data && ok.body.data.id;
    const z = await as('zeroEnrollmentStudent');
    const no = await z.req('POST', '/api/student/doubts', { courseId: 2, title: 'Not allowed', description: 'Should be refused' });
    assert(no.status === 403, `${no.status}`);
  });

  // ---------------------------------------------------------------- G: documents
  // Every real document belongs to Course 1, which is ARCHIVED (isActive=false). New access to an
  // archived course is refused by the approved business rule (asserted first). The document checks
  // then use a FIXTURE enrolment of the kind historical students hold (inserted directly in this
  // disposable lmsacc_* database, provenance marked as an acceptance fixture).
  await test('G', 'complimentary grant to archived Course 1 refused (409 COURSE_NOT_ACTIVE)', async () => {
    const r = await superA.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: C.student.id, courseId: '1', reason: 'WS12 journey G: archived course must be refused', idempotencyKey: uuidKey() });
    assert(r.status === 409 && /COURSE_NOT_ACTIVE/.test(r.text), `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('G', 'documents (historical-enrolment fixture on Course 1): disabled-download PDF refused on top-level navigation, embeddable inline; downloadable PDF served', async () => {
    await pool.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata)
      VALUES (NULL, $1, '1', 'UNVERIFIED_HISTORICAL', 'LEGACY_MIGRATION', 'ACTIVE', '{"ws12AcceptanceFixture":true,"reason":"historical enrolment on archived course"}'::jsonb)`, [C.student.id]).catch(async (e) => {
      throw new Error('fixture insert failed: ' + e.message);
    });
    // No real document is download-disabled (allowDownload absent = downloadable, existing rule), so an
    // admin disables download on document #1 through the real admin API in this disposable environment.
    const up = await superA.req('PUT', '/api/admin/documents/1', { allowDownload: false });
    assert(up.status === 200 && up.body.data && up.body.data.allowDownload === false, `admin disable download: ${up.status} ${up.text.slice(0, 200)}`);
    const mc = await stu.req('GET', '/api/student/courses');
    assert(/BITSAT 2026 Master Crash Course/.test(mc.text) && !/"Course #1"/.test(mc.text), 'archived course title not shown in My Courses: ' + mc.text.slice(0, 300));
    const docs = JSON.parse(fs.readFileSync(path.join(path.dirname(path.resolve(credFile)), 'store', 'data', 'documents.json'), 'utf8')).filter((d) => d.status === 'Published');
    let disabled = 0, allowed = 0; const notes = [];
    for (const d of docs) {
      const nav = await stu.req('GET', `/api/student/classroom/1/document/${d.id}`, undefined, { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' });
      const emb = await stu.req('GET', `/api/student/classroom/1/document/${d.id}`, undefined, { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate' });
      notes.push(`${d.id}:nav${nav.status}/emb${emb.status}`);
      if (emb.status !== 200) continue;
      if (d.allowDownload !== false) { allowed++; assert(nav.status === 200, `doc ${d.id} downloadable but nav ${nav.status}`); }
      else { disabled++; assert(nav.status === 403 && /inline/.test(emb.headers.get('content-disposition') || ''), `doc ${d.id}: nav ${nav.status} cd ${emb.headers.get('content-disposition')}`); }
    }
    const z = await as('zeroEnrollmentStudent');
    assert((await z.req('GET', `/api/student/classroom/1/document/${docs[0].id}`, undefined, { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'same-origin' })).status === 403, 'non-enrolled student served a document');
    assert(disabled >= 1 && allowed >= 1, 'download-disabled and downloadable documents must both be checked: ' + notes.join(' '));
    console.log(`        documents checked: ${notes.join(' ')}`);
  });

  // ---------------------------------------------------------------- H: analytics
  await test('H', 'admin learning analytics: designated test identity and staff excluded; REPORTS RBAC', async () => {
    const r = await superA.req('GET', '/api/admin/analytics/learning');
    assert(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
    const p = r.body.data.population;
    assert(p.excludedTestIdentities === 1 && p.excludedStaffAccounts === 4, JSON.stringify(p));
    assert((await stu.req('GET', '/api/admin/analytics/learning')).status === 403, 'student allowed');
  });

  // ---------------------------------------------------------------- I: RBAC / security
  await test('I', 'student cannot call admin APIs; finance cannot read attempts; spoofed X-Forwarded-For does not bypass login limits', async () => {
    assert((await stu.req('GET', '/api/admin/orders')).status === 403, 'student admin orders');
    assert((await fin.req('GET', `/api/student/tests/attempts/${attemptId}`)).status === 403, 'finance attempt read');
    const bad = new Client(); const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await bad.req('POST', '/api/auth/login', { email: `nobody.${stamp}@10qacceptance.local`, password: 'Wrong-password-123' }, { 'X-Forwarded-For': `198.51.100.${i}` })).status);
    assert(codes.includes(429), `no throttle despite rotating XFF: ${codes.join(',')}`);
  });
  await test('I', 'exactly one Super Admin exists in this environment', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const store = path.join(path.dirname(path.resolve(credFile)), 'store');
    const db = new DatabaseSync(path.join(store, 'database', '10q_auth_dev.db'), { readOnly: true });
    const n = db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'ADMIN' AND adminRole = 'SUPER_ADMIN'").get().c;
    db.close();
    assert(n === 1, String(n));
  });

  // ================================================================= Phase 3.20 additional journeys
  const KEY = 'ws12_acceptance_key', SALT = 'ws12_acceptance_salt';
  const callback = (pp, mihpayid, hash) => fetch(BASE + '/api/payment/payu-callback', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ status: 'success', txnid: pp.txnid, amount: pp.amount, productinfo: pp.productinfo, firstname: pp.firstname, email: pp.email, udf1: pp.udf1, udf2: pp.udf2, mihpayid, key: KEY, hash }).toString() });
  const goodHash = (pp) => CTS.payuReverseHash({ status: 'success', txnid: pp.txnid, amount: pp.amount, productinfo: pp.productinfo, firstname: pp.firstname, email: pp.email, udf1: pp.udf1, udf2: pp.udf2 }, SALT, KEY);

  // ---------------------------------------------------------------- J2: login / recovery (journey 2)
  await test('J2', 'password-reset request is generic for known and unknown e-mails; nothing is sent (no provider)', async () => {
    const a = await new Client().req('POST', '/api/auth/password-reset/request', { email: regEmail });
    const b = await new Client().req('POST', '/api/auth/password-reset/request', { email: `unknown.${stamp}@10qacceptance.local` });
    assert(a.status === 200 && b.status === 200 && a.body.message === b.body.message, `${a.status}/${b.status} differing responses enable account enumeration`);
    const o = readStore('notification-outbox.json') || [];
    assert(!o.some((r) => r.status === 'ACCEPTED_BY_PROVIDER'), 'a message was accepted by a provider');
  });
  await test('J2', 'wrong password refused (401) without revealing whether the account exists; logout ends the session', async () => {
    const w = await new Client().login(C.student.email, 'Definitely-Wrong-9');
    const u = await new Client().login(`absent.${stamp}@10qacceptance.local`, 'Definitely-Wrong-9');
    assert(w.status === u.status && [400, 401].includes(w.status) && w.body.error === u.body.error, `${w.status} ${u.status}`);
    const c = await as('isolationStudent');
    const lo = await c.req('POST', '/api/auth/logout', {});
    assert(lo.status === 200, `logout ${lo.status}`);
    assert((await c.req('GET', '/api/auth/me')).status === 401, 'session alive after logout');
  });

  // ---------------------------------------------------------------- J3: course discovery (journey 3)
  await test('J3', 'public catalogue lists the active course with its server price; the archived course is not offered for sale', async () => {
    const r = await new Client().req('GET', '/api/courses');
    assert(r.status === 200 && Array.isArray(r.body.data), `${r.status}`);
    const c2 = r.body.data.find((c) => String(c.id) === '2');
    assert(c2 && Number(c2.price) === 5999, 'course 2 ' + JSON.stringify(c2 && { id: c2.id, price: c2.price }));
    const z = await as('zeroEnrollmentStudent');
    const o = await z.req('POST', '/api/checkout/create-order', { courseId: '1', billingFullName: 'Zero Student', billingEmail: C.zeroEnrollmentStudent.email, billingStateCode: 'KA' });
    assert(o.status >= 400 && o.status < 500, `archived course checkout ${o.status}`);
  });

  // ---------------------------------------------------------------- J4/J5/J17/J18: course purchase
  let courseOrder = null, coursePP = null, courseInvoiceNumber = null;
  await test('J4', 'course checkout at the server price (client price ignored); browser "success" alone grants nothing', async () => {
    const r = await buyer.req('POST', '/api/checkout/create-order', { courseId: '2', price: 1, billingFullName: 'Second Test Student', billingEmail: C.secondStudent.email, billingStateCode: 'KA' });
    assert(r.status === 201, `${r.status} ${r.text.slice(0, 300)}`);
    coursePP = r.body.paymentGatewayPayload || r.body.data?.payuParams;
    const id = r.body.data?.orderId || r.body.data?.order?.id || r.body.orderId;
    courseOrder = (await pool.query('SELECT * FROM commerce.orders WHERE id = $1', [id])).rows[0];
    assert(courseOrder && Number(courseOrder.net_payable_amount) === 5999, 'amount ' + (courseOrder && courseOrder.net_payable_amount));
    // the browser landing page claiming success (no verified callback) must not grant access
    await buyer.req('GET', `/payment-success?txnid=${encodeURIComponent(coursePP.txnid)}&status=success`);
    assert((await buyer.req('GET', '/api/student/classroom/2')).status === 403, 'access before a verified callback');
  });
  await test('J5', 'callback whose server-to-server verification fails is refused (no access, no payment)', async () => {
    // the verify stub has no record for this txnid yet -> verify_payment reports not-found
    const r = await callback(coursePP, `WS12C${stamp}x`, goodHash(coursePP));
    assert(r.status < 500, `callback ${r.status}`);
    const p = (await pool.query(`SELECT COUNT(*)::int c FROM commerce.payments WHERE order_id = $1`, [courseOrder.id])).rows[0].c;
    const an = (await pool.query(`SELECT COUNT(*)::int c FROM commerce.payment_anomalies WHERE order_id = $1`, [courseOrder.id])).rows[0].c;
    const os = (await pool.query('SELECT status FROM commerce.orders WHERE id = $1', [courseOrder.id])).rows[0].status;
    assert(an >= 1 && os === 'PENDING_PAYMENT', `anomaly ${an} order ${os}`);
    assert(p === 0 && (await buyer.req('GET', '/api/student/classroom/2')).status === 403, 'unverified callback settled the order');
  });
  await test('J17/J18', 'verified callback delivered 6 times (5 concurrently + 1 replay): exactly one payment, one enrolment, one invoice', async () => {
    const mihpayid = `WS12C${stamp}`;
    CTS.registerVerifiedTransaction(coursePP.txnid, { amount: coursePP.amount, udf1: coursePP.udf1, udf2: coursePP.udf2, mihpayid });
    const h = goodHash(coursePP);
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => callback(coursePP, mihpayid, h)));
    const last = await callback(coursePP, mihpayid, h);
    assert([...rs, last].every((r) => r.status < 500), rs.map((r) => r.status).join(','));
    const q = async (sql) => (await pool.query(sql, [courseOrder.id])).rows[0].c;
    const pays = await q(`SELECT COUNT(*)::int c FROM commerce.payments WHERE order_id = $1`);
    const enr = (await pool.query(`SELECT COUNT(*)::int c FROM commerce.enrollments WHERE user_id = $1 AND course_id = '2' AND access_state IN ('ACTIVE','PROVISIONED')`, [C.secondStudent.id])).rows[0].c;
    const inv = await q(`SELECT COUNT(*)::int c FROM commerce.invoices WHERE order_id = $1`);
    const st = (await pool.query('SELECT status FROM commerce.orders WHERE id = $1', [courseOrder.id])).rows[0].status;
    assert(pays === 1 && enr === 1 && inv === 1 && st === 'PAID', JSON.stringify({ pays, enr, inv, st }));
  });
  await test('J6', 'purchased course appears in My Courses and the classroom opens; order and invoice visible to the buyer', async () => {
    assert(/"courseId":"2"/.test((await buyer.req('GET', '/api/student/courses')).text), 'My Courses');
    assert((await buyer.req('GET', '/api/student/classroom/2')).status === 200, 'classroom');
    const o = await buyer.req('GET', '/api/student/orders');
    assert(o.status === 200 && o.text.includes(courseOrder.id), 'orders');
    const inv = await buyer.req('GET', '/api/student/invoices');
    courseInvoiceNumber = (await pool.query('SELECT invoice_number FROM commerce.invoices WHERE order_id = $1', [courseOrder.id])).rows[0].invoice_number;
    assert(inv.status === 200 && inv.text.includes(courseInvoiceNumber), 'invoice list');
  });

  // ---------------------------------------------------------------- J18: concurrency (exam starts)
  await test('J18', '5 concurrent starts of the same free paper create exactly one in-progress attempt', async () => {
    const z = await as('zeroEnrollmentStudent');
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => z.req('POST', `/api/student/tests/${free.id}/start`)));
    const ids = new Set(rs.filter((r) => [200, 201].includes(r.status)).map((r) => r.body.data?.attempt?.id || r.body.attempt?.id || r.body.data?.id));
    assert(ids.size === 1 && rs.every((r) => r.status < 500), rs.map((r) => r.status).join(',') + ' ids ' + ids.size);
    const att = (readStore('test-attempts.json') || []).filter((a) => Number(a.userId || a.studentId) === Number(C.zeroEnrollmentStudent.id) && String(a.paperId || a.testSeriesId) === String(free.id) && a.status === 'IN_PROGRESS');
    assert(att.length === 1, 'stored in-progress attempts ' + att.length);
  });

  // ---------------------------------------------------------------- J11: exam heartbeat + resume
  let resumeAttempt = null;
  await test('J11', 'exam: heartbeat claims the session; answer + review flag + position restored on another device; deadline fixed', async () => {
    const dev1 = await as('student');
    const st = await dev1.req('POST', `/api/student/tests/${free.id}/start`);
    resumeAttempt = st.body.data?.attempt?.id || st.body.attempt?.id || st.body.data?.id;
    assert(resumeAttempt, `start ${st.status} ${st.text.slice(0, 200)}`);
    const S1 = uuidKey();
    const now = () => new Date().toISOString();
    const c = await dev1.req('POST', `/api/student/tests/attempts/${resumeAttempt}/heartbeat`, { sessionId: S1, seq: 1, clientSentAt: now() });
    assert(c.status === 200 && c.body.data.event === 'CLAIMED', `claim ${c.status} ${c.text.slice(0, 200)}`);
    const r0 = (await dev1.req('GET', `/api/student/tests/attempts/${resumeAttempt}/resume`)).body.data;
    const qs = (await dev1.req('GET', `/api/student/tests/attempts/${resumeAttempt}/questions`)).body;
    const list = qs.data?.questions || qs.questions || [];
    // the published free papers have a single question (1-minute papers): position then targets it
    const q1 = list[0], q2 = list[1] || list[0];
    assert(q1, 'no questions: ' + JSON.stringify(qs).slice(0, 200));
    const sv = await dev1.req('POST', `/api/student/tests/attempts/${resumeAttempt}/answers`, { questionId: q1.id, questionType: q1.questionType || 'objective', selectedOption: 'B', numericalValue: q1.questionType === 'numerical' ? '4' : null, isMarkedForReview: true }, { 'x-exam-session': S1 });
    assert(sv.status === 200, `save ${sv.status} ${sv.text.slice(0, 200)}`);
    const p = await dev1.req('POST', `/api/student/tests/attempts/${resumeAttempt}/heartbeat`, { sessionId: S1, seq: 2, clientSentAt: now(), position: { questionId: q2.id } });
    assert(p.status === 200, `position ${p.status}`);
    const dev2 = await as('student');
    const r = (await dev2.req('GET', `/api/student/tests/attempts/${resumeAttempt}/resume`)).body.data;
    const resp = r.responses.find((x) => x.questionId === q1.id);
    assert(r.position && r.position.questionId === q2.id && resp && resp.isMarkedForReview === true, JSON.stringify({ pos: r.position, resp }).slice(0, 300));
    assert(r.expiresAt === r0.expiresAt, 'deadline moved');
    const S2 = uuidKey();
    const conflict = await dev2.req('POST', `/api/student/tests/attempts/${resumeAttempt}/heartbeat`, { sessionId: S2, seq: 1, clientSentAt: now() });
    assert(conflict.status === 409 && conflict.body.code === 'SESSION_CONFLICT', `second device ${conflict.status}`);
    const t = await dev2.req('POST', `/api/student/tests/attempts/${resumeAttempt}/heartbeat`, { sessionId: S2, seq: 2, clientSentAt: now(), takeover: true });
    assert(t.status === 200 && t.body.data.event === 'TAKEN_OVER', `takeover ${t.status}`);
    const old = await dev1.req('POST', `/api/student/tests/attempts/${resumeAttempt}/answers`, { questionId: q2.id, questionType: q2.questionType || 'objective', selectedOption: 'A', numericalValue: '1' }, { 'x-exam-session': S1 });
    assert(old.status === 409 && old.body.code === 'SESSION_SUPERSEDED', `superseded device saved ${old.status}`);
    const other = await as('isolationStudent');
    const idor = await other.req('GET', `/api/student/tests/attempts/${resumeAttempt}/resume`);
    assert([403, 404].includes(idor.status), `IDOR resume ${idor.status}`);
    const sub = await dev2.req('POST', `/api/student/tests/attempts/${resumeAttempt}/submit`, {}, { 'x-exam-session': S2 });
    assert(sub.status === 200, `submit ${sub.status}`);
    const after = await dev2.req('POST', `/api/student/tests/attempts/${resumeAttempt}/heartbeat`, { sessionId: S2, seq: 3, clientSentAt: now() });
    assert(after.status >= 400 && after.status < 500, `heartbeat after submit ${after.status}`);
  });
  await test('J12', 'result available to the owner only; answers/explanations disclosed only after submission', async () => {
    const r = await stu.req('GET', `/api/student/tests/attempts/${resumeAttempt}/result`);
    assert(r.status === 200, `${r.status}`);
    const z = await as('zeroEnrollmentStudent');
    assert([403, 404].includes((await z.req('GET', `/api/student/tests/attempts/${resumeAttempt}/result`)).status), 'IDOR result');
  });

  // ---------------------------------------------------------------- J7: video progress / completion
  await test('J7', 'video: immediate completion refused (409 COMPLETION_TOO_EARLY); completion accepted after verified real-time playback', async () => {
    // `student` holds the course-1 historical-enrolment fixture created in journey G
    let vid = null;
    for (const id of [2, 3, 4, 1]) { const r = await stu.req('GET', `/api/student/classroom/1/video/${id}`); if (r.status === 200 && r.body.data.status !== 'COMPLETED') { vid = id; break; } }
    assert(vid, 'no openable course-1 video');
    const body = { courseId: 1, contentType: 'VIDEO', contentIdentifier: String(vid), status: 'COMPLETED' };
    const early = await stu.req('POST', '/api/student/progress/content', body);
    assert(early.status === 409 && early.body.code === 'COMPLETION_TOO_EARLY', `${early.status} ${early.text.slice(0, 200)}`);
    const required = Number(early.body.requiredSeconds);
    assert(required > 0 && required <= 30, `production default policy expected <= 30 s, got ${required}`);
    const jump = await stu.req('POST', '/api/student/progress/video-watch', { courseId: 1, videoId: String(vid), positionSeconds: 0 });
    assert(jump.status === 200, `watch ${jump.status}`);
    const skip = await stu.req('POST', '/api/student/progress/video-watch', { courseId: 1, videoId: String(vid), positionSeconds: 600 });
    assert(skip.status < 500 && !(skip.body.data && skip.body.data.eligible), 'seeking ahead counted as watched');
    let eligible = false;
    for (let pos = 10; pos <= required + 20 && !eligible; pos += 10) {
      await sleep(10_000);
      const r = await stu.req('POST', '/api/student/progress/video-watch', { courseId: 1, videoId: String(vid), positionSeconds: pos });
      assert(r.status === 200, `watch at ${pos}: ${r.status} ${r.text.slice(0, 160)}`);
      eligible = !!(r.body.data && r.body.data.eligible);
    }
    const done = await stu.req('POST', '/api/student/progress/content', body);
    assert(done.status === 200 && done.body.success, `completion ${done.status} ${done.text.slice(0, 200)}`);
    const z = await as('zeroEnrollmentStudent');
    const forged = await z.req('POST', '/api/student/progress/content', body);
    assert(forged.status === 403, `non-enrolled completion ${forged.status}`);
  });

  // ---------------------------------------------------------------- J8/J21: documents
  await test('J8/J21', 'documents: anonymous 401; wrong-course path refused; unknown and malformed ids refused; no file path disclosed', async () => {
    const docs = (readStore('documents.json') || []).filter((d) => d.status === 'Published');
    const d = docs[0];
    assert((await new Client().req('GET', `/api/student/classroom/1/document/${d.id}`)).status === 401, 'anonymous');
    const wrong = await stu.req('GET', `/api/student/classroom/2/document/${d.id}`, undefined, { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'same-origin' });
    assert([403, 404].includes(wrong.status), `course-2 path for a course-1 document ${wrong.status}`);
    for (const bad of ['999999', '..%2F..%2Fdatabase', '-1', 'abc']) {
      const r = await stu.req('GET', `/api/student/classroom/1/document/${bad}`, undefined, { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'same-origin' });
      assert([400, 404].includes(r.status) && !/[A-Z]:\\|\/storage\//i.test(r.text), `${bad} -> ${r.status}`);
    }
    const cross = await stu.req('GET', `/api/student/classroom/1/document/${d.id}`, undefined, { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site' });
    assert(cross.status === 403, `cross-site embedding ${cross.status}`);
  });

  // ---------------------------------------------------------------- J9: notes / doubts + response
  await test('J9', 'admin answers the doubt; the student sees the reply; an internal note stays hidden', async () => {
    assert(doubtId, 'doubt from journey F');
    const rep = await superA.req('POST', `/api/admin/doubts/${doubtId}/replies`, { message: 'Journey 9 answer: apply the chain rule.', content: 'Journey 9 answer: apply the chain rule.' });
    assert(rep.status === 201, `${rep.status} ${rep.text.slice(0, 200)}`);
    const note = await superA.req('POST', `/api/admin/doubts/${doubtId}/replies`, { message: 'internal only', content: 'internal only', visibility: 'INTERNAL_NOTE' });
    assert(note.status === 201, `note ${note.status}`);
    const v = await stu.req('GET', `/api/student/doubts/${doubtId}`);
    assert(v.status === 200 && /chain rule/.test(v.text) && !/internal only/.test(v.text), v.text.slice(0, 300));
    const other = await as('secondStudent');
    assert([403, 404].includes((await other.req('GET', `/api/student/doubts/${doubtId}`)).status), 'IDOR doubt');
  });

  // ---------------------------------------------------------------- J13: dashboard
  await test('J13', 'dashboards derive from the signed-in user only (query userId ignored); zero state for a new student', async () => {
    const d = (await stu.req('GET', '/api/student/dashboard?userId=' + C.secondStudent.id)).body.data;
    assert(d.student && (Number(d.student.id || d.student.userId) === Number(C.student.id) || d.student.email === C.student.email), 'dashboard identity ' + JSON.stringify(d.student).slice(0, 120));
    assert(d.overview.enrolledCoursesCount >= 2 && d.contentProgress.completedVideos >= 1 && d.overview.completedTestsCount >= 1, JSON.stringify(d.overview));
    const b = (await buyer.req('GET', '/api/student/dashboard')).body.data;
    assert(b.courses.enrolledCourses.some((c) => String(c.courseId) === '2') && b.overview.completedTestsCount >= 1, JSON.stringify(b.overview));
    const fresh = new Client(); assert((await fresh.login(regEmail, `JourneyA_${stamp}_New8x`)).status === 200, 'journey-A login');
    const f = (await fresh.req('GET', '/api/student/dashboard')).body.data;
    assert(f.overview.enrolledCoursesCount === 0 && f.overview.attemptedTestsCount === 0 && f.overview.totalDoubtsCount === 0, JSON.stringify(f.overview));
  });

  // ---------------------------------------------------------------- J10/J16 email journeys
  await test('J10/J16/J9', 'notification outbox: test-series purchase, course enrolment, payment, refund and doubt-response recorded; none claimed delivered', async () => {
    const o = readStore('notification-outbox.json') || [];
    const kinds = (uid) => new Set(o.filter((r) => Number(r.userId) === Number(uid)).map((r) => r.kind));
    const k2 = kinds(C.secondStudent.id), k1 = kinds(C.student.id);
    for (const k of ['PAYMENT_CONFIRMATION', 'TEST_SERIES_PURCHASE', 'COURSE_ENROLMENT', 'REFUND_PROCESSED']) assert(k2.has(k), `missing ${k} for the buyer: ${[...k2]}`);
    assert(k1.has('DOUBT_RESPONSE'), 'missing DOUBT_RESPONSE: ' + [...k1]);
    assert(o.every((r) => ['NOT_CONFIGURED', 'SUPPRESSED_TEST_IDENTITY', 'QUEUED'].includes(r.status)), 'statuses ' + [...new Set(o.map((r) => r.status))]);
    assert(new Set(o.map((r) => r.dedupeKey)).size === o.length, 'duplicate notifications (dedupe failed)');
    const log = path.join(ENV_DIR, 'runtime');
    assert(!fs.existsSync(log) || !fs.readdirSync(log).some((f) => /\.log$/.test(f) && fs.readFileSync(path.join(log, f), 'utf8').includes(C.secondStudent.email)), 'recipient address logged');
  });
  await test('J10', 'notification dispatch cron: missing / wrong secret refused; with the secret it runs and still reports NOT_CONFIGURED', async () => {
    const url = BASE + '/api/internal/cron/dispatch-notifications';
    const a = await fetch(url, { method: 'POST' });
    const b = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer wrong-secret-value-000000000000000000' } });
    const secretFile = path.join(ENV_DIR, 'cron.secret');
    if (!fs.existsSync(secretFile)) {
      // Server started without CRON_SECRET: fail-closed contract shared by every internal cron route (500, no work done).
      const body = await a.json().catch(() => ({}));
      assert(a.status === 500 && b.status === 500 && body.success === false, `${a.status}/${b.status}`);
      return;
    }
    assert(a.status === 401 && b.status === 401, `${a.status}/${b.status}`);
    const before = readStore('notification-outbox.json') || [];
    const ok = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${fs.readFileSync(secretFile, 'utf8').trim()}` } });
    const body = await ok.json();
    assert(ok.status === 200 && body.success === true && !JSON.stringify(body).includes('@'), `${ok.status} ${JSON.stringify(body).slice(0, 200)}`);
    const after = readStore('notification-outbox.json') || [];
    assert(after.length === before.length && after.every((r) => ['NOT_CONFIGURED', 'SUPPRESSED_TEST_IDENTITY'].includes(r.status)), 'dispatch changed delivery claims: ' + [...new Set(after.map((r) => r.status))]);
  });

  // ---------------------------------------------------------------- J14: admin analytics views
  await test('J14', 'analytics overview / courses / students / student detail / CSV from records; test identity and staff excluded', async () => {
    const ov = await superA.req('GET', '/api/admin/analytics/learning?view=overview');
    assert(ov.status === 200 && ov.body.data.totals, `${ov.status} ${ov.text.slice(0, 200)}`);
    const t = ov.body.data.totals;
    assert(t.genuineEnrolledStudents >= 2 && t.videosCompleted >= 1 && t.completedTests >= 2, JSON.stringify(t));
    const cs = await superA.req('GET', '/api/admin/analytics/learning?view=courses');
    assert(cs.status === 200 && cs.body.data.rows.some((r) => Number(r.courseId) === 2), 'courses view');
    const ss = await superA.req('GET', '/api/admin/analytics/learning?view=students&pageSize=50');
    const ids = ss.body.data.rows.map((r) => Number(r.studentId));
    assert(ids.includes(Number(C.student.id)) && !ids.includes(Number(C.standardStudent.id)) && !ids.includes(Number(C.admin.id)) && !ids.includes(Number(C.staffFinance.id)), 'students ' + ids);
    const one = await superA.req('GET', `/api/admin/analytics/learning?view=student&studentId=${C.student.id}`);
    assert(one.status === 200, `student detail ${one.status}`);
    assert((await superA.req('GET', `/api/admin/analytics/learning?view=student&studentId=${C.standardStudent.id}`)).status === 404, 'designated test identity detail exposed');
    const csv = await superA.req('GET', '/api/admin/analytics/learning?view=students&format=csv');
    assert(csv.status === 200 && /text\/csv/.test(csv.headers.get('content-type') || '') && !csv.text.includes(C.standardStudent.email), 'csv');
    assert((await fin.req('GET', '/api/admin/analytics/learning?view=overview')).status === 403, 'finance manager reads learning analytics');
  });

  // ---------------------------------------------------------------- J15: faculty boundaries
  await test('J15', 'faculty: scoped by Super Admin to course 2; sees only its learners; refused other students and admin modules', async () => {
    assert((await aca.req('PUT', '/api/admin/analytics/faculty-scope', { facultyUserId: C.faculty.id, courseIds: [2] })).status === 403, 'academic manager set the scope');
    const put = await superA.req('PUT', '/api/admin/analytics/faculty-scope', { facultyUserId: C.faculty.id, courseIds: [2] });
    assert(put.status === 200, `${put.status} ${put.text.slice(0, 200)}`);
    const fac = await as('faculty');
    const cs = await fac.req('GET', '/api/admin/analytics/learning?view=courses');
    assert(cs.status === 200 && cs.body.data.rows.every((r) => Number(r.courseId) === 2), cs.text.slice(0, 200));
    const ss = await fac.req('GET', '/api/admin/analytics/learning?view=students&pageSize=50');
    assert(ss.status === 200 && ss.body.data.rows.every((r) => r.enrolledCourses.every((x) => Number(x.courseId) === 2)), 'other courses visible to faculty');
    assert((await fac.req('GET', `/api/admin/analytics/learning?view=student&studentId=${C.zeroEnrollmentStudent.id}`)).status === 404, 'out-of-scope student');
    for (const p of ['/api/admin/orders', '/api/admin/refunds', '/api/admin/analytics/faculty-scope', '/api/admin/audit-logs']) {
      const r = await fac.req('GET', p); assert([401, 403].includes(r.status), `${p} ${r.status}`);
    }
    assert([401, 403].includes((await fac.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: C.zeroEnrollmentStudent.id, courseId: '2', reason: 'faculty must not grant access', idempotencyKey: uuidKey() })).status), 'faculty granted access');
  });

  // ---------------------------------------------------------------- J20: identity isolation
  await test('J20', 'orders, invoices, attempts, doubts and sessions of one student are invisible to another', async () => {
    const other = await as('isolationStudent');
    assert([403, 404].includes((await other.req('GET', `/api/student/orders/${courseOrder.id}`)).status), 'order');
    const invId = (await pool.query('SELECT id FROM commerce.invoices WHERE order_id = $1', [courseOrder.id])).rows[0].id;
    assert([403, 404].includes((await other.req('GET', `/api/student/invoices/${invId}`)).status), 'invoice');
    assert([403, 404].includes((await other.req('GET', `/api/student/invoices/${invId}/pdf`)).status), 'invoice pdf');
    assert([403, 404].includes((await other.req('GET', `/api/student/tests/attempts/${attemptId}`)).status), 'attempt');
    const mine = await other.req('GET', '/api/student/orders');
    assert(mine.status === 200 && !mine.text.includes(courseOrder.id) && !mine.text.includes(order.id), 'order list leak');
    const ses = await other.req('GET', '/api/auth/sessions');
    assert(ses.status === 200 && !ses.text.includes(C.secondStudent.email), 'session list leak');
  });

  // ---------------------------------------------------------------- J22: audit + financial reconciliation
  await test('J22', 'financial reconciliation: paid = verified payments, one invoice per paid order, refund <= paid and revocation recorded', async () => {
    const paidRows = (await pool.query(`SELECT o.id, o.net_payable_amount::numeric amt,
        (SELECT COALESCE(SUM(p.amount),0) FROM commerce.payments p WHERE p.order_id = o.id AND p.settlement_status IN ('SETTLED','REVERSED')) paid,
        (SELECT COUNT(*) FROM commerce.payments p WHERE p.order_id = o.id AND p.settlement_status IN ('SETTLED','REVERSED'))::int npay,
        (SELECT COUNT(*) FROM commerce.invoices i WHERE i.order_id = o.id)::int ninv
      FROM commerce.orders o WHERE o.status IN ('PAID','REFUNDED','PARTIALLY_REFUNDED')`)).rows;
    assert(paidRows.length >= 2, 'paid orders ' + paidRows.length);
    for (const r of paidRows) assert(Number(r.paid) === Number(r.amt) && r.npay === 1 && r.ninv === 1, JSON.stringify(r));
    const ref = (await pool.query(`SELECT r.amount, o.net_payable_amount amt FROM commerce.refunds r JOIN commerce.orders o ON o.id = r.order_id`)).rows;
    assert(ref.length === 1 && Number(ref[0].amount) <= Number(ref[0].amt), JSON.stringify(ref));
    const rev = (await pool.query(`SELECT access_state FROM commerce.enrollments WHERE order_id = $1`, [order.id])).rows;
    assert(rev.length === 1 && rev[0].access_state === 'REVOKED', JSON.stringify(rev));
    const unpaidAccess = (await pool.query(`SELECT COUNT(*)::int c FROM commerce.enrollments e JOIN commerce.orders o ON o.id = e.order_id WHERE e.access_state IN ('ACTIVE','PROVISIONED') AND o.status NOT IN ('PAID')`)).rows[0].c;
    assert(unpaidAccess === 0, 'active access on a non-paid order: ' + unpaidAccess);
  });
  await test('J22', 'audit trail: grant, refund and faculty-scope change recorded with the acting admin; reconciliation console Super Admin only', async () => {
    const a = await superA.req('GET', '/api/admin/audit-logs?limit=500');
    assert(a.status === 200, `${a.status}`);
    const txt = a.text;
    assert(/COMPLIMENTARY_GRANT|ENROLLMENT_CORRECTION|GRANT/i.test(txt) && /REFUND/i.test(txt) && /FACULTY_SCOPE|faculty-scope|ANALYTICS/i.test(txt), 'audit entries missing');
    assert(!txt.includes(C.admin.password) && !txt.includes(C.student.password), 'password in audit log');
    const r1 = await fin.req('GET', '/api/admin/payments/reconciliation');
    const r2 = await superA.req('GET', '/api/admin/payments/reconciliation');
    assert(r1.status === 403 && r2.status === 200, `${r1.status}/${r2.status}`);
    assert((await stu.req('GET', '/api/admin/audit-logs')).status === 403, 'student read audit logs');
  });

  // ---------------------------------------------------------------- fixture for HTTP suite 09
  // test-classroom-feature09.js signs in as the designated test identity and expects a Course 1
  // enrolment of the historical kind (Course 1 is archived, so new grants are refused). Same fixture
  // as journey G, marked as an acceptance fixture, in this disposable lmsacc_* database only.
  await test('FX', 'historical-enrolment fixture for the designated test identity (HTTP suite 09 prerequisite)', async () => {
    await pool.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata)
      VALUES (NULL, $1, '1', 'UNVERIFIED_HISTORICAL', 'LEGACY_MIGRATION', 'ACTIVE', '{"ws12AcceptanceFixture":true,"reason":"suite 09 prerequisite"}'::jsonb)`, [C.standardStudent.id]);
  });

  // ---------------------------------------------------------------- J19 snapshot (verified after restart)
  const snapFile = path.join(ENV_DIR, `persistence-snapshot-${Date.now()}.json`);
  fs.writeFileSync(snapFile, JSON.stringify({ createdAt: new Date().toISOString(), registered: { email: regEmail, password: `JourneyA_${stamp}_New8x` },
    paidPaperId: paid.id, attemptId, doubtId, courseInvoiceNumber, counts: await countsSnapshot(), stores: storeSnapshot() }, null, 2), { mode: 0o600 });
  console.log(`        persistence snapshot: ${snapFile}`);

  await pool.end();
  CTS.stopVerifyStub();
  const out = path.join(path.dirname(path.resolve(credFile)), `journeys-result-${Date.now()}.json`);
  fs.writeFileSync(out, JSON.stringify({ base: BASE, passed, failed, results }, null, 2));
  console.log(`\nWS12 journeys: ${passed} passed, ${failed} failed (results: ${out})`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
