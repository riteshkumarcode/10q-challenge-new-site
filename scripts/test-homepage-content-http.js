#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — homepage redesign: admin API access control, public visibility rules and the
// rendered homepage / test-series routes, over HTTP against an ISOLATED server only.
//
//   ISOLATED_ENV_ROOT=D:/10q_ts_env26 ISOLATED_PORT=3026 node scripts/test-homepage-content-http.js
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
const TAG = `[HP-SUITE ${RUN}]`;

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

(async () => {
  const anon = new Session('anonymous');
  const admin = new Session('admin'); await admin.login(creds.admin);
  const student = new Session('student'); await student.login(creds.standardStudent);
  const faculty = new Session('faculty'); await faculty.login(creds.faculty);
  const created = [];

  await step('P01', 'admin API: anonymous 401, student 403, faculty (no website-content permission) 403', async () => {
    ok(await anon.req('GET', '/api/admin/homepage'), 401, 'anonymous GET');
    ok(await anon.req('POST', '/api/admin/homepage', { kind: 'announcement', text: 'x y z' }), 401, 'anonymous POST');
    ok(await student.req('GET', '/api/admin/homepage'), 403, 'student GET');
    ok(await student.req('POST', '/api/admin/homepage', { kind: 'announcement', text: `${TAG} student` }), 403, 'student POST');
    const f = await faculty.req('GET', '/api/admin/homepage');
    assert.ok([401, 403].includes(f.status), `faculty GET: ${f.status}`);
  });

  await step('P02', 'CSRF: a forged or missing token is refused (403) and nothing is written', async () => {
    const before = (await admin.req('GET', '/api/admin/homepage')).json.data.announcements.length;
    ok(await admin.req('POST', '/api/admin/homepage', { kind: 'announcement', text: `${TAG} forged` }, { 'x-csrf-token': 'forged' }), 403, 'forged');
    ok(await admin.req('POST', '/api/admin/homepage', { kind: 'announcement', text: `${TAG} foreign` }, { Origin: 'https://evil.example' }), 403, 'cross-origin');
    const after = (await admin.req('GET', '/api/admin/homepage')).json.data.announcements.length;
    assert.strictEqual(after, before);
  });

  await step('P03', 'admin creates announcements and testimonials; validation errors are 400', async () => {
    const a = await admin.req('POST', '/api/admin/homepage', { kind: 'announcement', text: `${TAG} Ticker item`, href: '/test-series?exam=bitsat', icon: 'book' });
    ok(a, 201, 'create announcement'); created.push(a.json.data.id);
    ok(await admin.req('POST', '/api/admin/homepage', { kind: 'announcement', text: `${TAG} bad`, href: 'javascript:alert(1)' }), 400, 'script link');
    ok(await admin.req('POST', '/api/admin/homepage', { kind: 'video', studentName: 'S', exam: 'BITSAT', title: 'Title', videoUrl: 'https://example.com/x' }), 400, 'bad video');
    const base = { kind: 'video', studentName: `${TAG} Student`, exam: 'BITSAT', videoUrl: 'https://youtu.be/aqz-KE-bpKQ' };
    for (const [title, approval, active] of [['APPROVED-ACTIVE', 'APPROVED', true], ['PENDING-ACTIVE', 'PENDING', true], ['APPROVED-INACTIVE', 'APPROVED', false], ['REJECTED-ACTIVE', 'REJECTED', true]]) {
      const r = await admin.req('POST', '/api/admin/homepage', { ...base, title: `${TAG} ${title}`, approval, active });
      ok(r, 201, title); created.push(r.json.data.id);
    }
  });

  await step('P04', 'homepage HTML: section order, ticker item, only the approved + active testimonial is published', async () => {
    const r = await anon.req('GET', '/');
    ok(r, 200, 'homepage');
    const html = r.text;
    assert.ok(html.includes(`${TAG} Ticker item`), 'ticker item rendered');
    assert.ok(html.includes(`${TAG} APPROVED-ACTIVE`), 'approved + active testimonial rendered');
    for (const hidden of ['PENDING-ACTIVE', 'APPROVED-INACTIVE', 'REJECTED-ACTIVE']) assert.ok(!html.includes(`${TAG} ${hidden}`), `${hidden} must not be public`);
    const pos = (s) => { const i = html.indexOf(s); assert.ok(i >= 0, `missing ${s}`); return i; };
    const order = [pos('class="tq-ticker"'), pos('class="hs-root'), pos('Top Courses'), pos('Why Students Choose'), pos('Hear It From Our Students'), pos('Latest Blogs')];
    assert.deepStrictEqual([...order].sort((a, b) => a - b), order, `section order ${order}`);
    assert.strictEqual((html.match(/<h1[\s>]/g) || []).length, 1, 'exactly one h1');
    assert.ok(html.includes('Prepare Smarter.') && html.includes('<span class="hs-highlight">Practice Better.</span>') && html.includes('Move Closer to Your Dream College.'), 'static hero headline');
    assert.ok(!html.includes('Ace BITSAT With') && !html.includes('class="hv-'), 'old text slides / code-drawn visual removed');
    assert.ok(html.includes('aria-roledescription="carousel"') && html.includes('class="hc-card'), 'course card carousel rendered');
    const ctas = [...html.matchAll(/<a[^>]*class="hc-cta"[^>]*>/g)].map((m) => (m[0].match(/href="([^"]*)"/) || [])[1]);
    assert.ok(ctas.length >= 1 && ctas.every((h) => /^\/courses\/[^"]+$/.test(h)), `hero CTAs point at course pages: ${ctas}`);
    assert.ok(html.includes('"@type":"Organization"') && html.includes('rel="canonical"'), 'structured data + canonical kept');
    assert.ok(!/approvedBy|updatedBy|videoUrl/.test(html), 'no internal testimonial fields in the page');
  });

  await step('P05', 'every hero / ticker destination responds', async () => {
    for (const [url, want] of [['/test-series?exam=bitsat', 200], ['/test-series?exam=jee-main', 200], ['/test-series?exam=viteee', 200], ['/test-series', 200], ['/courses', 200], ['/exams', 200], ['/exam/viteee', 200], ['/exam/bitsat', 200]]) {
      ok(await anon.req('GET', url), want, url);
    }
    const s = await anon.req('GET', '/student/test-series');
    assert.ok([200, 302, 307].includes(s.status), `/student/test-series: ${s.status}`);
  });

  await step('P06', 'test-series exam filter: filtered list, canonical unchanged, unknown filter shows everything', async () => {
    const all = await anon.req('GET', '/test-series');
    const vit = await anon.req('GET', '/test-series?exam=viteee');
    const junk = await anon.req('GET', '/test-series?exam=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E');
    const cards = (h) => (h.match(/CBT TEST SERIES|CBT Test Series/gi) || []).length;
    assert.ok(cards(vit.text) <= cards(all.text));
    assert.ok(!/BITSAT CBT TEST SERIES/i.test(vit.text), 'no BITSAT series under the VITEEE filter');
    assert.strictEqual(cards(junk.text), cards(all.text), 'unknown filter = full catalogue');
    assert.ok(!junk.text.includes('<img src=x onerror'), 'filter value never rendered as markup');
    assert.ok(/<link rel="canonical" href="[^"]*\/test-series"/.test(vit.text), 'canonical stays /test-series');
  });

  await step('P07', 'admin update / reorder / delete; deactivating hides the item publicly', async () => {
    const id = created[0];
    ok(await admin.req('PUT', '/api/admin/homepage', { id, active: false }), 200, 'deactivate');
    assert.ok(!(await anon.req('GET', '/')).text.includes(`${TAG} Ticker item`), 'inactive announcement hidden');
    const data = (await admin.req('GET', '/api/admin/homepage')).json.data;
    const ids = data.videos.map((v) => v.id);
    ok(await admin.req('PATCH', '/api/admin/homepage', { kind: 'video', ids: [...ids].reverse() }), 200, 'reorder');
    ok(await admin.req('PATCH', '/api/admin/homepage', { kind: 'video', ids: ids.slice(1) }), 409, 'stale reorder');
    ok(await admin.req('PATCH', '/api/admin/homepage', { kind: 'video', ids }), 200, 'restore order');
    ok(await student.req('DELETE', `/api/admin/homepage?id=${id}`), 403, 'student delete');
    for (const x of created) ok(await admin.req('DELETE', `/api/admin/homepage?id=${x}`), 200, `delete ${x}`);
    ok(await admin.req('DELETE', `/api/admin/homepage?id=${created[0]}`), 404, 'delete again');
    const left = (await admin.req('GET', '/api/admin/homepage')).json.data;
    assert.ok(![...left.announcements, ...left.videos].some((r) => String(r.text || r.title || '').includes(TAG)), 'suite records removed');
  });

  await step('P09', 'hero courses: feature / override / reorder / deactivate / remove; non-public skipped; access control; course records untouched', async () => {
    const d0 = (await admin.req('GET', '/api/admin/homepage')).json.data;
    const A = d0.courses.find((c) => c.public);
    const N = d0.courses.find((c) => !c.public);
    assert.ok(A && N, 'environment needs one public and one non-public course');
    const hero = { kind: 'heroCourse', courseId: A.id, headline: `${TAG} Hero A`, description: `${TAG} Hero A description` };
    ok(await anon.req('POST', '/api/admin/homepage', hero), 401, 'anonymous');
    ok(await student.req('POST', '/api/admin/homepage', hero), 403, 'student');
    ok(await admin.req('POST', '/api/admin/homepage', hero, { 'x-csrf-token': 'forged' }), 403, 'forged CSRF');
    ok(await admin.req('POST', '/api/admin/homepage', { ...hero, courseId: 987654321 }), 404, 'unknown course');
    ok(await admin.req('POST', '/api/admin/homepage', { ...hero, courseId: 'abc' }), 400, 'non-numeric course');
    const a = await admin.req('POST', '/api/admin/homepage', hero); ok(a, 201, 'feature A');
    ok(await admin.req('POST', '/api/admin/homepage', hero), 409, 'feature A twice');
    const n = await admin.req('POST', '/api/admin/homepage', { kind: 'heroCourse', courseId: N.id, headline: `${TAG} Hero N` }); ok(n, 201, 'feature non-public');
    const ids = [a.json.data.id, n.json.data.id];
    const heroHtml = async () => { const h = (await anon.req('GET', '/')).text; const i = h.indexOf('aria-roledescription="carousel"'); assert.ok(i >= 0, 'carousel'); return h.slice(i, h.indexOf('</section>', i)); };
    let h = await heroHtml();
    assert.ok(h.includes(`${TAG} Hero A`) && h.includes(`${TAG} Hero A description`), 'headline + description overrides shown');
    assert.ok(!h.includes(`${TAG} Hero N`), 'non-public course never shown');
    assert.strictEqual((h.match(/class="hc-card"/g) || []).length, 1, 'only the featured public course is shown');
    const cta = (h.match(/<a[^>]*class="hc-cta"[^>]*>/) || [''])[0];
    assert.ok(/href="\/courses\/[^"]+"/.test(cta), `CTA opens the course page: ${cta}`);
    ok(await anon.req('GET', cta.match(/href="([^"]+)"/)[1]), 200, 'CTA destination');
    ok(await admin.req('PATCH', '/api/admin/homepage', { kind: 'heroCourse', ids: [...ids].reverse() }), 200, 'reorder');
    ok(await admin.req('PATCH', '/api/admin/homepage', { kind: 'heroCourse', ids: ids.slice(1) }), 409, 'stale reorder');
    const order = (await admin.req('GET', '/api/admin/homepage')).json.data.heroCourses.map((r) => r.id);
    assert.deepStrictEqual(order.filter((x) => ids.includes(x)), [...ids].reverse(), 'saved order');
    ok(await admin.req('PUT', '/api/admin/homepage', { id: ids[0], active: false }), 200, 'deactivate A');
    h = await heroHtml();
    assert.ok(!h.includes(`${TAG} Hero A`) && (h.match(/class="hc-card"/g) || []).length >= 1, 'inactive entry hidden; hero falls back instead of going empty');
    ok(await student.req('DELETE', `/api/admin/homepage?id=${ids[1]}`), 403, 'student delete');
    for (const x of ids) ok(await admin.req('DELETE', `/api/admin/homepage?id=${x}`), 200, `remove ${x}`);
    const d1 = (await admin.req('GET', '/api/admin/homepage')).json.data;
    assert.deepStrictEqual(d1.courses, d0.courses, 'course records unchanged');
    assert.strictEqual(d1.heroCourses.filter((r) => ids.includes(r.id)).length, 0, 'hero records removed');
    assert.deepStrictEqual(d1.heroPreview, d0.heroPreview, 'hero back to its previous list');
  });

  await step('P08', 'admin page route: admin 200; anonymous does not get the page', async () => {
    ok(await admin.req('GET', '/admin/homepage'), 200, 'admin page');
    const a = await anon.req('GET', '/admin/homepage');
    assert.ok([302, 307, 401, 403].includes(a.status) || !a.text.includes('Homepage Content'), `anonymous: ${a.status}`);
  });

  const failed = results.filter((r) => r[1] !== 'PASS');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  fs.writeFileSync(path.join(__dirname, 'test-homepage-content-http-results.json'), JSON.stringify({ when: new Date().toISOString(), base: BASE, results }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
