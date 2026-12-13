#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.19: student dashboard regression on ISOLATED, GENERATED fixtures
//
// Replaces, for regression purposes, the parts of test-student-dashboard-feature08.js that assert
// facts about the protected historical attempts store (13 attempts, 6/15) — those cannot run in
// isolation without copying real attempts, which is prohibited. Every attempt here is created
// through the real start / answer / submit routes; every enrolment is a sandbox fixture.
//   1 no attempts, no enrolments (zero state)       4 completed course (all topics completed)
//   2 attempts (one completed, one in progress)     5 designated test identity (own data only)
//   3 incomplete course (continue-learning target)  6 quarantined-record owner (history kept,
//                                                      never visible to anyone else); IDOR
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-dash319-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, DS_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.DS_TEST_PARENT;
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
  JWT_SECRET: 'ds-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;

// Sandbox fixture (temp copy only): paper 1 made free in the sandbox so no purchase is needed
// (5 questions, 180 minutes). Purchase enforcement itself is covered by the purchase suite.
const FREE = 1;
{
  const tf = path.join(store, 'test-series.json');
  const ts = JSON.parse(fs.readFileSync(tf, 'utf8'));
  const p = ts.find((x) => x.id === FREE); p.price = 0; p.isFree = true; p.courseId = null; p.status = 'Published'; delete p.endDate; delete p.startDate; delete p.maxAttempts;
  fs.writeFileSync(tf, JSON.stringify(ts, null, 2));
}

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
  const store_ = await load('@/lib/db/test-attempts');
  const R = {
    dash: await load('@/app/api/student/dashboard/route'),
    start: await load('@/app/api/student/tests/[paperId]/start/route'),
    answers: await load('@/app/api/student/tests/attempts/[attemptId]/answers/route'),
    submit: await load('@/app/api/student/tests/attempts/[attemptId]/submit/route'),
    topics: await load('@/app/api/student/progress/topics/route'),
    classroom: await load('@/app/api/student/classroom/[courseId]/route'),
  };
  const pw = await hashPassword('Dashboard-Isolated-2026x');
  const stamp = Date.now().toString(36);
  const mk = (n, email) => AuthDb.createUser({ fullName: `Student ${n}`, email: email || `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
  const U = { zero: mk('zero'), tester: mk('tester'), learner: mk('learner'), finisher: mk('finisher'), designated: mk('designated', 'test.student@10qchallenge.in'), quarantined: mk('quarantined') };
  const tok = {};
  for (const [k, u] of Object.entries(U)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
  const call = async (handler, url, { method = 'GET', body, token, params } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), params ? { params: Promise.resolve(params) } : undefined);
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const dash = async (who) => { const r = await call(R.dash.GET, '/api/student/dashboard', { token: tok[who] }); assert(r.status === 200, `dashboard ${who} ${r.status} ${r.text.slice(0, 160)}`); return r.body.data; };
  const db = await getCommerceDb();
  const enrol = (uid, cid, extra = {}) => db.query(`INSERT INTO commerce.enrollments (id, order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata) VALUES (COALESCE($4::uuid, gen_random_uuid()), NULL, $1, $2, 'UNVERIFIED_HISTORICAL', 'LEGACY_MIGRATION', $3, '{"sandboxFixture":true}'::jsonb)`, [uid, String(cid), extra.state || 'ACTIVE', extra.id || null]);
  await enrol(U.learner.id, 2); await enrol(U.finisher.id, 2); await enrol(U.designated.id, 2);
  await enrol(U.quarantined.id, 1, { id: '36ed087a-f55c-47e2-b103-2dea5cb87051' }); // same record id as the policy's quarantined enrolment

  // generated attempts through the real routes
  const start = (who) => call(R.start.POST, `/api/student/tests/${FREE}/start`, { method: 'POST', token: tok[who], params: { paperId: String(FREE) } });
  const idOf = (r) => r.body.data?.attempt?.id || r.body.attempt?.id || r.body.data?.id;
  const answerAll = async (who, id, pick) => {
    const rec = store_.getAttemptById(id);
    for (const q of Object.values(rec.questionSnapshots)) {
      const b = { questionId: q.id, questionType: q.questionType, selectedOption: q.questionType === 'objective' ? pick(q) : null, numericalValue: q.questionType === 'numerical' ? '1' : null, isMarkedForReview: false };
      const r = await call(R.answers.POST, `/api/student/tests/attempts/${id}/answers`, { method: 'POST', token: tok[who], params: { attemptId: id }, body: b });
      assert(r.status === 200, `answer ${r.status} ${r.text.slice(0, 120)}`);
    }
  };
  const submit = (who, id) => call(R.submit.POST, `/api/student/tests/attempts/${id}/submit`, { method: 'POST', token: tok[who], params: { attemptId: id }, body: {} });

  await test('1 zero state: no enrolments, no attempts, no continue-learning, no leakage', async () => {
    const d = await dash('zero');
    assert(d.overview.enrolledCoursesCount === 0 && d.overview.completedTestsCount === 0 && d.continueLearning === null, JSON.stringify(d.overview));
    assert(d.testAnalytics.completedCount === 0 && d.testAnalytics.inProgressCount === 0 && d.testAnalytics.latestScore === null && d.testAnalytics.scoreTrend.length === 0, 'tests');
    assert(Array.isArray(d.recentActivity) && d.recentActivity.length === 0, 'activity');
    assert(Array.isArray(d.upcomingTests) && d.upcomingTests.some((t) => t.paperId === FREE && t.studentStatus === 'AVAILABLE'), 'published tests listed as available');
  });
  let completedId, scoreSeen;
  await test('2 with attempts: one completed (score / accuracy / subject breakdown from the evaluated result) and one in progress', async () => {
    const s1 = await start('tester'); completedId = idOf(s1);
    assert([200, 201].includes(s1.status) && completedId, `start ${s1.status} ${s1.text.slice(0, 160)}`);
    await answerAll('tester', completedId, () => 'A');
    const sub = await submit('tester', completedId);
    assert(sub.status === 200, `submit ${sub.status} ${sub.text.slice(0, 160)}`);
    const rec = store_.getAttemptById(completedId);
    assert(rec.status === 'COMPLETED' && rec.result, 'completed with result');
    const s2 = await start('tester');
    const ip = idOf(s2);
    assert(ip && ip !== completedId, `second attempt ${s2.status} ${s2.text.slice(0, 160)}`);
    const d = await dash('tester');
    const ta = d.testAnalytics;
    assert(ta.completedCount === 1 && ta.inProgressCount === 1, JSON.stringify({ c: ta.completedCount, i: ta.inProgressCount }));
    assert(ta.latestScore && ta.latestScore.finalScore === rec.result.finalScore && ta.latestScore.maximumMarks === rec.result.maximumMarks, JSON.stringify(ta.latestScore));
    assert(ta.bestScore && ta.bestScore.finalScore === rec.result.finalScore && ta.scoreTrend.length === 1, 'best / trend');
    const attempted = rec.result.questionDetails.filter((q) => q.evaluationStatus !== 'UNATTEMPTED').length;
    const perSubject = ta.subjectWisePerformance.reduce((t, s) => t + s.questionsAttempted, 0);
    assert(ta.subjectWisePerformance.length > 0 && perSubject === attempted, `subject breakdown ${perSubject} vs ${attempted}`);
    assert(d.upcomingTests.find((t) => t.paperId === FREE).studentStatus === 'IN_PROGRESS', 'paper status reflects the open attempt');
    scoreSeen = rec.result.finalScore;
  });
  let course2Topics = [];
  await test('3 incomplete course: continue-learning resolves to the enrolled course with progress < 100', async () => {
    const cl = await call(R.classroom.GET, '/api/student/classroom/2', { token: tok.learner, params: { courseId: '2' } });
    assert(cl.status === 200, `classroom ${cl.status} ${cl.text.slice(0, 160)}`);
    course2Topics = (cl.body.data.subjects || []).flatMap((sj) => sj.chapters || []).flatMap((c) => c.topics || []).map((t) => t.topicId);
    assert(course2Topics.length >= 2, `course 2 topics ${course2Topics.length}`);
    const t = await call(R.topics.POST, '/api/student/progress/topics', { method: 'POST', token: tok.learner, body: { courseId: 2, topicId: course2Topics[0], status: 'COMPLETED' } });
    assert(t.status === 200, `topic ${t.status} ${t.text.slice(0, 160)}`);
    const d = await dash('learner');
    assert(d.continueLearning && d.continueLearning.courseId === 2 && d.continueLearning.resumeUrl.includes('/student/courses/2'), JSON.stringify(d.continueLearning));
    assert(d.continueLearning.progressPercentage > 0 && d.continueLearning.progressPercentage < 100, `progress ${d.continueLearning.progressPercentage}`);
    assert(d.recentActivity.length > 0 && d.recentActivity.every((a, i, arr) => i === 0 || new Date(arr[i - 1].timestamp) >= new Date(a.timestamp)), 'activity sorted desc');
  });
  await test('4 completed course: every topic completed -> 100% and counted as completed', async () => {
    for (const id of course2Topics) {
      const t = await call(R.topics.POST, '/api/student/progress/topics', { method: 'POST', token: tok.finisher, body: { courseId: 2, topicId: id, status: 'COMPLETED' } });
      assert(t.status === 200, `topic ${id} ${t.status}`);
    }
    const d = await dash('finisher');
    const c = d.courses.enrolledCourses.find((x) => Number(x.courseId) === 2);
    assert(c && c.totalTopics === course2Topics.length && c.completedTopics === c.totalTopics && c.progressPercentage === 100, JSON.stringify(c).slice(0, 400));
    assert(d.overview.completedCoursesCount === undefined || d.overview.completedCoursesCount >= 1, JSON.stringify(d.overview));
  });
  await test('5 designated test identity: sees only its own data (dashboard is per-account; exclusion applies to analytics)', async () => {
    const d = await dash('designated');
    assert(d.student.email === 'test.student@10qchallenge.in' && d.overview.enrolledCoursesCount === 1 && d.testAnalytics.completedCount === 0, JSON.stringify(d.overview));
  });
  await test('6 quarantined-record owner: preserved history is shown to its owner only; others never see it', async () => {
    const d = await dash('quarantined');
    assert(d.overview.enrolledCoursesCount === 1 && d.courses.enrolledCourses.some((c) => Number(c.courseId) === 1), 'owner keeps preserved access history');
    for (const who of ['zero', 'tester', 'learner', 'designated']) {
      const o = await dash(who);
      assert(!o.courses.enrolledCourses.some((c) => Number(c.courseId) === 1), `${who} sees course 1`);
    }
  });
  await test('7 complimentary grant (Super Admin, NOT_APPLICABLE settlement) counts like the classroom gate; a revoked grant does not (Phase 3.20 fix)', async () => {
    const comp = AuthDb.createUser({ fullName: 'Student comp', email: `comp-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
    const rev = AuthDb.createUser({ fullName: 'Student comprev', email: `comprev-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
    tok.comp = (await session.createAuthSession(comp, '127.0.0.1', 't')).token;
    tok.comprev = (await session.createAuthSession(rev, '127.0.0.1', 't')).token;
    const grant = (uid, state) => db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata) VALUES (NULL, $1, '2', 'NOT_APPLICABLE', 'COMPLIMENTARY_GRANT', $2, '{"sandboxFixture":true}'::jsonb)`, [uid, state]);
    await grant(comp.id, 'ACTIVE'); await grant(rev.id, 'REVOKED');
    const cl = await call(R.classroom.GET, '/api/student/classroom/2', { token: tok.comp, params: { courseId: '2' } });
    assert(cl.status === 200, `classroom gate ${cl.status}`);
    const d = await dash('comp');
    assert(d.overview.enrolledCoursesCount === 1 && d.courses.enrolledCourses.some((c) => Number(c.courseId) === 2), 'complimentary course missing from dashboard: ' + JSON.stringify(d.overview));
    assert((await dash('comprev')).overview.enrolledCoursesCount === 0, 'revoked grant counted');
  });
  await test('IDOR: dashboards ignore client-supplied user ids; unauthenticated refused', async () => {
    const r = await call(R.dash.GET, `/api/student/dashboard?userId=${U.tester.id}`, { token: tok.zero });
    assert(r.status === 200 && r.body.data.student.id === U.zero.id && r.body.data.testAnalytics.completedCount === 0, 'own data only');
    const anon = await call(R.dash.GET, '/api/student/dashboard');
    assert(anon.status === 401, `anon ${anon.status}`);
    assert(scoreSeen !== undefined, 'fixture');
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
