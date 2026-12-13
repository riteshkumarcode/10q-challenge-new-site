#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Test Series selling & student access (course-linked vs independent, public
// visibility, entitlements): HTTP / multi-session verification.
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-test-series-selling-access.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with
// its synthetic accounts. Every record it creates is labelled "[SELLING-SUITE]".
// Covers: course-linked series opened by a course entitlement; independent series sold / granted on
// their own; "Show on Public Website" never granting or revoking access; Draft / Archived rules;
// checkout refusal of linked / hidden series; dashboard + course-area listing; another student's
// attempts; admin-only controls; manual grant (incl. duplicate refusal); old attempts untouched.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
const PORT = Number(process.env.ISOLATED_PORT || 3005);
if (!ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT is required'); process.exit(2); }
const rel = path.relative(REPO, ROOT);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] environment must be outside the repository'); process.exit(2); }
const marker = JSON.parse(fs.readFileSync(path.join(ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
if (marker.purpose !== 'isolated-http-suites') { console.error('[GUARD] not a registered isolated environment'); process.exit(2); }
const creds = JSON.parse(fs.readFileSync(path.join(ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8')).accounts;
const BASE = `http://localhost:${PORT}`;
const DATA = path.join(ROOT, 'data');
const TAG = '[SELLING-SUITE]';

const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body, headers = {}) {
    const h = { Origin: BASE, cookie: this.cookie(), ...headers };
    let payload;
    if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
    this.absorb(res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text: text.slice(0, 400) };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}
const anon = new Session('anonymous');

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL']); console.log(`FAIL ${id} ${title}\n     ${String(e.message).split('\n').join('\n     ')}`); }
}
const key = (p) => `${p}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

(async () => {
  const A = new Session('super-admin');
  const S1 = new Session('student-1');     // gets the course entitlement
  const S2 = new Session('student-2');     // gets the standalone entitlement
  const S3 = new Session('student-3');     // no entitlement at all
  const F = new Session('faculty');        // not an administrator
  await A.login(creds.admin); await S1.login(creds.student); await S2.login(creds.secondStudent); await S3.login(creds.standardStudent); await F.login(creds.faculty);
  const ctx = {};

  // Baselines: existing series records and attempts are never changed by this suite.
  const seriesBefore = new Map(readStore('test-series').map((t) => [t.id, JSON.stringify(t)]));
  const attemptsFile = path.join(DATA, 'test-attempts.json');
  const attemptsBefore = fs.existsSync(attemptsFile) ? JSON.parse(fs.readFileSync(attemptsFile, 'utf8')) : [];
  const attemptsBeforeById = new Map((Array.isArray(attemptsBefore) ? attemptsBefore : []).map((a) => [a.id, JSON.stringify(a)]));

  // Course-2 topic fixture for questions.
  const chapters = readStore('chapters'); const cs = readStore('course-subjects');
  const topic = readStore('topics').find((tp) => { const ch = chapters.find((c) => Number(c.id) === Number(tp.chapterId)); return ch && Number(ch.courseId) === 2 && cs.some((x) => Number(x.courseId) === 2 && Number(x.subjectId) === Number(ch.subjectId)); });
  const chapter = chapters.find((c) => Number(c.id) === Number(topic.chapterId));
  const addQuestion = async (seriesId, n) => {
    const r = await A.req('POST', '/api/admin/questions', {
      questionType: 'objective', testSeriesId: seriesId, subjectId: Number(chapter.subjectId), chapterId: Number(chapter.id), topicId: Number(topic.id),
      questionContent: `${TAG} question ${n}: 2 + ${n} = ?`, optionA: `${2 + n}`, optionB: `${3 + n}`, optionC: `${4 + n}`, optionD: `${5 + n}`,
      correctOption: 'A', marks: 4, negativeMarks: -1, difficulty: 'Low', isActive: true,
    });
    assert.strictEqual(r.status, 201, `question for series ${seriesId}: ${r.status} ${r.text}`);
  };
  const createSeries = async (body) => {
    const r = await A.req('POST', '/api/admin/test-series', { examTag: 'JEE Main', targetYear: 2027, durationMinutes: 30, status: 'Draft', ...body, title: `${TAG} ${body.title}` });
    return r;
  };
  const list = async (s) => { const r = await s.req('GET', '/api/student/tests'); assert.strictEqual(r.status, 200, r.text); return r.json.data; };
  const inList = async (s, id) => (await list(s)).find((t) => t.id === id);
  const publicList = async () => (await anon.req('GET', '/api/test-series')).json.data;
  const grant = (userId, productKey, label) => A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId, courseId: productKey, reason: `${TAG} ${label} (isolated environment)`, idempotencyKey: key('sell') });

  // ------------------------------------------------------------------ A. course-linked
  await step('A1', 'create a course-linked test series (Course 2); relationship persists (API + store + reload)', async () => {
    const r = await createSeries({ title: 'Linked series', courseId: 2, showOnPublicSite: true, price: 0 });
    assert.strictEqual(r.status, 201, r.text);
    ctx.linked = r.json.data.id;
    const again = await A.req('GET', `/api/admin/test-series/${ctx.linked}`);
    assert.strictEqual(again.json.data.courseId, 2);
    const stored = readStore('test-series').find((t) => t.id === ctx.linked);
    assert.strictEqual(stored.courseId, 2); assert.strictEqual(stored.showOnPublicSite, true);
    const row = (await A.req('GET', '/api/admin/test-series')).json.data.find((t) => t.id === ctx.linked);
    assert.strictEqual(row.courseTitle !== undefined && !row.independent, true, 'admin listing shows the course');
  });

  await step('A2', 'Draft linked series is not visible / startable for anyone (even a course holder later)', async () => {
    await addQuestion(ctx.linked, 1); await addQuestion(ctx.linked, 2);
    assert.ok(!(await inList(S1, ctx.linked)), 'draft not listed');
    const st = await S1.req('POST', `/api/student/tests/${ctx.linked}/start`);
    assert.strictEqual(st.status, 403, st.text);
    assert.ok(!(await publicList()).some((t) => t.id === ctx.linked), 'draft not public');
  });

  await step('A3', 'publish; a student without the course sees it as "included with course", cannot start (403 COURSE_ENROLMENT_REQUIRED)', async () => {
    const p = await A.req('PUT', `/api/admin/test-series/${ctx.linked}`, { status: 'Published' });
    assert.strictEqual(p.status, 200, p.text);
    // Student 3 never receives any entitlement in this suite (re-runnable on the same environment).
    const t = await inList(S3, ctx.linked);
    assert.ok(t, 'public linked series listed for discovery');
    assert.strictEqual(t.group, 'AVAILABLE'); assert.strictEqual(t.access.canStart, false); assert.strictEqual(t.access.code, 'COURSE_ENROLMENT_REQUIRED');
    assert.strictEqual(t.access.purchasable, false, 'never sold separately');
    const st = await S3.req('POST', `/api/student/tests/${ctx.linked}/start`);
    assert.strictEqual(st.status, 403); assert.strictEqual(st.json.error, 'COURSE_ENROLMENT_REQUIRED');
    const pub = (await publicList()).find((x) => x.id === ctx.linked);
    assert.ok(pub && pub.includedInCourse && pub.includedInCourse.id === 2 && pub.purchasable === false && pub.price === null, JSON.stringify(pub));
  });

  await step('A4', 'Super Admin grants Course 2 to student 1 (manual grant, recorded); duplicate grant refused', async () => {
    const g = await grant(creds.student.id, '2', 'course access for selling-suite');
    // 409 ENROLMENT_EXISTS: granted by an earlier run of this suite on the same environment.
    assert.ok([200, 201].includes(g.status) || (g.status === 409 && g.json?.code === 'ENROLMENT_EXISTS'), `${g.status} ${g.text}`);
    const dup = await grant(creds.student.id, '2', 'second grant must be refused');
    assert.strictEqual(dup.status, 409); assert.strictEqual(dup.json.code, 'ENROLMENT_EXISTS');
    const hist = await A.req('GET', '/api/admin/enrollments/corrections');
    assert.strictEqual(hist.status, 200);
    const rec = JSON.stringify(hist.json).includes('selling-suite');
    assert.ok(rec, 'grant is recorded with its reason');
  });

  await step('A5', 'course holder: series in COURSE group, can start; attempt saved against the student and series', async () => {
    const t = await inList(S1, ctx.linked);
    assert.strictEqual(t.group, 'COURSE'); assert.strictEqual(t.access.canStart, true); assert.strictEqual(t.access.basis, 'COURSE_ENROLMENT');
    assert.ok(t.courseTitle, 'course name shown');
    const d = await S1.req('GET', `/api/student/tests/${ctx.linked}`);
    assert.strictEqual(d.status, 200); assert.strictEqual(d.json.data.access.canStart, true);
    const st = await S1.req('POST', `/api/student/tests/${ctx.linked}/start`);
    assert.strictEqual(st.status, 201, st.text);
    ctx.attempt1 = st.json.attemptId;
    const stored = JSON.parse(fs.readFileSync(attemptsFile, 'utf8')).find((a) => a.id === ctx.attempt1);
    assert.strictEqual(stored.studentId, creds.student.id); assert.strictEqual(Number(stored.paperId), ctx.linked);
  });

  await step('A6', 'student dashboard lists the linked series with its course (server data, fresh session)', async () => {
    const fresh = new Session('student-1-other-browser'); await fresh.login(creds.student);
    const d = await fresh.req('GET', '/api/student/dashboard');
    assert.strictEqual(d.status, 200, d.text);
    const item = d.json.data.upcomingTests.find((x) => x.paperId === ctx.linked);
    assert.ok(item, 'dashboard includes the series');
    assert.strictEqual(item.accessBasis, 'COURSE_ENROLMENT'); assert.strictEqual(item.courseId, 2);
    assert.strictEqual(item.studentStatus, 'IN_PROGRESS');
    // A student without access does not get it on the dashboard.
    const d3 = await S3.req('GET', '/api/student/dashboard');
    assert.ok(!d3.json.data.upcomingTests.some((x) => x.paperId === ctx.linked), 'not on a non-entitled dashboard');
  });

  await step('A7', 'hide publicly: catalogue + public page drop it, course holder keeps access, others cannot see it at all', async () => {
    const h = await A.req('PUT', `/api/admin/test-series/${ctx.linked}`, { showOnPublicSite: false });
    assert.strictEqual(h.status, 200, h.text);
    assert.ok(!(await publicList()).some((x) => x.id === ctx.linked), 'hidden from the public catalogue');
    const page = await anon.req('GET', `/test-series/linked-series-${ctx.linked}`);
    assert.strictEqual(page.status, 404, `public page of a hidden series: ${page.status}`);
    const t = await inList(S1, ctx.linked);
    assert.ok(t && t.access.canStart, 'course holder keeps access');
    const resume = await S1.req('POST', `/api/student/tests/${ctx.linked}/start`);
    assert.strictEqual(resume.status, 200, 'resume returns the existing attempt'); assert.strictEqual(resume.json.attemptId, ctx.attempt1);
    assert.ok(!(await inList(S3, ctx.linked)), 'not listed for a student without access');
    assert.strictEqual((await S3.req('GET', `/api/student/tests/${ctx.linked}`)).status, 404, 'detail of a hidden series is 404 for others');
    assert.strictEqual((await S3.req('POST', `/api/student/tests/${ctx.linked}/start`)).status, 403);
  });

  await step('A8', 'student 1 submits; result belongs to student 1 only (student 2 gets 403 on attempt + result)', async () => {
    const sid = crypto.randomUUID();
    await S1.req('POST', `/api/student/tests/attempts/${ctx.attempt1}/heartbeat`, { sessionId: sid, seq: 1 }, { 'x-exam-session': sid });
    const sub = await S1.req('POST', `/api/student/tests/attempts/${ctx.attempt1}/submit`, { sessionId: sid }, { 'x-exam-session': sid });
    assert.strictEqual(sub.status, 200, sub.text);
    assert.strictEqual((await S1.req('GET', `/api/student/tests/attempts/${ctx.attempt1}/result`)).status, 200);
    assert.strictEqual((await S2.req('GET', `/api/student/tests/attempts/${ctx.attempt1}`)).status, 403);
    assert.strictEqual((await S2.req('GET', `/api/student/tests/attempts/${ctx.attempt1}/result`)).status, 403);
    assert.strictEqual((await S2.req('GET', `/api/student/tests/attempts/${ctx.attempt1}/questions`)).status, 403);
  });

  // ------------------------------------------------------------------ B. independent
  await step('B1', 'independent series: course is optional; publishing without price or "free" is refused', async () => {
    const r = await createSeries({ title: 'Independent paid', courseId: null, price: 0, status: 'Published' });
    assert.strictEqual(r.status, 400); assert.match(r.json.error, /price|Free/i);
    const ok = await createSeries({ title: 'Independent paid', courseId: null, price: 299, showOnPublicSite: true });
    assert.strictEqual(ok.status, 201, ok.text);
    ctx.indep = ok.json.data.id;
    assert.strictEqual(readStore('test-series').find((t) => t.id === ctx.indep).courseId, null, 'stored without a course');
    await addQuestion(ctx.indep, 3);
    const p = await A.req('PUT', `/api/admin/test-series/${ctx.indep}`, { status: 'Published' });
    assert.strictEqual(p.status, 200, p.text);
    const row = (await A.req('GET', '/api/admin/test-series')).json.data.find((t) => t.id === ctx.indep);
    assert.strictEqual(row.independent, true); assert.strictEqual(row.courseMissing, false);
  });

  await step('B2', 'public catalogue offers it for sale; a course-2 holder does NOT get it (402), nor does anyone else', async () => {
    const pub = (await publicList()).find((x) => x.id === ctx.indep);
    assert.ok(pub && pub.purchasable === true && pub.price === 299 && !pub.includedInCourse, JSON.stringify(pub));
    const t = await inList(S1, ctx.indep);
    assert.strictEqual(t.group, 'AVAILABLE'); assert.strictEqual(t.access.code, 'PURCHASE_REQUIRED'); assert.strictEqual(t.access.purchasable, true);
    assert.strictEqual(t.access.productKey, `TS:${ctx.indep}`);
    assert.strictEqual((await S1.req('POST', `/api/student/tests/${ctx.indep}/start`)).status, 402);
    assert.strictEqual((await S3.req('POST', `/api/student/tests/${ctx.indep}/start`)).status, 402);
  });

  await step('B3', 'standalone entitlement (Super Admin grant of TS:<id>) opens it for student 2 only', async () => {
    const g = await grant(creds.secondStudent.id, `TS:${ctx.indep}`, 'standalone test series grant');
    assert.ok([200, 201].includes(g.status), `${g.status} ${g.text}`);
    const t = await inList(S2, ctx.indep);
    assert.strictEqual(t.group, 'PURCHASED'); assert.strictEqual(t.access.canStart, true);
    const st = await S2.req('POST', `/api/student/tests/${ctx.indep}/start`);
    assert.strictEqual(st.status, 201, st.text);
    ctx.attempt2 = st.json.attemptId;
    assert.strictEqual((await S1.req('POST', `/api/student/tests/${ctx.indep}/start`)).status, 402, 'student 1 still needs to buy it');
    // student 2 has no course access: the linked series stays closed
    assert.strictEqual((await S2.req('POST', `/api/student/tests/${ctx.linked}/start`)).status, 403);
    // S2's dashboard shows it as purchased
    const d = await S2.req('GET', '/api/student/dashboard');
    assert.ok(d.json.data.upcomingTests.some((x) => x.paperId === ctx.indep && x.accessBasis === 'PURCHASE'));
  });

  await step('B4', 'hide the independent series: purchaser keeps access; others no longer see it; it is no longer sold', async () => {
    assert.strictEqual((await A.req('PUT', `/api/admin/test-series/${ctx.indep}`, { showOnPublicSite: false })).status, 200);
    assert.ok((await inList(S2, ctx.indep)).access.canStart, 'purchaser keeps access');
    assert.ok(!(await inList(S1, ctx.indep)), 'not listed for non-purchasers');
    assert.ok(!(await publicList()).some((x) => x.id === ctx.indep));
    assert.strictEqual((await S1.req('GET', `/api/student/tests/${ctx.indep}`)).status, 404);
  });

  await step('B5', 'checkout cannot buy a hidden, a course-linked or a draft series (server pricing rules)', async () => {
    const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
    process.env.DATA_STORE_DIR = DATA; process.env.NODE_ENV = 'development';
    const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND } });
    const { PricingEngine } = await jiti.import('@/lib/commerce/pricing');
    const check = (k) => PricingEngine.isPurchasable(PricingEngine.getAuthoritativeCourse(k));
    assert.strictEqual(check(`TS:${ctx.indep}`).purchasable, false, 'hidden independent not purchasable');
    const linked = check(`TS:${ctx.linked}`);
    assert.strictEqual(linked.purchasable, false); assert.match(linked.reason, /included in a course/);
    // Re-show the independent series: purchasable again.
    assert.strictEqual((await A.req('PUT', `/api/admin/test-series/${ctx.indep}`, { showOnPublicSite: true })).status, 200);
    assert.strictEqual(check(`TS:${ctx.indep}`).purchasable, true, 'public paid independent series is purchasable');
    // HTTP: create-order for a linked series never creates an order (refused or payments closed).
    const o = await S1.req('POST', '/api/checkout/create-order', { courseId: `TS:${ctx.linked}`, billingFullName: 'Suite Student', billingEmail: creds.student.email, billingStateCode: 'DL' });
    assert.notStrictEqual(o.status, 201, `linked series must not be sold separately: ${o.status} ${o.text}`);
  });

  await step('B6', 'explicitly free independent series: open to every signed-in student, shown as Free', async () => {
    const r = await createSeries({ title: 'Free practice', courseId: null, price: 0, isFree: true });
    assert.strictEqual(r.status, 201, r.text); ctx.free = r.json.data.id;
    await addQuestion(ctx.free, 4);
    assert.strictEqual((await A.req('PUT', `/api/admin/test-series/${ctx.free}`, { status: 'Published' })).status, 200);
    const t = await inList(S3, ctx.free);
    assert.strictEqual(t.group, 'FREE'); assert.strictEqual(t.access.canStart, true);
    assert.ok((await publicList()).find((x) => x.id === ctx.free).isFree);
    const bad = await A.req('PUT', `/api/admin/test-series/${ctx.free}`, { price: 50 });
    assert.strictEqual(bad.status, 400, 'free + price refused');
  });

  // ------------------------------------------------------------------ C. lifecycle + security
  await step('C1', 'archive the linked series: no new attempts even for the course holder; completed result still readable', async () => {
    assert.strictEqual((await A.req('PUT', `/api/admin/test-series/${ctx.linked}`, { status: 'Archived' })).status, 200);
    assert.ok(!(await inList(S1, ctx.linked)), 'archived not listed');
    assert.strictEqual((await S1.req('POST', `/api/student/tests/${ctx.linked}/start`)).status, 403);
    assert.strictEqual((await S1.req('GET', `/api/student/tests/attempts/${ctx.attempt1}/result`)).status, 200, 'history kept');
    assert.strictEqual((await A.req('DELETE', `/api/admin/test-series/${ctx.linked}`)).status, 400, 'a series with attempts cannot be deleted');
  });

  await step('C2', 'admin-only controls refuse students and non-admins; access view lists who has access and why', async () => {
    assert.strictEqual((await S1.req('POST', '/api/admin/test-series', { title: 'x', durationMinutes: 10 })).status, 403);
    assert.strictEqual((await S1.req('PUT', `/api/admin/test-series/${ctx.indep}`, { showOnPublicSite: false })).status, 403);
    assert.strictEqual((await F.req('GET', `/api/admin/test-series/${ctx.indep}/access`)).status, 403);
    assert.strictEqual((await S2.req('GET', `/api/admin/test-series/${ctx.indep}/access`)).status, 403);
    assert.strictEqual((await anon.req('GET', `/api/admin/test-series/${ctx.indep}/access`)).status, 401);
    assert.strictEqual((await S2.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: creds.secondStudent.id, courseId: '2', reason: 'self grant attempt by a student', idempotencyKey: key('x') })).status, 403);
    const acc = await A.req('GET', `/api/admin/test-series/${ctx.linked}/access`);
    assert.strictEqual(acc.status, 200, acc.text);
    const s1 = acc.json.data.access.find((a) => a.student.id === creds.student.id);
    assert.ok(s1 && s1.via === 'COURSE_ENROLMENT' && s1.attempts.completed === 1, JSON.stringify(acc.json.data.access));
    const acc2 = await A.req('GET', `/api/admin/test-series/${ctx.indep}/access`);
    assert.ok(acc2.json.data.access.some((a) => a.student.id === creds.secondStudent.id && a.via === 'TEST_SERIES_PURCHASE_OR_GRANT' && a.grantsAccess));
    const filters = (await A.req('GET', '/api/admin/enrollments')).json.filters;
    assert.ok(filters.testSeries.some((t) => t.id === `TS:${ctx.indep}` && t.independent), 'grant form lists test series');
  });

  await step('C3', 'modified requests cannot bypass access (guessed ids, forged body fields)', async () => {
    // A student cannot start the independent series by sending price / access fields.
    assert.strictEqual((await S3.req('POST', `/api/student/tests/${ctx.indep}/start`, { price: 0, access: { canStart: true }, purchased: true })).status, 402);
    // Guessed id of a non-existent series.
    assert.strictEqual((await S3.req('POST', '/api/student/tests/999999/start')).status, 404);
    // Student 3 cannot read student 2's attempt.
    assert.strictEqual((await S3.req('GET', `/api/student/tests/attempts/${ctx.attempt2}`)).status, 403);
  });

  await step('C4', 'pre-existing series records and historical attempts are unchanged', async () => {
    const now = new Map(readStore('test-series').map((t) => [t.id, JSON.stringify(t)]));
    for (const [id, json] of seriesBefore) assert.strictEqual(now.get(id), json, `series #${id} changed`);
    const attemptsNow = new Map(JSON.parse(fs.readFileSync(attemptsFile, 'utf8')).map((a) => [a.id, JSON.stringify(a)]));
    for (const [id, json] of attemptsBeforeById) assert.strictEqual(attemptsNow.get(id), json, `attempt ${id} changed`);
  });

  // Leave the hidden linked + archived states as they are (isolated env); report.
  const failed = results.filter((r) => r[1] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
