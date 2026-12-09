#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.17: transactional e-mail journeys (isolated test outbox only)
//   A templates: escaping, absolute links, no tokens
//   B journeys: payment confirmation, enrolment, test purchase, refund, doubt response;
//     account e-mail used (never billing / client input); deduplication; test identity suppressed
//   C delivery status (accepted is not delivered), retries with backoff, permanent failure,
//     NOT_CONFIGURED, 7-day expiry, cron authentication, concurrent enqueue
//   D secrets: reset token / recipients / bodies never logged; listing masks recipients
// No real e-mail can be sent: EMAIL_PROVIDER=test-outbox is refused outside isolated test mode.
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-email317-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, EM_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.EM_TEST_PARENT;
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
  JWT_SECRET: 'em-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;

const OUTBOX = path.join(parent, 'outbox.jsonl');
Object.assign(process.env, { EMAIL_PROVIDER: 'test-outbox', EMAIL_FROM: '10Q Test <noreply@test.invalid>', EMAIL_TEST_OUTBOX: OUTBOX, EMAIL_TEST_FAIL_TO: 'fails@test.invalid', NEXT_PUBLIC_APP_URL: 'https://app.test.invalid', CRON_SECRET: 'cron-' + crypto.randomBytes(24).toString('hex') });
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
const outbox = () => (fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// capture console output to prove recipients / tokens / bodies are never logged
const logged = [];
for (const k of ['log', 'error', 'warn', 'info']) { const orig = console[k].bind(console); console[k] = (...a) => { logged.push(a.map(String).join(' ')); if (!/^\[notifications\]|^\[journeys\]|^\[AuthDb\]|^\[CommerceDb\]/.test(String(a[0]))) orig(...a); }; }

(async () => {
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const N = await load('@/lib/email/notifications');
  const J = await load('@/lib/email/journeys');
  const { DoubtsService } = await load('@/lib/doubts/service').then((m) => ({ DoubtsService: m.DoubtsService || m.DoubtService || m.default }));
  const pr = await load('@/lib/auth/password-reset');
  const cron = await load('@/app/api/internal/cron/dispatch-notifications/route');
  const pw = await hashPassword('Email-Journeys-2026x');
  const stamp = Date.now().toString(36);
  const mk = (n, email) => AuthDb.createUser({ fullName: `<b>${n}</b>`, email: email || `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
  const S = mk('buyer'), F = mk('fails', 'fails@test.invalid'), T = mk('designated', 'test.student@10qchallenge.in');
  const db = await getCommerceDb();
  const order = async (uid, courseKey, n) => (await db.query(
    `INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status)
     VALUES ($1, $2, $3, 4999, 4999, 'n', 'billing-other@test.invalid', 'KA', 'PAID') RETURNING id`, [n, uid, courseKey])).rows[0].id;

  console.log('\nA. Templates');
  await test('every journey renders escaped HTML, absolute app links and no token-like values', async () => {
    const kinds = { PAYMENT_CONFIRMATION: { orderNumber: 'ORD-1', amount: 4999, productTitle: '<script>x</script>' }, COURSE_ENROLMENT: { productTitle: 'C', courseId: 2 },
      TEST_SERIES_PURCHASE: { productTitle: 'T' }, REFUND_PROCESSED: { orderNumber: 'ORD-1', amount: 10, refundReference: 'R1', fullRefund: 1 }, DOUBT_RESPONSE: { doubtId: '7"><img', doubtTitle: 'Q' } };
    for (const [k, d] of Object.entries(kinds)) {
      const m = N.renderNotification(k, d);
      assert(!/<script>|<img/.test(m.html), `${k} html not escaped`);
      assert(/https:\/\/app\.test\.invalid\/student\//.test(m.text), `${k} link`);
      assert(!/token=|[A-Fa-f0-9]{32,}/.test(m.text), `${k} contains a token-like value`);
    }
    assert(/doubtId=7img/.test(N.renderNotification('DOUBT_RESPONSE', kinds.DOUBT_RESPONSE).text), 'id sanitised in URL');
  });

  console.log('\nB. Journeys, deduplication, recipients');
  let oCourse, oTest;
  await test('settlement success -> payment confirmation + enrolment, sent to the ACCOUNT e-mail (not billing)', async () => {
    oCourse = await order(S.id, '2', `ORD-C-${stamp}`);
    await J.notifySettlementSuccess(oCourse, 'pay-c-1');
    const mine = outbox().filter((m) => m.to === S.email);
    assert(mine.length === 2 && mine.some((m) => /Payment received/.test(m.subject)) && mine.some((m) => /You are enrolled/.test(m.subject)), JSON.stringify(mine.map((m) => m.subject)));
    assert(!outbox().some((m) => m.to === 'billing-other@test.invalid'), 'billing e-mail never used');
  });
  await test('duplicate / delayed callbacks never send twice (same payment id)', async () => {
    await J.notifySettlementSuccess(oCourse, 'pay-c-1'); await J.notifySettlementSuccess(oCourse, 'pay-c-1');
    assert(outbox().filter((m) => m.to === S.email).length === 2, 'still 2');
  });
  await test('test-series purchase -> payment confirmation + test unlocked', async () => {
    oTest = await order(S.id, 'TS:1', `ORD-T-${stamp}`);
    await J.notifySettlementSuccess(oTest, 'pay-t-1');
    assert(outbox().some((m) => m.to === S.email && /Test series unlocked/.test(m.subject)), 'test series mail');
  });
  await test('refund -> one refund e-mail per refund id', async () => {
    await J.notifyRefundProcessed({ id: 'ref-1', orderId: oCourse, refundReference: 'RFD-1', amount: 4999 }, true);
    await J.notifyRefundProcessed({ id: 'ref-1', orderId: oCourse, refundReference: 'RFD-1', amount: 4999 }, true);
    const r = outbox().filter((m) => /Refund processed/.test(m.subject));
    assert(r.length === 1 && /Access granted by this order has ended/.test(r[0].text), r.length);
  });
  await test('faculty reply notifies the student once; internal staff notes never notify', async () => {
    const d = (await db.query(`INSERT INTO learning.student_doubts (student_id, student_name, student_email, course_id, course_title, title, description) VALUES ($1, 's', $2, 2, 'c', 'Kinematics doubt', 'd') RETURNING id`, [S.id, S.email])).rows[0].id;
    const before = outbox().filter((m) => /new answer/.test(m.subject)).length;
    await DoubtsService.addAdminReply(1, { fullName: 'Fac', role: 'FACULTY' }, d, 'internal', 'INTERNAL_NOTE');
    assert(outbox().filter((m) => /new answer/.test(m.subject)).length === before, 'internal note sent mail');
    await DoubtsService.addAdminReply(1, { fullName: 'Fac', role: 'FACULTY' }, d, 'Here is the answer', 'STUDENT_VISIBLE');
    const mails = outbox().filter((m) => /new answer/.test(m.subject));
    assert(mails.length === before + 1 && mails[mails.length - 1].to === S.email && !/Here is the answer/.test(mails[mails.length - 1].text), 'one mail, no reply body');
  });
  await test('designated test identity is suppressed (recorded, never sent)', async () => {
    const o = await order(T.id, '2', `ORD-X-${stamp}`);
    await J.notifySettlementSuccess(o, 'pay-x-1');
    assert(!outbox().some((m) => m.to === 'test.student@10qchallenge.in'), 'sent to test identity');
    assert(N.listNotifications({ userId: T.id }).every((r) => r.status === 'SUPPRESSED_TEST_IDENTITY'), 'status');
  });

  console.log('\nC. Delivery status, retries, expiry, configuration');
  await test('provider failure -> RETRY_SCHEDULED with backoff; FAILED_PERMANENT after 5 attempts', async () => {
    const o = await order(F.id, '2', `ORD-F-${stamp}`);
    await J.notifySettlementSuccess(o, 'pay-f-1');
    let rec = N.listNotifications({ userId: F.id }).find((r) => r.kind === 'PAYMENT_CONFIRMATION');
    assert(rec.status === 'RETRY_SCHEDULED' && rec.attempts === 1 && Date.parse(rec.nextAttemptAt) - Date.now() > 50_000, JSON.stringify(rec));
    const early = await N.dispatchPendingNotifications({ nowMs: Date.now() + 1000 });
    rec = N.listNotifications({ userId: F.id }).find((r) => r.kind === 'PAYMENT_CONFIRMATION');
    assert(rec.attempts === 1, 'not retried before backoff');
    let t = Date.now();
    for (let i = 0; i < 6; i++) { t += 13 * 3600_000 / 6 + 3600_000; await N.dispatchPendingNotifications({ nowMs: Math.min(t, Date.now() + 6 * 86400_000) }); }
    rec = N.listNotifications({ userId: F.id }).find((r) => r.kind === 'PAYMENT_CONFIRMATION');
    assert(rec.status === 'FAILED_PERMANENT' && rec.attempts === 5 && /Simulated/.test(rec.lastError), JSON.stringify(rec));
  });
  await test('NOT_CONFIGURED is recorded (never reported as sent); queued mail goes out once configured; stale mail expires', async () => {
    const saved = process.env.EMAIL_PROVIDER; delete process.env.EMAIL_PROVIDER;
    const st = await N.notifySafely({ kind: 'DOUBT_RESPONSE', userId: S.id, to: S.email, dedupeKey: `nc-${stamp}`, data: { doubtId: 1, doubtTitle: 'x' } });
    assert(st === 'NOT_CONFIGURED', st);
    const st2 = await N.notifySafely({ kind: 'DOUBT_RESPONSE', userId: S.id, to: S.email, dedupeKey: `old-${stamp}`, data: { doubtId: 2, doubtTitle: 'y' } });
    assert(st2 === 'NOT_CONFIGURED', st2);
    process.env.EMAIL_PROVIDER = saved;
    // make the second one 8 days old -> must expire, not be sent
    const file = N.outboxPath();
    const all = JSON.parse(fs.readFileSync(file, 'utf8')); all.find((r) => r.dedupeKey === `old-${stamp}`).createdAt = new Date(Date.now() - 8 * 86400_000).toISOString(); fs.writeFileSync(file, JSON.stringify(all));
    await N.dispatchPendingNotifications();
    const recs = N.listNotifications({ userId: S.id });
    assert(recs.find((r) => r.dedupeKey === `nc-${stamp}`).status === 'ACCEPTED_BY_PROVIDER', 'sent after configuration');
    assert(recs.find((r) => r.dedupeKey === `old-${stamp}`).status === 'EXPIRED', 'expired');
    assert(!recs.some((r) => r.status === 'DELIVERED'), 'never claims delivery');
  });
  await test('cron dispatcher requires CRON_SECRET and returns counts only', async () => {
    const no = await cron.POST(new NextRequest('http://localhost:3000/api/internal/cron/dispatch-notifications', { method: 'POST' }));
    assert(no.status === 401, `no secret ${no.status}`);
    const ok = await cron.POST(new NextRequest('http://localhost:3000/api/internal/cron/dispatch-notifications', { method: 'POST', headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }));
    const body = await ok.json();
    assert(ok.status === 200 && body.success && typeof body.examined === 'number' && !JSON.stringify(body).includes('@'), JSON.stringify(body));
  });
  await test('concurrent enqueue of the same key creates one record and one e-mail', async () => {
    const before = outbox().length;
    await Promise.all(Array.from({ length: 8 }, () => N.notifySafely({ kind: 'DOUBT_RESPONSE', userId: S.id, to: S.email, dedupeKey: `race-${stamp}`, data: { doubtId: 3, doubtTitle: 'z' } })));
    assert(N.listNotifications({ userId: S.id }).filter((r) => r.dedupeKey === `race-${stamp}`).length === 1 && outbox().length === before + 1, 'race');
  });

  console.log('\nD. Secrets');
  await test('password reset: the link reaches the outbox but no token, recipient or body appears in logs', async () => {
    await pr.requestPasswordReset(S.email);
    const reset = outbox().filter((m) => m.to === S.email && /reset/i.test(m.subject + m.text)).pop();
    assert(reset, 'reset mail in outbox');
    const tok = /token=([A-Za-z0-9_\-]+)/.exec(reset.text)?.[1] || /\/([A-Za-z0-9_\-]{24,})/.exec(reset.text)?.[1];
    assert(tok, 'token in link');
    const all = logged.join('\n');
    assert(!all.includes(tok), 'token logged');
    assert(!all.includes(S.email) && !all.includes('fails@test.invalid'), 'recipient logged');
    assert(!all.includes('Here is the answer') && !/Payment received/.test(all), 'body logged');
  });
  await test('API listing masks recipients', async () => {
    assert(N.listNotifications({ userId: S.id }).every((r) => !r.to && /\*\*\*@/.test(r.toMasked)), 'masked');
  });

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stdout.write(String(e && e.stack) + '\n'); process.exit(1); });
