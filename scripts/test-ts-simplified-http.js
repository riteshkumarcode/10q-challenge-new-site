#!/usr/bin/env node
// ==============================================================================
// SUPERSEDED (2026-12-21) by scripts/test-ts-final-http.js: this suite exercises the retired "load reference
// configurations" step and COMEDK as an active exam; both were replaced by built-in BITSAT / JEE Main /
// VITEEE configurations with COMEDK hidden. Kept for history; expected to fail from S02 onward.
// 10Q CHALLENGE — simplified Test Series workflow (Exam Categories → series → tests → questions →
// publish → student) for BITSAT, JEE Main and COMEDK, over HTTP.
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-ts-simplified-http.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with its
// synthetic accounts. Records it creates are labelled "[TS-SIMPLE-SUITE]". The COMEDK configuration
// it creates is a TEST-ONLY fixture marked UNVERIFIED and is not an official pattern.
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
const TAG = '[TS-SIMPLE-SUITE]';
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
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    Object.assign(h, headers);
    const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
    this.absorb(res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text: text.slice(0, 400), full: text, location: res.headers.get('location') || '' };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS', title]); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL', title]); console.log(`FAIL ${id} ${title}\n     ${String(e.stack || e.message).split('\n').slice(0, 4).join('\n     ')}`); }
}
const key = (p) => `${p}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
const ok = (r, want, label) => assert.strictEqual(r.status, want, `${label}: ${r.status} ${r.text}`);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

(async () => {
  const anon = new Session('anonymous');
  const A = new Session('super-admin');
  const S1 = new Session('student-1');  // BITSAT buyer (grant)
  const S2 = new Session('student-2');  // JEE Main via course
  const S3 = new Session('student-3');  // COMEDK free series
  const F = new Session('faculty');
  await A.login(creds.admin); await S1.login(creds.student); await S2.login(creds.secondStudent); await S3.login(creds.standardStudent); await F.login(creds.faculty);
  const ctx = {};

  // Baselines: nothing that existed before the suite may change.
  const snap = (name) => new Map(readStore(name).map((t) => [String(t.id), JSON.stringify(t)]));
  const before = { series: snap('test-series'), questions: snap('questions'), attempts: snap('test-attempts'), papers: snap('test-papers'), exams: snap('exams'), courses: snap('courses') };

  const chapters = readStore('chapters'), topics = readStore('topics');
  const fixture = (subjectId, courseId = null) => {
    const ch = chapters.find((c) => Number(c.subjectId) === subjectId && (courseId === null || Number(c.courseId) === courseId));
    if (!ch) return null;
    const tp = topics.find((t) => Number(t.chapterId) === Number(ch.id));
    return { subjectId, chapterId: Number(ch.id), ...(tp ? { topicId: Number(tp.id) } : {}) };
  };
  const PHYF = fixture(1);
  assert.ok(PHYF, 'a Physics chapter');
  // The reference sections carry no subject, so any subject with chapters works for the fixtures.
  const SUBJ = { PHY: PHYF, CHE: fixture(2) || PHYF, MAT: fixture(3) || PHYF, ELR: fixture(4) || PHYF };
  // A series included with a course only takes questions from that course's chapters.
  const JEE_PHY = fixture(1, 2);
  assert.ok(JEE_PHY, 'a Physics chapter in course 2');
  let qn = 0;
  const addQ = async (seriesId, where, extra) => {
    const r = await A.req('POST', '/api/admin/questions', {
      testSeriesId: seriesId, ...where, marks: 4, negativeMarks: -1, difficulty: 'Medium', isActive: true,
      optionA: 'alpha', optionB: 'beta', optionC: 'gamma', optionD: 'delta', questionType: 'objective', correctOption: 'A', ...extra,
      questionContent: `${TAG} ${extra.questionContent || `Q${++qn}`} ${RUN}`,
    });
    ok(r, 201, 'question');
    return Number(r.json.data.id);
  };
  const assign = async (testId, plan) => {
    let v = (await A.req('GET', `/api/admin/ts/tests/${testId}`)).json.data.version;
    for (const [sec, ids] of plan) {
      const r = await A.req('POST', `/api/admin/ts/tests/${testId}`, { action: 'set-questions', sectionKey: sec, questionIds: ids, expectedVersion: v });
      ok(r, 200, `assign ${sec}`); v = r.json.data.version;
    }
  };
  const cats = async () => (await A.req('GET', '/api/admin/ts/categories')).json.data;
  const cat = async (k) => (await cats()).categories.find((c) => c.key === k);
  const grant = async (acct, courseId) => {
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: acct.id, courseId: String(courseId), reason: `${TAG} grant (isolated environment)`, idempotencyKey: key('g') });
    assert.ok([200, 201, 409].includes(g.status), `grant ${courseId}: ${g.status} ${g.text}`);
  };
  const base = (id) => `/api/student/tests/attempts/${encodeURIComponent(id)}`;
  const examSession = async (S, attemptId) => {
    const sid = crypto.randomUUID();
    ok(await S.req('POST', `${base(attemptId)}/heartbeat`, { sessionId: sid, seq: Date.now(), position: null }, { 'x-exam-session': sid }), 200, 'heartbeat');
    return { 'x-exam-session': sid };
  };

  // ------------------------------------------------------------------ access control
  await step('S01', 'categories API: anonymous 401, student 403, faculty 403, admin 200; writes need admin + CSRF', async () => {
    for (const [m, url, body] of [['GET', '/api/admin/ts/categories'], ['POST', '/api/admin/ts/categories', { key: 'XX', name: 'XX', examTags: ['XX'] }], ['PUT', '/api/admin/ts/categories/BITSAT', { name: 'hacked' }]]) {
      assert.strictEqual((await anon.req(m, url, body)).status, 401, `anon ${m} ${url}`);
      assert.strictEqual((await S1.req(m, url, body)).status, 403, `student ${m} ${url}`);
      assert.strictEqual((await F.req(m, url, body)).status, 403, `faculty ${m} ${url}`);
    }
    ok(await A.req('GET', '/api/admin/ts/categories'), 200, 'admin GET');
    ok(await A.req('PUT', '/api/admin/ts/categories/BITSAT', { name: 'forged' }, { 'x-csrf-token': 'forged' }), 403, 'forged CSRF');
    assert.strictEqual(readStore('exam-categories').length, 0, 'nothing stored by refused writes');
  });

  await step('S02', 'built-in categories BITSAT / JEE Main / COMEDK group the existing series by exact tag; none configured; GET writes nothing', async () => {
    const d = await cats();
    assert.deepStrictEqual(d.categories.map((c) => c.key), ['BITSAT', 'JEE_MAIN', 'COMEDK']);
    assert.ok(d.categories.every((c) => c.configuration.state === 'NOT_CONFIGURED'));
    const series = readStore('test-series');
    const expect = (tag) => series.filter((s) => String(s.examTag || '').trim().toLowerCase() === tag.toLowerCase()).map((s) => Number(s.id)).sort((a, b) => a - b);
    assert.deepStrictEqual([...d.categories[0].seriesIds].sort((a, b) => a - b), expect('BITSAT'));
    assert.deepStrictEqual([...d.categories[1].seriesIds].sort((a, b) => a - b), expect('JEE Main'));
    assert.deepStrictEqual([...d.categories[2].seriesIds].sort((a, b) => a - b), expect('COMEDK'));
    const all = [...d.categories.flatMap((c) => c.seriesIds), ...d.uncategorised].sort((a, b) => a - b);
    assert.deepStrictEqual(all, series.map((s) => Number(s.id)).sort((a, b) => a - b), 'every series appears exactly once');
    assert.deepStrictEqual(snap('test-series'), before.series, 'series store unchanged');
  });

  // ------------------------------------------------------------------ exam configurations
  await step('S03', 'reference configurations load as Draft + UNVERIFIED without Exam Master links; set as BITSAT / JEE Main defaults; COMEDK stays not configured', async () => {
    const r = await A.req('POST', '/api/admin/ts/patterns', { action: 'load-reference', examIds: { BITSAT: null, JEE: null, VITEEE: null } });
    ok(r, 200, 'load reference');
    const pats = readStore('exam-patterns');
    const bits = pats.find((p) => p.name === 'BITSAT (reference)'), jee = pats.find((p) => p.name === 'JEE Main (reference)');
    assert.ok(bits && jee, 'both reference patterns exist');
    for (const p of [bits, jee]) { assert.strictEqual(p.status, 'Draft'); assert.strictEqual(p.verification.status, 'UNVERIFIED'); assert.strictEqual(p.examId ?? null, null, 'no automatic Exam Master link'); }
    assert.strictEqual(bits.bonus.enabled, true); assert.strictEqual(bits.bonus.separateTimer, false, 'BITSAT bonus timer NOT activated');
    assert.ok(!pats.some((p) => /comedk|met\b/i.test(p.name)), 'no COMEDK / MET pattern invented');
    ctx.bitsPattern = bits; ctx.jeePattern = jee;
    ok(await A.req('PUT', '/api/admin/ts/categories/BITSAT', { defaultPatternId: bits.id }), 200, 'BITSAT default');
    ok(await A.req('PUT', '/api/admin/ts/categories/JEE_MAIN', { defaultPatternId: jee.id }), 200, 'JEE default');
    const d = await cats();
    const by = Object.fromEntries(d.categories.map((c) => [c.key, c]));
    assert.strictEqual(by.BITSAT.configuration.state, 'UNVERIFIED');
    assert.deepStrictEqual(by.BITSAT.configuration.pattern.sections.map((s) => [s.key, s.questionCount]), [['PHY', 30], ['CHE', 30], ['MAT', 40], ['ELR', 30]]);
    assert.strictEqual(by.JEE_MAIN.configuration.state, 'UNVERIFIED');
    assert.strictEqual(by.COMEDK.configuration.state, 'NOT_CONFIGURED');
    assert.deepStrictEqual(by.BITSAT.examTags, ['BITSAT'], 'tags unchanged');
  });

  await step('S04', 'category validation: built-in tags locked, unknown / archived configuration refused, duplicate key refused, tag clash refused', async () => {
    ok(await A.req('PUT', '/api/admin/ts/categories/BITSAT', { examTags: ['BITSAT', 'BITS'] }), 400, 'change built-in tags');
    ok(await A.req('PUT', '/api/admin/ts/categories/BITSAT', { defaultPatternId: 999999 }), 400, 'unknown pattern');
    ok(await A.req('PUT', '/api/admin/ts/categories/NOPE', { name: 'x' }), 404, 'unknown category');
    ok(await A.req('POST', '/api/admin/ts/categories', { key: 'BITSAT', name: 'Again', examTags: ['B2'] }), 400, 'duplicate key');
    ok(await A.req('POST', '/api/admin/ts/categories', { key: 'JEEADV', name: 'JEE Adv', examTags: ['jee main'] }), 400, 'tag clash');
    ok(await A.req('PUT', '/api/admin/ts/categories/BITSAT', { examId: 999999 }), 400, 'unknown Exam Master record');
    assert.strictEqual((await cat('BITSAT')).examId ?? null, null, 'Exam Master link still empty');
  });

  // ------------------------------------------------------------------ BITSAT: series → full mock → publish → student
  await step('S05', 'BITSAT series (wizard calls): uploaded thumbnail accepted, unsafe thumbnail refused, created as Draft with the category tag + configuration', async () => {
    const fd = new FormData(); fd.append('file', new Blob([PNG], { type: 'image/png' }), 'thumb.png');
    const up = await A.req('POST', '/api/upload', fd);
    ok(up, 200, 'upload');
    assert.match(up.json.url, /^\/uploads\/courses\/[a-z0-9-]+\.png$/);
    ctx.thumb = up.json.url;
    const badThumb = await A.req('POST', '/api/admin/test-series', { title: `${TAG} bad thumb`, examTag: 'BITSAT', durationMinutes: 180, status: 'Draft', price: 1, thumbnailUrl: 'javascript:alert(1)' });
    ok(badThumb, 400, 'unsafe thumbnail');
    const c = await cat('BITSAT');
    const s = await A.req('POST', '/api/admin/test-series', { title: `${TAG} BITSAT Full Mock Series ${RUN}`, description: 'Suite series', examTag: c.examTags[0], patternId: c.defaultPatternId, durationMinutes: c.configuration.pattern.durationMinutes, targetYear: 2027, price: 499, isFree: false, thumbnailUrl: ctx.thumb, status: 'Draft', showOnPublicSite: true });
    ok(s, 201, 'create series');
    ctx.bitsSeries = s.json.data;
    assert.strictEqual(ctx.bitsSeries.status, 'Draft'); assert.strictEqual(ctx.bitsSeries.thumbnailUrl, ctx.thumb); assert.strictEqual(ctx.bitsSeries.patternId, ctx.bitsPattern.id);
    assert.ok((await cat('BITSAT')).seriesIds.includes(ctx.bitsSeries.id), 'appears under BITSAT');
    ok(await A.req('PUT', `/api/admin/test-series/${ctx.bitsSeries.id}`, { status: 'Published' }), 400, 'publish with no published test refused');
  });

  await step('S06', 'BITSAT full mock inherits sections, 180 min, bonus and marking from the configuration; publish refused until exact counts; publishes with 130 + 12', async () => {
    const t = await A.req('POST', '/api/admin/ts/tests', { seriesId: ctx.bitsSeries.id, title: `${TAG} BITSAT Mock 1`, testType: 'FULL_MOCK', patternId: ctx.bitsPattern.id, durationMinutes: 180, availability: { startsAt: null, endsAt: null } });
    ok(t, 201, 'create test');
    ctx.bitsTest = t.json.data;
    assert.deepStrictEqual(ctx.bitsTest.sections.map((s) => s.key), ['PHY', 'CHE', 'MAT', 'ELR', 'BONUS']);
    assert.strictEqual(ctx.bitsTest.durationMinutes, 180);
    assert.strictEqual(ctx.bitsTest.defaultMarkingSchemeId, ctx.bitsPattern.defaultMarkingSchemeId);
    assert.strictEqual(ctx.bitsTest.bonus.enabled, true); assert.strictEqual(ctx.bitsTest.bonus.separateTimer, false);
    const g = (await A.req('GET', `/api/admin/ts/tests/${ctx.bitsTest.id}`)).json.data;
    assert.strictEqual(g.exam.category.key, 'BITSAT'); assert.strictEqual(g.exam.pattern.verification, 'UNVERIFIED');
    const sid = ctx.bitsSeries.id;
    const ids = { PHY: [], CHE: [], MAT: [], ELR: [], BONUS: [] };
    for (const [sec, n] of [['PHY', 30], ['CHE', 30], ['MAT', 40], ['ELR', 30]]) for (let i = 0; i < n; i++) ids[sec].push(await addQ(sid, SUBJ[sec], {}));
    for (let i = 0; i < 12; i++) ids.BONUS.push(await addQ(sid, SUBJ[['PHY', 'CHE', 'MAT'][i % 3]], {}));
    await assign(ctx.bitsTest.id, [['PHY', ids.PHY.slice(0, 29)]]);
    const early = await A.req('POST', `/api/admin/ts/tests/${ctx.bitsTest.id}`, { action: 'publish' });
    ok(early, 400, 'incomplete publish');
    assert.match(JSON.stringify(early.json), /Physics.*needs 30/);
    await assign(ctx.bitsTest.id, Object.entries(ids));
    const pub = await A.req('POST', `/api/admin/ts/tests/${ctx.bitsTest.id}`, { action: 'publish' });
    ok(pub, 200, 'publish');
    ctx.bitsIds = ids;
  });

  await step('S07', 'BITSAT series publishes once a test is published; buyer sees it under the BITSAT category with the test available; non-buyer refused', async () => {
    const sid = ctx.bitsSeries.id;
    ok(await A.req('PUT', `/api/admin/test-series/${sid}`, { status: 'Published' }), 200, 'publish series');
    assert.strictEqual((await S3.req('POST', `/api/student/tests/${ctx.bitsTest.id}/start`)).status, 402, 'no purchase: 402');
    await grant(creds.student, `TS:${sid}`);
    const d = (await S1.req('GET', '/api/student/test-series')).json.data;
    assert.deepStrictEqual(d.categories.map((c) => c.key), ['BITSAT', 'JEE_MAIN', 'COMEDK']);
    const s = d.series.find((x) => x.id === sid);
    assert.strictEqual(s.category, 'BITSAT'); assert.strictEqual(s.access.canStart, true); assert.strictEqual(s.thumbnailUrl, ctx.thumb);
    assert.strictEqual(s.tests.find((t) => t.id === ctx.bitsTest.id).state, 'AVAILABLE');
    const pub = await anon.req('GET', '/api/test-series');
    const row = (pub.json?.data || pub.json?.testSeries || pub.json || []).find?.((x) => Number(x.id) === sid);
    if (row) assert.strictEqual(row.thumbnailUrl, ctx.thumb, 'public card thumbnail');
  });

  await step('S08', 'BITSAT CBT: bonus locked until all 130 answered; unlock locks main answers; server score exact (client value ignored); no separate bonus timer', async () => {
    const st = await S1.req('POST', `/api/student/tests/${ctx.bitsTest.id}/start`);
    ok(st, 201, 'start'); assert.strictEqual(st.json.engineVersion, 2);
    ctx.bitsAttempt = st.json.attemptId;
    const H = await examSession(S1, ctx.bitsAttempt);
    const q = (await S1.req('GET', `${base(ctx.bitsAttempt)}/questions`)).json;
    assert.strictEqual(q.questions.length, 142);
    assert.strictEqual(q.state.bonus.unlocked, false);
    const ans = (questionId, opt) => S1.req('POST', `${base(ctx.bitsAttempt)}/answers`, { questionId, selectedOption: opt }, H);
    const lockedB = await ans(ctx.bitsIds.BONUS[0], 'A');
    assert.strictEqual(lockedB.json?.code, 'BONUS_LOCKED', `bonus before unlock: ${lockedB.status}`);
    const main = [...ctx.bitsIds.PHY, ...ctx.bitsIds.CHE, ...ctx.bitsIds.MAT, ...ctx.bitsIds.ELR];
    for (let i = 0; i < main.length; i++) ok(await ans(main[i], i < 2 ? 'B' : 'A'), 200, `main ${i}`);
    ok(await S1.req('POST', `${base(ctx.bitsAttempt)}/action`, { action: 'unlock-bonus' }, H), 200, 'unlock');
    assert.ok([403, 409].includes((await ans(main[0], 'A')).status), 'main answers locked after unlock');
    for (let i = 0; i < 12; i++) ok(await ans(ctx.bitsIds.BONUS[i], i === 0 ? 'C' : 'A'), 200, `bonus ${i}`);
    const r = await S1.req('POST', `${base(ctx.bitsAttempt)}/submit`, { finalScore: 9999, score: 9999 }, H);
    ok(r, 200, 'submit');
    // Reference +3/-1: main 128×3 − 2 = 382; bonus 11×3 − 1 = 32; total 414.
    assert.strictEqual(r.json.result.finalScore, 414, JSON.stringify(r.json.result).slice(0, 300));
    const stored = readStore('test-attempts').find((a) => a.id === ctx.bitsAttempt);
    assert.strictEqual(stored.status, 'COMPLETED'); assert.strictEqual(stored.result.finalScore, 414);
    assert.strictEqual(stored.snapshot?.bonus?.separateTimer ?? stored.paperSnapshot?.bonus?.separateTimer ?? false, false);
  });

  await step('S09', 'BITSAT result: listed for the student with its series; completed test state; report private to the student', async () => {
    const d = (await S1.req('GET', '/api/student/test-series')).json.data;
    const res = d.results.find((x) => x.attemptId === ctx.bitsAttempt);
    assert.ok(res, 'result listed'); assert.strictEqual(res.seriesId, ctx.bitsSeries.id); assert.strictEqual(res.score, 414);
    const t = d.series.find((x) => x.id === ctx.bitsSeries.id).tests.find((x) => x.id === ctx.bitsTest.id);
    assert.strictEqual(t.lastCompletedAttemptId, ctx.bitsAttempt);
    ok(await S1.req('GET', `${base(ctx.bitsAttempt)}/report`), 200, 'own report');
    assert.strictEqual((await S2.req('GET', `${base(ctx.bitsAttempt)}/report`)).status, 403, 'other student 403');
    assert.strictEqual((await anon.req('GET', `${base(ctx.bitsAttempt)}/report`)).status, 401, 'anonymous 401');
  });

  // ------------------------------------------------------------------ JEE Main: course-included series → subject test (numerical)
  await step('S10', 'JEE Main series included with a course (not sold separately); full mock needs 25 per subject; subject test inherits the JEE marking', async () => {
    const c = await cat('JEE_MAIN');
    const s = await A.req('POST', '/api/admin/test-series', { title: `${TAG} JEE Main Series ${RUN}`, examTag: c.examTags[0], patternId: c.defaultPatternId, durationMinutes: 180, price: 0, isFree: false, status: 'Draft', showOnPublicSite: true });
    ok(s, 201, 'series');
    ctx.jeeSeries = s.json.data;
    const sid = ctx.jeeSeries.id;
    ok(await A.req('PUT', `/api/admin/ts/series/${sid}/selling`, { action: 'add-bundle', courseId: 2 }), 200, 'include with course 2');
    const ind = await A.req('PUT', `/api/admin/ts/series/${sid}/selling`, { action: 'independent', enabled: false, salesActive: true, accessDays: null, accessEndsAt: null, salesEndsAt: null });
    ok(ind, 200, 'not sold separately');
    assert.strictEqual(ind.json.data.saleModel, 'COURSE');
    const fm = await A.req('POST', '/api/admin/ts/tests', { seriesId: sid, title: `${TAG} JEE Mock`, testType: 'FULL_MOCK', patternId: c.defaultPatternId, durationMinutes: 180 });
    ok(fm, 201, 'full mock');
    const one = await addQ(sid, JEE_PHY, {});
    await assign(fm.json.data.id, [['PHY', [one]]]);
    const p = await A.req('POST', `/api/admin/ts/tests/${fm.json.data.id}`, { action: 'publish' });
    ok(p, 400, 'incomplete JEE mock');
    assert.match(JSON.stringify(p.json), /Physics.*needs 25/);
    const phy = c.configuration.pattern.sections.find((x) => x.key === 'PHY');
    const t = await A.req('POST', '/api/admin/ts/tests', { seriesId: sid, title: `${TAG} JEE Physics Test`, testType: 'SUBJECT', patternId: c.defaultPatternId, durationMinutes: 60, sections: [{ key: phy.key, name: phy.name, subjectId: phy.subjectId, durationMinutes: null, questionIds: [] }], bonus: { enabled: false } });
    ok(t, 201, 'subject test');
    ctx.jeeTest = t.json.data;
    assert.deepStrictEqual(ctx.jeeTest.sections.map((x) => x.key), ['PHY']);
    assert.strictEqual(ctx.jeeTest.defaultMarkingSchemeId, ctx.jeePattern.defaultMarkingSchemeId);
    ctx.jee = { m1: await addQ(sid, JEE_PHY, {}), m2: await addQ(sid, JEE_PHY, {}), n1: await addQ(sid, JEE_PHY, { questionType: 'numerical', correctOption: undefined, rangeFrom: 9.8, rangeTo: 9.8 }), n2: await addQ(sid, JEE_PHY, { questionType: 'numerical', correctOption: undefined, rangeFrom: 2.5, rangeTo: 2.5 }) };
    await assign(ctx.jeeTest.id, [['PHY', Object.values(ctx.jee)]]);
    ok(await A.req('POST', `/api/admin/ts/tests/${ctx.jeeTest.id}`, { action: 'publish' }), 200, 'publish subject test');
    ok(await A.req('PUT', `/api/admin/test-series/${sid}`, { status: 'Published' }), 200, 'publish series');
  });

  await step('S11', 'JEE Main CBT via course enrolment: MCQ +4/−1, numerical +4/0, server-side score', async () => {
    assert.ok([402, 403].includes((await S3.req('POST', `/api/student/tests/${ctx.jeeTest.id}/start`)).status), 'no course: refused');
    await grant(creds.secondStudent, 2);
    const d = (await S2.req('GET', '/api/student/test-series')).json.data;
    assert.strictEqual(d.series.find((x) => x.id === ctx.jeeSeries.id).category, 'JEE_MAIN');
    const st = await S2.req('POST', `/api/student/tests/${ctx.jeeTest.id}/start`);
    assert.ok([200, 201].includes(st.status), `start: ${st.status} ${st.text}`);
    const id = st.json.attemptId;
    const H = await examSession(S2, id);
    const ans = (b) => S2.req('POST', `${base(id)}/answers`, b, H);
    ok(await ans({ questionId: ctx.jee.m1, selectedOption: 'A' }), 200, 'm1 correct');
    ok(await ans({ questionId: ctx.jee.m2, selectedOption: 'D' }), 200, 'm2 wrong');
    ok(await ans({ questionId: ctx.jee.n1, numericalValue: '9.8' }), 200, 'n1 correct');
    ok(await ans({ questionId: ctx.jee.n2, numericalValue: '3' }), 200, 'n2 wrong');
    const r = await S2.req('POST', `${base(id)}/submit`, { finalScore: 500 }, H);
    ok(r, 200, 'submit');
    // +4 − 1 + 4 + 0 = 7
    assert.strictEqual(r.json.result.finalScore, 7, JSON.stringify(r.json.result).slice(0, 300));
    ctx.jeeAttempt = id;
  });

  // ------------------------------------------------------------------ COMEDK: not configured → custom test; test-only configuration → full mock
  await step('S12', 'COMEDK without a configuration: custom test can be built but not published until a marking scheme exists (no pattern guessed)', async () => {
    const s = await A.req('POST', '/api/admin/test-series', { title: `${TAG} COMEDK Free Series ${RUN}`, examTag: 'COMEDK', durationMinutes: 180, price: 0, isFree: true, status: 'Draft', showOnPublicSite: true });
    ok(s, 201, 'series');
    ctx.comedkSeries = s.json.data;
    assert.ok((await cat('COMEDK')).seriesIds.includes(ctx.comedkSeries.id));
    const t = await A.req('POST', '/api/admin/ts/tests', { seriesId: ctx.comedkSeries.id, title: `${TAG} COMEDK Custom`, testType: 'CUSTOM', patternId: null, durationMinutes: 30, sections: [{ key: 'MAIN', name: 'Questions', subjectId: null, durationMinutes: null, questionIds: [] }], bonus: { enabled: false } });
    ok(t, 201, 'custom test');
    ctx.comedkCustom = t.json.data;
    await assign(ctx.comedkCustom.id, [['MAIN', [await addQ(ctx.comedkSeries.id, SUBJ.PHY, {})]]]);
    const p = await A.req('POST', `/api/admin/ts/tests/${ctx.comedkCustom.id}`, { action: 'publish' });
    ok(p, 400, 'publish without marking');
    assert.match(JSON.stringify(p.json), /marking/i);
  });

  await step('S13', 'COMEDK with a TEST-ONLY unverified configuration: full mock inherits it, publishes, free student scores server-side', async () => {
    const scheme = readStore('marking-schemes').find((x) => x.name === 'Reference: +4 / 0 (single answer)');
    assert.ok(scheme, 'existing +4/0 scheme');
    const pat = await A.req('POST', '/api/admin/ts/patterns', {
      name: `${TAG} TEST ONLY — not the official COMEDK pattern ${RUN}`, examId: null, durationMinutes: 20, defaultMarkingSchemeId: scheme.id,
      sections: [{ key: 'PHY', name: 'Physics', subjectId: 1, questionCount: 2, questionTypes: ['objective'], durationMinutes: null, markingSchemeId: null }, { key: 'CHE', name: 'Chemistry', subjectId: 2, questionCount: 2, questionTypes: ['objective'], durationMinutes: null, markingSchemeId: null }],
      navigation: { mode: 'FREE', allowSectionSwitch: true }, bonus: { enabled: false }, verification: { status: 'UNVERIFIED', source: '', note: 'Suite fixture. Not an official pattern.' },
    });
    ok(pat, 201, 'test-only pattern');
    ok(await A.req('PUT', '/api/admin/ts/categories/COMEDK', { defaultPatternId: pat.json.data.id }), 200, 'COMEDK default');
    const c = await cat('COMEDK');
    assert.strictEqual(c.configuration.state, 'UNVERIFIED');
    const t = await A.req('POST', '/api/admin/ts/tests', { seriesId: ctx.comedkSeries.id, title: `${TAG} COMEDK Mock`, testType: 'FULL_MOCK', patternId: c.defaultPatternId, durationMinutes: 20 });
    ok(t, 201, 'full mock');
    const sid = ctx.comedkSeries.id;
    const q = { p1: await addQ(sid, SUBJ.PHY, {}), p2: await addQ(sid, SUBJ.PHY, {}), c1: await addQ(sid, SUBJ.CHE, {}), c2: await addQ(sid, SUBJ.CHE, {}) };
    await assign(t.json.data.id, [['PHY', [q.p1, q.p2]], ['CHE', [q.c1, q.c2]]]);
    ok(await A.req('POST', `/api/admin/ts/tests/${t.json.data.id}`, { action: 'publish' }), 200, 'publish');
    ok(await A.req('PUT', `/api/admin/test-series/${sid}`, { status: 'Published' }), 200, 'publish free series');
    const d = (await S3.req('GET', '/api/student/test-series')).json.data;
    const row = d.series.find((x) => x.id === sid);
    assert.strictEqual(row.category, 'COMEDK'); assert.strictEqual(row.access.canStart, true, 'free for signed-in student');
    const st = await S3.req('POST', `/api/student/tests/${t.json.data.id}/start`);
    assert.ok([200, 201].includes(st.status), `start: ${st.status} ${st.text}`);
    const H = await examSession(S3, st.json.attemptId);
    for (const [qid, o] of [[q.p1, 'A'], [q.p2, 'B'], [q.c1, 'A']]) ok(await S3.req('POST', `${base(st.json.attemptId)}/answers`, { questionId: qid, selectedOption: o }, H), 200, 'answer');
    const r = await S3.req('POST', `${base(st.json.attemptId)}/submit`, { finalScore: 1000 }, H);
    ok(r, 200, 'submit');
    // +4/0: two correct = 8, one wrong = 0, one blank = 0.
    assert.strictEqual(r.json.result.finalScore, 8, JSON.stringify(r.json.result).slice(0, 300));
    assert.strictEqual(anon.name, 'anonymous');
    assert.strictEqual((await anon.req('POST', `/api/student/tests/${t.json.data.id}/start`)).status, 401, 'anonymous cannot start a free test');
  });

  // ------------------------------------------------------------------ extensibility + hiding
  await step('S14', 'new category can be added (VITEEE); a Hidden category leaves discovery for students who never used it (not moved to All/Other); the student who already took its free series keeps it, uncategorised; access untouched', async () => {
    ok(await A.req('POST', '/api/admin/ts/categories', { key: 'VITEEE', name: 'VITEEE', examTags: ['VITEEE'] }), 201, 'add');
    assert.deepStrictEqual((await cats()).categories.map((c) => c.key), ['BITSAT', 'JEE_MAIN', 'COMEDK', 'VITEEE']);
    const comedkIds = (await cat('COMEDK')).seriesIds;
    ok(await A.req('PUT', '/api/admin/ts/categories/COMEDK', { status: 'Hidden' }), 200, 'hide COMEDK');
    for (const S of [S1, S2]) {
      const d = (await S.req('GET', '/api/student/test-series')).json.data;
      assert.ok(!d.categories.some((c) => c.key === 'COMEDK'), `${S.name}: chip hidden`);
      const leaked = d.series.filter((x) => comedkIds.includes(x.id));
      assert.deepStrictEqual(leaked.map((x) => x.id), [], `${S.name}: hidden-category series listed`);
      assert.ok(Object.values(d.groups).every((ids) => !ids.some((id) => comedkIds.includes(id))), `${S.name}: not in any group (All / Other / Available)`);
      assert.ok(Object.values(d.tests).every((list) => !list.some((x) => comedkIds.includes(x.seriesId))), `${S.name}: no tests from hidden series`);
    }
    // Dashboard: the free COMEDK series is no longer suggested to students who never used it; S3 keeps it.
    const dashIds = async (S) => { const j = (await S.req('GET', '/api/student/dashboard')).json; const d = j?.data || j; assert.ok(Array.isArray(d?.upcomingTests), `${S.name} dashboard`); return d.upcomingTests.map((t) => Number(t.paperId)); };
    for (const S of [S1, S2]) assert.ok(!(await dashIds(S)).includes(ctx.comedkSeries.id), `${S.name}: hidden free series not suggested on the dashboard`);
    assert.ok((await dashIds(S3)).includes(ctx.comedkSeries.id), 'S3: dashboard keeps the series it already uses');
    // S3 already took the free COMEDK series: kept under "My series" without a category (never in a chip / Other / Available).
    const d3 = (await S3.req('GET', '/api/student/test-series')).json.data;
    assert.ok(!d3.categories.some((c) => c.key === 'COMEDK'), 'S3: chip hidden');
    const kept = d3.series.find((x) => x.id === ctx.comedkSeries.id);
    assert.ok(kept && kept.access.canStart && kept.categoryHidden === true && kept.category === null, `S3 keeps the series: ${JSON.stringify(kept && { c: kept.category, h: kept.categoryHidden })}`);
    assert.ok(!d3.groups.available.includes(ctx.comedkSeries.id), 'S3: not offered as available');
    assert.ok(d3.results.some((r) => r.seriesId === ctx.comedkSeries.id), 'S3: historical result still listed');
    // Hiding is presentation only: the entitled student can still start the test directly.
    const mockId = readStore('test-papers').find((x) => x.seriesId === ctx.comedkSeries.id && x.testType === 'FULL_MOCK').id;
    const st = await S3.req('POST', `/api/student/tests/${mockId}/start`);
    assert.ok([200, 201].includes(st.status), `entitled start while hidden: ${st.status} ${st.text}`);
    ok(await A.req('PUT', '/api/admin/ts/categories/COMEDK', { status: 'Active' }), 200, 'restore');
    const back = (await S3.req('GET', '/api/student/test-series')).json.data;
    assert.ok(back.series.some((x) => x.id === ctx.comedkSeries.id && x.category === 'COMEDK'), 'visible again after restore');
  });

  // ------------------------------------------------------------------ series update API allowlist
  await step('S17', 'series update API: unknown / server-owned / wrongly typed fields refused (400) and nothing written; non-admins refused', async () => {
    const id = ctx.jeeSeries.id;
    const rec = () => JSON.stringify(readStore('test-series').find((x) => x.id === id));
    const before = rec();
    for (const body of [{ version: 99 }, { versions: [] }, { createdBy: 'x' }, { independentSale: { enabled: true, salesActive: true } }, { markingScheme: { positiveMarks: 100, negativeMarks: 0 } },
      { questionIds: [1] }, { title: 'ok', isAdmin: true }, { price: '1' }, { status: 'Deleted' }, { durationMinutes: 0 }, { title: 'x', examTag: '' }, {}]) {
      const r = await A.req('PUT', `/api/admin/test-series/${id}`, body);
      ok(r, 400, `refused ${JSON.stringify(body)}`);
    }
    const raw = await fetch(`${BASE}/api/admin/test-series/${id}`, { method: 'PUT', headers: { Origin: BASE, cookie: A.cookie(), 'x-csrf-token': A.csrf, 'content-type': 'application/json' }, body: '{not json' });
    assert.strictEqual(raw.status, 400, 'malformed JSON');
    ok(await A.req('PUT', '/api/admin/test-series/abc', { title: 'x' }), 400, 'bad id');
    assert.strictEqual((await anon.req('PUT', `/api/admin/test-series/${id}`, { title: 'x' })).status, 401);
    assert.strictEqual((await S1.req('PUT', `/api/admin/test-series/${id}`, { title: 'x' })).status, 403);
    assert.strictEqual((await F.req('PUT', `/api/admin/test-series/${id}`, { title: 'x' })).status, 403);
    ok(await A.req('PUT', `/api/admin/test-series/${id}`, { title: 'x' }, { 'x-csrf-token': 'forged' }), 403, 'forged CSRF');
    assert.strictEqual(rec(), before, 'series record byte-identical after every refused request');
  });

  await step('S18', 'series update API: allowed fields save; the classic editor payload still works; untouched fields keep their values', async () => {
    const id = ctx.jeeSeries.id;
    const cur = readStore('test-series').find((x) => x.id === id);
    const r = await A.req('PUT', `/api/admin/test-series/${id}`, { description: 'Updated by suite', targetYear: 2028 });
    ok(r, 200, 'partial update');
    const after = readStore('test-series').find((x) => x.id === id);
    assert.strictEqual(after.description, 'Updated by suite'); assert.strictEqual(after.targetYear, 2028);
    for (const k of ['title', 'examTag', 'price', 'status', 'patternId', 'independentSale', 'courseId', 'version']) assert.deepStrictEqual(after[k], cur[k], `${k} unchanged`);
    const classic = { courseId: null, showOnPublicSite: true, isFree: false, instructions: ['Read carefully'], title: `${TAG} BITSAT Full Mock Series ${RUN}`, examTag: 'BITSAT', targetYear: 2027, description: 'Suite series', durationMinutes: 180, totalQuestions: 130, totalMarks: 390, price: 499, status: 'Published' };
    ok(await A.req('PUT', `/api/admin/test-series/${ctx.bitsSeries.id}`, classic), 200, 'classic editor save');
  });

  // ------------------------------------------------------------------ score display includes bonus
  await step('S19', 'score display: BITSAT maximum shown as 390 + 36 bonus = 426 everywhere; stored result (414 / 390) unchanged; no-bonus test unchanged', async () => {
    const stored = readStore('test-attempts').find((a) => a.id === ctx.bitsAttempt);
    assert.strictEqual(stored.result.finalScore, 414); assert.strictEqual(stored.result.maximumMarks, 390); assert.strictEqual(stored.result.v2.bonusMaxMarks, 36);
    const d = (await S1.req('GET', '/api/student/test-series')).json.data;
    const t = d.series.find((x) => x.id === ctx.bitsSeries.id).tests.find((x) => x.id === ctx.bitsTest.id);
    assert.deepStrictEqual([t.maxMarks, t.mainMaxMarks, t.bonusMaxMarks, t.lastScore.score, t.lastScore.maxMarks], [426, 390, 36, 414, 426]);
    const res = d.results.find((x) => x.attemptId === ctx.bitsAttempt);
    assert.deepStrictEqual([res.score, res.maxMarks], [414, 426]);
    const rep = (await S1.req('GET', `${base(ctx.bitsAttempt)}/report`)).json;
    const q = (rep.data || rep).quick;
    assert.deepStrictEqual([q.score, q.maxMarks, q.totalMaxMarks, q.bonusMaxMarks], [414, 390, 426, 36]);
    const list = (await S1.req('GET', '/api/student/tests/attempts')).json;
    const row = (list.data || list.attempts || []).find((x) => x.id === ctx.bitsAttempt);
    assert.ok(row, 'attempt in classic list'); assert.strictEqual(row.maximumMarks, 426); assert.ok(row.percentage <= 100, `percentage ${row.percentage}`);
    const adm = (await A.req('GET', `/api/admin/ts/attempts?search=${ctx.bitsAttempt}`)).json.data.find((x) => x.id === ctx.bitsAttempt);
    assert.deepStrictEqual([adm.score.final, adm.score.max, adm.score.mainMax], [414, 426, 390]);
    const jee = (await S2.req('GET', '/api/student/test-series')).json.data.results.find((x) => x.attemptId === ctx.jeeAttempt);
    assert.deepStrictEqual([jee.score, jee.maxMarks], [7, 16], 'no bonus: maximum unchanged');
    assert.strictEqual(JSON.stringify(readStore('test-attempts').find((a) => a.id === ctx.bitsAttempt)), JSON.stringify(stored), 'reading never rewrites the attempt');
  });

  // ------------------------------------------------------------------ verification + bonus timer guards
  await step('S20', 'separate bonus timer refused on unverified configurations and tests; VERIFIED needs a recorded source; BITSAT / JEE Main / COMEDK stay unverified', async () => {
    const pat = (await A.req('GET', `/api/admin/ts/patterns/${ctx.bitsPattern.id}`)).json.data;
    const strip = ({ id, patternKey, version, status, publishedAt, createdAt, updatedAt, createdBy, updatedBy, ...rest }) => rest;
    const timer = await A.req('PUT', `/api/admin/ts/patterns/${pat.id}`, { ...strip(pat), bonus: { ...pat.bonus, separateTimer: true, durationMinutes: 20 }, expectedUpdatedAt: pat.updatedAt });
    ok(timer, 400, 'pattern bonus timer while unverified');
    assert.match(JSON.stringify(timer.json), /separate bonus timer/i);
    const noSrc = await A.req('PUT', `/api/admin/ts/patterns/${pat.id}`, { ...strip(pat), verification: { status: 'VERIFIED', source: '', note: '' }, expectedUpdatedAt: pat.updatedAt });
    ok(noSrc, 400, 'VERIFIED without a source');
    const tt = (await A.req('GET', `/api/admin/ts/tests/${ctx.bitsTest.id}`)).json.data;
    const { questions, exam, series, publishProblems, attempts, ...rest } = tt;
    const body = { ...rest, sections: tt.sections.map(({ questions: _q, ...x }) => x), bonus: { ...tt.bonus, separateTimer: true, durationMinutes: 20 }, expectedVersion: tt.version };
    const tr = await A.req('PUT', `/api/admin/ts/tests/${ctx.bitsTest.id}`, body);
    ok(tr, 400, 'test bonus timer on an unverified configuration');
    const pats = readStore('exam-patterns');
    for (const name of ['BITSAT (reference)', 'JEE Main (reference)']) {
      const p = pats.find((x) => x.name === name);
      assert.strictEqual(p.verification.status, 'UNVERIFIED', name); assert.strictEqual(p.bonus.separateTimer || false, false, `${name} timer off`);
    }
    const d = await cats();
    for (const c of d.categories.filter((x) => ['BITSAT', 'JEE_MAIN', 'COMEDK'].includes(x.key))) assert.notStrictEqual(c.configuration.state, 'VERIFIED', `${c.key} not verified`);
    assert.ok(!pats.some((p) => /comedk/i.test(p.name) && p.verification.status === 'VERIFIED'), 'no verified COMEDK configuration');
    assert.strictEqual(readStore('test-papers').find((x) => x.id === ctx.bitsTest.id).bonus.separateTimer, false);
  });

  // ------------------------------------------------------------------ hidden category: paid series
  await step('S21', 'hidden BITSAT: gone from public catalogue, detail page, sitemap, discovery and new purchases; the buyer keeps the series, tests, result and report; nothing revoked; restored afterwards', async () => {
    const sid = ctx.bitsSeries.id;
    // The isolated server runs in dev mode: a page compiled for the first time can make the next request
    // return a 5xx HTML error page. One retry for that case only, and it is printed.
    const jd = async (S, url) => {
      let r = await S.req('GET', url);
      if (!r.json && r.status >= 500) { console.log(`     (dev-server retry: ${S.name} GET ${url} -> ${r.status})`); await new Promise((z) => setTimeout(z, 3000)); r = await S.req('GET', url); }
      assert.ok(r.json && r.json.data, `${S.name} GET ${url}: ${r.status} ${r.text}`); return r.json.data;
    };
    const pub0 = (await jd(anon, '/api/test-series')).find((x) => x.id === sid);
    assert.ok(pub0, 'public before hiding');
    ok(await anon.req('GET', `/test-series/${pub0.slug}`), 200, 'public detail before');
    const s1Before = (await jd(S1, '/api/student/test-series')).series.find((x) => x.id === sid);
    assert.ok(s1Before && s1Before.access.canStart && s1Before.group === 'PURCHASED', 'S1 holds the purchase / grant');
    const seriesRec = JSON.stringify(readStore('test-series').find((x) => x.id === sid));
    const attemptsRec = JSON.stringify(readStore('test-attempts').filter((a) => Number(a.studentId) === Number(creds.student.id)));
    const { createJiti } = require(path.join(REPO, 'frontend', 'node_modules', 'jiti'));
    process.env.DATA_STORE_DIR = DATA; process.env.NODE_ENV = 'development';
    const jiti = createJiti(path.join(REPO, 'frontend', 'package.json'), { alias: { '@': path.join(REPO, 'frontend') } });
    const { PricingEngine } = await jiti.import('@/lib/commerce/pricing');
    const buyable = () => PricingEngine.isPurchasable(PricingEngine.getAuthoritativeCourse(`TS:${sid}`)).purchasable;
    const wasBuyable = buyable();

    ok(await A.req('PUT', '/api/admin/ts/categories/BITSAT', { status: 'Hidden' }), 200, 'hide BITSAT');
    try {
      // Public: catalogue, detail page (even by direct URL), sitemap.
      assert.ok(!(await jd(anon, '/api/test-series')).some((x) => x.id === sid), 'not in public catalogue');
      ok(await anon.req('GET', `/test-series/${pub0.slug}`), 404, 'public detail by direct URL');
      assert.ok(!(await anon.req('GET', '/sitemap.xml')).text.includes(pub0.slug), 'not in sitemap');
      // New purchases refused (server pricing rule); grants stay possible.
      assert.strictEqual(buyable(), false, 'new order refused while hidden');
      // Discovery: S2 (never bought) sees nothing, in either list, and the direct id is not found.
      const d2 = (await jd(S2, '/api/student/test-series'));
      assert.ok(!d2.series.some((x) => x.id === sid) && !d2.categories.some((c) => c.key === 'BITSAT'), 'S2: not discovered');
      const classic2 = (await jd(S2, '/api/student/tests'));
      assert.ok(!classic2.some((x) => x.id === sid), 'S2: not in the classic list');
      ok(await S2.req('GET', `/api/student/test-series/${sid}`), 404, 'S2: direct series id');
      ok(await S2.req('GET', `/api/student/tests/${ctx.bitsTest.id}`), 404, 'S2: direct test id');
      // The buyer keeps everything.
      const d1 = (await jd(S1, '/api/student/test-series'));
      const k = d1.series.find((x) => x.id === sid);
      assert.ok(k && k.access.canStart && k.group === 'PURCHASED' && k.categoryHidden === true && k.category === null, 'S1 keeps the series (uncategorised)');
      assert.ok(k.tests.some((t) => t.id === ctx.bitsTest.id && t.lastCompletedAttemptId === ctx.bitsAttempt), 'S1 keeps its tests and last attempt');
      assert.ok(d1.groups.purchased.includes(sid) && !d1.groups.available.includes(sid), 'S1: under purchased only');
      assert.ok(!d1.categories.some((c) => c.key === 'BITSAT'), 'S1: no BITSAT chip');
      assert.ok(d1.results.some((r) => r.attemptId === ctx.bitsAttempt && r.score === 414), 'S1: result listed');
      assert.ok((await jd(S1, '/api/student/tests')).some((x) => x.id === sid), 'S1: classic list');
      ok(await S1.req('GET', `/api/student/test-series/${sid}`), 200, 'S1: series detail');
      ok(await S1.req('GET', `/api/student/tests/${ctx.bitsTest.id}`), 200, 'S1: test detail');
      ok(await S1.req('GET', `${base(ctx.bitsAttempt)}/result`), 200, 'S1: result');
      ok(await S1.req('GET', `${base(ctx.bitsAttempt)}/report`), 200, 'S1: report');
      ok(await S1.req('GET', '/student/test-series'), 200, 'S1: page');
    } finally {
      ok(await A.req('PUT', '/api/admin/ts/categories/BITSAT', { status: 'Active' }), 200, 'restore BITSAT');
    }
    assert.ok((await jd(anon, '/api/test-series')).some((x) => x.id === sid), 'public again');
    assert.strictEqual(buyable(), wasBuyable, 'purchasability restored');
    const s1After = (await jd(S1, '/api/student/test-series')).series.find((x) => x.id === sid);
    assert.ok(s1After && s1After.access.canStart && s1After.group === 'PURCHASED' && s1After.category === 'BITSAT', 'S1 access intact, categorised again');
    assert.strictEqual(JSON.stringify(readStore('test-series').find((x) => x.id === sid)), seriesRec, 'series record untouched');
    assert.strictEqual(JSON.stringify(readStore('test-attempts').filter((a) => Number(a.studentId) === Number(creds.student.id))), attemptsRec, 'S1 attempts untouched');
  });

  // ------------------------------------------------------------------ admin pages render; protected
  await step('S15', 'simplified admin pages: admin 200; anonymous redirected to login; student kept out', async () => {
    const pages = ['/admin/test-series/categories', '/admin/test-series/series', '/admin/test-series/series/new', `/admin/test-series/series/${ctx.bitsSeries.id}`, '/admin/test-series/create-test', '/admin/test-series/results', `/admin/test-series/tests/${ctx.bitsTest.id}`, '/admin/test-series/attempts', '/admin/test-series/analytics'];
    for (const p of pages) {
      ok(await A.req('GET', p), 200, `admin ${p}`);
      const a = await anon.req('GET', p);
      assert.ok([302, 303, 307, 308].includes(a.status) && /login/.test(a.location), `anon ${p}: ${a.status} ${a.location}`);
      const s = await S1.req('GET', p);
      assert.ok([302, 303, 307, 308, 403, 404].includes(s.status), `student ${p}: ${s.status}`);
    }
    ok(await S1.req('GET', '/student/test-series'), 200, 'student page');
  });

  // ------------------------------------------------------------------ preservation
  await step('S16', 'pre-existing series, questions, attempts, tests, Exam Master and courses unchanged; no series re-tagged', async () => {
    const same = (name, b) => { const now = snap(name); for (const [id, v] of b) assert.strictEqual(now.get(id), v, `${name} #${id} changed`); };
    same('test-series', before.series); same('questions', before.questions); same('test-attempts', before.attempts); same('test-papers', before.papers); same('exams', before.exams); same('courses', before.courses);
    const tags = new Set(readStore('test-series').map((s) => s.examTag));
    assert.ok([...tags].every((t) => ['BITSAT', 'JEE Main', 'COMEDK'].includes(t)), `tags: ${[...tags]}`);
  });

  const failed = results.filter((r) => r[1] !== 'PASS');
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  fs.writeFileSync(path.join(ROOT, `ts-simplified-results-${RUN}.json`), JSON.stringify({ run: RUN, at: new Date().toISOString(), results }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
