#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.16: tests for scripts/import-historical-doubts.js
//
// Uses ONLY synthetic data: a generated doubts JSON, a generated auth SQLite copy and a freshly
// created disposable PostgreSQL database (doubtimp_test_<stamp>) on the acceptance container.
//   1 dry run writes nothing; record-by-record decisions (ownership, test identity, mismatch,
//     duplicates, invalid)
//   2 non-isolated target refused for --apply even with a partial approval
//   3 apply imports only proven-owner records, with map + audit; counts verified
//   4 re-run is idempotent (ALREADY_IMPORTED, no new rows); changed source record not replaced
//   5 rollback removes only the batch rows; refused when a doubt received a reply
//   6 the real repository doubts file is byte-identical after the run
// Env: DOUBT_IMPORT_TEST_ADMIN_URL=postgres://postgres:<pw>@127.0.0.1:54329/postgres
// ==============================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const { Client } = require(path.join(repoRoot, 'frontend', 'node_modules', 'pg'));
const adminUrl = process.env.DOUBT_IMPORT_TEST_ADMIN_URL;
if (!adminUrl || !/127\.0\.0\.1|localhost/.test(adminUrl)) { console.error('DOUBT_IMPORT_TEST_ADMIN_URL (local disposable server) required'); process.exit(2); }

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const repoDoubts = [path.join(repoRoot, 'data', 'doubts.json'), path.join(repoRoot, 'frontend', 'data', 'doubts.json')];
const repoBefore = repoDoubts.map(sha);
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '10q-doubtimp-'));
const authPath = path.join(tmp, 'auth.copy.db');
const srcPath = path.join(tmp, 'doubts.copy.json');
const stamp = Date.now().toString(36);
const dbName = `doubtimp_test_${stamp}`;
const u = new URL(adminUrl); u.pathname = `/${dbName}`;
const targetUrl = u.toString();

