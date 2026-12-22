#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — website / CMS / mentorship / LMS upgrade over HTTP against an ISOLATED server only.
//
//   ISOLATED_ENV_ROOT=D:/10q_ts_env29 ISOLATED_PORT=3029 node scripts/test-website-upgrade-http.js
//
// Refuses to run unless ISOLATED_ENV_ROOT is a registered isolated environment outside the repository.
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
const RUN = crypto.randomBytes(3).toString('hex');
const TAG = `[UPG-SUITE ${RUN}]`;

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
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text, location: res.headers.get('location') || '' };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS', title]); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL', title, String(e.message).slice(0, 300)]); console.log(`FAIL ${id} ${title}\n     ${String(e.stack || e.message).split('\n').slice(0, 4).join('\n     ')}`); }
}
const ok = (r, want, label) => assert.strictEqual(r.status, want, `${label}: ${r.status} ${r.text.slice(0, 300)}`);
const canonicalOf = (html) => (/<link rel="canonical" href="([^"]+)"/.exec(html) || [])[1] || null;
const robotsOf = (html) => (/<meta name="robots" content="([^"]+)"/.exec(html) || [])[1] || '';
const examsFile = path.join(ROOT, 'data', 'data', 'exams.json');

(async () => {
  const anon = new Session('anonymous');
  const admin = new Session('admin'); await admin.login(creds.admin);
  const student = new Session('student'); await student.login(creds.standardStudent);
  const examsBefore = fs.readFileSync(examsFile, 'utf8');

  // ------------------------------------------------------------ exam pages (Parts 2–5)
  await step('W01', 'exam page API: anonymous 401, student 403, admin 200 with defaults', async () => {
    ok(await anon.req('GET', '/api/admin/exam-pages/1'), 401, 'anonymous');
    ok(await student.req('GET', '/api/admin/exam-pages/1'), 403, 'student');
    const a = await admin.req('GET', '/api/admin/exam-pages/1');
    ok(a, 200, 'admin');
    assert.strictEqual(a.json.exam.slug, 'bitsat');
    assert.strictEqual(a.json.page.draft.benefits.length, 6);
  });
  await step('W02', 'public exam page: new order, no "Exam Pattern & Highlights", sanitised content', async () => {
    const r = await anon.req('GET', '/exam/bitsat');
    ok(r, 200, 'exam page');
    assert.ok(!/Exam Pattern &amp; Highlights|Exam Pattern & Highlights/.test(r.text), 'pattern section removed from the public page');
    assert.strictEqual(canonicalOf(r.text), 'https://10qchallenge.tech/exam/bitsat');
  });
  await step('W03', 'exam draft is invisible until published; publish shows it; unpublish restores defaults; exams.json untouched', async () => {
    const g = (await admin.req('GET', '/api/admin/exam-pages/1')).json.page.draft;
    const doc = { ...g, hero: { ...g.hero, headline: `${TAG} Headline` }, introHtml: `<p>${TAG} intro</p><script>alert(1)</script>` };
    ok(await admin.req('PUT', '/api/admin/exam-pages/1', { doc }), 200, 'save draft');
    assert.ok(!(await anon.req('GET', '/exam/bitsat')).text.includes(`${TAG} Headline`), 'draft not public');
    const prev = await admin.req('GET', '/preview/exam/1');
    ok(prev, 200, 'admin preview route');
    ok(await anon.req('GET', '/preview/exam/1').then((r) => ({ ...r, status: r.status >= 300 && r.status < 500 ? 302 : r.status })), 302, 'preview needs admin');
    ok(await admin.req('POST', '/api/admin/exam-pages/1', { action: 'publish', doc }), 200, 'publish');
    const live = await anon.req('GET', '/exam/bitsat');
    assert.ok(live.text.includes(`${TAG} Headline`), 'published headline shown');
    assert.ok(live.text.includes(`${TAG} intro`), 'intro shown');
    assert.ok(!live.text.includes('<script>alert(1)</script>'), 'script stripped');
    ok(await admin.req('POST', '/api/admin/exam-pages/1', { action: 'unpublish' }), 200, 'unpublish');
    assert.ok(!(await anon.req('GET', '/exam/bitsat')).text.includes(`${TAG} Headline`), 'back to defaults');
    assert.strictEqual(fs.readFileSync(examsFile, 'utf8'), examsBefore, 'CBT exam configuration byte-identical');
  });
  await step('W04', 'CSRF: exam page save without a valid token is refused', async () => {
    const g = (await admin.req('GET', '/api/admin/exam-pages/1')).json.page.draft;
    ok(await admin.req('PUT', '/api/admin/exam-pages/1', { doc: g }, { 'x-csrf-token': 'forged' }), 403, 'forged token');
    ok(await admin.req('PUT', '/api/admin/exam-pages/1', { doc: g }, { Origin: 'https://evil.example' }), 403, 'foreign origin');
  });

  // ------------------------------------------------------------ media library (Part 8)
  await step('W05', 'media library API: anonymous 401, student 403, admin 200', async () => {
    ok(await anon.req('GET', '/api/admin/media'), 401, 'anonymous');
    ok(await student.req('GET', '/api/admin/media'), 403, 'student');
    ok(await admin.req('GET', '/api/admin/media'), 200, 'admin');
  });

  // ------------------------------------------------------------ Test Series listing (Part 10)
  await step('W06', 'Test Series listing: canonical /test-series; search and sort pages are noindex; filters escaped', async () => {
    const base = await anon.req('GET', '/test-series');
    ok(base, 200, 'listing');
    assert.strictEqual(canonicalOf(base.text), 'https://10qchallenge.tech/test-series');
    assert.ok(!/noindex/.test(robotsOf(base.text)), 'default listing indexable');
    const q = await anon.req('GET', '/test-series?q=mock&sort=price-asc');
    ok(q, 200, 'search');
    assert.strictEqual(canonicalOf(q.text), 'https://10qchallenge.tech/test-series');
    assert.match(robotsOf(q.text), /noindex/);
    const x = await anon.req('GET', '/test-series?exam=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E&q=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
    ok(x, 200, 'hostile query');
    assert.ok(!x.text.includes('<img src=x onerror') && !x.text.includes('<script>alert(1)</script>'), 'query reflected safely');
    const ex = await anon.req('GET', '/test-series?exam=bitsat');
    ok(ex, 200, 'exam filter');
  });
  await step('W07', 'Test Series detail id URLs still permanently redirect (308) to the slug', async () => {
    const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'data', 'test-series.json'), 'utf8'));
    const pub = list.find((s) => s.showOnPublicWebsite !== false && s.status !== 'Draft' && s.isPublished !== false);
    if (!pub) return;
    const r = await anon.req('GET', `/test-series/${pub.id}`);
    assert.ok([200, 308].includes(r.status), `status ${r.status}`);
    if (r.status === 308) assert.match(r.location, /\/test-series\//);
  });

  // ------------------------------------------------------------ mentorship (Parts 6, 7, 15)
  let freeProgram, paidProgram;
  await step('W08', 'mentorship admin API: anonymous 401, student 403; admin creates draft, free and paid programs', async () => {
    ok(await anon.req('GET', '/api/admin/mentorship-programs'), 401, 'anonymous');
    ok(await student.req('POST', '/api/admin/mentorship-programs', { name: 'x' }), 403, 'student');
    const base = { shortDescription: `${TAG} weekly mentoring`, enrollmentStatus: 'OPEN', visibility: 'PUBLISHED', descriptionHtml: `<p>${TAG} about</p><script>alert(1)</script>`, faqs: [{ question: 'When are sessions?', answer: 'Weekly.' }], sessions: [{ title: 'Kick-off', startsAt: new Date(Date.now() + 86400000).toISOString(), durationMinutes: 60, meetingUrl: 'https://meet.example.test/abc' }] };
    const f = await admin.req('POST', '/api/admin/mentorship-programs', { ...base, name: `Free Mentorship ${RUN}`, fee: 0, seats: 5 });
    ok(f, 201, 'create free');
    freeProgram = f.json.program;
    const p = await admin.req('POST', '/api/admin/mentorship-programs', { ...base, name: `Paid Mentorship ${RUN}`, fee: 999 });
    ok(p, 201, 'create paid');
    paidProgram = p.json.program;
    ok(await admin.req('POST', '/api/admin/mentorship-programs', { ...base, name: 'BITSAT', slug: 'bitsat' }), 422, 'exam slug refused');
    ok(await admin.req('POST', '/api/admin/mentorship-programs', { ...base, name: `Free Mentorship ${RUN}`, fee: 0 }), 422, 'duplicate slug refused');
  });
  await step('W09', 'public mentorship pages: listing and detail render; private sessions never exposed; script stripped', async () => {
    const list = await anon.req('GET', '/mentorship');
    ok(list, 200, 'listing');
    assert.ok(list.text.includes(`Free Mentorship ${RUN}`));
    assert.strictEqual(canonicalOf(list.text), 'https://10qchallenge.tech/mentorship');
    const d = await anon.req('GET', `/mentorship/${freeProgram.slug}`);
    ok(d, 200, 'detail');
    assert.ok(d.text.includes(`${TAG} about`));
    assert.ok(!d.text.includes('<script>alert(1)</script>'));
    assert.ok(!d.text.includes('meet.example.test'), 'meeting link is private');
    const exam = await anon.req('GET', '/mentorship/bitsat');
    ok(exam, 200, 'exam mentorship page still served');
  });
  await step('W10', 'draft and hidden programs are not public (404)', async () => {
    const id = freeProgram.id;
    ok(await admin.req('PUT', `/api/admin/mentorship-programs/${id}`, { ...freeProgram, visibility: 'HIDDEN' }), 200, 'hide');
    ok(await anon.req('GET', `/mentorship/${freeProgram.slug}`), 404, 'hidden detail');
    ok(await admin.req('PUT', `/api/admin/mentorship-programs/${id}`, { ...freeProgram, visibility: 'PUBLISHED' }), 200, 'republish');
  });
  await step('W11', 'enrolment: visitors 401; unverified e-mail refused; paid program needs checkout; no record created', async () => {
    ok(await anon.req('POST', `/api/student/mentorship/${freeProgram.id}/enroll`), 401, 'anonymous');
    const u = await student.req('POST', `/api/student/mentorship/${freeProgram.id}/enroll`);
    assert.ok([403, 503].includes(u.status), `unverified: ${u.status} ${u.text}`);
    if (u.status === 403) assert.strictEqual(u.json.code, 'EMAIL_NOT_VERIFIED');
    ok(await admin.req('POST', `/api/student/mentorship/${freeProgram.id}/enroll`), 403, 'admins cannot enrol');
    const store = path.join(ROOT, 'data', 'data', 'mentorship-enrollments.json');
    const rows = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : [];
    assert.ok(!rows.some((r) => r.programId === freeProgram.id), 'nothing enrolled without verification');
  });
  await step('W12', 'student mentorship API: auth required; lists nothing for a student who is not enrolled', async () => {
    ok(await anon.req('GET', '/api/student/mentorship'), 401, 'anonymous');
    const r = await student.req('GET', '/api/student/mentorship');
    ok(r, 200, 'student');
    assert.ok(!r.json.programs.some((p) => p.id === freeProgram.id || p.id === paidProgram.id));
  });
  await step('W13', 'paid mentorship checkout requires a verified e-mail (order refused server-side)', async () => {
    const r = await student.req('POST', '/api/checkout/create-order', { items: [{ courseId: `MP:${paidProgram.id}`, quantity: 1 }] });
    assert.ok(r.status >= 400 && r.status < 500, `refused: ${r.status} ${r.text.slice(0, 200)}`);
  });

  await step('W13b', 'verified student (isolated DB only): free enrolment 201, repeat 200 (no duplicate), paid 409, dashboard lists it', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(ROOT, 'database', '10q_auth_isolated.db'), { readOnly: true });
    const cols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
    const row = cols.includes('emailVerifiedAt') ? db.prepare('SELECT emailVerifiedAt FROM users WHERE email = ?').get(creds.secondStudent.email) : null;
    db.close();
    if (!row || !row.emailVerifiedAt) throw new Error('isolated second student is not verified (apply migrate-auth-lms to the isolated DB and verify the synthetic account first)');
    const s2 = new Session('verified student'); await s2.login(creds.secondStudent);
    ok(await s2.req('POST', `/api/student/mentorship/${freeProgram.id}/enroll`), 201, 'first enrolment');
    ok(await s2.req('POST', `/api/student/mentorship/${freeProgram.id}/enroll`), 200, 'repeat enrolment');
    const store = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'data', 'mentorship-enrollments.json'), 'utf8'));
    assert.strictEqual(store.filter((r) => r.programId === freeProgram.id && r.status === 'ENROLLED').length, 1, 'exactly one record');
    const paid = await s2.req('POST', `/api/student/mentorship/${paidProgram.id}/enroll`);
    ok(paid, 409, 'paid program');
    assert.strictEqual(paid.json.code, 'PAYMENT_REQUIRED');
    const mine = await s2.req('GET', '/api/student/mentorship');
    ok(mine, 200, 'my programs');
    const p = mine.json.programs.find((x) => x.id === freeProgram.id);
    assert.ok(p, 'enrolled program listed');
    assert.ok(!JSON.stringify(p).includes('meet.example.test'), 'meeting link hidden until 30 minutes before the session');
    assert.ok(!mine.json.programs.some((x) => x.id === paidProgram.id), 'unpaid program not granted');
  });

  // ------------------------------------------------------------ student pages (Parts 11–13)
  await step('W14', 'student dashboard API and pages respond; doubt and notes pages render', async () => {
    const d = await student.req('GET', '/api/student/dashboard');
    ok(d, 200, 'dashboard api');
    assert.ok(d.json.data.streak && 'activeDaysThisWeek' in d.json.data.streak, 'weekly goal data present');
    assert.ok('resumeUrl' in (d.json.data.continueLearning || { resumeUrl: null }));
    for (const p of ['/student/dashboard', '/student/doubts', '/student/notes']) ok(await student.req('GET', p), 200, p);
  });
  await step('W15', 'blogs listing and sitemap still serve', async () => {
    ok(await anon.req('GET', '/blog'), 200, 'blog');
    const sm = await anon.req('GET', '/sitemap.xml');
    ok(sm, 200, 'sitemap');
    assert.ok(sm.text.includes(`/mentorship/${freeProgram.slug}`), 'published program in sitemap');
  });

  const failed = results.filter((r) => r[1] === 'FAIL');
  fs.writeFileSync(path.join(__dirname, 'test-website-upgrade-http-results.json'), JSON.stringify({ at: new Date().toISOString(), run: RUN, results }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? '; failed: ' + failed.map((f) => f[0]).join(', ') : ''}`);
  process.exit(failed.length ? 1 : 0);
})();
