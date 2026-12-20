#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Test Series platform (engine v2): HTTP / multi-session verification.
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-ts-platform-http.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with
// its synthetic accounts. Every record it creates is labelled "[TS-PLATFORM-SUITE]".
// Covers: admin authorisation (anonymous 401, student / faculty 403); marking scheme validation +
// preview; pattern verification gate, immutability after publish, versioning; individual test build,
// publish snapshot immune to later scheme edits; selling models A / B / C + manual grants;
// engine v2 start / resume / answer validation / cross-student isolation / single exam session /
// bonus unlock + main-answer lock / server-side scoring (client score ignored) / idempotent submit /
// attempt limit; result visibility HIDDEN; report + PDF; detail page draft / publish / conflict /
// escaping / revisions; deletion refusal once attempts exist; pre-existing records untouched.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
const PORT = Number(process.env.ISOLATED_PORT || 3011);
if (!ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT is required'); process.exit(2); }
const rel = path.relative(REPO, ROOT);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] environment must be outside the repository'); process.exit(2); }
const marker = JSON.parse(fs.readFileSync(path.join(ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
if (marker.purpose !== 'isolated-http-suites') { console.error('[GUARD] not a registered isolated environment'); process.exit(2); }
const creds = JSON.parse(fs.readFileSync(path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts;
const BASE = `http://localhost:${PORT}`;
const DATA = path.join(ROOT, 'data');
const TAG = '[TS-PLATFORM-SUITE]';
const RUN = crypto.randomBytes(3).toString('hex');

const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body, headers = {}) {
    const h = { Origin: BASE, cookie: this.cookie() };
    let payload;
    if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    Object.assign(h, headers); // explicit headers win (forged-token checks)
    const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
    this.absorb(res);
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null; try { json = JSON.parse(text); } catch { /* html / pdf */ }
    return { status: res.status, json, text: text.slice(0, 400), full: text, buf, type: res.headers.get('content-type') || '' };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL']); console.log(`FAIL ${id} ${title}\n     ${String(e.message).split('\n').join('\n     ')}`); }
}
const key = (p) => `${p}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
const ok = (r, want, label) => assert.strictEqual(r.status, want, `${label}: ${r.status} ${r.text}`);

(async () => {
  const anon = new Session('anonymous');
  const A = new Session('super-admin');
  const S1 = new Session('student-1');   // standalone grant (Model A)
  const S2 = new Session('student-2');   // course grant (Model B)
  const S3 = new Session('student-3');   // nothing
  const F = new Session('faculty');
  await A.login(creds.admin); await S1.login(creds.student); await S2.login(creds.secondStudent); await S3.login(creds.standardStudent); await F.login(creds.faculty);
  const uid = (acct) => acct.id;
  const ctx = {};

  // Baselines: pre-existing series, questions and attempts are never changed by this suite.
  const snap = (name) => new Map(readStore(name).map((t) => [t.id, JSON.stringify(t)]));
  const seriesBefore = snap('test-series'), questionsBefore = snap('questions'), attemptsBefore = snap('test-attempts'), papersBefore = snap('test-papers');

  // Course 1 fixtures: two subjects with a chapter + topic each.
  const chapters = readStore('chapters'), topics = readStore('topics');
  const fixture = (subjectId) => {
    const ch = chapters.find((c) => Number(c.courseId) === 1 && Number(c.subjectId) === subjectId);
    const tp = topics.find((t) => Number(t.chapterId) === Number(ch.id));
    return { subjectId, chapterId: Number(ch.id), topicId: tp ? Number(tp.id) : undefined };
  };
  const PHY = fixture(1), CHEM = fixture(2);
  const addQ = async (seriesId, where, extra) => {
    const r = await A.req('POST', '/api/admin/questions', {
      testSeriesId: seriesId, ...where, marks: 4, negativeMarks: -1, difficulty: 'Medium', isActive: true,
      optionA: 'alpha', optionB: 'beta', optionC: 'gamma', optionD: 'delta', ...extra,
      questionContent: `${TAG} ${extra.questionContent}`,
    });
    ok(r, 201, `question "${extra.questionContent}"`);
    return Number(r.json.data.id);
  };

  // ------------------------------------------------------------------ 1. authorisation
  await step('T01', 'admin Test Series APIs: anonymous 401, student 403, faculty 403, admin 200', async () => {
    for (const url of ['/api/admin/ts/overview', '/api/admin/ts/marking-schemes', '/api/admin/ts/patterns', '/api/admin/ts/tests']) {
      assert.strictEqual((await anon.req('GET', url)).status, 401, `anon ${url}`);
      assert.strictEqual((await S1.req('GET', url)).status, 403, `student ${url}`);
      assert.strictEqual((await F.req('GET', url)).status, 403, `faculty ${url}`);
      ok(await A.req('GET', url), 200, `admin ${url}`);
    }
    assert.strictEqual((await S1.req('POST', '/api/admin/ts/marking-schemes', { name: 'x', rules: [] })).status, 403, 'student cannot create a scheme');
    const noCsrf = await A.req('POST', '/api/admin/ts/marking-schemes', { name: 'x' }, { 'x-csrf-token': 'forged' });
    assert.strictEqual(noCsrf.status, 403, `forged CSRF refused: ${noCsrf.status}`);
    assert.strictEqual(readStore('marking-schemes').some((x) => x.name === 'x'), false);
  });

  // ------------------------------------------------------------------ 2. marking schemes
  await step('T02', 'marking scheme: invalid rules refused (400); valid scheme created; preview scores samples without writing', async () => {
    const badR = await A.req('POST', '/api/admin/ts/marking-schemes', { name: `${TAG} bad ${RUN}`, rules: [{ questionType: 'objective', correct: 3, incorrect: 1, unanswered: 0 }] });
    ok(badR, 400, 'positive penalty');
    const body = {
      name: `${TAG} scheme ${RUN}`,
      rules: [
        { questionType: 'objective', correct: 3, incorrect: -1, unanswered: 0 },
        { questionType: 'multiple', correct: 4, incorrect: -2, unanswered: 0, partial: { mode: 'PER_CORRECT_OPTION', marksPerOption: 1 } },
        { questionType: 'numerical', correct: 4, incorrect: 0, unanswered: 0, numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'NONE', integerOnly: false } },
      ],
    };
    const before = readStore('marking-schemes').length;
    const pv = await A.req('POST', '/api/admin/ts/marking-schemes/preview', body);
    ok(pv, 200, 'preview');
    assert.strictEqual(readStore('marking-schemes').length, before, 'preview wrote nothing');
    const r = await A.req('POST', '/api/admin/ts/marking-schemes', body);
    ok(r, 201, 'create scheme');
    ctx.scheme = r.json.data;
    const dup = await A.req('POST', '/api/admin/ts/marking-schemes', body);
    ok(dup, 409, 'duplicate name');
  });

  // ------------------------------------------------------------------ 3. patterns
  await step('T03', 'pattern: publish blocked until verified against a source; published pattern immutable; new version keeps lineage', async () => {
    const exam = readStore('exams')[0];
    const pat = {
      name: `${TAG} pattern ${RUN}`, examId: Number(exam.id), durationMinutes: 60, defaultMarkingSchemeId: ctx.scheme.id,
      sections: [
        { key: 'PHY', name: 'Physics', subjectId: 1, questionCount: 3, questionTypes: ['objective', 'multiple'], durationMinutes: null, markingSchemeId: null },
        { key: 'CHEM', name: 'Chemistry', subjectId: 2, questionCount: 2, questionTypes: ['objective', 'numerical'], durationMinutes: null, markingSchemeId: null },
      ],
      navigation: { mode: 'FREE', allowSectionSwitch: true, allowReturnToCompletedSections: true, allowEarlySectionSubmit: false },
      bonus: { enabled: true, questionCount: 2, distribution: [], unlockRule: 'ALL_MAIN_ANSWERED', locksMainAnswers: true, canReturnToMain: false, separateTimer: false, durationMinutes: null, markingSchemeId: null, maxBonusScore: null },
      verification: { status: 'UNVERIFIED', source: '', note: '' },
    };
    const c = await A.req('POST', '/api/admin/ts/patterns', pat);
    ok(c, 201, 'create pattern');
    const id = c.json.data.id;
    const p1 = await A.req('POST', `/api/admin/ts/patterns/${id}`, { action: 'publish' });
    ok(p1, 400, 'unverified publish');
    assert.match(p1.json.error || p1.json.message || '', /verif/i);
    const cur = (await A.req('GET', `/api/admin/ts/patterns/${id}`)).json.data;
    const stale = await A.req('PUT', `/api/admin/ts/patterns/${id}`, { ...pat, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' });
    ok(stale, 409, 'stale concurrent edit');
    ok(await A.req('PUT', `/api/admin/ts/patterns/${id}`, { ...pat, verification: { status: 'VERIFIED', source: 'Synthetic suite fixture (not an official pattern)', note: '' }, expectedUpdatedAt: cur.updatedAt }), 200, 'verify');
    ok(await A.req('POST', `/api/admin/ts/patterns/${id}`, { action: 'publish' }), 200, 'publish');
    ok(await A.req('PUT', `/api/admin/ts/patterns/${id}`, { ...pat, name: 'changed' }), 409, 'edit after publish');
    ok(await A.req('DELETE', `/api/admin/ts/patterns/${id}`), 409, 'delete published pattern');
    const nv = await A.req('POST', `/api/admin/ts/patterns/${id}`, { action: 'new-version' });
    ok(nv, 201, 'new version');
    assert.strictEqual(nv.json.data.version, 2); assert.strictEqual(nv.json.data.status, 'Draft');
    assert.strictEqual(nv.json.data.patternKey, cur.patternKey);
    const v1 = (await A.req('GET', `/api/admin/ts/patterns/${id}`)).json.data;
    assert.strictEqual(v1.status, 'Published'); assert.strictEqual(v1.name, pat.name, 'v1 unchanged');
    ctx.pattern = v1;
  });

  // ------------------------------------------------------------------ 4. series + individual test
  await step('T04', 'build a test from the pattern; publish refused while incomplete; publish snapshots marking', async () => {
    const s = await A.req('POST', '/api/admin/test-series', { title: `${TAG} Series ${RUN}`, examTag: 'BITSAT', targetYear: 2027, durationMinutes: 60, status: 'Draft', price: 499, showOnPublicSite: true });
    ok(s, 201, 'series');
    ctx.series = s.json.data;
    const sid = ctx.series.id;
    ctx.q = {
      p1: await addQ(sid, PHY, { questionType: 'objective', questionContent: 'P1', correctOption: 'A' }),
      p2: await addQ(sid, PHY, { questionType: 'objective', questionContent: 'P2', correctOption: 'A' }),
      p3: await addQ(sid, PHY, { questionType: 'multiple', questionContent: 'P3 multi', correctOptions: ['A', 'C'] }),
      c1: await addQ(sid, CHEM, { questionType: 'objective', questionContent: 'C1', correctOption: 'A' }),
      c2: await addQ(sid, CHEM, { questionType: 'numerical', questionContent: 'C2 numeric', rangeFrom: 2.5, rangeTo: 2.5 }),
      b1: await addQ(sid, PHY, { questionType: 'objective', questionContent: 'B1 bonus', correctOption: 'A' }),
      b2: await addQ(sid, CHEM, { questionType: 'objective', questionContent: 'B2 bonus', correctOption: 'A' }),
      h1: await addQ(sid, PHY, { questionType: 'objective', questionContent: 'H1 hidden-result', correctOption: 'A' }),
    };
    const t = await A.req('POST', '/api/admin/ts/tests', { seriesId: sid, title: `${TAG} Mock 1 ${RUN}`, testType: 'FULL_MOCK', patternId: ctx.pattern.id, attemptLimit: 1 });
    ok(t, 201, 'create test');
    ctx.test = t.json.data;
    assert.deepStrictEqual(ctx.test.sections.map((x) => x.key), ['PHY', 'CHEM', 'BONUS'], 'sections (incl. bonus) from pattern');
    assert.strictEqual(ctx.test.sections.find((x) => x.key === 'BONUS').isBonus, true);
    assert.strictEqual(ctx.test.patternVersion, 1);
    ok(await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'publish' }), 400, 'publish without questions');
    let v = ctx.test.version;
    const dupQ = await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'set-questions', sectionKey: 'PHY', questionIds: [ctx.q.p1, ctx.q.p1], expectedVersion: v });
    assert.ok(dupQ.status === 400 || (dupQ.status === 200 && dupQ.json.data.sections.find((x) => x.key === 'PHY').questionIds.length === 1), `duplicate ids: ${dupQ.status}`);
    if (dupQ.status === 200) v = dupQ.json.data.version;
    for (const [sec, ids] of [['PHY', [ctx.q.p1, ctx.q.p2, ctx.q.p3]], ['CHEM', [ctx.q.c1, ctx.q.c2]], ['BONUS', [ctx.q.b1, ctx.q.b2]]]) {
      const r = await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'set-questions', sectionKey: sec, questionIds: ids, expectedVersion: v });
      ok(r, 200, `assign ${sec}`); v = r.json.data.version;
    }
    const cross = await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'set-questions', sectionKey: 'BONUS', questionIds: [ctx.q.p1, ctx.q.b2], expectedVersion: v });
    assert.ok([400, 409].includes(cross.status), `same question in two sections: ${cross.status}`);
    const stale = await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'set-questions', sectionKey: 'BONUS', questionIds: [ctx.q.b1, ctx.q.b2], expectedVersion: 1 });
    ok(stale, 409, 'stale version');
    const pub = await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'publish' });
    ok(pub, 200, 'publish');
    ctx.test = pub.json.data;
    assert.strictEqual(ctx.test.status, 'Published');
    const schemeInSnap = Object.values(ctx.test.published.schemes)[0];
    assert.strictEqual(schemeInSnap.rules.find((r) => r.questionType === 'objective').correct, 3);
  });

  await step('T05', 'editing the scheme after publish never changes the published snapshot; removing a used rule refused', async () => {
    const sc = (await A.req('GET', `/api/admin/ts/marking-schemes/${ctx.scheme.id}`)).json.data;
    const rules = sc.rules.map((r) => r.questionType === 'objective' ? { ...r, correct: 5 } : r);
    ok(await A.req('PUT', `/api/admin/ts/marking-schemes/${ctx.scheme.id}`, { ...sc, rules, expectedVersion: sc.version }), 200, 'edit scheme');
    const after = (await A.req('GET', `/api/admin/ts/tests/${ctx.test.id}`)).json.data;
    assert.strictEqual(Object.values(after.published.schemes)[0].rules.find((r) => r.questionType === 'objective').correct, 3, 'snapshot keeps +3');
    const sc2 = (await A.req('GET', `/api/admin/ts/marking-schemes/${ctx.scheme.id}`)).json.data;
    ok(await A.req('PUT', `/api/admin/ts/marking-schemes/${ctx.scheme.id}`, { ...sc2, rules: sc2.rules.filter((r) => r.questionType !== 'numerical'), expectedVersion: sc2.version }), 409, 'remove used rule');
    ok(await A.req('DELETE', `/api/admin/ts/marking-schemes/${ctx.scheme.id}`), 409, 'delete used scheme');
  });

  // ------------------------------------------------------------------ 5. selling + access
  await step('T06', 'Draft series: nobody can start; Model A independent sale: non-buyer gets 402, granted student starts on engine v2', async () => {
    const sid = ctx.series.id;
    const d = await S1.req('POST', `/api/student/tests/${ctx.test.id}/start`);
    assert.strictEqual(d.status, 403, `draft series start: ${d.status} ${d.text}`);
    ok(await A.req('PUT', `/api/admin/test-series/${sid}`, { status: 'Published' }), 200, 'publish series');
    const ind = await A.req('PUT', `/api/admin/ts/series/${sid}/selling`, { action: 'independent', enabled: true, salesActive: true, accessDays: 365, accessEndsAt: null, salesEndsAt: null });
    ok(ind, 200, 'independent sale');
    assert.strictEqual(ind.json.data.standalonePurchasable, true);
    const s3 = await S3.req('POST', `/api/student/tests/${ctx.test.id}/start`);
    assert.strictEqual(s3.status, 402, `no purchase: ${s3.status} ${s3.text}`);
    assert.strictEqual(s3.json.error, 'PURCHASE_REQUIRED');
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: uid(creds.student), courseId: `TS:${sid}`, reason: `${TAG} standalone grant (isolated environment)`, idempotencyKey: key('ts') });
    assert.ok([200, 201].includes(g.status), `grant: ${g.status} ${g.text}`);
    const st = await S1.req('POST', `/api/student/tests/${ctx.test.id}/start`);
    ok(st, 201, 'start');
    assert.strictEqual(st.json.engineVersion, 2);
    ctx.attempt = st.json.attemptId;
    const again = await S1.req('POST', `/api/student/tests/${ctx.test.id}/start`);
    ok(again, 200, 'resume');
    assert.strictEqual(again.json.attemptId, ctx.attempt); assert.strictEqual(again.json.isExisting, true);
  });

  await step('T07', 'Model B (course bundle) then C (both): course holder starts; selling view reports both models', async () => {
    const sid = ctx.series.id;
    const b = await A.req('PUT', `/api/admin/ts/series/${sid}/selling`, { action: 'add-bundle', courseId: 2 });
    ok(b, 200, 'add bundle');
    assert.deepStrictEqual(b.json.data.activeCourseIds, [2]);
    assert.ok(/both|c/i.test(String(b.json.data.saleModel)), `sale model: ${b.json.data.saleModel}`);
    ok(await A.req('PUT', `/api/admin/ts/series/${sid}/selling`, { action: 'add-bundle', courseId: 2 }), 409, 'duplicate bundle');
    // (Student 2 may already hold Course 2 from an earlier run on this environment; S3 never does.)
    assert.ok([402, 403].includes((await S3.req('POST', `/api/student/tests/${ctx.test.id}/start`)).status), 'S3 still refused');
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: uid(creds.secondStudent), courseId: '2', reason: `${TAG} course grant (isolated environment)`, idempotencyKey: key('crs') });
    assert.ok([200, 201, 409].includes(g.status), `course grant: ${g.status} ${g.text}`);
    const st = await S2.req('POST', `/api/student/tests/${ctx.test.id}/start`);
    assert.ok([200, 201].includes(st.status), `S2 start via course: ${st.status} ${st.text}`);
    ctx.attemptS2 = st.json.attemptId;
  });

  // ------------------------------------------------------------------ 6. CBT engine
  const base = (id) => `/api/student/tests/attempts/${encodeURIComponent(id)}`;
  const sid1 = crypto.randomUUID();
  const H = { 'x-exam-session': sid1 };
  const ans = (body, s = S1, h = H, id = ctx.attempt) => s.req('POST', `${base(id)}/answers`, body, h);

  await step('T08', 'questions carry no answer keys; another student cannot read or answer the attempt', async () => {
    const q = await S1.req('GET', `${base(ctx.attempt)}/questions`);
    ok(q, 200, 'questions');
    assert.strictEqual(q.json.questions.length, 7);
    const leakKeys = [...new Set(q.json.questions.flatMap((x) => Object.keys(x)).filter((k) => /correct|range|tolerance|explanation|solution|marks/i.test(k)))];
    assert.deepStrictEqual(leakKeys, [], 'no keys / solutions / marking in question payload');
    assert.strictEqual(q.json.state.bonus.unlocked, false);
    assert.ok(q.json.state.sections.find((s) => s.key === 'BONUS').locked, 'bonus locked');
    assert.strictEqual((await S2.req('GET', `${base(ctx.attempt)}/questions`)).status, 403);
    assert.strictEqual((await ans({ questionId: ctx.q.p1, selectedOption: 'A' }, S2, {})).status, 403);
    assert.strictEqual((await S3.req('GET', `${base(ctx.attempt)}/report`)).status, 403);
    assert.strictEqual((await anon.req('GET', `${base(ctx.attempt)}/questions`)).status, 401);
  });

  await step('T09', 'single exam session: heartbeat claims it, a second tab is refused (409)', async () => {
    const hb = await S1.req('POST', `${base(ctx.attempt)}/heartbeat`, { sessionId: sid1, seq: Date.now(), position: null }, H);
    ok(hb, 200, 'heartbeat');
    const other = await ans({ questionId: ctx.q.p1, selectedOption: 'A' }, S1, { 'x-exam-session': crypto.randomUUID() });
    ok(other, 409, 'second session');
  });

  await step('T10', 'answer validation; bonus stays locked until all main questions are answered; unlock locks main answers', async () => {
    ok(await ans({ questionId: ctx.q.p1, selectedOption: 'E' }), 400, 'option E');
    ok(await ans({ questionId: ctx.q.c2, numericalValue: '1e9; drop' }), 400, 'bad number');
    const foreign = await ans({ questionId: 999999, selectedOption: 'A' });
    assert.ok([400, 404].includes(foreign.status), `foreign question: ${foreign.status}`);
    const lockedB = await ans({ questionId: ctx.q.b1, selectedOption: 'A' });
    assert.ok([403, 409].includes(lockedB.status) && lockedB.json.code === 'BONUS_LOCKED', `bonus answer before unlock: ${lockedB.status}`);
    ok(await ans({ questionId: ctx.q.p1, selectedOption: 'A' }), 200, 'p1');
    const early = await S1.req('POST', `${base(ctx.attempt)}/action`, { action: 'unlock-bonus' }, H);
    assert.ok([403, 409].includes(early.status), `unlock before all answered: ${early.status} ${early.text}`);
    ok(await ans({ questionId: ctx.q.p2, selectedOption: 'B' }), 200, 'p2 (wrong)');
    ok(await ans({ questionId: ctx.q.p3, selectedOptions: ['A'] }), 200, 'p3 (partial)');
    ok(await ans({ questionId: ctx.q.c1, selectedOption: 'A' }), 200, 'c1');
    ok(await ans({ questionId: ctx.q.c2, numericalValue: '2.5' }), 200, 'c2');
    ok(await S1.req('POST', `${base(ctx.attempt)}/action`, { action: 'navigate', questionId: ctx.q.c2 }, H), 200, 'navigate');
    const un = await S1.req('POST', `${base(ctx.attempt)}/action`, { action: 'unlock-bonus' }, H);
    ok(un, 200, 'unlock');
    const lockedMain = await ans({ questionId: ctx.q.p2, selectedOption: 'A' });
    assert.ok([403, 409].includes(lockedMain.status), `main answer after unlock (locked): ${lockedMain.status}`);
    ok(await ans({ questionId: ctx.q.b1, selectedOption: 'A' }), 200, 'b1');
    ok(await ans({ questionId: ctx.q.b2, selectedOption: 'C' }), 200, 'b2 (wrong)');
  });

  await step('T11', 'submit: server-side score (client values ignored), exact marks; second submit idempotent; attempt limit enforced', async () => {
    const r = await S1.req('POST', `${base(ctx.attempt)}/submit`, { finalScore: 9999, score: 9999, submissionReason: 'MANUAL' }, H);
    ok(r, 200, 'submit');
    // main: +3 (P1) -1 (P2) +1 (P3 one of two correct options) +3 (C1) +4 (C2) = 10; bonus: +3 -1 = 2.
    assert.strictEqual(r.json.result.finalScore, 12, JSON.stringify(r.json.result));
    const stored = readStore('test-attempts').find((a) => a.id === ctx.attempt);
    assert.strictEqual(stored.status, 'COMPLETED'); assert.strictEqual(stored.result.finalScore, 12);
    const again = await S1.req('POST', `${base(ctx.attempt)}/submit`, { finalScore: 1 }, H);
    assert.ok([200, 409].includes(again.status), `second submit: ${again.status}`);
    if (again.status === 200) assert.strictEqual(again.json.result.finalScore, 12);
    const after = readStore('test-attempts').find((a) => a.id === ctx.attempt);
    assert.strictEqual(after.result.finalScore, 12); assert.strictEqual(after.submittedAt, stored.submittedAt, 'not re-scored');
    ok(await ans({ questionId: ctx.q.p1, selectedOption: 'B' }), 409, 'answer after submit');
    const lim = await S1.req('POST', `/api/student/tests/${ctx.test.id}/start`);
    assert.ok(lim.status >= 400 && lim.status < 500, `attempt limit 1: ${lim.status} ${lim.text}`);
  });

  await step('T12', 'report + PDF for the owner; refused for other students', async () => {
    const rep = await S1.req('GET', `${base(ctx.attempt)}/report`);
    ok(rep, 200, 'report');
    const qk = rep.json.data.quick;
    assert.strictEqual(qk.score, 12); assert.strictEqual(qk.bonusScore, 2); assert.strictEqual(qk.bonusUnlocked, true);
    assert.strictEqual(qk.correct, 2 + 1 + 1, `correct ${qk.correct}`); assert.strictEqual(qk.partial, 1, `partial ${qk.partial}`);
    const claimKeys = []; (function walk(o, k) { if (o && typeof o === 'object') for (const [kk, v] of Object.entries(o)) walk(v, kk); else if (/rank|percentile|admission/i.test(String(k))) claimKeys.push(k); })(rep.json.data, '');
    assert.deepStrictEqual(claimKeys, [], 'no rank / percentile / admission-chance values (only the disclaimer note)');
    const pdf = await S1.req('GET', `${base(ctx.attempt)}/report.pdf`);
    ok(pdf, 200, 'pdf');
    assert.ok(/pdf/.test(pdf.type) && pdf.buf.slice(0, 5).toString() === '%PDF-', `pdf type ${pdf.type}`);
    assert.strictEqual((await S2.req('GET', `${base(ctx.attempt)}/report.pdf`)).status, 403);
    ctx.pdfBytes = pdf.buf.length;
  });

  await step('T13', 'result visibility HIDDEN: submission accepted, score withheld from submit / report / attempt list', async () => {
    const t = await A.req('POST', '/api/admin/ts/tests', { seriesId: ctx.series.id, title: `${TAG} Hidden-result test ${RUN}`, testType: 'CUSTOM', durationMinutes: 20, defaultMarkingSchemeId: ctx.scheme.id, resultVisibility: 'HIDDEN', sections: [{ key: 'MAIN', name: 'Questions', subjectId: null, durationMinutes: null, markingSchemeId: null, questionIds: [ctx.q.h1] }] });
    ok(t, 201, 'create hidden test');
    ok(await A.req('POST', `/api/admin/ts/tests/${t.json.data.id}`, { action: 'publish' }), 200, 'publish hidden test');
    const st = await S1.req('POST', `/api/student/tests/${t.json.data.id}/start`);
    ok(st, 201, 'start');
    const id = st.json.attemptId;
    ok(await ans({ questionId: ctx.q.h1, selectedOption: 'A' }, S1, {}, id), 200, 'answer');
    const sub = await S1.req('POST', `${base(id)}/submit`, {});
    ok(sub, 200, 'submit');
    assert.strictEqual(sub.json.result, null); assert.strictEqual(sub.json.resultHidden, true);
    assert.strictEqual((await S1.req('GET', `${base(id)}/report`)).status, 403);
    assert.strictEqual((await S1.req('GET', `${base(id)}/report.pdf`)).status, 403);
    const list = await S1.req('GET', '/api/student/tests/attempts');
    const row = (list.json.data || list.json.attempts || []).find((a) => a.id === id);
    assert.ok(row && row.resultHidden === true && (row.finalScore === undefined || row.finalScore === null), JSON.stringify(row));
    // Published after T05 raised objective marks to +5: the snapshot taken at publish applies.
    assert.strictEqual(readStore('test-attempts').find((a) => a.id === id).result.finalScore, 5, 'still scored server-side (with the snapshot taken at publish)');
    ctx.hiddenTest = t.json.data.id;
    ctx.hiddenAttempt = id;
  });

  await step('T13b', 'a hidden score never leaks through the dashboard or a later attempt\'s comparison / trend', async () => {
    const d = await S1.req('GET', '/api/student/dashboard');
    ok(d, 200, 'dashboard');
    const mentions = JSON.stringify(d.json).includes(ctx.hiddenAttempt);
    if (mentions) {
      const walk = (o) => (o && typeof o === 'object' ? (Object.values(o).some(walk) || (o.attemptId === ctx.hiddenAttempt && o.score != null) || (o.attemptId === ctx.hiddenAttempt && o.finalScore != null)) : false);
      assert.ok(!walk(d.json), 'dashboard carries the hidden score');
    }
    // A later, released attempt of the same exam: its comparison / trend must skip the hidden one.
    const t = await A.req('POST', '/api/admin/ts/tests', { seriesId: ctx.series.id, title: `${TAG} Follow-up test ${RUN}`, testType: 'CUSTOM', durationMinutes: 20, defaultMarkingSchemeId: ctx.scheme.id, sections: [{ key: 'MAIN', name: 'Questions', subjectId: null, durationMinutes: null, markingSchemeId: null, questionIds: [ctx.q.h1] }] });
    ok(t, 201, 'create follow-up test');
    ok(await A.req('POST', `/api/admin/ts/tests/${t.json.data.id}`, { action: 'publish' }), 200, 'publish follow-up');
    const st = await S1.req('POST', `/api/student/tests/${t.json.data.id}/start`);
    ok(st, 201, 'start follow-up');
    ok(await ans({ questionId: ctx.q.h1, selectedOption: 'B' }, S1, {}, st.json.attemptId), 200, 'answer');
    ok(await S1.req('POST', `${base(st.json.attemptId)}/submit`, {}), 200, 'submit follow-up');
    const rep = await S1.req('GET', `${base(st.json.attemptId)}/report`);
    ok(rep, 200, 'follow-up report');
    assert.ok(!JSON.stringify(rep.json.data).includes(ctx.hiddenAttempt), 'hidden attempt absent from comparison / trend');
    assert.ok(JSON.stringify(rep.json.data).includes(ctx.attempt), 'released attempt still compared');
  });

  // ------------------------------------------------------------------ 7. detail page CMS
  await step('T14', 'detail page: draft never public; publish; stale version 409; text escaped; revision restore', async () => {
    const sid = ctx.series.id;
    const redirect = await fetch(`${BASE}/test-series/${sid}`, { redirect: 'manual' });
    const pageUrl = redirect.status >= 300 && redirect.status < 400 ? new URL(redirect.headers.get('location'), BASE).pathname : `/test-series/${sid}`;
    const g = (await A.req('GET', `/api/admin/ts/series/${sid}/page`)).json.data;
    const title = `${TAG} Page ${RUN} <script>alert(1)</script>`;
    const put = await A.req('PUT', `/api/admin/ts/series/${sid}/page`, { content: { ...g.draft, title, shortDescription: `Short ${RUN}`, seo: { ...(g.draft.seo || {}), title: `SEO ${RUN}` } }, expectedVersion: g.version });
    ok(put, 200, 'save draft');
    const pub1 = await anon.req('GET', pageUrl);
    ok(pub1, 200, 'public page');
    assert.ok(!pub1.full.includes(`Page ${RUN}`), 'draft not public');
    ok(await A.req('POST', `/api/admin/ts/series/${sid}/page`, { action: 'publish', expectedVersion: g.version }), 409, 'stale publish');
    const pub = await A.req('POST', `/api/admin/ts/series/${sid}/page`, { action: 'publish', expectedVersion: put.json.data.version });
    ok(pub, 200, 'publish page');
    const pub2 = await anon.req('GET', pageUrl);
    assert.ok(pub2.full.includes(`Page ${RUN}`), 'published title shown');
    assert.ok(!pub2.full.includes('<script>alert(1)</script>'), 'script not injected');
    assert.ok(pub2.full.includes(`SEO ${RUN}`), 'SEO title used');
    const after = (await A.req('GET', `/api/admin/ts/series/${sid}/page`)).json.data;
    const firstSave = after.revisions.find((r) => r.kind === 'SAVE');
    const rs = await A.req('POST', `/api/admin/ts/series/${sid}/page`, { action: 'restore', rev: firstSave.rev, expectedVersion: after.version });
    ok(rs, 200, 'restore revision into draft');
    const pub3 = await anon.req('GET', pageUrl);
    assert.ok(pub3.full.includes(`Page ${RUN}`), 'restore does not touch the live page');
    assert.ok((await S1.req('PUT', `/api/admin/ts/series/${sid}/page`, { content: {}, expectedVersion: 0 })).status === 403, 'student cannot edit');
  });

  // ------------------------------------------------------------------ 8. protection of history
  await step('T15', 'deletion refused once attempts exist (series + test); unpublish keeps in-progress attempt working', async () => {
    const del = await A.req('DELETE', `/api/admin/test-series/${ctx.series.id}`);
    assert.ok([400, 409, 503].includes(del.status), `series delete refused: ${del.status} ${del.text}`);
    assert.ok(readStore('test-series').some((s) => s.id === ctx.series.id), 'series still there');
    ok(await A.req('DELETE', `/api/admin/ts/tests/${ctx.test.id}`), 409, 'test delete');
    // S2 is mid-attempt; unpublishing the test must not break it.
    ok(await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'unpublish' }), 200, 'unpublish');
    ok(await ans({ questionId: ctx.q.p1, selectedOption: 'A' }, S2, {}, ctx.attemptS2), 200, 'in-progress attempt continues');
    assert.strictEqual((await S3.req('POST', `/api/student/tests/${ctx.test.id}/start`)).status, 403, 'new starts refused');
    ok(await A.req('POST', `/api/admin/ts/tests/${ctx.test.id}`, { action: 'publish' }), 200, 'republish');
  });

  await step('T16', 'pre-existing series, questions, tests and attempts are byte-identical', async () => {
    for (const [name, before] of [['test-series', seriesBefore], ['questions', questionsBefore], ['test-attempts', attemptsBefore], ['test-papers', papersBefore]]) {
      const now = snap(name);
      for (const [id, json] of before) assert.strictEqual(now.get(id), json, `${name} #${id} changed`);
    }
  });

  const failed = results.filter((r) => r[1] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; failed: ${failed.map((f) => f[0]).join(', ')}` : ''}`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('SUITE ERROR', e); process.exit(1); });