// synthetic auth copy
{
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(authPath);
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, fullName TEXT, email TEXT, role TEXT)`);
  const ins = db.prepare('INSERT INTO users (id, fullName, email, role) VALUES (?, ?, ?, ?)');
  ins.run(101, 'Owner A', 'owner.a@test.invalid', 'STUDENT');
  ins.run(102, 'Someone Else', 'someone.else@test.invalid', 'STUDENT'); // id reused by a different person
  ins.run(103, 'Staff', 'staff@test.invalid', 'ADMIN');
  ins.run(8, 'Designated', 'test.student@10qchallenge.in', 'STUDENT');
  db.close();
}
const base = { studentName: 'x', courseId: 2, courseTitle: 'c', subject: 'Physics', lessonTitle: 'L', timestampMinutes: '01:00', facultyName: null, solvedAt: null };
const records = [
  { ...base, id: 1, studentId: 101, studentEmail: 'owner.a@test.invalid', queryText: 'Why is the sky blue?', status: 'PENDING', createdAt: '2026-11-01T10:00:00.000Z' },
  { ...base, id: 2, studentId: 101, studentEmail: 'owner.a@test.invalid', queryText: '  why is the SKY blue? ', status: 'PENDING', createdAt: '2026-11-01T10:05:00.000Z' }, // duplicate of 1
  { ...base, id: 3, studentId: 101, studentEmail: 'owner.a@test.invalid', queryText: 'Solved one', status: 'SOLVED', solvedAt: '2026-11-03T00:00:00.000Z', createdAt: '2026-11-02T10:00:00.000Z' },
  { ...base, id: 4, studentId: 102, studentEmail: 'original.person@test.invalid', queryText: 'Ambiguous owner', status: 'PENDING', createdAt: '2026-11-02T11:00:00.000Z' },
  { ...base, id: 5, studentId: 999, studentEmail: 'ghost@test.invalid', queryText: 'No account', status: 'PENDING', createdAt: '2026-11-02T12:00:00.000Z' },
  { ...base, id: 6, studentId: 8, studentEmail: 'test.student@10qchallenge.in', queryText: 'Test identity', status: 'PENDING', createdAt: '2026-11-02T13:00:00.000Z' },
  { ...base, id: 7, studentId: 103, studentEmail: 'staff@test.invalid', queryText: 'Staff', status: 'PENDING', createdAt: '2026-11-02T14:00:00.000Z' },
  { ...base, id: 8, studentId: 101, studentEmail: 'owner.a@test.invalid', queryText: 'Bad course', courseId: 9999, status: 'PENDING', createdAt: '2026-11-02T15:00:00.000Z' },
];
fs.writeFileSync(srcPath, JSON.stringify(records, null, 2));

const run = (extra, env = {}) => {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'import-historical-doubts.js'), '--source', srcPath, '--auth-db', authPath, ...extra], { encoding: 'utf8', env: { ...process.env, ...env } });
  let json = null; try { json = JSON.parse(r.stdout); } catch {}
  return { status: r.status, json, stderr: r.stderr };
};
const dec = (j) => Object.fromEntries(j.records.map((r) => [r.sourceId, r.decision]));

(async () => {
  const admin = new Client({ connectionString: adminUrl }); await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  const db = new Client({ connectionString: targetUrl }); await db.connect();
  for (const f of ['01_init_learning_schema.sql', '02_doubts_and_notes_schema.sql']) await db.query(fs.readFileSync(path.join(repoRoot, 'migrations', 'learning', f), 'utf8'));
  const count = async () => Number((await db.query('SELECT COUNT(*)::int AS n FROM learning.student_doubts')).rows[0].n);

  await test('dry run (no --pg-url) writes nothing and classifies every record', async () => {
    const r = run([]);
    assert(r.status === 0 && r.json.mode === 'DRY_RUN_NO_WRITES', r.stderr);
    const d = dec(r.json);
    assert(d['1'] === 'WOULD_IMPORT' && d['2'] === 'DUPLICATE_OF_1' && d['3'] === 'WOULD_IMPORT', JSON.stringify(d));
    assert(d['4'] === 'QUARANTINE_ID_EMAIL_MISMATCH' && d['5'] === 'QUARANTINE_NO_ACCOUNT' && d['6'] === 'TEST_DATA_EXCLUDED_PENDING_OWNER', JSON.stringify(d));
    assert(d['7'] === 'QUARANTINE_NOT_STUDENT' && d['8'] === 'QUARANTINE_INVALID', JSON.stringify(d));
    assert(r.json.records.every((x) => !/owner\.a@|someone\.else@/.test(JSON.stringify(x))), 'e-mails masked in the report');
  });
  await test('dry run against the target database reports counts and writes nothing', async () => {
    const r = run(['--pg-url', targetUrl]);
    assert(r.status === 0 && r.json.targetCountsBefore.student_doubts === 0 && r.json.targetCountsAfter.student_doubts === 0, r.stderr);
    assert(!(await db.query(`SELECT to_regclass('import_audit.legacy_doubt_imports') AS t`)).rows[0].t, 'no map table created by a dry run');
  });
  await test('apply to a non-isolated database name is refused (partial approval is not enough)', async () => {
    const other = new URL(adminUrl); other.pathname = '/postgres';
    const r1 = run(['--pg-url', other.toString(), '--apply']);
    assert(r1.status === 3 && /REFUSED/.test(r1.stderr), `${r1.status} ${r1.stderr}`);
    const r2 = run(['--pg-url', other.toString(), '--apply', '--approved-target', 'postgres']); // env approval missing
    assert(r2.status === 3, `${r2.status}`);
  });
  let batch;
  await test('apply imports only the proven-owner records, with a verified map and audit trail', async () => {
    const r = run(['--pg-url', targetUrl, '--apply'], { DOUBT_IMPORT_ACTOR: 'phase316-test' });
    assert(r.status === 0, r.stderr);
    batch = r.json.batchId;
    assert(r.json.counts.IMPORTED === 2 && r.json.targetCountsAfter.student_doubts === 2 && r.json.targetCountsAfter.mapped === 2, JSON.stringify(r.json.counts));
    const rows = (await db.query(`SELECT d.student_id, d.status, d.created_at, d.resolved_at, m.source_id, m.imported_by FROM learning.student_doubts d JOIN import_audit.legacy_doubt_imports m ON m.target_doubt_id = d.id ORDER BY m.source_id`)).rows;
    assert(rows.length === 2 && rows.every((x) => Number(x.student_id) === 101 && x.imported_by === 'phase316-test'), JSON.stringify(rows));
    assert(rows[0].status === 'OPEN' && rows[1].status === 'RESOLVED' && rows[1].resolved_at, 'status mapping');
    assert(new Date(rows[0].created_at).toISOString() === '2026-11-01T10:00:00.000Z', 'historical timestamp preserved');
  });
  await test('re-running is idempotent; a changed source record is never silently replaced', async () => {
    const again = run(['--pg-url', targetUrl, '--apply']);
    assert(again.status === 0 && (await count()) === 2 && dec(again.json)['1'] === 'ALREADY_IMPORTED', JSON.stringify(again.json && again.json.counts));
    const changed = records.map((x) => (x.id === 3 ? { ...x, queryText: 'Solved one (edited)' } : x));
    fs.writeFileSync(srcPath, JSON.stringify(changed, null, 2));
    const r = run(['--pg-url', targetUrl, '--apply']);
    assert(r.status === 0 && dec(r.json)['3'] === 'SOURCE_CHANGED_SINCE_IMPORT' && (await count()) === 2, JSON.stringify(dec(r.json)));
    const desc = (await db.query(`SELECT description FROM learning.student_doubts d JOIN import_audit.legacy_doubt_imports m ON m.target_doubt_id = d.id WHERE m.source_id = '3'`)).rows[0].description;
    assert(desc === 'Solved one', 'original row unchanged');
    fs.writeFileSync(srcPath, JSON.stringify(records, null, 2));
  });
  await test('rollback is refused while an imported doubt has a reply; succeeds after, removing only the batch', async () => {
    await db.query(`INSERT INTO learning.student_doubts (student_id, student_name, course_id, course_title, title, description) VALUES (555, 'native', 2, 'c', 'native doubt', 'not imported')`);
    const target = (await db.query(`SELECT target_doubt_id FROM import_audit.legacy_doubt_imports WHERE source_id = '1'`)).rows[0].target_doubt_id;
    const rep = await db.query(`INSERT INTO learning.doubt_replies (doubt_id, author_id, author_name, author_role, message) VALUES ($1, 1, 'f', 'FACULTY', 'answer') RETURNING id`, [target]).catch((e) => ({ err: e }));
    if (rep.err) throw new Error('reply fixture: ' + rep.err.message);
    const refused = run(['--pg-url', targetUrl, '--rollback', '--batch', batch]);
    assert(refused.status === 1 && /refused/.test(refused.stderr) && (await count()) === 3, `${refused.status} ${refused.stderr}`);
    await db.query('DELETE FROM learning.doubt_replies WHERE id = $1', [rep.rows[0].id]);
    const ok = run(['--pg-url', targetUrl, '--rollback', '--batch', batch]);
    assert(ok.status === 0 && ok.json.rollback.deletedDoubts === 2 && (await count()) === 1, ok.stderr || JSON.stringify(ok.json.rollback));
    const m = (await db.query(`SELECT COUNT(*)::int AS n FROM import_audit.legacy_doubt_imports WHERE rolled_back_at IS NOT NULL`)).rows[0].n;
    assert(Number(m) === 2, 'map rows kept with rolled_back_at (audit trail)');
    const re = run(['--pg-url', targetUrl, '--apply']);
    assert(re.status === 0 && re.json.counts.IMPORTED === 2 && (await count()) === 3, 're-import after rollback');
  });
  await test('the repository doubts files are byte-identical', async () => {
    assert(repoDoubts.every((p, i) => sha(p) === repoBefore[i]), 'repo doubts.json changed');
  });

  await db.end();
  await admin.query(`DROP DATABASE ${dbName}`);
  await admin.end();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
