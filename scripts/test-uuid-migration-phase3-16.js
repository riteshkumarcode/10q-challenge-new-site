#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.16: UUID migration package test (disposable PostgreSQL only)
//
// Creates uuidmig_test_<stamp>, applies the registered commerce/learning migrations, then the three
// drafts (identity, commerce_10, commerce_11), seeds SYNTHETIC records, and checks:
//   1 the dry-run planner is read-only and classifies every record (eligible, owner-approval,
//     test identity, quarantined record, different person, no account, no publicId, older record)
//   2 plan integrity (no test / quarantined mapping, one uuid per owner)
//   3 apply refuses owner-approval rows without an approval reference
//   4 apply writes only eligible rows, skips rows whose owner changed after planning, never
//     overwrites an existing uuid; integrity checks return nothing; FKs validate
//   5 integrity check detects an owner change after apply
//   6 exact rollback clears only what the batch wrote
// Env: UUID_MIG_TEST_ADMIN_URL=postgres://postgres:<pw>@127.0.0.1:54329/postgres
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const { Client } = require(path.join(repoRoot, 'frontend', 'node_modules', 'pg'));
const adminUrl = process.env.UUID_MIG_TEST_ADMIN_URL;
if (!adminUrl || !/127\.0\.0\.1|localhost/.test(adminUrl)) { console.error('UUID_MIG_TEST_ADMIN_URL (local disposable server) required'); process.exit(2); }

