#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.16: integer -> UUID ownership mapping DRY RUN (read-only)
//
// Produces the record-by-record plan for migrations/drafts/commerce_11_student_uuid_backfill.DRAFT.sql.
// It NEVER writes to any database: PostgreSQL is read inside a READ ONLY transaction, the auth DB is
// a BYTE COPY opened read-only. Output: a JSON report and, optionally, a SQL file of plan rows for
// the owner to review and load (loading and applying are separate, owner-run steps).
//
// Decision per record (scripts/lib/identity-reconciliation.js planHistoricalBackfill + evidence):
//   ELIGIBLE                      the record's own e-mail evidence (order / invoice billing e-mail,
//                                 doubt e-mail snapshot, or the linked order's billing e-mail)
//                                 is a CONFIRMED_MATCH for the account now holding the integer id
//   ELIGIBLE_WITH_OWNER_APPROVAL  the record carries no e-mail of its own, but the same account has
//                                 at least one ELIGIBLE record, the record is not older than the
//                                 account, and nothing excludes it. Applied only with an approval ref.
//   EXCLUDED_TEST_DATA / QUARANTINED_RECORD / QUARANTINED_IDENTITY_SOURCE / NOT_CONFIRMED /
//   NO_ACCOUNT / NO_PUBLIC_ID     never written by the backfill.
//
// Usage:
//   node scripts/plan-uuid-backfill.js --auth-db <copy> --pg-url <url> [--history-auth-db <copy>]...
//        [--source-label database/pg_commerce_dev] [--batch <id>] [--out-sql <file>] [--report <file>]
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const repoRoot = path.resolve(__dirname, '..');
const { planHistoricalBackfill } = require('./lib/identity-reconciliation');
const POLICY = require('../frontend/lib/identity/identity-policy.json');

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const opts = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));
const die = (m, c = 2) => { console.error(`[plan-uuid-backfill] ${m}`); process.exit(c); };
if (!opt('--auth-db') || !(opt('--pg-url') || opt('--pglite'))) die('Usage: --auth-db <copy> (--pg-url <url> | --pglite <BYTE COPY of a PGlite dir>) [--history-auth-db <copy>] [--out-sql <file>] [--report <file>]');

// Catalogue mirrors identity.uuid_backfill_targets in the draft.
const TARGETS = [
  { table: 'commerce.orders', owner: 'user_id', pk: 'id::text', created: 'created_at', email: 'r.billing_email' },
  { table: 'commerce.invoices', owner: 'user_id', pk: 'id::text', created: 'created_at', email: 'r.billing_email' },
  { table: 'commerce.coupon_redemptions', owner: 'student_id', pk: 'id::text', created: 'redeemed_at', email: '(SELECT o.billing_email FROM commerce.orders o WHERE o.id = r.order_id)' },
  { table: 'commerce.enrollments', owner: 'user_id', pk: 'id::text', created: 'enrolled_at', email: '(SELECT o.billing_email FROM commerce.orders o WHERE o.id = r.order_id)' },
  { table: 'commerce.student_access_notices', owner: 'user_id', pk: 'id::text', created: 'created_at', email: null },
  { table: 'learning.student_doubts', owner: 'student_id', pk: 'id::text', created: 'created_at', email: 'r.student_email' },
  { table: 'learning.student_notes', owner: 'student_id', pk: 'id::text', created: 'created_at', email: null },
  { table: 'learning.student_content_progress', owner: 'user_id', pk: 'id::text', created: 'created_at', email: null },
  { table: 'learning.student_topic_progress', owner: 'user_id', pk: 'id::text', created: 'created_at', email: null },
  { table: 'learning.student_course_activity', owner: 'user_id', pk: "user_id::text || ':' || course_id::text", created: 'last_activity_at', email: null },
  { table: 'learning.student_learning_events', owner: 'user_id', pk: 'id::text', created: 'event_at', email: null },
];

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function readUsers(p) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(p, { readOnly: true });
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const rows = db.prepare(`SELECT id, fullName, email, mobileNumber, passwordHash, role, createdAt${cols.includes('publicId') ? ', publicId' : ''} FROM users`).all();
  db.close();
  return new Map(rows.map((u) => [Number(u.id), u]));
}

