#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — regression test: Course -> Test Series -> Question relationship
//
//   node scripts/test-question-test-series-relationship.js
//
// Runs against a NEW temporary data store (outside the repository), initialised from the release
// catalogue with the production tool scripts/init-content-store.js. Never touches data/, frontend/data/
// or any real store. Covers: the one-time migration (dry run, in-progress refusal, confirm, idempotent
// re-run, version snapshot for papers with attempts), and every relationship rule of
// lib/db/question-series.ts and lib/db/test-series.ts. Persistence is re-checked from disk in a
// separate Node process.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-qs-'));
const STORE = path.join(ROOT, 'store');
fs.mkdirSync(STORE);

let passed = 0; let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e && e.message}`); }
}
const env = { ...process.env, NODE_ENV: 'development', DATA_STORE_DIR: STORE };
function node(args) { return spawnSync(process.execPath, args, { encoding: 'utf8', env, cwd: ROOT }); }
function migrate(extra = []) {
  const r = node([path.join(REPO, 'scripts', 'migrate-question-test-series.js'), '--operator', 'regression test', ...extra]);
  let json = null; try { json = JSON.parse(r.stdout); } catch {}
  return { status: r.status, json, raw: r.stdout + r.stderr };
}
const storeFile = (f) => path.join(STORE, 'data', f);
const readStore = (f) => JSON.parse(fs.readFileSync(storeFile(f), 'utf8'));

(async () => {
  // ---- Fresh store from the release catalogue (production initialisation tool) ----
  const init = node([path.join(REPO, 'scripts', 'init-content-store.js'), '--source', path.join(REPO, 'data'), '--target', STORE, '--operator', 'qs regression', '--confirm']);
  if (init.status !== 0) { console.log(init.stdout, init.stderr); process.exit(1); }
  const before = { q: readStore('questions.json'), t: readStore('test-series.json') };

  // ===================== MIGRATION =====================
  await test('M1 dry run: plan maps BITSAT->course 1, JEE Main->course 2, COMEDK unassigned; writes nothing', async () => {
    const r = migrate();
    assert.strictEqual(r.status, 0, r.raw);
    assert.strictEqual(r.json.status, 'DRY_RUN_OK');
    const ca = r.json.plan.courseAssignments;
    for (const id of [1, 2, 6, 8, 10, 11]) assert.strictEqual(ca.find((c) => c.seriesId === id).courseId, 1, `series ${id}`);
    assert.strictEqual(ca.find((c) => c.seriesId === 3).courseId, 2);
    assert.deepStrictEqual(r.json.plan.seriesLeftWithoutCourse.map((s) => s.seriesId), [4]);
    assert.deepStrictEqual(readStore('questions.json'), before.q);
    assert.deepStrictEqual(readStore('test-series.json'), before.t);
  });

  fs.writeFileSync(storeFile('test-attempts.json'), JSON.stringify([{ id: 'att_qs_1', paperId: 2, userId: 999, status: 'IN_PROGRESS', version: 1, responses: {} }]));
  await test('M2 refuses while an affected paper has an IN_PROGRESS attempt (nothing written)', async () => {
    const r = migrate(['--confirm']);
    assert.strictEqual(r.status, 2, r.raw);
    assert.match(r.json.reason, /IN_PROGRESS/);
    assert.deepStrictEqual(readStore('questions.json'), before.q);
  });
  fs.writeFileSync(storeFile('test-attempts.json'), JSON.stringify([{ id: 'att_qs_1', paperId: 2, userId: 999, status: 'COMPLETED', version: 1, responses: {} }]));

  let applied;
  await test('M3 confirm: one series per question, copies keep content and position, nothing deleted', async () => {
    const r = migrate(['--confirm']);
    assert.strictEqual(r.status, 0, r.raw);
    assert.strictEqual(r.json.status, 'APPLIED', JSON.stringify(r.json.integrity));
    applied = r.json;
    const qs = readStore('questions.json'); const ts = readStore('test-series.json');
    for (const q of before.q) assert.ok(qs.find((x) => x.id === q.id), `original question ${q.id} kept`);
    for (const t of before.t) {
      const now = ts.find((x) => x.id === t.id);
      assert.strictEqual((now.questionIds || []).length, (t.questionIds || []).length, `series ${t.id} keeps its question count`);
      (now.questionIds || []).forEach((qid, i) => {
        const q = qs.find((x) => x.id === qid);
        assert.strictEqual(q.testSeriesId, t.id, `question ${qid} belongs to series ${t.id}`);
        const orig = before.q.find((x) => x.id === t.questionIds[i]);
        for (const k of ['questionType', 'questionContent', 'optionA', 'optionB', 'optionC', 'optionD', 'correctOption', 'rangeFrom', 'rangeTo', 'tolerance', 'explanation', 'subjectId', 'chapterId', 'difficulty']) {
          assert.deepStrictEqual(q[k], orig[k], `series ${t.id} position ${i} field ${k}`);
        }
      });
    }
    assert.ok(qs.every((q) => q.courseId === undefined), 'no question stores a course');
    assert.strictEqual(ts.find((t) => t.id === 4).courseId, undefined, 'COMEDK left without a course');
  });

  await test('M4 paper with a student attempt got an immutable version snapshot of its old list', async () => {
    const t2 = readStore('test-series.json').find((t) => t.id === 2);
    const old = before.t.find((t) => t.id === 2);
    assert.strictEqual(t2.version, (old.version || 1) + 1);
    const snap = t2.versions[t2.versions.length - 1];
    assert.strictEqual(snap.version, old.version || 1);
    assert.deepStrictEqual(snap.questionIds, old.questionIds);
    assert.ok(snap.questionSnapshots && Object.keys(snap.questionSnapshots).length === old.questionIds.length, 'question content captured');
    const t3 = readStore('test-series.json').find((t) => t.id === 3);
    const old3 = before.t.find((t) => t.id === 3);
    assert.strictEqual((t3.versions || []).length, (old3.versions || []).length, 'paper without attempts: no snapshot needed');
  });

  await test('M5 re-run is a no-op (ALREADY_MIGRATED)', async () => {
    const snap = fs.readFileSync(storeFile('questions.json'), 'utf8');
    const r = migrate(['--confirm']);
    assert.strictEqual(r.status, 0, r.raw);
    assert.strictEqual(r.json.status, 'ALREADY_MIGRATED');
    assert.strictEqual(fs.readFileSync(storeFile('questions.json'), 'utf8'), snap);
  });

  // ===================== RELATIONSHIP RULES (application code) =====================
  process.env.DATA_STORE_DIR = STORE; process.env.NODE_ENV = 'development';
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true, moduleCache: true });
  const T = await jiti.import(path.join(FRONTEND, 'lib/db/test-series.ts'));
  const Q = await jiti.import(path.join(FRONTEND, 'lib/db/questions.ts'));
  const R = await jiti.import(path.join(FRONTEND, 'lib/db/question-series.ts'));
  const U = 'Regression Admin';
  const qCount = () => Q.readQuestionsFromDb().length;
  const series = (id) => T.getTestSeriesById(id);
  const objective = (extra) => ({ questionType: 'objective', subjectId: 1, chapterId: 5, questionContent: 'Regression objective: a body moves with constant velocity. Net force?', optionA: 'Zero', optionB: 'Constant', optionC: 'Increasing', optionD: 'Decreasing', correctOption: 'A', explanation: 'Newton 1.', difficulty: 'Low', ...extra });
  const numerical = (extra) => ({ questionType: 'numerical', subjectId: 1, chapterId: 5, questionContent: 'Regression numerical: F = 10 N, m = 2 kg. a in m/s^2?', rangeFrom: '5', rangeTo: '5', tolerance: '0.01', explanation: 'a = F/m.', difficulty: 'Medium', ...extra });

  let A, B, C;
  // Final LMS rule: no course = an Independent series (sold on its own); it needs its own price to be published.
  await test('S1 test series course rules (unknown / archived refused; no course = independent, priced to publish)', async () => {
    assert.match((await T.createTestSeries({ title: 'No course published free', durationMinutes: 60, status: 'Published', price: 0 }, U)).error, /needs a price|question/);
    assert.match((await T.createTestSeries({ title: 'Bad course', durationMinutes: 60, status: 'Draft', courseId: 9999 }, U)).error, /does not exist/);
    assert.match((await T.createTestSeries({ title: 'Archived', durationMinutes: 60, status: 'Draft', courseId: 1 }, U)).error, /archived/);
    assert.match((await T.createTestSeries({ title: 'With qs', durationMinutes: 60, status: 'Draft', courseId: 2, questionIds: [1] }, U)).error, /Question Management/);
  });
  await test('S2 one course can have several test series', async () => {
    A = (await T.createTestSeries({ title: 'QS Physics Practice', examTag: 'JEE Main', durationMinutes: 60, status: 'Draft', courseId: 2 }, U)).testSeries;
    B = (await T.createTestSeries({ title: 'QS Chemistry Practice', examTag: 'JEE Main', durationMinutes: 60, status: 'Draft', courseId: 2 }, U)).testSeries;
    C = (await T.createTestSeries({ title: 'QS Maths Practice', examTag: 'JEE Main', durationMinutes: 60, status: 'Draft', courseId: 2 }, U)).testSeries;
    assert.ok(A && B && C);
    assert.strictEqual(T.readTestSeriesFromDb().filter((t) => t.courseId === 2).length, 4); // JEE mock 3 + 3 new
  });

  let q1, q2;
  await test('Q1 create Objective question in a test series', async () => {
    const r = await R.createQuestionInSeries(objective({ testSeriesId: A.id, courseId: 1 }), U);
    assert.ok(r.success, r.error); q1 = r.question;
    assert.strictEqual(q1.testSeriesId, A.id);
    assert.strictEqual(q1.courseId, undefined, 'payload courseId ignored, nothing stored');
    assert.deepStrictEqual(series(A.id).questionIds, [q1.id]);
  });
  await test('Q2 create Numerical question in a test series', async () => {
    const r = await R.createQuestionInSeries(numerical({ testSeriesId: B.id }), U);
    assert.ok(r.success, r.error); q2 = r.question;
    assert.deepStrictEqual(series(B.id).questionIds, [q2.id]);
  });
  await test('Q3 refused: no series / unknown series / archived series (nothing written)', async () => {
    const n = qCount();
    assert.match((await R.createQuestionInSeries(objective({}), U)).error, /Test Series is required/);
    assert.match((await R.createQuestionInSeries(objective({ testSeriesId: 98765 }), U)).error, /does not exist/);
    await T.updateTestSeries(C.id, { status: 'Archived' }, U);
    assert.match((await R.createQuestionInSeries(objective({ testSeriesId: C.id }), U)).error, /archived/);
    await T.updateTestSeries(C.id, { status: 'Draft' }, U);
    assert.match((await R.createQuestionInSeries(objective({ testSeriesId: A.id, chapterId: 1 }), U)).error, /does not belong to course/);
    assert.strictEqual(qCount(), n);
  });
  await test('Q4 listing shows each question under its series with the course DERIVED through the series', async () => {
    const rows = R.getAdminQuestionsWithSeries({ testSeriesId: A.id });
    assert.deepStrictEqual(rows.map((r) => r.id), [q1.id]);
    assert.strictEqual(rows[0].testSeriesTitle, 'QS Physics Practice');
    assert.strictEqual(rows[0].courseId, 2);
    assert.ok(rows[0].courseTitle);
    assert.strictEqual(rows[0].relationshipIssue, undefined);
    const byCourse = R.getAdminQuestionsWithSeries({ courseId: 2 }).map((r) => r.id);
    assert.ok(byCourse.includes(q1.id) && byCourse.includes(q2.id));
  });
  await test('E1 editing content only keeps the series link and every other field', async () => {
    const r = await R.updateQuestionWithSeries(q1.id, { questionContent: 'Regression objective (edited): net force at constant velocity?' }, U);
    assert.ok(r.success, r.error);
    const q = Q.getQuestionById(q1.id);
    assert.strictEqual(q.testSeriesId, A.id);
    assert.strictEqual(q.optionA, 'Zero'); assert.strictEqual(q.correctOption, 'A'); assert.strictEqual(q.explanation, 'Newton 1.');
    assert.deepStrictEqual(series(A.id).questionIds, [q1.id]);
  });
  await test('E2 changing the test series moves the question: no duplicate record, no double link', async () => {
    const n = qCount();
    const r = await R.updateQuestionWithSeries(q1.id, { testSeriesId: B.id }, U);
    assert.ok(r.success && r.moved, r.error);
    assert.strictEqual(qCount(), n);
    assert.deepStrictEqual(series(A.id).questionIds, []);
    assert.deepStrictEqual(series(B.id).questionIds, [q2.id, q1.id]);
    assert.strictEqual(Q.getQuestionById(q1.id).testSeriesId, B.id);
    assert.strictEqual(Q.getQuestionById(q1.id).explanation, 'Newton 1.');
  });
  await test('E3 invalid moves are refused and change nothing (unknown series / chapter of another course)', async () => {
    const snapQ = JSON.stringify(Q.readQuestionsFromDb()); const snapT = JSON.stringify(T.readTestSeriesFromDb());
    assert.match((await R.updateQuestionWithSeries(q1.id, { testSeriesId: 98765 }, U)).error, /does not exist/);
    // Series 1 belongs to course 1; q1's chapter 5 belongs to course 2.
    assert.match((await R.updateQuestionWithSeries(q1.id, { testSeriesId: 1 }, U)).error, /does not belong to course/);
    assert.match((await R.updateQuestionWithSeries(q1.id, { testSeriesId: 'abc' }, U)).error, /valid test series/);
    assert.strictEqual(JSON.stringify(Q.readQuestionsFromDb()), snapQ);
    assert.strictEqual(JSON.stringify(T.readTestSeriesFromDb()), snapT);
  });
  await test('E4 a published paper never loses its last question', async () => {
    await R.createQuestionInSeries(objective({ testSeriesId: C.id, questionContent: 'Regression only question of C' }), U);
    const only = series(C.id).questionIds[0];
    const pub = await T.updateTestSeries(C.id, { status: 'Published' }, U);
    assert.ok(pub.success, pub.error);
    const r = await R.updateQuestionWithSeries(only, { testSeriesId: A.id }, U);
    assert.match(r.error, /published and this is its only question/);
    assert.deepStrictEqual(series(C.id).questionIds, [only]);
  });
  await test('P1 paper question screen: reorder allowed; removing or adopting another series\' question refused', async () => {
    assert.ok((await R.setTestSeriesQuestionOrder(B.id, [q1.id, q2.id], {}, U)).success);
    assert.deepStrictEqual(series(B.id).questionIds, [q1.id, q2.id]);
    assert.match((await R.setTestSeriesQuestionOrder(B.id, [q1.id], {}, U)).error, /Every question must belong/);
    const other = series(C.id).questionIds[0];
    assert.match((await R.setTestSeriesQuestionOrder(B.id, [q1.id, q2.id, other], {}, U)).error, /belongs to test series/);
  });
  await test('P2 generic test-series edit cannot change the question list; independent COMEDK stays editable without a course', async () => {
    assert.match((await T.updateTestSeries(B.id, { questionIds: [q2.id] }, U)).error, /Question Management/);
    const comedk = await T.updateTestSeries(4, { title: 'COMEDK renamed' }, U);
    assert.ok(comedk.success, comedk.error);
    assert.ok(!('courseId' in series(4)), 'independent series record not given a course field by an edit');
    const ok = await T.updateTestSeries(B.id, { title: 'QS Chemistry Practice (edited)' }, U);
    assert.ok(ok.success, ok.error);
    assert.deepStrictEqual(series(B.id).questionIds, [q1.id, q2.id], 'list unchanged by a normal edit');
    assert.strictEqual(series(B.id).courseId, 2);
  });
  await test('P3 a test series that still has questions cannot be deleted', async () => {
    assert.match((await T.deleteTestSeries(B.id)).error, /still has 2 question/);
    assert.ok((await T.deleteTestSeries(A.id)).success, 'empty series can be deleted');
  });
  await test('I1 integrity: every link consistent, no stored course on any question', async () => {
    const i = R.checkQuestionSeriesIntegrity();
    assert.ok(i.ok, JSON.stringify(i));
    assert.deepStrictEqual(i.seriesWithoutCourse, [4]);
  });
  await test('I2 persistence: a separate process reading the store sees the same relationships', async () => {
    const r = spawnSync(process.execPath, ['-e', `const q=require(${JSON.stringify(storeFile('questions.json'))});const t=require(${JSON.stringify(storeFile('test-series.json'))});const b=t.find(x=>x.id===${B.id});console.log(JSON.stringify({b:b.questionIds,q1:q.find(x=>x.id===${q1.id}).testSeriesId,q2:q.find(x=>x.id===${q2.id}).testSeriesId,course:b.courseId}))`], { encoding: 'utf8' });
    assert.deepStrictEqual(JSON.parse(r.stdout), { b: [q1.id, q2.id], q1: B.id, q2: B.id, course: 2 });
  });

  console.log(`\n${passed} passed, ${failed} failed  (temporary store: ${STORE})`);
  if (!failed) fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
