#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.16: duplicate-safe historical doubt import (DRY RUN by default)
//
// Source: a BYTE COPY of the legacy doubts.json (the original file is only read; its SHA-256 is
// checked before and after and the run fails if it changed). Ownership evidence: a BYTE COPY of
// the authoritative auth SQLite DB, opened read-only.
//
// Decisions per record (the import never guesses):
//   TEST_DATA_EXCLUDED_PENDING_OWNER  designated test identity (identity-policy.json)
//   UNVERIFIED_NO_AUTH_COPY           no auth copy supplied -> ownership not provable
//   QUARANTINE_NO_ACCOUNT             no auth record with that integer id
//   QUARANTINE_ID_EMAIL_MISMATCH      auth record exists but its e-mail differs from the snapshot
//                                     (integer ids were reused across databases: ambiguous owner)
//   QUARANTINE_NOT_STUDENT            the account is not a STUDENT
//   QUARANTINE_INVALID                missing text / course / timestamp, or unknown status
//   DUPLICATE_OF_<id>                 same owner + course + normalised text as an earlier record
//   ALREADY_IMPORTED                  source id already present in the target's import map
//   WOULD_IMPORT / IMPORTED
//
// Stable source identity: (source_system 'legacy-json-doubts', source_id = legacy JSON id) with a
// per-record content hash. The map lives in import_audit.legacy_doubt_imports on the TARGET
// database (created by this owner-run script only, never by an auto-applied migration).
// Existing rows are never updated or replaced; a changed source record with an already-imported
// id is reported as SOURCE_CHANGED_SINCE_IMPORT and left alone.
//
// Writing (--apply / --rollback) is refused unless the target is an isolated database
// (name starts with "doubtimp_", "lmsacc_" or ends with "_isolated" / "_test") or the owner has
// approved it explicitly: --approved-target <dbname> AND env DOUBT_IMPORT_OWNER_APPROVAL=<dbname>.
//
// Usage:
//   node scripts/import-historical-doubts.js --source <copy of doubts.json> --auth-db <copy of auth db>
//        [--pg-url postgres://...] [--apply] [--rollback --batch <batchId>] [--policy <file>]
//        [--courses <courses.json>] [--report <out.json>]
// Rollback: deletes only rows created by that batch, only if they have no replies and were not
// modified after import; marks the map rows rolled_back_at (audit trail kept).
// ==============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const flag = (n) => args.includes(n);
const SOURCE_SYSTEM = 'legacy-json-doubts';
const STATUS_MAP = { PENDING: 'OPEN', OPEN: 'OPEN', ASSIGNED: 'ASSIGNED', IN_PROGRESS: 'IN_PROGRESS', ANSWERED: 'ANSWERED', SOLVED: 'RESOLVED', RESOLVED: 'RESOLVED', REOPENED: 'REOPENED' };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const mask = (e) => (e ? String(e).replace(/^(.{1,3}).*(@.*)$/, '$1***$2') : null);
const die = (m, code = 2) => { console.error(`[import-historical-doubts] ${m}`); process.exit(code); };

const sourcePath = opt('--source');
if (!sourcePath) die('Usage: --source <copy of doubts.json> --auth-db <copy of auth db> [--pg-url ...] [--apply | --rollback --batch <id>]');
const apply = flag('--apply');
const rollback = flag('--rollback');
if (apply && rollback) die('--apply and --rollback are mutually exclusive.');

const sourceBytes = fs.readFileSync(sourcePath);
const sourceSha = sha(sourceBytes);
const doubts = JSON.parse(sourceBytes.toString('utf8'));
if (!Array.isArray(doubts)) die('source is not a JSON array');

const policyPath = opt('--policy') || path.join(repoRoot, 'frontend', 'lib', 'identity', 'identity-policy.json');
const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
const testIds = (policy.designatedTestIdentities || []).map((t) => ({ id: Number(t.legacySqliteId), email: String(t.email || '').toLowerCase() }));
const coursesPath = opt('--courses') || path.join(repoRoot, 'frontend', 'data', 'courses.json');
const courses = new Map(JSON.parse(fs.readFileSync(coursesPath, 'utf8')).map((c) => [Number(c.id), c]));