async function main() {
  const authPath = opt('--auth-db');
  const loginDbSha256 = sha(authPath);
  const users = readUsers(authPath);
  const history = opts('--history-auth-db').map((p) => ({ source: path.basename(p), users: readUsers(p) }));
  const source = opt('--source-label') || 'database/pg_commerce_dev';
  const batch = opt('--batch') || `uuidplan-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;

  let client;
  if (opt('--pglite')) {
    // PGlite writes to its directory when opened, so only a byte copy outside the repository is accepted.
    const dir = path.resolve(opt('--pglite'));
    if (dir.startsWith(repoRoot + path.sep) || dir === repoRoot) die('--pglite must be a BYTE COPY outside the repository (protected databases are never opened)');
    const { PGlite } = await import(require('url').pathToFileURL(path.join(repoRoot, 'frontend', 'node_modules', '@electric-sql', 'pglite', 'dist', 'index.js')).href);
    const pg = new PGlite(dir);
    client = { query: (q, p) => pg.query(q, p), end: () => pg.close() };
  } else {
    const { Client } = require(path.join(repoRoot, 'frontend', 'node_modules', 'pg'));
    client = new Client({ connectionString: opt('--pg-url') });
    await client.connect();
  }
  await client.query('BEGIN TRANSACTION READ ONLY');
  const rows = [];
  try {
    for (const t of TARGETS) {
      const exists = (await client.query('SELECT to_regclass($1) AS r', [t.table])).rows[0].r;
      if (!exists) continue;
      const r = await client.query(`SELECT (${t.pk.replace(/(^|[^.\w])(id|user_id|course_id)\b/g, '$1r.$2')}) AS k, r.${t.owner} AS o, r.${t.created} AS c, ${t.email || 'NULL'} AS e FROM ${t.table} r`);
      for (const x of r.rows) rows.push({ table: t.table, key: String(x.k), ownerId: Number(x.o), createdAt: x.c, snapshotEmail: x.e, ownEvidence: !!t.email });
    }
  } finally { await client.query('ROLLBACK'); await client.end(); }

  // pass 1: records with their own e-mail evidence
  for (const rec of rows) {
    const account = users.get(rec.ownerId) || null;
    const hist = history.map((h) => ({ source: h.source, account: h.users.get(rec.ownerId) || null }));
    const p = planHistoricalBackfill({ source, table: rec.table, recordId: rec.key, ownerId: rec.ownerId, snapshotEmail: rec.snapshotEmail, createdAt: rec.createdAt }, { loginDbSha256, account, history: hist });
    rec.account = account;
    if (!account && p.decision === 'NOT_CONFIRMED') rec.decision = 'NO_ACCOUNT';
    else rec.decision = p.decision;
    rec.reason = p.reason; rec.status = p.status || null;
    if (rec.decision === 'ELIGIBLE' && !account.publicId) { rec.decision = 'NO_PUBLIC_ID'; rec.reason = 'account has no publicId (UUIDv7) yet: assign through the approved account procedure first'; }
  }
  // pass 2: account-level confirmation for records without their own e-mail evidence
  const confirmedOwners = new Set(rows.filter((r) => r.decision === 'ELIGIBLE').map((r) => r.ownerId));
  for (const rec of rows) {
    if (rec.decision !== 'NOT_CONFIRMED' || rec.ownEvidence || rec.snapshotEmail) continue;
    if (!rec.account || !confirmedOwners.has(rec.ownerId) || !rec.account.publicId) continue;
    if (rec.status !== 'NEEDS_OWNER_REVIEW') continue; // e.g. AMBIGUOUS lineage stays excluded
    if (rec.createdAt && rec.account.createdAt && new Date(rec.createdAt) < new Date(rec.account.createdAt)) continue;
    rec.decision = 'ELIGIBLE_WITH_OWNER_APPROVAL';
    rec.reason = 'no e-mail on the record; the same account has e-mail-confirmed records in this database and the record is not older than the account';
  }
  for (const rec of rows) rec.accountUuid = ['ELIGIBLE', 'ELIGIBLE_WITH_OWNER_APPROVAL'].includes(rec.decision) ? rec.account.publicId : null;

  // integrity of the plan itself
  const byOwner = new Map();
  for (const r of rows) if (r.accountUuid) { const s = byOwner.get(r.ownerId) || new Set(); s.add(r.accountUuid); byOwner.set(r.ownerId, s); }
  const testIds = new Set(POLICY.designatedTestIdentities.map((t) => Number(t.legacySqliteId)));
  const integrity = {
    ownerWithMultipleUuids: [...byOwner.entries()].filter(([, s]) => s.size > 1).map(([o]) => o),
    testIdentityMapped: rows.filter((r) => r.accountUuid && testIds.has(r.ownerId)).length,
    quarantinedMapped: rows.filter((r) => r.accountUuid && POLICY.quarantinedRecords.some((q) => q.table === r.table && q.recordId === r.key)).length,
    uuidNotInAuthCopy: rows.filter((r) => r.accountUuid && ![...users.values()].some((u) => u.publicId === r.accountUuid)).length,
  };
  integrity.ok = !integrity.ownerWithMultipleUuids.length && !integrity.testIdentityMapped && !integrity.quarantinedMapped && !integrity.uuidNotInAuthCopy;

  const counts = {};
  for (const r of rows) { counts[r.table] = counts[r.table] || {}; counts[r.table][r.decision] = (counts[r.table][r.decision] || 0) + 1; }
  const report = {
    mode: 'DRY_RUN_READ_ONLY', batch, loginDbSha256, source, policyVersion: POLICY.policyVersion,
    totals: rows.reduce((m, r) => ((m[r.decision] = (m[r.decision] || 0) + 1), m), {}), counts, integrity,
    records: rows.map((r) => ({ table: r.table, key: r.key, ownerId: r.ownerId, decision: r.decision, accountUuid: r.accountUuid, reason: r.reason })),
  };
  if (opt('--out-sql')) {
    const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
    const lines = [`-- uuid backfill plan ${batch} (dry-run output; review before loading). loginDbSha256=${loginDbSha256}`, 'BEGIN;'];
    for (const r of rows) {
      lines.push(`INSERT INTO identity.uuid_backfill_plan (batch_id, record_table, record_key, owner_int, account_uuid, decision, evidence) VALUES (${q(batch)}, ${q(r.table)}, ${q(r.key)}, ${r.ownerId}, ${r.accountUuid ? q(r.accountUuid) + '::uuid' : 'NULL'}, ${q(r.decision)}, ${q(JSON.stringify({ reason: r.reason, status: r.status }))}::jsonb);`);
    }
    lines.push('COMMIT;');
    fs.writeFileSync(opt('--out-sql'), lines.join('\n') + '\n');
  }
  const out = JSON.stringify(report, null, 2);
  if (opt('--report')) fs.writeFileSync(opt('--report'), out);
  else console.log(out);
  if (opt('--report')) console.log(JSON.stringify({ batch, totals: report.totals, integrity }, null, 2));
  process.exit(integrity.ok ? 0 : 5);
}
main().catch((e) => die(e.message, 1));
