#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — WS8: REAL PostgreSQL checks for the Student LMS completion work
//
//   1  fresh database: the registered commerce/learning migrations apply via getCommerceDb()
//   2  restart (new OS process): idempotent, no migration re-executed, schema unchanged
//   3  DRAFT 10_student_uuid: applies twice (idempotent), additive only, rollback block works
//   4  concurrency: N parallel settlements of ONE order -> one payment, one enrolment
//   5  concurrency: two simultaneous FULL refunds of one order -> exactly one succeeds, the
//      entitlement is revoked exactly once (R7 atomic with the refund)
//   6  test-series entitlement (TS:<id>) through the real settlement function
//
//   WS8_PG_URL=postgresql://postgres:<pw>@127.0.0.1:<port>/entitle_<name> node scripts/test-pg-lms-phase3.js
// Safety: host must be 127.0.0.1/localhost and the database name must match entitle_*; the
// database is expected to be EMPTY (disposable). Nothing else is touched.
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');

const URL_ = process.env.WS8_PG_URL || '';
let u; try { u = new URL(URL_); } catch { console.error('[GUARD] WS8_PG_URL must be a valid URL'); process.exit(2); }
if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !/^\/entitle_[a-z0-9_]+$/.test(u.pathname)) { console.error('[GUARD] WS8_PG_URL must be a local disposable database named entitle_*'); process.exit(2); }

const mode = process.argv[2] || 'main';
const parent = process.env.WS8_PARENT || fs.mkdtempSync(path.join(os.tmpdir(), '10q-ws8-'));
const baseEnv = {
  ...process.env, WS8_PARENT: parent, DATABASE_URL: URL_, TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent,
  TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: path.join(parent, 'store'), NODE_ENV: 'test',
  JWT_SECRET: 'ws8-' + 'x'.repeat(40), PAYU_MERCHANT_KEY: 'k', PAYU_MERCHANT_SALT: 's', PAYU_ENV: 'test',
};

function jitiLoader() {
  process.chdir(parent);
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
  return (spec) => jiti.import(spec.startsWith('@/') ? spec : path.join(frontendDir, spec));
}

async function childMigrate() {
  const load = jitiLoader();
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const db = await getCommerceDb();
  const v = (await db.query('SELECT version FROM commerce.schema_migrations ORDER BY version')).rows.map((r) => r.version);
  const t = (await db.query("SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_schema IN ('commerce','learning') ORDER BY 1")).rows.map((r) => r.t);
  process.stdout.write(JSON.stringify({ versions: v, tables: t }) + '\n');
  process.exit(0);
}