let users = null, authSha = null;
if (opt('--auth-db')) {
  authSha = sha(fs.readFileSync(opt('--auth-db')));
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(opt('--auth-db'), { readOnly: true });
  users = new Map(db.prepare('SELECT id, fullName, email, role FROM users').all().map((u) => [Number(u.id), { email: String(u.email).toLowerCase(), role: u.role, name: u.fullName }]));
  db.close();
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const recordHash = (d) => sha(JSON.stringify(Object.keys(d).sort().map((k) => [k, d[k]])));

function classify() {
  const seen = new Map();
  return doubts.map((d) => {
    const email = String(d.studentEmail || '').toLowerCase();
    const u = users ? users.get(Number(d.studentId)) : undefined;
    const rec = {
      sourceId: String(d.id), contentSha256: recordHash(d), studentId: Number(d.studentId), studentName: d.studentName || null, emailSnapshot: mask(email),
      courseId: Number(d.courseId), courseTitle: d.courseTitle || null, courseExists: courses.has(Number(d.courseId)), lessonTitle: d.lessonTitle ?? null, subject: d.subject ?? null,
      timestamp: d.timestampMinutes ?? null, sourceStatus: d.status ?? null, mappedStatus: STATUS_MAP[String(d.status || '').toUpperCase()] || null,
      faculty: d.facultyName ?? null, createdAt: d.createdAt ?? null, solvedAt: d.solvedAt ?? null, replies: Array.isArray(d.replies) ? d.replies.length : 0,
      ownershipEvidence: !users ? 'NO_AUTH_COPY' : !u ? 'NO_ACCOUNT_WITH_ID' : u.email === email ? 'ID_AND_EMAIL_MATCH' : 'ID_EXISTS_EMAIL_DIFFERS',
    };
    const dupKey = `${rec.studentId}|${rec.courseId}|${sha(norm(d.queryText))}`;
    if (testIds.some((t) => t.id === rec.studentId || (t.email && t.email === email))) rec.decision = 'TEST_DATA_EXCLUDED_PENDING_OWNER';
    else if (!users) rec.decision = 'UNVERIFIED_NO_AUTH_COPY';
    else if (!u) rec.decision = 'QUARANTINE_NO_ACCOUNT';
    else if (!email || u.email !== email) rec.decision = 'QUARANTINE_ID_EMAIL_MISMATCH';
    else if (u.role !== 'STUDENT') rec.decision = 'QUARANTINE_NOT_STUDENT';
    else if (!norm(d.queryText) || !rec.courseExists || !rec.mappedStatus || Number.isNaN(Date.parse(d.createdAt))) rec.decision = 'QUARANTINE_INVALID';
    else if (seen.has(dupKey)) rec.decision = `DUPLICATE_OF_${seen.get(dupKey)}`;
    else rec.decision = 'WOULD_IMPORT';
    // Duplicate grouping is reported for every record (also excluded ones), for the inventory.
    rec.duplicateOf = seen.has(dupKey) ? seen.get(dupKey) : null;
    if (!seen.has(dupKey)) seen.set(dupKey, rec.sourceId);
    rec._row = d;
    return rec;
  });
}

function targetAllowed(pgUrl) {
  let name;
  try { name = decodeURIComponent(new URL(pgUrl).pathname.replace(/^\//, '')); } catch { return { ok: false, reason: 'unparseable --pg-url' }; }
  if (/^(doubtimp_|lmsacc_)/.test(name) || /(_isolated|_test)$/.test(name)) return { ok: true, name, basis: 'ISOLATED_NAME' };
  if (opt('--approved-target') === name && process.env.DOUBT_IMPORT_OWNER_APPROVAL === name) return { ok: true, name, basis: 'OWNER_APPROVAL' };
  return { ok: false, name, reason: `target database "${name}" is not isolated and has no explicit owner approval` };
}

const MAP_DDL = `
CREATE SCHEMA IF NOT EXISTS import_audit;
CREATE TABLE IF NOT EXISTS import_audit.legacy_doubt_imports (
  source_system   TEXT NOT NULL,
  source_id       TEXT NOT NULL,
  content_sha256  TEXT NOT NULL,
  source_file_sha256 TEXT NOT NULL,
  batch_id        TEXT NOT NULL,
  target_doubt_id INT  NOT NULL,
  imported_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  imported_by     TEXT NOT NULL,
  rolled_back_at  TIMESTAMPTZ,
  rollback_batch_note TEXT,
  PRIMARY KEY (source_system, source_id)
);`;

async function main() {
  const plan = classify();
  const report = {
    mode: apply ? 'APPLY' : rollback ? 'ROLLBACK' : 'DRY_RUN_NO_WRITES',
    source: { file: path.basename(sourcePath), sha256: sourceSha, records: doubts.length },
    authCopySha256: authSha, policyVersion: policy.policyVersion,
  };
  let client = null;
  if (opt('--pg-url')) {
    const { Client } = require(path.join(repoRoot, 'frontend', 'node_modules', 'pg'));
    client = new Client({ connectionString: opt('--pg-url') });
    await client.connect();
    const t = targetAllowed(opt('--pg-url'));
    report.target = { database: t.name || null, writeAllowed: t.ok, basis: t.basis || t.reason };
    if ((apply || rollback) && !t.ok) { await client.end(); die(`REFUSED: ${t.reason}`, 3); }
  } else if (apply || rollback) die('--apply / --rollback require --pg-url');

  let mapped = new Map();
  if (client) {
    const has = (await client.query(`SELECT to_regclass('import_audit.legacy_doubt_imports') AS t`)).rows[0].t;
    if (has) for (const r of (await client.query(`SELECT source_id, content_sha256, target_doubt_id, batch_id, rolled_back_at FROM import_audit.legacy_doubt_imports WHERE source_system = $1`, [SOURCE_SYSTEM])).rows) mapped.set(r.source_id, r);
    report.targetCountsBefore = { student_doubts: Number((await client.query('SELECT COUNT(*)::int AS n FROM learning.student_doubts')).rows[0].n), mapped: [...mapped.values()].filter((m) => !m.rolled_back_at).length };
  }
  for (const p of plan) {
    const m = mapped.get(p.sourceId);
    if (m && !m.rolled_back_at && p.decision === 'WOULD_IMPORT') p.decision = m.content_sha256 === p.contentSha256 ? 'ALREADY_IMPORTED' : 'SOURCE_CHANGED_SINCE_IMPORT';
  }

  if (apply) {
    const batchId = `doubtimp-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
    const actor = process.env.DOUBT_IMPORT_ACTOR || 'owner-run-script';
    await client.query('BEGIN');
    try {
      await client.query(MAP_DDL);
      for (const p of plan.filter((x) => x.decision === 'WOULD_IMPORT')) {
        const d = p._row;
        const ins = await client.query(
          `INSERT INTO learning.student_doubts (student_id, student_name, student_email, course_id, course_title, subject_name, lesson_title, video_timestamp_minutes, title, description, status, assigned_faculty_name, resolved_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14) RETURNING id`,
          [p.studentId, String(d.studentName || '').slice(0, 255) || 'Student', d.studentEmail || null, p.courseId, String(courses.get(p.courseId).title || d.courseTitle || '').slice(0, 255),
           d.subject || null, d.lessonTitle || null, d.timestampMinutes || null, String(d.queryText).trim().slice(0, 120), String(d.queryText), p.mappedStatus, d.facultyName || null,
           p.mappedStatus === 'RESOLVED' && d.solvedAt ? d.solvedAt : null, d.createdAt]);
        await client.query(
          `INSERT INTO import_audit.legacy_doubt_imports (source_system, source_id, content_sha256, source_file_sha256, batch_id, target_doubt_id, imported_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (source_system, source_id) DO UPDATE SET content_sha256 = EXCLUDED.content_sha256, source_file_sha256 = EXCLUDED.source_file_sha256, batch_id = EXCLUDED.batch_id,
             target_doubt_id = EXCLUDED.target_doubt_id, imported_at = NOW(), imported_by = EXCLUDED.imported_by, rolled_back_at = NULL
           WHERE import_audit.legacy_doubt_imports.rolled_back_at IS NOT NULL`,
          [SOURCE_SYSTEM, p.sourceId, p.contentSha256, sourceSha, batchId, ins.rows[0].id, actor]);
        p.decision = 'IMPORTED'; p.targetDoubtId = ins.rows[0].id;
      }
      const n = Number((await client.query(`SELECT COUNT(*)::int AS n FROM import_audit.legacy_doubt_imports WHERE batch_id = $1`, [batchId])).rows[0].n);
      const expected = plan.filter((p) => p.decision === 'IMPORTED').length;
      if (n !== expected) throw new Error(`verification failed: map rows ${n} != imported ${expected}`);
      await client.query('COMMIT');
      report.batchId = batchId;
    } catch (e) { await client.query('ROLLBACK'); throw e; }
  }

  if (rollback) {
    const batchId = opt('--batch');
    if (!batchId) die('--rollback requires --batch <batchId>');
    await client.query('BEGIN');
    try {
      const rows = (await client.query(
        `SELECT m.source_id, m.target_doubt_id, m.imported_at, d.updated_at, d.id AS still_there,
                (SELECT COUNT(*)::int FROM learning.doubt_replies r WHERE r.doubt_id = m.target_doubt_id) AS replies
           FROM import_audit.legacy_doubt_imports m LEFT JOIN learning.student_doubts d ON d.id = m.target_doubt_id
          WHERE m.batch_id = $1 AND m.rolled_back_at IS NULL FOR UPDATE OF m`, [batchId])).rows;
      // Imported rows carry the historical created_at as updated_at; any later edit by the app moves
      // updated_at past imported_at. Such rows (or rows with replies) are never deleted automatically.
      const touched = rows.filter((r) => r.still_there && (r.replies > 0 || new Date(r.updated_at) > new Date(r.imported_at)));
      if (touched.length) throw new Error(`rollback refused: ${touched.length} imported doubt(s) were replied to or modified after import (${touched.map((r) => r.target_doubt_id).join(',')}); resolve manually`);
      let deleted = 0;
      for (const r of rows) {
        if (r.still_there) deleted += (await client.query('DELETE FROM learning.student_doubts WHERE id = $1', [r.target_doubt_id])).rowCount;
        await client.query(`UPDATE import_audit.legacy_doubt_imports SET rolled_back_at = NOW(), rollback_batch_note = $3 WHERE source_system = $1 AND source_id = $2`, [SOURCE_SYSTEM, r.source_id, `rolled back by ${process.env.DOUBT_IMPORT_ACTOR || 'owner-run-script'}`]);
      }
      await client.query('COMMIT');
      report.rollback = { batchId, mapRows: rows.length, deletedDoubts: deleted };
    } catch (e) { await client.query('ROLLBACK'); throw e; }
  }

  if (client) {
    report.targetCountsAfter = {
      student_doubts: Number((await client.query('SELECT COUNT(*)::int AS n FROM learning.student_doubts')).rows[0].n),
      mapped: (await client.query(`SELECT to_regclass('import_audit.legacy_doubt_imports') AS t`)).rows[0].t
        ? Number((await client.query(`SELECT COUNT(*)::int AS n FROM import_audit.legacy_doubt_imports WHERE rolled_back_at IS NULL`)).rows[0].n) : 0,
    };
    await client.end();
  }
  const after = sha(fs.readFileSync(sourcePath));
  report.sourceUnchanged = after === sourceSha;
  report.counts = plan.reduce((m, p) => ((m[p.decision] = (m[p.decision] || 0) + 1), m), {});
  report.records = plan.map(({ _row, ...p }) => p);
  const out = JSON.stringify(report, null, 2);
  if (opt('--report')) fs.writeFileSync(opt('--report'), out);
  console.log(out);
  if (!report.sourceUnchanged) die('source file changed during the run', 4);
}

main().catch((e) => { console.error(`[import-historical-doubts] ${e.message}`); process.exit(1); });
