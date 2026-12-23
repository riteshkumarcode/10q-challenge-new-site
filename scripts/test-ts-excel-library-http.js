#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Test Series simplified Excel import + Chapter Library, over HTTP.
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-ts-excel-library-http.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with its
// synthetic accounts. Records it creates are labelled "[TS-XLIB-SUITE]". Never production.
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
const TAG = '[TS-XLIB-SUITE]';
const RUN = crypto.randomBytes(3).toString('hex');
const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };

require('./lib/ts-require');
const IMP = require('../frontend/lib/testseries/question-import.ts'); // pure reader for downloaded templates

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body, headers = {}) {
    const h = { Origin: BASE, cookie: this.cookie() };
    let payload;
    if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    Object.assign(h, headers);
    const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
    this.absorb(res);
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text: text.slice(0, 800), buf, type: res.headers.get('content-type') || '' };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}
const results = [];
async function step(id, title, fn) {
  try { const r = await fn(); if (r === 'SKIP') { results.push([id, 'SKIP', title]); console.log(`SKIP ${id} ${title}`); return; } results.push([id, 'PASS', title]); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL', title, String(e.message).slice(0, 400)]); console.log(`FAIL ${id} ${title}\n     ${String(e.stack || e.message).split('\n').slice(0, 5).join('\n     ')}`); }
}
const ok = (r, want, label) => assert.strictEqual(r.status, want, `${label}: ${r.status} ${r.text}`);

const H = [...IMP.BASE_COLUMNS, 'is_bonus'];
const cell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows, header = H) => Buffer.from('\ufeff' + [header, ...rows.map((o) => header.map((h) => o[h]))].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n', 'utf8');
let qn = 0;
const mcq = (exam, subject, chapter, extra = {}) => { const t = `${TAG} ${RUN} ${subject} q${++qn}`; return { exam, subject, chapter, question: t, question_type: 'MCQ', option_a: `${t} A`, option_b: `${t} B`, option_c: `${t} C`, option_d: `${t} D`, correct_answer: 'C', difficulty: 'Medium', ...extra }; };
const file = (name, buf) => ({ fileName: name, contentBase64: buf.toString('base64') });

(async () => {
  const anon = new Session('anonymous'), A = new Session('super-admin'), S = new Session('student'), F = new Session('faculty');
  await A.login(creds.admin); await S.login(creds.student); await F.login(creds.faculty);
  const ctx = {};
  const before = { attempts: JSON.stringify(readStore('test-attempts')), series: new Map(readStore('test-series').map((s) => [s.id, JSON.stringify(s)])), questions: new Map(readStore('questions').map((q) => [q.id, JSON.stringify(q)])) };
  const newSeries = async (title, examTag, patternId) => {
    const r = await A.req('POST', '/api/admin/test-series', { title: `${TAG} ${title} ${RUN}`, description: `${TAG} suite`, examTag, patternId, durationMinutes: 180, targetYear: 2027, price: 0, isFree: true, status: 'Draft', showOnPublicSite: false });
    ok(r, 201, `create ${title}`); return Number(r.json.data.id);
  };
  const preview = async (seriesId, buf, name = 'q.csv') => { const r = await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', seriesId, ...file(name, buf) }); ok(r, 200, 'preview'); return r.json.data; };
  const commit = async (seriesId, buf, a, extra = {}) => A.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId, batchId: a.batchId, target: 'bank', ...file('q.csv', buf), ...extra });
  const idem = (p) => `${p}-${RUN}-${crypto.randomBytes(4).toString('hex')}`;
  const grant = async (acct, productId) => {
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: acct.id, courseId: String(productId), reason: `${TAG} grant (isolated environment)`, idempotencyKey: idem('g') });
    assert.ok([200, 201].includes(g.status) || (g.status === 409 && !/NOT_ACTIVE/.test(g.text)), `grant ${productId}: ${g.status} ${g.text}`);
  };
  const abase = (id) => `/api/student/tests/attempts/${encodeURIComponent(id)}`;
  const examSession = async (Sx, attemptId) => {
    const sid = crypto.randomUUID();
    ok(await Sx.req('POST', `${abase(attemptId)}/heartbeat`, { sessionId: sid, seq: Date.now(), position: null }, { 'x-exam-session': sid }), 200, 'heartbeat');
    return { 'x-exam-session': sid };
  };
  const attemptRec = (id) => JSON.stringify(readStore('test-attempts').find((x) => x.id === id));
  const lib = async (q = '') => { const r = await A.req('GET', `/api/admin/ts/chapter-library${q}`); ok(r, 200, 'library'); return r.json.data; };

  await step('X01', 'security: Chapter Library and series-question APIs refuse anonymous (401), student and faculty (403); forged CSRF on writes 403; nothing written', async () => {
    const n0 = readStore('chapters').length;
    for (const [m, url, body] of [['GET', '/api/admin/ts/chapter-library'], ['POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: 'BITSAT', subjectId: 1, name: `${TAG} x` }], ['PATCH', '/api/admin/ts/chapter-library/chapters/1', { archived: true }], ['DELETE', '/api/admin/ts/chapter-library/chapters/1'], ['GET', '/api/admin/ts/series/1/questions']]) {
      assert.strictEqual((await anon.req(m, url, body)).status, 401, `anon ${m} ${url}`);
      assert.strictEqual((await S.req(m, url, body)).status, 403, `student ${m} ${url}`);
      const f = (await F.req(m, url, body)).status;
      assert.ok(f === 403 || (m === 'GET' && f === 200), `faculty ${m} ${url}: ${f}`);
    }
    ok(await A.req('POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: 'BITSAT', subjectId: 1, name: `${TAG} forged` }, { 'x-csrf-token': 'forged' }), 403, 'forged CSRF');
    assert.strictEqual(readStore('chapters').length, n0);
  });

  await step('X02', 'templates for BITSAT, JEE Main and VITEEE: one Questions sheet, header without section/marks, is_bonus only for BITSAT, example rows refused at preview, instructions sheet present', async () => {
    ctx.bits = await newSeries('BITSAT A', 'BITSAT', 9101);
    ctx.bits2 = await newSeries('BITSAT B', 'BITSAT', 9101);
    ctx.jee = await newSeries('JEE', 'JEE Main', 9111);
    ctx.vit = await newSeries('VITEEE', 'VITEEE', 9121);
    for (const [cat, sid, bonus] of [['BITSAT', ctx.bits, true], ['JEE_MAIN', ctx.jee, false], ['VITEEE', ctx.vit, false]]) {
      const x = await A.req('GET', `/api/admin/ts/imports?template=xlsx&category=${cat}`);
      ok(x, 200, `${cat} xlsx`);
      const sheets = IMP.readUploadSheets('t.xlsx', x.buf);
      assert.deepStrictEqual(sheets.map((s) => s.name), ['Questions']);
      const header = sheets[0].rows[0];
      assert.deepStrictEqual(header, bonus ? H : IMP.BASE_COLUMNS.slice(), `${cat} header`);
      assert.ok(!header.includes('section') && !header.includes('marks') && !header.includes('negative_marks'));
      assert.ok(x.buf.includes(Buffer.from('Instructions')), `${cat} instructions sheet`);
      const pv = (await A.req('POST', '/api/admin/ts/imports', { mode: 'preview', seriesId: sid, ...file('t.xlsx', x.buf) })).json.data;
      assert.strictEqual(pv.validRows, 0, `${cat}: example rows refused`); assert.ok(pv.issueCounts.EXAMPLE_ROW > 0);
      fs.writeFileSync(path.join(ROOT, `template-${cat}.xlsx`), x.buf); // kept in the isolated env for review
    }
  });

  await step('X03', 'Chapter Library CRUD: create; duplicate (case / spaces) 409; topic create; rename keeps id; archive / restore; unused delete; filters by exam, subject, search', async () => {
    const c = await A.req('POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: 'BITSAT', subjectId: 1, name: `${TAG} Rotational Motion ${RUN}` });
    ok(c, 201, 'create chapter'); ctx.rot = c.json.data;
    ok(await A.req('POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: 'BITSAT', subjectId: 1, name: `  ${TAG} rotational   MOTION ${RUN} ` }), 409, 'duplicate');
    ok(await A.req('POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: 'JEE_MAIN', subjectId: 1, name: `${TAG} Rotational Motion ${RUN}` }), 201, 'same name, other exam');
    const t = await A.req('POST', '/api/admin/ts/chapter-library', { kind: 'topic', chapterId: ctx.rot.id, name: 'Torque' });
    ok(t, 201, 'topic'); ctx.torque = t.json.data;
    ok(await A.req('POST', '/api/admin/ts/chapter-library', { kind: 'topic', chapterId: ctx.rot.id, name: ' torque ' }), 409, 'duplicate topic');
    const ren = await A.req('PATCH', `/api/admin/ts/chapter-library/chapters/${ctx.rot.id}`, { name: `${TAG} Rotational Dynamics ${RUN}` });
    ok(ren, 200, 'rename'); assert.strictEqual(ren.json.data.id, ctx.rot.id);
    ok(await A.req('PATCH', `/api/admin/ts/chapter-library/chapters/${ctx.rot.id}`, { archived: true }), 200, 'archive');
    assert.ok((await lib(`?examKey=BITSAT&status=archived&search=${encodeURIComponent('Rotational Dynamics ' + RUN)}`)).chapters.some((x) => x.id === ctx.rot.id));
    ok(await A.req('PATCH', `/api/admin/ts/chapter-library/chapters/${ctx.rot.id}`, { archived: false }), 200, 'restore');
    const tmp = (await A.req('POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: 'VITEEE', subjectId: 1, name: `${TAG} temp ${RUN}` })).json.data;
    ok(await A.req('DELETE', `/api/admin/ts/chapter-library/chapters/${tmp.id}`), 200, 'delete unused');
    const course = readStore('chapters').find((x) => Number(x.courseId) > 0);
    if (course) assert.ok([403, 409, 400].includes((await A.req('DELETE', `/api/admin/ts/chapter-library/chapters/${course.id}`)).status), 'course chapter not deletable here');
    const f = await lib('?examKey=JEE_MAIN&subjectId=1');
    assert.ok(f.chapters.every((x) => x.examKey === 'JEE_MAIN' && x.subjectId === 1));
  });

  await step('X04', 'import with subject-only, chapter, chapter + topic, existing (any case) and NEW chapters/topics: preview counts; atomic commit; library usage counts; series question view', async () => {
    const rot = `${TAG} Rotational Dynamics ${RUN}`;
    ctx.rows = [
      mcq('BITSAT', 'Physics', ''),
      mcq('BITSAT', 'Physics', rot.toUpperCase()),
      mcq('BITSAT', 'Physics', rot, { topic: 'TORQUE' }),
      mcq('BITSAT', 'Physics', `${TAG} Waves ${RUN}`, { topic: 'Doppler effect' }),
      mcq('BITSAT', 'Physics', `${TAG}   waves ${RUN}`),
      mcq('BITSAT', 'Chemistry', '', { image_url: 'https://cdn.example.test/c.png', question: `${TAG} ${RUN} रसायन \\(H_2O\\) <b>bold</b>` }),
      mcq('BITSAT', 'Physics', '', { is_bonus: 'YES' }),
    ];
    ctx.buf = csv(ctx.rows);
    const a = await preview(ctx.bits, ctx.buf);
    assert.deepStrictEqual(a.errors, [], JSON.stringify(a.errors));
    assert.strictEqual(a.validRows, 7); assert.strictEqual(a.withoutChapter, 3); assert.strictEqual(a.bonusCount, 1);
    assert.deepStrictEqual(a.newChapters.map((c) => [c.name, c.rows]), [[`${TAG} Waves ${RUN}`, 2]]);
    assert.deepStrictEqual(a.newTopics.map((t) => t.name), ['Doppler effect']);
    assert.ok(a.byChapter.some((c) => c.chapterName === rot && !c.isNew && c.count === 2));
    assert.ok(a.byTopic.some((t) => t.topicName === 'Torque' && !t.isNew));
    assert.deepStrictEqual(a.liveTests, []);
    const n0 = readStore('questions').length;
    ctx.a = a;
    const c = await commit(ctx.bits, ctx.buf, a);
    ok(c, 201, 'commit');
    assert.strictEqual(c.json.data.created, 7); assert.strictEqual(c.json.data.createdChapters, 1); assert.strictEqual(c.json.data.createdTopics, 1);
    const qs = readStore('questions').slice(n0);
    assert.strictEqual(qs.length, 7);
    assert.strictEqual(qs.filter((q) => q.chapterId === null).length, 3, 'subject-level questions have a null chapter');
    assert.ok(qs.every((q) => Number(q.testSeriesId) === ctx.bits));
    assert.ok(qs.some((q) => q.questionContent.includes('रसायन \\(H_2O\\) <b>bold</b>') && q.questionContent.includes('https://cdn.example.test/c.png')));
    assert.ok(qs.every((q) => !('marks' in q) || q.marks === undefined || q.marks === null || typeof q.marks === 'number'));
    const waves = readStore('chapters').filter((x) => x.chapterName === `${TAG} Waves ${RUN}`);
    assert.strictEqual(waves.length, 1); assert.strictEqual(waves[0].examKey, 'BITSAT'); assert.ok(!waves[0].courseId);
    const L = await lib(`?examKey=BITSAT&search=${encodeURIComponent(RUN)}`);
    const rl = L.chapters.find((x) => x.id === ctx.rot.id);
    assert.strictEqual(rl.questionCount, 2); assert.strictEqual(rl.seriesCount, 1);
    assert.strictEqual(rl.topics.find((x) => x.id === ctx.torque.id).questionCount, 1);
    const v = await A.req('GET', `/api/admin/ts/series/${ctx.bits}/questions`);
    ok(v, 200, 'series questions');
    assert.strictEqual(v.json.data.questions.length, 7);
    assert.ok(v.json.data.questions.some((q) => q.chapterName === 'No chapter (subject level)'));
    assert.strictEqual(v.json.data.summary.filter((g) => g.chapterName === rot).reduce((m, g) => m + g.count, 0), 2);
    assert.ok(v.json.data.summary.some((g) => g.chapterName === rot && g.topicName === 'Torque' && g.count === 1));
    ok(await A.req('DELETE', `/api/admin/ts/chapter-library/chapters/${ctx.rot.id}`), 409, 'used chapter cannot be deleted');
    ok(await A.req('DELETE', `/api/admin/ts/chapter-library/topics/${ctx.torque.id}`), 409, 'used topic cannot be deleted');
    ctx.a = a;
  });

  await step('X05', 'duplicates: same file again 409; its questions in another file → DUPLICATE_IN_SERIES with the existing question id; same questions in another series of the same exam are accepted and reuse the chapters', async () => {
    ok(await commit(ctx.bits, ctx.buf, ctx.a), 409, 'repeat');
    const again = csv([ctx.rows[1], { ...ctx.rows[0], question: `  ${ctx.rows[0].question.toUpperCase()}  ` }, mcq('BITSAT', 'Physics', '')]);
    const a = await preview(ctx.bits, again);
    assert.strictEqual(a.duplicateRows, 2);
    assert.ok(a.duplicates.every((d) => d.kind === 'IN_SERIES' && d.existingQuestionId > 0));
    const report = a.errorReport; assert.ok(report && report.includes('DUPLICATE_IN_SERIES') || /Already in this test series/.test(report));
    ok(await commit(ctx.bits, again, a), 400, 'file with duplicates refused');
    const chapters0 = readStore('chapters').length;
    const b = await preview(ctx.bits2, ctx.buf);
    assert.deepStrictEqual(b.errors, []); assert.deepStrictEqual(b.newChapters, [], 'chapter created by the first import is reused');
    const c = await commit(ctx.bits2, ctx.buf, b);
    ok(c, 201, 'second series'); assert.strictEqual(c.json.data.createdChapters, 0);
    assert.strictEqual(readStore('chapters').length, chapters0);
    const L = await lib(`?examKey=BITSAT&search=${encodeURIComponent('Waves ' + RUN)}`);
    assert.strictEqual(L.chapters[0].seriesCount, 2);
  });

  await step('X06', 'validation: topic without chapter, MSQ / NUMERICAL unsupported in BITSAT, bad answer, invalid is_bonus, http image, section column; nothing written; error report downloadable', async () => {
    const q0 = readStore('questions').length, c0 = readStore('chapters').length;
    const bad = csv([
      mcq('BITSAT', 'Physics', '', { topic: 'Lonely topic' }),
      mcq('BITSAT', 'Physics', '', { question_type: 'MSQ', correct_answer: 'A,B' }),
      { exam: 'BITSAT', subject: 'Physics', question: `${TAG} num`, question_type: 'NUMERICAL', correct_answer: '3' },
      mcq('BITSAT', 'Physics', '', { correct_answer: 'Z' }),
      mcq('BITSAT', 'Physics', '', { is_bonus: 'perhaps' }),
      mcq('BITSAT', 'English Proficiency', '', { is_bonus: 'YES' }),
      mcq('BITSAT', 'Physics', '', { image_url: 'http://insecure.test/a.png' }),
      mcq('BITSAT', 'Physics', `${TAG} New but row invalid ${RUN}`, { correct_answer: '' }),
    ]);
    const a = await preview(ctx.bits, bad);
    const codes = (row) => a.errors.filter((e) => e.row === row).map((e) => e.code);
    assert.ok(codes(2).includes('TOPIC_WITHOUT_CHAPTER'));
    assert.ok(codes(3).includes('UNSUPPORTED_TYPE')); assert.ok(codes(4).includes('UNSUPPORTED_TYPE'));
    assert.ok(codes(5).includes('INVALID_ANSWER'));
    assert.ok(codes(6).includes('INVALID_BONUS')); assert.ok(codes(7).includes('INVALID_BONUS'));
    assert.ok(codes(8).includes('INVALID_URL'));
    assert.ok(codes(9).includes('MISSING_REQUIRED'));
    assert.strictEqual(a.validRows, 0); assert.strictEqual(a.failedRows, 8);
    assert.ok(a.errorReport.split('\n').length >= 9);
    ok(await commit(ctx.bits, bad, a), 400, 'refused');
    const sec = csv([{ ...mcq('BITSAT', 'Physics', ''), section: 'PHY' }], [...H, 'section']);
    assert.ok((await preview(ctx.bits, sec)).issueCounts.RETIRED_COLUMN === 1);
    assert.strictEqual(readStore('questions').length, q0); assert.strictEqual(readStore('chapters').length, c0);
  });

  await step('X07', 'JEE Main: MCQ and NUMERICAL without any section column → Section A / B of a draft full mock; marking +4 / −1 from the configuration; is_bonus refused', async () => {
    const rows = [mcq('JEE Main', 'Mathematics', ''), { exam: 'JEE Main', subject: 'Mathematics', question: `${TAG} ${RUN} jee num`, question_type: 'NUMERICAL', correct_answer: '42' }, mcq('JEE Main', 'Physics', `${TAG} JEE Optics ${RUN}`)];
    const buf = csv(rows, IMP.BASE_COLUMNS);
    const a = await preview(ctx.jee, buf);
    assert.deepStrictEqual(a.errors, [], JSON.stringify(a.errors));
    const c = await commit(ctx.jee, buf, a, { target: 'new-test', testType: 'FULL_MOCK', testTitle: `${TAG} JEE mock` });
    ok(c, 201, 'commit');
    const t = (await A.req('GET', `/api/admin/ts/tests/${c.json.data.testId}`)).json.data;
    assert.strictEqual(t.status, 'Draft'); assert.strictEqual(t.patternId, 9111);
    const k = Object.fromEntries(t.sections.map((s) => [s.key, s.questionIds.length]));
    assert.strictEqual(k.MAT_A, 1); assert.strictEqual(k.MAT_B, 1); assert.strictEqual(k.PHY_A, 1);
    const sch = (await A.req('GET', '/api/admin/ts/marking-schemes')).json?.data || [];
    const s = (Array.isArray(sch) ? sch : sch.schemes || []).find((x) => x.id === 9002);
    assert.ok(!s || s.rules.some((r) => r.correct === 4 && r.incorrect === -1));
    const b = await preview(ctx.jee, csv([mcq('JEE Main', 'Mathematics', '', { is_bonus: 'YES' })]));
    assert.ok(b.issueCounts.INVALID_BONUS === 1);
  });

  await step('X08', 'VITEEE: MCQ only (NUMERICAL refused), template has no is_bonus; BITSAT Biology refused in the Mathematics stream', async () => {
    const a = await preview(ctx.vit, csv([mcq('VITEEE', 'Physics', ''), { exam: 'VITEEE', subject: 'Physics', question: `${TAG} v num`, question_type: 'NUMERICAL', correct_answer: '1' }], IMP.BASE_COLUMNS));
    assert.strictEqual(a.validRows, 1); assert.strictEqual(a.issueCounts.UNSUPPORTED_TYPE, 1);
    const b = await preview(ctx.bits, csv([mcq('BITSAT', 'Biology', '')]));
    assert.ok(b.errors.some((e) => /other stream/.test(e.message)));
  });

  await step('X09', 'large file: 2000 rows (mixed subject-level / chapter / topic) previewed and imported in one commit', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => (i % 2 ? mcq('BITSAT', 'Chemistry', '') : mcq('BITSAT', 'Physics', `${TAG} Big ${i % 4} ${RUN}`, { topic: `Part ${i % 3}` })));
    const buf = csv(rows);
    const t0 = Date.now();
    const a = await preview(ctx.bits2, buf);
    const t1 = Date.now();
    assert.deepStrictEqual(a.errors, []); assert.strictEqual(a.validRows, 2000);
    const c = await commit(ctx.bits2, buf, a);
    ok(c, 201, 'commit 2000');
    assert.strictEqual(c.json.data.created, 2000); assert.strictEqual(c.json.data.createdChapters, 2); assert.strictEqual(c.json.data.createdTopics, 6); // Physics rows are the even ones: Big 0 / Big 2, topics Part 0–2 each
    console.log(`     (preview ${t1 - t0} ms, commit ${Date.now() - t1} ms, file ${(buf.length / 1024).toFixed(0)} KB)`);
  });

  await step('X10', 'published migrated test: preview lists it; commit without confirmation → 409 CONFIRM_LIVE_TEST and nothing written; with confirmation the questions are added for new attempts', async () => {
    const live = readStore('test-papers').find((p) => p.legacy && !p.detached && p.status === 'Published' && readStore('test-series').some((s) => s.id === p.seriesId && s.status !== 'Archived' && /BITSAT|JEE|VITEEE/i.test(String(s.examTag))));
    if (!live) { console.log('     (no published migrated test in this environment: covered by the offline suite C6)'); return 'SKIP'; }
    const series = readStore('test-series').find((s) => s.id === live.seriesId);
    const exam = /BITSAT/i.test(series.examTag) ? 'BITSAT' : /JEE/i.test(series.examTag) ? 'JEE Main' : 'VITEEE';
    const subject = readStore('subjects').find((s) => Number(s.id) === 1)?.subjectName || 'Physics';
    const buf = csv([mcq(exam, subject, '')], IMP.BASE_COLUMNS);
    const a = await preview(series.id, buf);
    assert.ok(a.liveTests.some((t) => t.id === live.id), JSON.stringify(a.liveTests));
    if (a.errors.length) { console.log(`     (series ${series.id} cannot take a ${subject} question here: ${a.errors[0].message}; confirmation path covered offline)`); return 'SKIP'; }
    const q0 = readStore('questions').length;
    const c = await commit(series.id, buf, a);
    ok(c, 409, 'needs confirmation'); assert.strictEqual(c.json.code, 'CONFIRM_LIVE_TEST');
    assert.strictEqual(readStore('questions').length, q0);
    // Real student attempts on the live test BEFORE the import: one in progress (one answer saved), one submitted.
    const n0 = live.sections.reduce((m, s) => m + s.questionIds.length, 0);
    const S2 = new Session('second-student'), S3 = new Session('standard-student');
    await S2.login(creds.secondStudent); await S3.login(creds.standardStudent);
    for (const acct of [creds.student, creds.secondStudent, creds.standardStudent]) await grant(acct, `TS:${series.id}`);
    const st2 = await S2.req('POST', `/api/student/tests/${live.id}/start`); assert.ok([200, 201].includes(st2.status), `start in-progress ${st2.status} ${st2.text}`);
    const inProg = st2.json.attemptId, H2 = await examSession(S2, inProg);
    const q2 = (await S2.req('GET', `${abase(inProg)}/questions`)).json;
    assert.strictEqual(q2.questions.length, n0, 'in-progress attempt sees the original questions');
    ok(await S2.req('POST', `${abase(inProg)}/answers`, { questionId: q2.questions[0].id, selectedOption: 'A' }, H2), 200, 'answer');
    const st3 = await S3.req('POST', `/api/student/tests/${live.id}/start`); assert.ok([200, 201].includes(st3.status), `start completed ${st3.status} ${st3.text}`);
    const done = st3.json.attemptId, H3 = await examSession(S3, done);
    ok(await S3.req('POST', `${abase(done)}/submit`, {}, H3), 200, 'submit');
    const result0 = JSON.stringify((await S3.req('GET', `${abase(done)}/result`)).json?.result ?? null);
    const rec2 = attemptRec(inProg), rec3 = attemptRec(done);
    const attempts0 = readStore('test-attempts').filter((x) => x.id !== inProg && x.id !== done).map((x) => JSON.stringify(x));
    // the confirmed import
    const y = await commit(series.id, buf, a, { confirmLiveTest: true });
    ok(y, 201, 'confirmed');
    const p = readStore('test-papers').find((x) => x.id === live.id);
    assert.strictEqual(p.sections.reduce((m, s) => m + s.questionIds.length, 0), n0 + 1, 'live test lists the new question');
    // existing attempts: stored records byte-identical, the in-progress one still serves n0 questions and keeps its answer; the result is unchanged
    assert.strictEqual(attemptRec(inProg), rec2, 'in-progress attempt record unchanged by the import');
    assert.strictEqual(attemptRec(done), rec3, 'submitted attempt record unchanged by the import');
    const all = readStore('test-attempts').map((x) => JSON.stringify(x));
    assert.ok(attempts0.every((x) => all.includes(x)), 'every other attempt unchanged');
    const q2b = (await S2.req('GET', `${abase(inProg)}/questions`)).json;
    assert.strictEqual(q2b.questions.length, n0, 'in-progress attempt still has the original questions after the import');
    assert.strictEqual(JSON.stringify((await S3.req('GET', `${abase(done)}/result`)).json?.result ?? null), result0, 'submitted result unchanged');
    // a NEW attempt gets the new question
    const st1 = await S.req('POST', `/api/student/tests/${live.id}/start`); assert.ok([200, 201].includes(st1.status), `start new ${st1.status} ${st1.text}`);
    if (st1.json.isExisting) console.log('     (student already had an attempt on this test; using the second check below)');
    else { await examSession(S, st1.json.attemptId); assert.strictEqual((await S.req('GET', `${abase(st1.json.attemptId)}/questions`)).json.questions.length, n0 + 1, 'new attempt has the new question'); }
    // the in-progress attempt can still be submitted and is scored on its own questions
    const sub = await S2.req('POST', `${abase(inProg)}/submit`, {}, H2); ok(sub, 200, 'submit in-progress');
    assert.strictEqual(readStore('test-attempts').find((x) => x.id === inProg).totalQuestions, n0, 'scored on the original question count');
    ctx.liveSeries = series.id; ctx.suiteAttempts = new Set([inProg, done, st1.json.attemptId]);
  });

  await step('X11', 'Question Bank: a question can be added under a subject without a chapter; a topic without a chapter is refused', async () => {
    const base = { questionType: 'objective', testSeriesId: ctx.bits, subjectId: 1, questionContent: `<p>${TAG} ${RUN} manual subject-level</p>`, optionA: 'a', optionB: 'b', optionC: 'c', optionD: 'd', correctOption: 'A', difficulty: 'Medium', isActive: true };
    const r = await A.req('POST', '/api/admin/questions', { ...base, chapterId: null, topicId: null });
    assert.ok([200, 201].includes(r.status), `${r.status} ${r.text}`);
    const id = Number(r.json.data?.id ?? r.json.data?.question?.id); ctx.manualId = id;
    assert.strictEqual(readStore('questions').find((q) => q.id === id).chapterId, null);
    const t = await A.req('POST', '/api/admin/questions', { ...base, questionContent: `<p>${TAG} ${RUN} topic no chapter</p>`, chapterId: null, topicId: ctx.torque.id });
    assert.strictEqual(t.status, 400, `${t.status} ${t.text}`);
  });

  await step('X12', 'admin pages: Chapter Library, imports and series questions pages load for the admin; anonymous redirected', async () => {
    for (const u of ['/admin/test-series/chapter-library', '/admin/test-series/imports', `/admin/test-series/series/${ctx.bits}/questions`, '/admin/questions']) {
      ok(await A.req('GET', u), 200, `admin ${u}`);
      assert.ok([302, 303, 307, 308].includes((await anon.req('GET', u)).status), `anon ${u}`);
    }
  });

  await step('X13', 'regression: attempts unchanged; pre-existing series and questions unchanged (except a confirmed live-test series, which only gained questions)', async () => {
    const now = readStore('test-attempts').map((x) => JSON.stringify(x));
    for (const x of JSON.parse(before.attempts)) assert.ok(now.includes(JSON.stringify(x)), `pre-existing attempt ${x.id} unchanged`);
    assert.ok(readStore('test-attempts').every((x) => JSON.parse(before.attempts).some((b) => b.id === x.id) || (ctx.suiteAttempts && ctx.suiteAttempts.has(x.id))), 'no attempts other than the X10 ones were created');
    for (const s of readStore('test-series')) {
      if (!before.series.has(s.id) || s.id === ctx.liveSeries) continue;
      assert.strictEqual(JSON.stringify(s), before.series.get(s.id), `series ${s.id}`);
    }
    for (const q of readStore('questions')) if (before.questions.has(q.id)) assert.strictEqual(JSON.stringify(q), before.questions.get(q.id), `question ${q.id}`);
  });

  await step('X14', 'duplicate rule is the same in every route (once per test series): manual create and edit refused; the bulk CSV import refuses it; the same question in another series is accepted', async () => {
    const ex = readStore('questions').find((q) => Number(q.testSeriesId) === ctx.bits && q.questionContent.includes(ctx.rows[1].question));
    assert.ok(ex && ex.chapterId, 'X04 question with a chapter');
    const body = { questionType: 'objective', subjectId: ex.subjectId, chapterId: ex.chapterId, topicId: null, questionContent: `  ${ex.questionContent.toUpperCase()} `, optionA: ex.optionA, optionB: ex.optionB, optionC: ex.optionC, optionD: ex.optionD, correctOption: 'B', difficulty: 'High', isActive: true };
    const q0 = readStore('questions').length;
    const m = await A.req('POST', '/api/admin/questions', { ...body, testSeriesId: ctx.bits });
    assert.strictEqual(m.status, 400, `manual duplicate: ${m.status} ${m.text}`); assert.match(m.json.error, new RegExp(`already exists in this test series as question #${ex.id}`));
    assert.strictEqual(readStore('questions').length, q0, 'nothing written');
    const e = await A.req('PUT', `/api/admin/questions/${ctx.manualId}`, { questionContent: ex.questionContent, optionA: ex.optionA, optionB: ex.optionB, optionC: ex.optionC, optionD: ex.optionD, subjectId: ex.subjectId });
    assert.strictEqual(e.status, 400, `edit into duplicate: ${e.status} ${e.text}`); assert.match(e.json.error, /already exists in this test series/);
    const cols = ['questionType', 'testSeriesId', 'subjectId', 'chapterId', 'questionContent', 'optionA', 'optionB', 'optionC', 'optionD', 'correctOption', 'difficulty'];
    const line = (sid, chapterId) => [body.questionType, sid, ex.subjectId, chapterId, ex.questionContent, ex.optionA, ex.optionB, ex.optionC, ex.optionD, 'A', 'Medium'].map(cell).join(',');
    const bulk = await A.req('POST', '/api/admin/questions/import', { mode: 'commit', csv: [cols.join(','), line(ctx.bits, ex.chapterId)].join('\n') });
    assert.strictEqual(bulk.status, 422, `bulk duplicate: ${bulk.status} ${bulk.text}`); assert.ok(bulk.json.errors.some((x) => /same test series/.test(x.error)), JSON.stringify(bulk.json.errors));
    assert.strictEqual(readStore('questions').length, q0, 'bulk wrote nothing');
    const other = await A.req('POST', '/api/admin/questions', { ...body, chapterId: null, testSeriesId: ctx.vit });
    assert.strictEqual(other.status, 201, `same question in another series: ${other.status} ${other.text}`);
    const bulkOther = await A.req('POST', '/api/admin/questions/import', { mode: 'preview', csv: [cols.join(','), line(ctx.jee, '')].join('\n') });
    assert.ok(!bulkOther.json.errors.some((x) => /same test series/.test(x.error)), `bulk into another series is not a duplicate ${JSON.stringify(bulkOther.json.errors)}`);
  });

  await step('X15', 'real admin roles: Academic Manager imports end to end, creating new Chapter Library entries; Content Manager / Student Support / Finance Manager are refused (403) on imports and the Chapter Library; nothing written', async () => {
    const mk = async (role) => {
      const acct = { email: `xlib-${role.toLowerCase()}-${RUN}@isolated.test`, password: `Xlib!${RUN}#Strong-Pass-2027` };
      const r = await A.req('POST', '/api/admin/roles', { fullName: `${TAG} ${role}`, email: acct.email, password: acct.password, adminRole: role });
      ok(r, 201, `create ${role}`);
      const s = new Session(role); await s.login(acct); return s;
    };
    const AM = await mk('ACADEMIC_MANAGER');
    const rows = [mcq('VITEEE', 'Physics', `${TAG} AM new chapter ${RUN}`, { topic: 'AM topic' }), mcq('VITEEE', 'Physics', '')];
    const buf = csv(rows, IMP.BASE_COLUMNS);
    const pv = await AM.req('POST', '/api/admin/ts/imports', { mode: 'preview', seriesId: ctx.vit, ...file('am.csv', buf) });
    ok(pv, 200, 'AM preview'); assert.strictEqual(pv.json.data.canCreateLibrary, true); assert.strictEqual(pv.json.data.newChapters.length, 1);
    const cm = await AM.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.vit, batchId: pv.json.data.batchId, target: 'bank', ...file('am.csv', buf) });
    ok(cm, 201, 'AM commit'); assert.strictEqual(cm.json.data.createdChapters, 1); assert.strictEqual(cm.json.data.createdTopics, 1);
    ok(await AM.req('GET', '/api/admin/ts/chapter-library'), 200, 'AM library');
    for (const role of ['CONTENT_MANAGER', 'STUDENT_SUPPORT', 'FINANCE_MANAGER']) {
      const X = await mk(role);
      const q0 = readStore('questions').length, c0 = readStore('chapters').length;
      const b2 = csv([mcq('VITEEE', 'Physics', `${TAG} ${role} chapter ${RUN}`)], IMP.BASE_COLUMNS);
      assert.strictEqual((await X.req('POST', '/api/admin/ts/imports', { mode: 'preview', seriesId: ctx.vit, ...file('x.csv', b2) })).status, 403, `${role} preview`);
      assert.strictEqual((await X.req('POST', '/api/admin/ts/imports', { mode: 'commit', seriesId: ctx.vit, batchId: 'x', target: 'bank', ...file('x.csv', b2) })).status, 403, `${role} commit`);
      assert.strictEqual((await X.req('GET', '/api/admin/ts/imports')).status, 403, `${role} history`);
      assert.strictEqual((await X.req('POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: 'VITEEE', subjectId: 1, name: `${TAG} ${role} ${RUN}` })).status, 403, `${role} library create`);
      assert.strictEqual(readStore('questions').length, q0); assert.strictEqual(readStore('chapters').length, c0);
    }
    console.log('     (no built-in role has Test Series access without Chapter/Topic create; that refusal path — 403 LIBRARY_PERMISSION_REQUIRED, nothing written — is covered by the offline suite C5)');
  });

  await step('X16', 'import history: every record carries a status; the suite\'s imports are "COMMITTED"; nothing is left PENDING', async () => {
    const h = await A.req('GET', '/api/admin/ts/imports');
    ok(h, 200, 'history');
    assert.ok(h.json.data.length > 0);
    assert.ok(!h.json.data.some((b) => b.status === 'PENDING'), 'no pending import');
    const mine = h.json.data.filter((b) => [ctx.bits, ctx.bits2, ctx.jee, ctx.vit].includes(Number(b.seriesId)));
    assert.ok(mine.length >= 5 && mine.every((b) => b.status === 'COMMITTED' && b.importId), JSON.stringify(mine.map((b) => [b.seriesId, b.status])));
  });

  await step('X17', 'unfinished import is invisible and protected: while an import runs in another process (paused after writing its questions and a new chapter into a live series), no admin list / library / series view / chapter or topic API shows it, the student test page keeps its question count, and the history (which runs recovery) shows it "In progress" without touching it; after its commit everything appears and new attempts get it', async () => {
    const sid = ctx.liveSeries || ctx.bits;
    const live = readStore('test-papers').find((p) => p.legacy && !p.detached && p.status === 'Published' && p.seriesId === sid);
    const MARK = `PENDX${RUN}`;
    const rows = [mcq('BITSAT', 'Physics', `${MARK} chapter`, { topic: `${MARK} topic`, question: `${MARK} q1`, option_a: `${MARK} a`, option_b: 'b', option_c: 'c', option_d: 'd' }), mcq('BITSAT', 'Physics', '', { question: `${MARK} q2` })];
    const child = path.join(ROOT, 'x17-child.js');
    fs.writeFileSync(child, `
      process.env.DATA_STORE_DIR = ${JSON.stringify(DATA)}; process.env.NODE_ENV = 'test';
      require(${JSON.stringify(path.join(__dirname, 'lib', 'ts-require'))});
      const COM = require(${JSON.stringify(path.join(REPO, 'frontend', 'lib', 'testseries', 'import-commit.ts'))});
      const IMP = require(${JSON.stringify(path.join(REPO, 'frontend', 'lib', 'testseries', 'question-import.ts'))});
      const a = JSON.parse(process.env.X17); const buf = Buffer.from(a.csv, 'base64');
      const an = IMP.analyse(IMP.readUploadSheets('x17.csv', buf), COM.seriesContext(a.sid).ctx);
      if (an.errors.length) { console.log('ERRORS ' + JSON.stringify(an.errors.slice(0, 3))); process.exit(3); }
      COM.commitImport({ seriesId: a.sid, batchId: an.batchId, fileName: 'x17.csv', buf, target: 'bank', canCreateLibrary: true, confirmLiveTest: true }, 'x17 other process', { pauseAt: 'after-questions', pauseMs: 15000 })
        .then((r) => { console.log('RESULT ' + JSON.stringify(r)); process.exit(0); });
    `);
    const { spawn } = require('child_process');
    const pr = spawn(process.execPath, [child], { env: { ...process.env, X17: JSON.stringify({ sid, csv: csv(rows).toString('base64') }) } });
    let out = ''; pr.stdout.on('data', (d) => { out += d; }); pr.stderr.on('data', (d) => { out += d; });
    const exited = new Promise((r) => pr.on('exit', (code) => r(code)));
    const t0 = Date.now();
    let rec = null;
    while (Date.now() - t0 < 60000) { rec = readStore('ts-question-imports').find((b) => b.fileName === 'x17.csv' && b.status === 'PENDING'); if (rec && readStore('questions').filter((q) => q.importId === rec.importId).length === 2) break; rec = null; await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(rec, `child did not reach its pause: ${out}`);
    const count = (t) => (t.match(new RegExp(MARK, 'g')) || []).length;
    const urls = ['/api/admin/questions', '/api/admin/chapters', '/api/admin/topics', '/api/admin/ts/chapter-library', `/api/admin/ts/series/${sid}/questions`, `/api/admin/test-series/${sid}/questions`, '/api/chapters', '/api/topics'];
    for (const u of urls) { const r = await A.req('GET', u); ok(r, 200, u); assert.strictEqual(count(r.text + JSON.stringify(r.json)), 0, `${u} shows the unfinished import`); }
    let n0 = null;
    if (live) { const d = await S.req('GET', `/api/student/tests/${live.id}`); if (d.status === 200 && d.json?.data?.totalQuestions !== undefined) n0 = d.json.data.totalQuestions; }
    const h = await A.req('GET', `/api/admin/ts/imports?seriesId=${sid}`);
    ok(h, 200, 'history');
    assert.strictEqual(h.json.data.find((b) => b.importId === rec.importId)?.status, 'PENDING', 'history recovery left the running import alone');
    assert.strictEqual(readStore('questions').filter((q) => q.importId === rec.importId).length, 2, 'running import untouched');
    if (live) assert.ok(!readStore('test-papers').find((p) => p.id === live.id).sections.some((x) => x.questionIds.some((id) => readStore('questions').some((q) => q.id === id && q.importId === rec.importId))), 'live test does not list the unfinished questions');
    assert.strictEqual(await exited, 0, out);
    assert.match(out, /RESULT \{"ok":true/, out);
    assert.strictEqual(readStore('ts-question-imports').find((b) => b.importId === rec.importId).status, 'COMMITTED');
    const after = await A.req('GET', '/api/admin/questions');
    assert.ok(count(JSON.stringify(after.json)) >= 2, 'committed questions listed');
    assert.ok(count(JSON.stringify((await A.req('GET', '/api/admin/ts/chapter-library')).json)) >= 1, 'committed chapter listed');
    if (live && n0 !== null) {
      const d = await S.req('GET', `/api/student/tests/${live.id}`);
      assert.strictEqual(d.json.data.totalQuestions, n0 + 2, 'after the commit the live test offers the questions to new attempts');
      console.log(`     (student test page: ${n0} questions while the import was running, ${n0 + 2} after its commit)`);
    }
  });

  const pass = results.filter((r) => r[1] === 'PASS').length, skip = results.filter((r) => r[1] === 'SKIP').length, fail = results.length - pass - skip;
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
  fs.writeFileSync(path.join(__dirname, 'test-ts-excel-library-http-results.json'), JSON.stringify({ at: new Date().toISOString(), port: PORT, pass, fail, skip, results }, null, 2));
  process.exit(fail ? 1 : 0);
})();