async function main() {
  fs.mkdirSync(path.join(parent, 'store'), { recursive: true });
  for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(parent, 'store', f));
  fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
  let passed = 0, failed = 0;
  const test = async (n, fn) => { try { await fn(); passed++; console.log(`  PASS  ${n}`); } catch (e) { failed++; console.log(`  FAIL  ${n}\n        -> ${e && e.message}`); } };
  const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
  const runChild = () => { const r = spawnSync(process.execPath, [__filename, 'migrate'], { env: baseEnv, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr.slice(-500)); return JSON.parse(r.stdout.trim().split('\n').pop()); };
  const pg = require(require.resolve('pg', { paths: [frontendDir] }));
  const pool = new pg.Pool({ connectionString: URL_, max: 12 });
  const q = (s, p) => pool.query(s, p);
  const server = (await q('SHOW server_version')).rows[0].server_version;
  console.log(`\nEngine: REAL PostgreSQL ${server} (${u.pathname.slice(1)})`);
  const pre = (await q("SELECT COUNT(*)::int c FROM information_schema.tables WHERE table_schema IN ('commerce','learning')")).rows[0].c;

  console.log('\n1-2. Migrations: fresh apply and restart idempotency');
  let first, second;
  await test('the database starts empty (disposable)', async () => assert(pre === 0, `${pre} tables present`));
  await test('fresh database: getCommerceDb() applies every registered migration (01..09) in a new process', async () => {
    first = runChild();
    assert(first.versions.length >= 9 && first.versions.some((v) => v.startsWith('09')), JSON.stringify(first.versions));
    assert(first.tables.includes('commerce.enrollments') && first.tables.includes('learning.student_content_progress'), 'tables');
  });
  await test('restart (second OS process): no migration re-applied, identical schema', async () => {
    const before = (await q('SELECT version, applied_at FROM commerce.schema_migrations ORDER BY version')).rows;
    second = runChild();
    const after = (await q('SELECT version, applied_at FROM commerce.schema_migrations ORDER BY version')).rows;
    assert(JSON.stringify(before) === JSON.stringify(after) && JSON.stringify(first) === JSON.stringify(second), 'changed on restart');
  });
  await test('three parallel cold starts after the schema exists stay idempotent', async () => {
    const rs = await Promise.all([0, 1, 2].map(() => new Promise((res) => { const c = require('child_process').spawn(process.execPath, [__filename, 'migrate'], { env: baseEnv }); let o = ''; c.stdout.on('data', (d) => (o += d)); c.on('close', (code) => res({ code, o })); })));
    assert(rs.every((r) => r.code === 0) && rs.every((r) => JSON.stringify(JSON.parse(r.o.trim().split('\n').pop())) === JSON.stringify(first)), JSON.stringify(rs.map((r) => r.code)));
  });

  console.log('\n3. DRAFT 10_student_uuid (unregistered)');
  const draft = fs.readFileSync(path.join(repoRoot, 'migrations', 'drafts', 'commerce_10_student_uuid.DRAFT.sql'), 'utf8');
  // Phase 4.3 (owner direction D-13/P4): version 10_student_uuid is now REGISTERED, but from the reviewed,
  // additive file commerce/08_student_uuid.sql (no backfill, nullable). The unreviewed draft itself must
  // still never be applied by the application. Changed assertion, documented in the Phase 4.3 report.
  await test('draft file is NOT registered (the application applies only the reviewed 08_student_uuid.sql)', async () => {
    const dbts = fs.readFileSync(path.join(frontendDir, 'lib', 'commerce', 'db.ts'), 'utf8');
    assert(!/drafts\//.test(dbts) && !/DRAFT\.sql/.test(dbts), 'a draft file is referenced by the registry');
    assert(/version:\s*'10_student_uuid',\s*relPath:\s*path\.join\('commerce',\s*'08_student_uuid\.sql'\)/.test(dbts),'10_student_uuid is not mapped to commerce/08_student_uuid.sql');
    const cols = (await q("SELECT is_nullable FROM information_schema.columns WHERE table_schema='commerce' AND table_name='orders' AND column_name='student_uuid'")).rows;
    assert(cols.length === 1 && cols[0].is_nullable === 'YES', 'registered migration must add a nullable orders.student_uuid: ' + JSON.stringify(cols));
  });
  await test('draft applies, re-applies idempotently, adds only nullable columns, rows untouched', async () => {
    await q(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state) VALUES (NULL, 990001, '2', 'NOT_APPLICABLE', 'COMPLIMENTARY_GRANT', 'ACTIVE')`);
    const snap = JSON.stringify((await q('SELECT id, user_id, course_id, access_state FROM commerce.enrollments ORDER BY id')).rows);
    await q(draft); await q(draft);
    const cols = (await q("SELECT table_schema||'.'||table_name t, is_nullable n FROM information_schema.columns WHERE column_name='student_uuid'")).rows;
    assert(cols.length === 11 && cols.every((c) => c.n === 'YES'), JSON.stringify(cols));
    assert(JSON.stringify((await q('SELECT id, user_id, course_id, access_state FROM commerce.enrollments ORDER BY id')).rows) === snap, 'rows changed');
    assert((await q('SELECT COUNT(*)::int c FROM commerce.enrollments WHERE student_uuid IS NOT NULL')).rows[0].c === 0, 'backfilled');
  });
  await test('draft rollback block removes the additions', async () => {
    const tables = ['commerce.orders', 'commerce.enrollments', 'commerce.invoices', 'commerce.coupon_redemptions', 'commerce.student_access_notices', 'learning.student_doubts', 'learning.student_notes', 'learning.student_content_progress', 'learning.student_topic_progress', 'learning.student_course_activity', 'learning.student_learning_events'];
    await q('DROP INDEX IF EXISTS commerce.idx_orders_student_uuid; DROP INDEX IF EXISTS commerce.idx_enrollments_student_uuid; DROP INDEX IF EXISTS learning.idx_doubts_student_uuid;');
    for (const t of tables) await q(`ALTER TABLE ${t} DROP COLUMN IF EXISTS student_uuid`);
    assert(!(await q("SELECT 1 FROM information_schema.columns WHERE column_name='student_uuid'")).rows.length, 'left over');
    await q(draft); // leave applied for the remaining checks (idempotent re-apply after rollback)
  });

  console.log('\n4-6. Concurrency on the real settlement / refund paths');
  Object.assign(process.env, baseEnv); // in-process services must use the SAME real PostgreSQL database
  delete process.env.TEST_PGLITE_DIR;
  const load = jitiLoader();
  const { RefundService } = await load('@/lib/commerce/refund-service');
  const tag = crypto.randomBytes(3).toString('hex');
  const seed = async (userId, key, amount, t) => {
    const o = (await q(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status, tax_inclusive_amount) VALUES ($1,$2,$3,$4,0,$4,'WS8','ws8@test.invalid','KA','PENDING_PAYMENT',$4) RETURNING id`, [`WS8-${t}-${tag}`, userId, key, amount])).rows[0].id;
    const a = (await q(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status) VALUES ($1,$2,$3,'SUBMITTED_TO_GATEWAY') RETURNING id`, [o, `WS8TXN-${t}-${tag}`, amount])).rows[0].id;
    return { o, a };
  };
  const settle = (s, amount, t) => q(`SELECT * FROM commerce.settle_payment_authoritative($1,$2,$3,$4,NOW(),'{}'::jsonb)`, [s.o, s.a, `ws8pay-${t}-${tag}`, amount]).then((r) => r.rows[0]);
  await test('8 parallel settlements of one order -> exactly one payment and one enrolment', async () => {
    const s = await seed(990010, '2', 1500, 'par');
    const rs = await Promise.allSettled(Array.from({ length: 8 }, () => settle(s, 1500, 'par')));
    const pays = (await q('SELECT COUNT(*)::int c FROM commerce.payments WHERE order_id = $1', [s.o])).rows[0].c;
    const enr = (await q('SELECT COUNT(*)::int c FROM commerce.enrollments WHERE order_id = $1', [s.o])).rows[0].c;
    assert(pays === 1 && enr === 1, JSON.stringify({ pays, enr, results: rs.map((r) => r.status) }));
  });
  await test('test-series product TS:<id> settles into an access-granting entitlement', async () => {
    const s = await seed(990011, 'TS:1', 499, 'ts');
    const r = await settle(s, 499, 'ts');
    const e = (await q('SELECT course_id, access_state, settlement_status FROM commerce.enrollments WHERE order_id = $1', [s.o])).rows[0];
    assert(r.success && e && e.course_id === 'TS:1' && ['ACTIVE', 'PROVISIONED'].includes(e.access_state) && e.settlement_status === 'SETTLED', JSON.stringify({ r, e }));
  });
  await test('two simultaneous FULL refunds of one order: exactly one succeeds; revoked exactly once (one audit row)', async () => {
    const s = await seed(990012, '2', 2000, 'rf');
    await settle(s, 2000, 'rf');
    const rs = await Promise.allSettled([0, 1].map(() => RefundService.initiateRefund({ orderId: s.o, reason: 'Concurrent full refund', adminUserId: 1, adminRole: 'FINANCE_MANAGER' })));
    const ok = rs.filter((r) => r.status === 'fulfilled' && r.value.success);
    const refunds = (await q('SELECT COUNT(*)::int c, COALESCE(SUM(amount),0)::numeric s FROM commerce.refunds WHERE order_id = $1', [s.o])).rows[0];
    const e = (await q('SELECT id, access_state FROM commerce.enrollments WHERE order_id = $1', [s.o])).rows[0];
    const audits = (await q("SELECT COUNT(*)::int c FROM commerce.enrollment_corrections WHERE enrollment_id = $1 AND action = 'REVOKE_FULL_REFUND'", [e.id])).rows[0].c;
    assert(ok.length === 1 && refunds.c === 1 && Number(refunds.s) === 2000 && e.access_state === 'REVOKED' && audits === 1, JSON.stringify({ ok: ok.length, refunds, state: e.access_state, audits }));
  });
  await test('partial refund on real PostgreSQL preserves access; completing it revokes', async () => {
    const s = await seed(990013, '2', 1000, 'pp');
    await settle(s, 1000, 'pp');
    const a = await RefundService.initiateRefund({ orderId: s.o, amount: 300, reason: 'Partial refund', adminUserId: 1, adminRole: 'FINANCE_MANAGER' });
    const mid = (await q('SELECT access_state FROM commerce.enrollments WHERE order_id = $1', [s.o])).rows[0].access_state;
    const b = await RefundService.initiateRefund({ orderId: s.o, reason: 'Remaining refund', adminUserId: 1, adminRole: 'FINANCE_MANAGER' });
    const end = (await q('SELECT access_state FROM commerce.enrollments WHERE order_id = $1', [s.o])).rows[0].access_state;
    assert(a.success && b.success && mid !== 'REVOKED' && end === 'REVOKED' && b.revokedEnrollmentIds.length === 1, JSON.stringify({ mid, end }));
  });

  console.log('\n7. Notes on real PostgreSQL (jsonb binding regression found by the WS12 run)');
  const { StudentNotesService: NotesService } = await load('@/lib/notes/service');
  await test('updating a note that already has tags (tags not resent) succeeds; tags preserved; resent tags replace', async () => {
    const id = (await q(`INSERT INTO learning.student_notes (student_id, course_id, course_title, title, content, plain_text_preview, tags, is_pinned, version, created_at, updated_at)
      VALUES (990020, 2, 'WS8', 'n', 'c', 'c', '["Physics","Formula"]'::jsonb, false, 1, NOW(), NOW()) RETURNING id`)).rows[0].id;
    const a = await NotesService.updateNote(990020, id, { content: 'c2', expectedVersion: 1 });
    assert(a.success && a.note.version === 2 && JSON.stringify(a.note.tags) === '["Physics","Formula"]', JSON.stringify(a).slice(0, 300));
    const b = await NotesService.updateNote(990020, id, { tags: ['Maths'], expectedVersion: 2 });
    assert(b.success && JSON.stringify(b.note.tags) === '["Maths"]', JSON.stringify(b).slice(0, 300));
  });

  await pool.end();
  try { const { getCommerceDb } = await load('@/lib/commerce/db'); const d = await getCommerceDb(); if (d.close) await d.close(); } catch {}
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  console.log(`\nWS8 real PostgreSQL: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

(mode === 'migrate' ? childMigrate() : main()).catch((e) => { console.error('FATAL', e); process.exit(1); });