let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const uuidv7 = () => { const b = crypto.randomBytes(16); const ts = BigInt(Date.now()); for (let i = 0; i < 6; i++) b[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn); b[6] = (b[6] & 0x0f) | 0x70; b[8] = (b[8] & 0x3f) | 0x80; const h = b.toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '10q-uuidmig-'));
const authPath = path.join(tmp, 'auth.copy.db');
const stamp = Date.now().toString(36);
const dbName = `uuidmig_test_${stamp}`;
const tu = new URL(adminUrl); tu.pathname = `/${dbName}`; const targetUrl = tu.toString();
const U1 = uuidv7(), U2 = uuidv7(), U8 = uuidv7();
const ACC_CREATED = '2026-11-10T00:00:00.000Z';
{
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(authPath);
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, fullName TEXT, email TEXT, mobileNumber TEXT, passwordHash TEXT, role TEXT, createdAt TEXT, publicId TEXT)`);
  const ins = db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  ins.run(101, 'Owner A', 'owner.a@test.invalid', null, 'h1', 'STUDENT', ACC_CREATED, U1);
  ins.run(102, 'Current Holder', 'holder@test.invalid', null, 'h2', 'STUDENT', ACC_CREATED, U2);
  ins.run(103, 'No Uuid', 'nouuid@test.invalid', null, 'h3', 'STUDENT', ACC_CREATED, null);
  ins.run(8, 'Designated', 'test.student@10qchallenge.in', null, 'h8', 'STUDENT', ACC_CREATED, U8);
  db.close();
}

(async () => {
  const admin = new Client({ connectionString: adminUrl }); await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  const db = new Client({ connectionString: targetUrl }); await db.connect();
  const files = ['commerce/01_init_commerce_schema.sql', 'commerce/02_settlement_procedure.sql', 'commerce/03_orders_coupons_settlement_schema.sql', 'commerce/04_invoices_schema.sql',
    'learning/01_init_learning_schema.sql', 'learning/02_doubts_and_notes_schema.sql', 'commerce/05_enrolment_corrections.sql', 'commerce/06_entitlement_lifecycle.sql', 'commerce/07_order_lifecycle.sql'];
  for (const f of files) await db.query(fs.readFileSync(path.join(repoRoot, 'migrations', f), 'utf8'));
  for (const f of ['identity_canonical_accounts.DRAFT.sql', 'commerce_10_student_uuid.DRAFT.sql', 'commerce_11_student_uuid_backfill.DRAFT.sql']) await db.query(fs.readFileSync(path.join(repoRoot, 'migrations', 'drafts', f), 'utf8'));

  // synthetic records
  const order = async (uid, email, created = '2026-11-20T00:00:00Z') => (await db.query(
    `INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status, created_at)
     VALUES ($4, $1, '2', 100, 100, 'n', $2, 'KA', 'CANCELLED', $3) RETURNING id`, [uid, email, created, `UUIDTEST-${crypto.randomUUID()}`]).catch(async (e) => { throw new Error('order fixture: ' + e.message); })).rows[0].id;
  const oA = await order(101, 'owner.a@test.invalid');
  const oB = await order(102, 'previous.person@test.invalid');
  const oT = await order(8, 'test.student@10qchallenge.in');
  const oN = await order(103, 'nouuid@test.invalid');
  const oC = await order(101, 'owner.a@test.invalid', '2026-11-21T00:00:00Z'); // will change owner before apply
  const prog = async (uid, created) => (await db.query(`INSERT INTO learning.student_content_progress (user_id, course_id, content_type, content_identifier, status, created_at) VALUES ($1, 2, 'VIDEO', $2, 'IN_PROGRESS', $3) RETURNING id`, [uid, crypto.randomUUID(), created])).rows[0].id;
  const pA = await prog(101, '2026-11-22T00:00:00Z');
  const pOld = await prog(101, '2026-11-01T00:00:00Z'); // older than the account
  const pB = await prog(102, '2026-11-22T00:00:00Z');
  await db.query(`INSERT INTO learning.student_doubts (student_id, student_name, student_email, course_id, course_title, title, description) VALUES (999, 'ghost', 'ghost@test.invalid', 2, 'c', 't', 'd')`);
  await db.query(`INSERT INTO commerce.enrollments (id, order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata) VALUES ('36ed087a-f55c-47e2-b103-2dea5cb87051', NULL, 101, '1', 'UNVERIFIED_HISTORICAL', 'LEGACY_MIGRATION', 'ACTIVE', '{}'::jsonb)`);
  // pre-existing uuid that must never be overwritten
  await db.query(`INSERT INTO identity.accounts (account_uuid, identity_class, created_by) VALUES ($1, 'GENUINE', 'test'), ($2, 'GENUINE', 'test'), ($3, 'TEST', 'test')`, [U1, U2, U8]);
  const oPre = await order(101, 'owner.a@test.invalid', '2026-11-23T00:00:00Z');
  await db.query('UPDATE commerce.orders SET student_uuid = $1 WHERE id = $2', [U1, oPre]);

  const sqlOut = path.join(tmp, 'plan.sql'), repOut = path.join(tmp, 'plan.json');
  const countAll = async () => (await db.query(`SELECT (SELECT count(*) FROM commerce.orders WHERE student_uuid IS NOT NULL) + (SELECT count(*) FROM learning.student_content_progress WHERE student_uuid IS NOT NULL) AS n`)).rows[0].n;
  let plan;
  await test('dry-run planner is read-only and classifies every record', async () => {
    const before = await countAll();
    const r = spawnSync(process.execPath, [path.join(__dirname, 'plan-uuid-backfill.js'), '--auth-db', authPath, '--pg-url', targetUrl, '--batch', 'b1', '--out-sql', sqlOut, '--report', repOut], { encoding: 'utf8' });
    assert(r.status === 0, `exit ${r.status} ${r.stderr}`);
    plan = JSON.parse(fs.readFileSync(repOut, 'utf8'));
    const d = (table, key) => plan.records.find((x) => x.table === table && x.key === String(key)).decision;
    assert(d('commerce.orders', oA) === 'ELIGIBLE', 'A order');
    assert(d('commerce.orders', oB) === 'NOT_CONFIRMED', 'different person: ' + d('commerce.orders', oB));
    assert(d('commerce.orders', oT) === 'EXCLUDED_TEST_DATA', 'test identity');
    assert(d('commerce.orders', oN) === 'NO_PUBLIC_ID', 'no publicId');
    assert(d('learning.student_content_progress', pA) === 'ELIGIBLE_WITH_OWNER_APPROVAL', 'progress: ' + d('learning.student_content_progress', pA));
    assert(d('learning.student_content_progress', pOld) === 'NOT_CONFIRMED', 'older than account');
    assert(d('learning.student_content_progress', pB) === 'NOT_CONFIRMED', 'owner without confirmed records');
    assert(plan.records.find((x) => x.table === 'learning.student_doubts').decision === 'NO_ACCOUNT', 'no account');
    assert(d('commerce.enrollments', '36ed087a-f55c-47e2-b103-2dea5cb87051') === 'QUARANTINED_RECORD', 'quarantined');
    assert(plan.integrity.ok, JSON.stringify(plan.integrity));
    assert((await countAll()) === before, 'nothing written');
    assert(Number((await db.query('SELECT count(*) AS n FROM identity.uuid_backfill_plan')).rows[0].n) === 0, 'plan not loaded by the dry run');
  });
  await test('plan loads; apply refuses owner-approval rows without an approval reference', async () => {
    await db.query(fs.readFileSync(sqlOut, 'utf8'));
    const e = await db.query(`SELECT * FROM identity.apply_uuid_backfill('b1', 'tester')`).then(() => null, (x) => x);
    assert(e && /approval reference/.test(e.message), 'expected refusal');
    const e2 = await db.query(`SELECT * FROM identity.apply_uuid_backfill('b1', '')`).then(() => null, (x) => x);
    assert(e2 && /actor required/.test(e2.message), 'actor required');
  });
  await test('apply writes only eligible rows; owner change since planning skipped; existing uuid kept', async () => {
    await db.query(`UPDATE identity.uuid_backfill_plan SET owner_approval = 'OWNER-REF-TEST' WHERE decision = 'ELIGIBLE_WITH_OWNER_APPROVAL'`);
    await db.query('UPDATE commerce.orders SET user_id = 102 WHERE id = $1', [oC]); // changed after planning
    const res = (await db.query(`SELECT * FROM identity.apply_uuid_backfill('b1', 'tester')`)).rows;
    const o = res.find((x) => x.record_table === 'commerce.orders');
    assert(o.skipped_changed_owner === 1 && o.skipped_already_set === 1, JSON.stringify(o));
    const get = async (t, id) => (await db.query(`SELECT student_uuid FROM ${t} WHERE id = $1`, [id])).rows[0].student_uuid;
    assert((await get('commerce.orders', oA)) === U1 && (await get('learning.student_content_progress', pA)) === U1, 'eligible written');
    for (const id of [oB, oT, oN, oC]) assert((await get('commerce.orders', id)) === null, `not written ${id}`);
    for (const id of [pOld, pB]) assert((await get('learning.student_content_progress', id)) === null, 'progress not written');
    assert((await get('commerce.enrollments', '36ed087a-f55c-47e2-b103-2dea5cb87051')) === null, 'quarantined untouched');
    assert((await get('commerce.orders', oPre)) === U1, 'pre-existing kept');
    const audit = (await db.query(`SELECT count(*) AS n FROM identity.audit_events WHERE event_type = 'UUID_BACKFILL_APPLIED'`)).rows[0].n;
    assert(Number(audit) === 1, 'audited');
  });
  await test('integrity checks are clean and every foreign key validates', async () => {
    const bad = (await db.query('SELECT * FROM identity.uuid_backfill_integrity()')).rows;
    assert(bad.length === 0, JSON.stringify(bad));
    const targets = (await db.query('SELECT record_table FROM identity.uuid_backfill_targets')).rows;
    for (const { record_table } of targets) {
      const c = `fk_${record_table.replace('.', '_')}_student_uuid`;
      await db.query(`ALTER TABLE ${record_table} ADD CONSTRAINT ${c} FOREIGN KEY (student_uuid) REFERENCES identity.accounts(account_uuid) NOT VALID`);
      await db.query(`ALTER TABLE ${record_table} VALIDATE CONSTRAINT ${c}`);
    }
    const e = await db.query('UPDATE commerce.orders SET student_uuid = $1 WHERE id = $2', [uuidv7(), oB]).then(() => null, (x) => x);
    assert(e && /foreign key/.test(e.message), 'unknown uuid refused by FK');
  });
  await test('integrity check detects an owner change after apply', async () => {
    await db.query('UPDATE commerce.orders SET user_id = 102 WHERE id = $1', [oA]);
    const bad = (await db.query('SELECT * FROM identity.uuid_backfill_integrity()')).rows;
    assert(bad.some((b) => b.check_name === 'OWNER_CHANGED_AFTER_APPLY'), JSON.stringify(bad));
    await db.query('UPDATE commerce.orders SET user_id = 101 WHERE id = $1', [oA]);
  });
  await test('exact rollback clears only the values the batch wrote', async () => {
    const n = (await db.query(`SELECT identity.rollback_uuid_backfill('b1', 'tester') AS n`)).rows[0].n;
    assert(n === 2, `cleared ${n}`);
    assert((await db.query('SELECT student_uuid FROM commerce.orders WHERE id = $1', [oPre])).rows[0].student_uuid === U1, 'pre-existing value kept');
    assert(Number(await countAll()) === 1, 'only the pre-existing uuid remains');
    assert((await db.query('SELECT * FROM identity.uuid_backfill_integrity()')).rows.length === 0, 'clean after rollback');
  });

  await db.end();
  await admin.query(`DROP DATABASE ${dbName}`);
  await admin.end();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });
