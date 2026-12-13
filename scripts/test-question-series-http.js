#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Question ↔ Test Series relationship: HTTP / multi-session verification
//
//   ISOLATED_ENV_ROOT=<env from prepare-http-suite-env.js, migrated with migrate-question-test-series.js>
//   ISOLATED_PORT=<port of start-isolated-server.js>  node scripts/test-question-series-http.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) on loopback.
// Uses that environment's synthetic Super Admin; writes only to that environment's stores.
// Two independent cookie sessions (two "browsers") plus a third fresh session ("after refresh") verify
// that relationships live in the central store, not in a browser.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
const PORT = Number(process.env.ISOLATED_PORT || 3005);
if (!ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT is required'); process.exit(2); }
const rel = path.relative(REPO, ROOT);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] environment must be outside the repository'); process.exit(2); }
const marker = JSON.parse(fs.readFileSync(path.join(ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
if (marker.purpose !== 'isolated-http-suites') { console.error('[GUARD] not a registered isolated environment'); process.exit(2); }
const creds = JSON.parse(fs.readFileSync(path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts;
const BASE = `http://localhost:${PORT}`;

const storeDir = ['data', ''].map((s) => path.join(ROOT, 'data', s)).find((d) => fs.existsSync(path.join(d, 'questions.json')));
// Same candidate order as the application stores: <DATA_STORE_DIR>/data/<name>.json, then <DATA_STORE_DIR>/<name>.json.
const readStore = (name) => {
  const f = [path.join(ROOT, 'data', 'data', `${name}.json`), path.join(ROOT, 'data', `${name}.json`)].find((p) => fs.existsSync(p));
  return JSON.parse(fs.readFileSync(f, 'utf8'));
};

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body) {
    const headers = { Origin: BASE, cookie: this.cookieHeader() };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.csrf && method !== 'GET') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    this.absorb(res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text.slice(0, 200)}`);
    const c = await this.req('GET', '/api/auth/csrf');
    this.csrf = c.json.csrfToken;
    assert.ok(this.csrf, 'csrf token');
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS', title]); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL', title, e.message]); console.log(`FAIL ${id} ${title}\n     ${e.message}`); }
}

(async () => {
  const A = new Session('browser-A');
  const B = new Session('browser-B');
  await A.login(creds.admin);
  await B.login(creds.admin);

  const subjects = readStore('subjects');
  const chapters = readStore('chapters');
  const cs = readStore('course-subjects');
  // A (subject, chapter) valid for course 2 (JEE), and one valid for course 1 (BITSAT).
  const pickFor = (courseId) => {
    const subjIds = cs.filter((x) => Number(x.courseId) === courseId).map((x) => Number(x.subjectId));
    const ch = chapters.find((c) => Number(c.courseId) === courseId && subjIds.includes(Number(c.subjectId)));
    assert.ok(ch, `no chapter for course ${courseId}`);
    return { subjectId: Number(ch.subjectId), chapterId: Number(ch.id) };
  };
  const jee = pickFor(2);
  void subjects;

  let list0; let objId; let numId; let newSeriesId;
  const stamp = Date.now();

  await step('H1', 'listing: every question shows its test series and the course derived from it', async () => {
    const r = await A.req('GET', '/api/admin/questions');
    assert.strictEqual(r.status, 200, r.text.slice(0, 200));
    list0 = r.json;
    const qs = list0.questions || list0.data;
    assert.ok(Array.isArray(qs) && qs.length >= 23, 'questions listed');
    const ts = readStore('test-series');
    for (const q of qs) {
      assert.ok(q.testSeriesId, `question ${q.id} has a test series`);
      const s = ts.find((t) => t.id === q.testSeriesId);
      assert.ok(s, `series ${q.testSeriesId} exists`);
      assert.strictEqual(q.testSeriesTitle, s.title);
      assert.strictEqual(q.courseId ?? null, s.courseId ?? null, `question ${q.id}: course derived from series`);
    }
    const opts = list0.testSeries;
    assert.ok(Array.isArray(opts) && opts.length >= 8, 'test-series options returned');
    const comedk = opts.find((o) => o.id === 4);
    assert.ok(comedk && comedk.linkable === false && comedk.notLinkableReason, 'COMEDK series not linkable (no course)');
    assert.ok(opts.find((o) => o.id === 3).linkable, 'JEE series linkable');
  });

  await step('H2', 'create OBJECTIVE question with a test series (course derived, none stored)', async () => {
    const r = await A.req('POST', '/api/admin/questions', { questionType: 'objective', testSeriesId: 3, ...jee, questionContent: `HTTP verify objective ${stamp}`, optionA: '1', optionB: '2', optionC: '3', optionD: '4', correctOption: 'B', marks: 4, negativeMarks: 1, difficulty: 'Medium' });
    assert.ok([200, 201].includes(r.status), `${r.status} ${r.text.slice(0, 300)}`);
    const q = r.json.question || r.json.data;
    objId = q.id;
    assert.strictEqual(q.testSeriesId, 3);
    assert.ok(!('courseId' in q) || q.courseId === undefined, 'no stored courseId');
    assert.ok(readStore('test-series').find((t) => t.id === 3).questionIds.includes(objId), 'appended to series 3');
  });

  await step('H3', 'create NUMERICAL question with a test series', async () => {
    const r = await A.req('POST', '/api/admin/questions', { questionType: 'numerical', testSeriesId: 3, ...jee, questionContent: `HTTP verify numerical ${stamp}`, rangeFrom: 9.8, rangeTo: 9.82, tolerance: 0.01, marks: 4, negativeMarks: 0, difficulty: 'Low' });
    assert.ok([200, 201].includes(r.status), `${r.status} ${r.text.slice(0, 300)}`);
    const q = r.json.question || r.json.data;
    numId = q.id;
    assert.strictEqual(q.testSeriesId, 3);
    assert.strictEqual(q.questionType, 'numerical');
  });

  // Final LMS rule: a series without a course is an Independent series and can hold questions,
  // so "COMEDK" (independent) is no longer a refusal case here.
  await step('H4', 'create is refused without a test series / unknown series / courseId only', async () => {
    const before = fs.readFileSync(path.join(storeDir, 'questions.json'), 'utf8');
    const base = { questionType: 'objective', ...jee, questionContent: `HTTP refused ${stamp}`, optionA: 'a', optionB: 'b', optionC: 'c', optionD: 'd', correctOption: 'A' };
    for (const [label, extra, re] of [['none', {}, /Test Series is required/], ['courseId only', { courseId: 2 }, /Test Series is required/], ['unknown', { testSeriesId: 99999 }, /does not exist/]]) {
      const r = await A.req('POST', '/api/admin/questions', { ...base, ...extra });
      assert.strictEqual(r.status, 400, `${label}: ${r.status}`);
      assert.match(r.json.error, re, `${label}: ${r.json.error}`);
    }
    assert.strictEqual(fs.readFileSync(path.join(storeDir, 'questions.json'), 'utf8'), before, 'store unchanged by refusals');
  });

  await step('H5', 'second browser session sees both new questions with series + derived course', async () => {
    const r = await B.req('GET', '/api/admin/questions?testSeriesId=3');
    assert.strictEqual(r.status, 200);
    const qs = r.json.questions || r.json.data;
    for (const id of [objId, numId]) {
      const q = qs.find((x) => x.id === id);
      assert.ok(q, `B sees question ${id}`);
      assert.strictEqual(q.testSeriesId, 3);
      assert.strictEqual(q.courseId, 2);
      assert.ok(q.courseTitle, 'derived course title');
    }
    assert.ok(qs.every((q) => q.testSeriesId === 3), 'series filter applied');
  });

  await step('H6', 'test series course is validated (unknown course / unpriced independent publish refused); a new JEE series is created as Draft', async () => {
    // Final LMS rule: no course = Independent series; it must have its own price to be published.
    const bad = await B.req('POST', '/api/admin/test-series', { title: `Unknown course ${stamp}`, durationMinutes: 60, status: 'Draft', courseId: 999999 });
    assert.strictEqual(bad.status, 400);
    const unpriced = await B.req('POST', '/api/admin/test-series', { title: `No course ${stamp}`, durationMinutes: 60, status: 'Published', price: 0 });
    assert.strictEqual(unpriced.status, 400);
    const r = await B.req('POST', '/api/admin/test-series', { title: `HTTP verify JEE series ${stamp}`, durationMinutes: 60, status: 'Draft', courseId: 2, examTag: 'JEE Main' });
    assert.ok([200, 201].includes(r.status), `${r.status} ${r.text.slice(0, 300)}`);
    const s = r.json.testSeries || r.json.data;
    newSeriesId = s.id;
    assert.strictEqual(s.courseId, 2);
    const l = await A.req('GET', '/api/admin/test-series');
    const row = (l.json.testSeries || l.json.data).find((t) => t.id === newSeriesId);
    assert.ok(row && row.courseTitle, 'listed with course title in the other session');
  });

  await step('H7', 'browser B moves the numerical question to the new series: no duplicate, other fields preserved', async () => {
    const before = (await B.req('GET', `/api/admin/questions/${numId}`)).json;
    const r = await B.req('PUT', `/api/admin/questions/${numId}`, { testSeriesId: newSeriesId });
    assert.strictEqual(r.status, 200, `${r.status} ${r.text.slice(0, 300)}`);
    const ts = readStore('test-series');
    const holders = ts.filter((t) => (t.questionIds || []).includes(numId)).map((t) => t.id);
    assert.deepStrictEqual(holders, [newSeriesId], `listed only in the new series (was ${holders})`);
    const q = readStore('questions').find((x) => x.id === numId);
    assert.strictEqual(q.testSeriesId, newSeriesId);
    const prev = before.question || before.data || before;
    for (const f of ['questionType', 'questionContent', 'rangeFrom', 'rangeTo', 'tolerance', 'subjectId', 'chapterId', 'marks', 'difficulty']) {
      if (prev && f in prev) assert.deepStrictEqual(q[f], prev[f], `${f} preserved`);
    }
  });

  await step('H8', 'move to a series of another course whose chapter does not match is refused; nothing changes', async () => {
    const qBefore = fs.readFileSync(path.join(storeDir, 'questions.json'), 'utf8');
    const tBefore = fs.readFileSync(path.join(storeDir, 'test-series.json'), 'utf8');
    const r = await A.req('PUT', `/api/admin/questions/${objId}`, { testSeriesId: 2 });
    assert.strictEqual(r.status, 400, `${r.status} ${r.text.slice(0, 200)}`);
    assert.strictEqual(fs.readFileSync(path.join(storeDir, 'questions.json'), 'utf8'), qBefore);
    assert.strictEqual(fs.readFileSync(path.join(storeDir, 'test-series.json'), 'utf8'), tBefore);
  });

  await step('H9', 'edit without testSeriesId keeps the link; removing the link (null) is refused', async () => {
    const r = await A.req('PUT', `/api/admin/questions/${objId}`, { questionContent: `HTTP verify objective edited ${stamp}` });
    assert.strictEqual(r.status, 200, `${r.status} ${r.text.slice(0, 300)}`);
    const q = readStore('questions').find((x) => x.id === objId);
    assert.strictEqual(q.testSeriesId, 3);
    assert.strictEqual(q.correctOption, 'B', 'answer preserved');
    const n = await A.req('PUT', `/api/admin/questions/${objId}`, { testSeriesId: null });
    assert.strictEqual(n.status, 400, `unlink refused (${n.status})`);
    const e = await A.req('PUT', `/api/admin/questions/${objId}`, { testSeriesId: '' });
    assert.strictEqual(e.status, 400, `empty series refused (${e.status})`);
    assert.strictEqual(readStore('questions').find((x) => x.id === objId).testSeriesId, 3);
  });

  await step('H10', 'paper screen: generic test-series edit cannot change membership; question screen shows linked questions', async () => {
    const t3 = readStore('test-series').find((t) => t.id === 3);
    const r = await A.req('PUT', '/api/admin/test-series/3', { questionIds: t3.questionIds.filter((id) => id !== objId) });
    assert.strictEqual(r.status, 400, `${r.status}`);
    const p = await A.req('GET', `/api/admin/test-series/${newSeriesId}/questions`);
    assert.strictEqual(p.status, 200, p.text.slice(0, 200));
    const linked = p.json.linkedQuestions || p.json.questions || p.json.data?.linkedQuestions;
    assert.ok(Array.isArray(linked) && linked.some((q) => q.id === numId), 'moved question linked on the new paper');
  });

  await step('H11', 'after "refresh": a brand-new session and the store on disk show the same relationships', async () => {
    const C = new Session('browser-C');
    await C.login(creds.admin);
    const r = await C.req('GET', '/api/admin/questions');
    const qs = r.json.questions || r.json.data;
    assert.strictEqual(qs.find((q) => q.id === objId).testSeriesId, 3);
    assert.strictEqual(qs.find((q) => q.id === numId).testSeriesId, newSeriesId);
    assert.strictEqual(qs.find((q) => q.id === numId).courseId, 2);
    const disk = readStore('questions');
    assert.strictEqual(disk.find((q) => q.id === numId).testSeriesId, newSeriesId);
    // Integrity: each question listed in exactly its own series.
    const ts = readStore('test-series');
    for (const q of disk.filter((x) => !x.deletedAt)) {
      const holders = ts.filter((t) => (t.questionIds || []).includes(q.id));
      assert.ok(holders.length <= 1, `question ${q.id} listed in ${holders.length} series`);
      if (holders.length === 1) assert.strictEqual(holders[0].id, q.testSeriesId, `question ${q.id} listed in its own series`);
    }
  });

  await step('H12', 'admin pages render for the session (Questions, Test Series, Courses)', async () => {
    for (const p of ['/admin/questions', '/admin/test-series', '/admin/courses']) {
      const r = await A.req('GET', p);
      assert.strictEqual(r.status, 200, `${p}: ${r.status}`);
    }
    const c = await A.req('GET', '/api/admin/courses');
    assert.strictEqual(c.status, 200);
  });

  await step('H13', 'unauthenticated access to question APIs is refused', async () => {
    const anon = new Session('anon');
    const r = await anon.req('GET', '/api/admin/questions');
    assert.ok([401, 403].includes(r.status), `${r.status}`);
  });

  await step('H14', 'student workflow on a migrated paper: start → answer → submit uses the paper\'s own questions', async () => {
    // Sandbox fixture in THIS disposable environment only (same approach as the Phase 3.19 suite):
    // paper 2 made a free independent paper so no purchase / course entitlement is needed; access
    // enforcement is covered by test-test-series-selling-access.js.
    const PAPER = 2;
    const tf = path.join(storeDir, 'test-series.json');
    const ts = JSON.parse(fs.readFileSync(tf, 'utf8'));
    const p = ts.find((x) => x.id === PAPER);
    p.price = 0; p.status = 'Published'; p.courseId = null; p.isFree = true; delete p.startDate; delete p.endDate; delete p.maxAttempts;
    fs.writeFileSync(tf, JSON.stringify(ts, null, 2));
    const paperQs = p.questionIds.map(Number);
    const qsDisk = readStore('questions');
    for (const id of paperQs) assert.strictEqual(qsDisk.find((q) => q.id === id).testSeriesId, PAPER, `paper question ${id} belongs to the paper`);

    const S = new Session('student');
    await S.login(creds.student);
    const st = await S.req('POST', `/api/student/tests/${PAPER}/start`, {});
    assert.ok([200, 201].includes(st.status), `start ${st.status} ${st.text.slice(0, 300)}`);
    const attemptId = st.json.data?.attemptId || st.json.data?.attempt?.id || st.json.attempt?.id || st.json.attemptId || st.json.data?.id;
    assert.ok(attemptId, `attempt id in ${st.text.slice(0, 200)}`);
    const att = readStore('test-attempts').find((a) => String(a.id) === String(attemptId));
    assert.ok(att, 'attempt persisted centrally');
    const snapIds = Object.values(att.questionSnapshots || {}).map((q) => Number(q.id)).sort((a, b) => a - b);
    assert.deepStrictEqual(snapIds, [...paperQs].sort((a, b) => a - b), 'attempt snapshots exactly the paper\'s questions');
    for (const q of Object.values(att.questionSnapshots)) {
      const b = { questionId: q.id, questionType: q.questionType, selectedOption: q.questionType === 'objective' ? 'A' : null, numericalValue: q.questionType === 'numerical' ? '1' : null, isMarkedForReview: false };
      const r = await S.req('POST', `/api/student/tests/attempts/${attemptId}/answers`, b);
      assert.strictEqual(r.status, 200, `answer ${r.status} ${r.text.slice(0, 200)}`);
    }
    const sub = await S.req('POST', `/api/student/tests/attempts/${attemptId}/submit`, {});
    assert.strictEqual(sub.status, 200, `submit ${sub.status} ${sub.text.slice(0, 200)}`);
    assert.strictEqual(readStore('test-attempts').find((a) => String(a.id) === String(attemptId)).status, 'COMPLETED');
    const adm = await A.req('GET', '/api/admin/questions');
    assert.strictEqual(adm.status, 200, 'admin listing still works after a student attempt');
  });

  const failed = results.filter((r) => r[1] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed  (created question ids ${objId}, ${numId}; series ${newSeriesId})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
