#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.15: learning analytics API (genuine students, RBAC, faculty scope, CSV)
//
//   A  RBAC: Super Admin / Academic Manager / Student Support 200; Finance Manager, Content
//      Manager, student, anonymous refused; Faculty-scope admin endpoint is Super-Admin-only
//   B  Faculty: empty scope sees nothing; assigned scope limited to its courses; a student outside
//      the scope is 404; the legacy all-course payload is refused
//   C  Data: designated test identity excluded; enrolment, activity, video, test, subject /
//      chapter performance and unresolved doubts computed from records (no fabricated numbers)
//   D  Filters + pagination + search; CSV permission parity and formula-injection escaping;
//      CSV export and student-record views are audited
// Real route handlers (jiti); isolated SQLite / PGlite / JSON store in a temp directory.
// The repository's data folders are hashed before and after and must be byte-identical.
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-analytics-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, LA_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.LA_TEST_PARENT;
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
  JWT_SECRET: 'la-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;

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

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const R = {
    learning: await load('@/app/api/admin/analytics/learning/route'),
    scope: await load('@/app/api/admin/analytics/faculty-scope/route'),
  };
  const pw = await hashPassword('Analytics-Test-2026x');
  const stamp = Date.now().toString(36);
  const mk = (n, role = 'STUDENT', adminRole, email) => AuthDb.createUser({ fullName: `${n} ${stamp}`, email: email || `${n}-${stamp}@test.invalid`, passwordHash: pw, role, adminRole, isActive: true });
  const U = {
    sa: mk('super', 'ADMIN', 'SUPER_ADMIN'), acad: mk('academic', 'ADMIN', 'ACADEMIC_MANAGER'), support: mk('support', 'ADMIN', 'STUDENT_SUPPORT'),
    fin: mk('finance', 'ADMIN', 'FINANCE_MANAGER'), content: mk('content', 'ADMIN', 'CONTENT_MANAGER'),
    fac: mk('faculty', 'FACULTY'), fac2: mk('faculty2', 'FACULTY'),
    s1: mk('Alice'), s2: mk('Bob'), s3: mk('=cmd|calc'), lonely: mk('notenrolled'),
    testId: mk('designated', 'STUDENT', undefined, 'test.student@10qchallenge.in'),
  };
  const tok = {};
  for (const [k, u] of Object.entries(U)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;

  // ---- fixtures (sandbox PGlite + temp JSON store only)
  const db = await getCommerceDb();
  const enrol = (uid, cid) => db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata) VALUES (NULL, $1, $2, 'UNVERIFIED_HISTORICAL', 'LEGACY_MIGRATION', 'ACTIVE', '{"sandboxFixture":true}'::jsonb)`, [uid, String(cid)]);
  await enrol(U.s1.id, 1); await enrol(U.s1.id, 2); await enrol(U.s2.id, 2); await enrol(U.s3.id, 2); await enrol(U.testId.id, 2);
  const ev = (uid, cid, type, daysAgo) => db.query(`INSERT INTO learning.student_learning_events (user_id, course_id, event_type, content_type, content_identifier, event_at, idempotency_key, metadata) VALUES ($1, $2, $3, 'VIDEO', '4', NOW() - ($4 || ' days')::interval, $5, '{}'::jsonb)`, [uid, cid, type, String(daysAgo), `la-${uid}-${cid}-${type}-${daysAgo}-${stamp}`]);
  await ev(U.s1.id, 1, 'VIDEO_STARTED', 1); await ev(U.s2.id, 2, 'VIDEO_STARTED', 60); await ev(U.testId.id, 2, 'VIDEO_STARTED', 1);
  // a watch-ledger row must never be counted as activity
  await db.query(`INSERT INTO learning.student_learning_events (user_id, course_id, event_type, content_type, content_identifier, event_at, idempotency_key, metadata) VALUES ($1, 2, 'VIDEO_STARTED', 'VIDEO', '9', NOW(), $2, '{"kind":"WATCH_LEDGER","intervals":[]}'::jsonb)`, [U.s3.id, `vwatch:${U.s3.id}:9`]);
  await db.query(`INSERT INTO learning.student_content_progress (user_id, course_id, content_type, content_identifier, status, completed_at) VALUES ($1, 1, 'VIDEO', '4', 'COMPLETED', NOW()), ($2, 2, 'VIDEO', '5', 'IN_PROGRESS', NULL)`, [U.s1.id, U.s2.id]);
  const doubt = (uid, cid, status) => db.query(`INSERT INTO learning.student_doubts (student_id, student_name, course_id, course_title, subject_id, title, description, status) VALUES ($1, 'x', $2, 'c', 1, $3, 'd', $4)`, [uid, cid, `Doubt ${status}`, status]);
  await doubt(U.s1.id, 1, 'OPEN'); await doubt(U.s2.id, 2, 'ASSIGNED'); await doubt(U.s2.id, 2, 'RESOLVED'); await doubt(U.testId.id, 2, 'OPEN');
  const attempt = (id, uid, daysAgo, score, details) => ({
    id, studentId: uid, studentEmail: null, paperId: 1, paperTitle: 'Sandbox paper', examTag: 'JEE', status: 'COMPLETED',
    startedAt: new Date(Date.now() - daysAgo * 86400000).toISOString(), submittedAt: new Date(Date.now() - daysAgo * 86400000 + 600000).toISOString(),
    questionSnapshots: { 101: { subjectId: 1, chapterId: 11 }, 102: { subjectId: 2, chapterId: 21 } },
    result: { finalScore: score, maximumMarks: 100, accuracy: 50, questionDetails: details },
  });
  fs.writeFileSync(path.join(store, 'test-attempts.json'), JSON.stringify([
    attempt(9001, U.s1.id, 2, 80, [{ questionId: 101, evaluationStatus: 'CORRECT' }, { questionId: 102, evaluationStatus: 'INCORRECT' }]),
    attempt(9002, U.s2.id, 3, 30, [{ questionId: 101, evaluationStatus: 'INCORRECT' }, { questionId: 102, evaluationStatus: 'UNATTEMPTED' }]),
    attempt(9003, U.testId.id, 1, 100, [{ questionId: 101, evaluationStatus: 'CORRECT' }]),
  ], null, 2));

  const call = async (handler, url, { method = 'GET', body, token } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }));
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text, headers: res.headers };
  };
  const get = (who, qs) => call(R.learning.GET, `/api/admin/analytics/learning?${qs}`, { token: who ? tok[who] : undefined });

  console.log('\nA. Role-based access');
  await test('Super Admin, Academic Manager and Student Support can read the overview (200)', async () => {
    for (const w of ['sa', 'acad', 'support']) { const r = await get(w, 'view=overview'); assert(r.status === 200 && r.body.success, `${w} ${r.status} ${r.text.slice(0, 160)}`); }
  });
  await test('Finance Manager is refused every view and CSV (403) — no student-learning access', async () => {
    for (const qs of ['view=overview', 'view=courses', 'view=students', `view=student&studentId=${U.s1.id}`, 'view=students&format=csv', 'view=courses&format=csv', '']) {
      const r = await get('fin', qs); assert(r.status === 403, `${qs} -> ${r.status}`);
    }
    // Phase 3.20: the refusal goes through the standard admin gate and is audit-logged
    const denied = AuthDb.getDb().prepare(`SELECT COUNT(*) c FROM admin_activity_logs WHERE userId = ? AND action = 'PERMISSION_DENIED'`).get(U.fin.id).c;
    assert(denied >= 7, `PERMISSION_DENIED entries for the finance manager: ${denied}`);
  });
  await test('Content Manager, a student and an anonymous caller are refused', async () => {
    assert((await get('content', 'view=overview')).status === 403, 'content');
    assert((await get('s1', 'view=overview')).status === 403, 'student');
    const a = await get(null, 'view=overview'); assert(a.status === 401 || a.status === 403, `anon ${a.status}`);
  });
  await test('faculty-scope administration is Super Admin only', async () => {
    for (const w of ['acad', 'support', 'fin', 'fac']) { const r = await call(R.scope.GET, '/api/admin/analytics/faculty-scope', { token: tok[w] }); assert(r.status === 401 || r.status === 403, `${w} ${r.status}`); }
    const ok = await call(R.scope.GET, '/api/admin/analytics/faculty-scope', { token: tok.sa });
    assert(ok.status === 200 && ok.body.data.some((f) => f.facultyUserId === U.fac.id && f.courseIds.length === 0), ok.text.slice(0, 200));
  });

  console.log('\nB. Faculty scope');
  await test('faculty with no assigned courses sees no students and no courses', async () => {
    const o = await get('fac', 'view=overview');
    assert(o.status === 200 && o.body.data.totals.genuineEnrolledStudents === 0 && o.body.data.courseEngagement.length === 0, o.text.slice(0, 200));
    const s = await get('fac', 'view=students'); assert(s.status === 200 && s.body.data.total === 0, 'students');
  });
  await test('Super Admin assigns course 1; invalid assignments are refused', async () => {
    const bad = await call(R.scope.PUT, '/api/admin/analytics/faculty-scope', { method: 'PUT', token: tok.sa, body: { facultyUserId: U.s1.id, courseIds: [1] } });
    assert(bad.status === 400 || bad.status === 404, `non-faculty target ${bad.status}`);
    const bad2 = await call(R.scope.PUT, '/api/admin/analytics/faculty-scope', { method: 'PUT', token: tok.sa, body: { facultyUserId: U.fac.id, courseIds: [99999] } });
    assert(bad2.status === 400 || bad2.status === 404, `unknown course ${bad2.status}`);
    const byAcad = await call(R.scope.PUT, '/api/admin/analytics/faculty-scope', { method: 'PUT', token: tok.acad, body: { facultyUserId: U.fac.id, courseIds: [1, 2] } });
    assert(byAcad.status === 403, `academic manager ${byAcad.status}`);
    const ok = await call(R.scope.PUT, '/api/admin/analytics/faculty-scope', { method: 'PUT', token: tok.sa, body: { facultyUserId: U.fac.id, courseIds: [1] } });
    assert(ok.status === 200, `${ok.status} ${ok.text.slice(0, 160)}`);
  });
  await test('assigned faculty sees only course 1 and its learners', async () => {
    const c = await get('fac', 'view=courses');
    assert(c.status === 200 && c.body.data.rows.length === 1 && c.body.data.rows[0].courseId === 1, c.text.slice(0, 200));
    const s = await get('fac', 'view=students');
    assert(s.body.data.total === 1 && s.body.data.rows[0].studentId === U.s1.id, JSON.stringify(s.body.data.rows.map((r) => r.studentId)));
    assert(s.body.data.rows[0].enrolledCourses.every((x) => x.courseId === 1), 'other-course enrolments hidden');
  });
  await test('faculty cannot open a student outside the scope (404) or use the legacy payload (403); faculty2 still sees nothing', async () => {
    assert((await get('fac', `view=student&studentId=${U.s2.id}`)).status === 404, 'out-of-scope student');
    assert((await get('fac', `view=student&studentId=${U.s1.id}`)).status === 200, 'in-scope student');
    assert((await get('fac', '')).status === 403, 'legacy');
    assert((await get('fac2', 'view=students')).body.data.total === 0, 'faculty2');
  });

  console.log('\nC. Figures from records');
  let ov;
  await test('designated test identity and staff are excluded; counts match fixtures', async () => {
    ov = (await get('sa', 'view=overview')).body.data;
    const t = ov.totals;
    assert(ov.population.excludedTestIdentities >= 1, 'test identity reported as excluded');
    assert(t.genuineEnrolledStudents === 3, `enrolled ${t.genuineEnrolledStudents}`);
    assert(t.activeStudents === 1, `active (30 days, ledger rows ignored) ${t.activeStudents}`);
    assert(t.videosStarted === 2 && t.videosCompleted === 1 && t.videoCompletionRate === 50, JSON.stringify(t));
    assert(t.testParticipants === 2 && t.completedTests === 2 && t.averageTestScorePercent === 55, JSON.stringify(t));
    assert(t.unresolvedDoubts === 2, `unresolved ${t.unresolvedDoubts}`);
    assert(!ov.recentActivity.some((a) => a.studentId === U.testId.id || a.studentId === U.s3.id), 'no test identity / ledger row in recent activity');
  });
  await test('subject-wise and chapter-wise performance come from evaluated answers (unattempted ignored)', async () => {
    const s1 = ov.subjectWise.find((s) => s.subjectId === 1), s2 = ov.subjectWise.find((s) => s.subjectId === 2);
    assert(s1 && s1.attempted === 2 && s1.correct === 1 && s1.accuracy === 50, JSON.stringify(ov.subjectWise));
    assert(s2 && s2.attempted === 1 && s2.correct === 0, JSON.stringify(s2));
    assert(ov.chapterWise.find((c) => c.chapterId === 11).attempted === 2, 'chapter');
  });
  await test('per-course view: enrolled, active, videos, test participation and score distribution', async () => {
    const rows = (await get('sa', 'view=courses')).body.data.rows;
    const c1 = rows.find((r) => r.courseId === 1), c2 = rows.find((r) => r.courseId === 2);
    assert(c1.enrolledStudents === 1 && c1.activeLearners === 1 && c1.videosCompleted === 1, JSON.stringify(c1));
    assert(c2.enrolledStudents === 3 && c2.activeLearners === 0, JSON.stringify(c2));
    assert(c2.performanceDistribution['>=75%'] === 1 && c2.performanceDistribution['25-50%'] === 1, JSON.stringify(c2.performanceDistribution));
  });
  await test('per-student view: courses, test history, performance and unresolved doubts', async () => {
    const r = await get('support', `view=student&studentId=${U.s2.id}`);
    const d = r.body.data;
    assert(r.status === 200 && d.courseProgress.length === 1 && d.testHistory.length === 1 && d.testHistory[0].score === 30, r.text.slice(0, 200));
    assert(d.unresolvedDoubtList.length === 1 && d.unresolvedDoubtList[0].status === 'ASSIGNED', 'resolved doubt not listed');
  });
  await test('the designated test identity and a non-enrolled account are not viewable (404)', async () => {
    assert((await get('sa', `view=student&studentId=${U.testId.id}`)).status === 404, 'test identity');
    assert((await get('sa', `view=student&studentId=${U.lonely.id}`)).status === 404, 'not enrolled');
    assert((await get('sa', `view=student&studentId=${U.acad.id}`)).status === 404, 'staff');
  });

  console.log('\nD. Filters, pagination, CSV');
  await test('date filter: a wider range counts the older activity; exam filter narrows courses', async () => {
    const wide = (await get('sa', `view=overview&from=${new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)}`)).body.data;
    assert(wide.totals.activeStudents === 2, `wide ${wide.totals.activeStudents}`);
    const jee = (await get('sa', 'view=courses&exam=JEE')).body.data.rows;
    assert(jee.length === 1 && jee[0].courseId === 2, JSON.stringify(jee.map((r) => r.courseId)));
    const c1 = (await get('sa', 'view=students&courseId=1')).body.data;
    assert(c1.total === 1, `course filter ${c1.total}`);
    const subj = (await get('sa', 'view=overview&subjectId=2')).body.data;
    assert(subj.subjectWise.length === 1 && subj.subjectWise[0].subjectId === 2, 'subject filter');
  });
  await test('pagination and search', async () => {
    const p1 = (await get('sa', 'view=students&pageSize=2&page=1')).body.data, p2 = (await get('sa', 'view=students&pageSize=2&page=2')).body.data;
    assert(p1.total === 3 && p1.pages === 2 && p1.rows.length === 2 && p2.rows.length === 1, JSON.stringify({ t: p1.total, p: p1.pages }));
    assert(!p1.rows.some((r) => p2.rows.some((x) => x.studentId === r.studentId)), 'no overlap');
    const q = (await get('sa', 'view=students&q=alice')).body.data; assert(q.total === 1 && q.rows[0].studentId === U.s1.id, 'search');
    assert(!(await get('sa', 'view=students')).body.data.allRows, 'allRows not leaked in JSON');
  });
  await test('CSV: same rows as the interface, formula cells escaped, test identity absent, audited', async () => {
    const r = await get('acad', 'view=students&format=csv');
    assert(r.status === 200 && /text\/csv/.test(r.headers.get('content-type')), `${r.status}`);
    const lines = r.text.trim().split(/\r?\n/);
    assert(lines.length === 1 + 3, `rows ${lines.length - 1}`);
    assert(r.text.includes("'=cmd|calc"), 'formula escaped');
    assert(!r.text.includes('test.student@10qchallenge.in'), 'test identity absent');
    const fc = await get('fac', 'view=students&format=csv');
    assert(fc.status === 200 && fc.text.trim().split(/\r?\n/).length === 2, 'faculty CSV limited to scope');
    const logs = AuthDb.getDb().prepare(`SELECT action FROM admin_activity_logs WHERE action IN ('EXPORT_LEARNING_ANALYTICS', 'VIEW_STUDENT_LEARNING_RECORD')`).all();
    assert(logs.some((l) => l.action === 'EXPORT_LEARNING_ANALYTICS') && logs.some((l) => l.action === 'VIEW_STUDENT_LEARNING_RECORD'), JSON.stringify(logs).slice(0, 200));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
