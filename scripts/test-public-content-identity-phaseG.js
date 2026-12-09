#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase G: public/student API administrator-identity exposure (security regression)
//
// Part 1 (always; no server): unit tests of frontend/lib/site/public-content.ts and a STATIC GUARD:
//   every non-admin API route that reads the catalogue/academic stores (courses, exams, subjects,
//   chapters, topics, curriculum) must return its records through toPublicContent().
// Part 2 (only when PORT is set; isolated HTTP server only, guarded like the other HTTP suites):
//   A. anonymous — list, detail, search, filter and nested responses of all six endpoint groups
//      (courses, exams, subjects, chapters, topics, legacy mastercourse/masterexam): no createdBy /
//      updatedBy (or any other admin-identity key) and no administrator identity string or e-mail;
//      legitimate data preserved (records equal the stored records minus the identity keys).
//   B. student — a fresh student who buys Course 2 (local PayU verify stub, no live PayU): same
//      protection on the public routes and on the student APIs; student functionality still works.
//   C. admin — the protected admin APIs still return the audit metadata; anonymous / student get
//      401 / 403. A real admin edit writes the admin's identity into updatedBy; the public API shows
//      the edit but not the identity (a future admin edit cannot reintroduce the exposure).
//   D. regression — Course 1 archived (not listed, detail 404), Course 2 active and purchasable.
// Usage: node scripts/test-public-content-identity-phaseG.js            (part 1 only)
//        PORT=… TEST_DATABASE_MODE=isolated … node scripts/test-public-content-identity-phaseG.js
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const C1 = 'bitsat-2026-master-crash-course';
const C2 = 'jee-main-2026-rank-booster-batch';
const STORES = ['courses', 'exams', 'subjects', 'chapters', 'topics', 'course-subjects', 'videos', 'documents', 'questions', 'test-series'];
const GUARDED_DB_MODULES = /from '@\/lib\/db\/(courses|exams|subjects|chapters|topics|curriculum)'/;

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${String(e && e.message || e).slice(0, 400)}`); }
};

function loadProjection() {
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true });
  return jiti(path.join(FRONTEND, 'lib', 'site', 'public-content.ts'));
}

/** All keys (any depth) of a JSON value. */
function allKeys(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); allKeys(x, out); }
  return out;
}

async function part1() {
  console.log('\nPart 1 — projection unit tests and static route guard');
  const { toPublicContent, isAdminIdentityKey } = loadProjection();

  await test('U1 identity keys removed at every depth; all other keys and values kept; input not mutated', () => {
    const input = {
      id: 2, slug: 'x', title: 'T', price: 10, isActive: true, createdAt: 'c', updatedAt: 'u', mentor: 'M', createdBy: 'IdA (a@x.in)', updatedBy: 'IdB (b@x.in)',
      curriculum: [{ subjectName: 'S', createdBy: 'IdC (c@x.in)', chapters: [{ chapterName: 'Ch', updatedBy: 'IdD (d@x.in)', topics: [{ topicName: 'To', createdBy: 'IdE' }] }] }],
      exam: { examName: 'E', updatedBy: 'IdF', previousSlugs: ['a', 'b'] }, tags: ['p', 'q'], nothing: null,
    };
    const before = JSON.stringify(input);
    const out = toPublicContent(input);
    assert.strictEqual(JSON.stringify(input), before, 'input mutated');
    const keys = allKeys(out);
    for (const k of ['createdBy', 'updatedBy']) assert(!keys.has(k), `${k} survived`);
    assert(!/@x\.in|Id[A-F]/.test(JSON.stringify(out)), 'identity value survived');
    assert.deepStrictEqual(out, {
      id: 2, slug: 'x', title: 'T', price: 10, isActive: true, createdAt: 'c', updatedAt: 'u', mentor: 'M',
      curriculum: [{ subjectName: 'S', chapters: [{ chapterName: 'Ch', topics: [{ topicName: 'To' }] }] }],
      exam: { examName: 'E', previousSlugs: ['a', 'b'] }, tags: ['p', 'q'], nothing: null,
    });
    assert.strictEqual(toPublicContent(null), null); assert.strictEqual(toPublicContent(5), 5); assert.deepStrictEqual(toPublicContent([]), []);
  });

  await test('U2 key matcher: administrator-identity keys matched, public catalogue keys not', () => {
    for (const k of ['createdBy', 'updatedBy', 'archivedBy', 'deletedBy', 'publishedBy', 'lastModifiedBy', 'createdByEmail', 'updatedById', 'adminEmail', 'operatorId', 'editor', 'lastEditor'])
      assert(isAdminIdentityKey(k), `${k} not matched`);
    const pub = new Set();
    for (const s of ['courses', 'exams', 'subjects', 'chapters', 'topics']) allKeys(JSON.parse(fs.readFileSync(path.join(REPO, 'data', `${s}.json`), 'utf8')), pub);
    for (const k of ['createdBy', 'updatedBy']) pub.delete(k);
    const wrongly = [...pub].filter(isAdminIdentityKey);
    assert(wrongly.length === 0, `public keys matched: ${wrongly.join(', ')}`);
    assert(pub.has('mentor') && pub.has('slug') && pub.has('examName'), 'sanity');
  });

  await test('U3 static guard: every non-admin API route reading the catalogue/academic stores projects its data', () => {
    const routes = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'route.ts') routes.push(p); } })(path.join(FRONTEND, 'app', 'api'));
    const problems = [];
    let guarded = 0;
    for (const f of routes) {
      const rel = path.relative(path.join(FRONTEND, 'app', 'api'), f).replace(/\\/g, '/');
      if (/^(admin|internal)\//.test(rel)) continue;
      const src = fs.readFileSync(f, 'utf8');
      if (!GUARDED_DB_MODULES.test(src)) continue;
      guarded++;
      if (!/import \{ toPublicContent \} from '@\/lib\/site\/public-content'/.test(src)) problems.push(`${rel}: no toPublicContent import`);
      src.split('\n').forEach((line, i) => { if (/\bdata:\s*(?!toPublicContent\()\S/.test(line)) problems.push(`${rel}:${i + 1}: unprojected "${line.trim()}"`); });
    }
    assert(guarded >= 10, `expected >= 10 guarded routes, found ${guarded}`);
    assert(problems.length === 0, problems.join(' | '));
    console.log(`        (${guarded} public routes read the guarded stores; all project their data)`);
  });
}

// ------------------------------------------------------------------------------ HTTP part
const PORT = process.env.PORT;
const BASE = `http://127.0.0.1:${PORT}`;
function request(method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE);
    const h = { Origin: BASE, ...headers }; let data = null;
    if (body !== null) {
      if (typeof body === 'string') data = body; else { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
      h['Content-Length'] = Buffer.byteLength(data);
    }
    const r = http.request({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, headers: h }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const cookies = (res) => (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
const csrf = (res) => { for (const c of res.headers['set-cookie'] || []) { const m = c.match(new RegExp(`^${process.env.CSRF_COOKIE_NAME || '10q_csrf_token'}=([^;]+)`)); if (m) return decodeURIComponent(m[1]); } return ''; };

function storeDir() {
  const d = process.env.DATA_STORE_DIR;
  for (const c of [path.join(d, 'data'), d]) if (fs.existsSync(path.join(c, 'courses.json'))) return c;
  throw new Error('content stores not found under DATA_STORE_DIR');
}
const readStore = (name) => JSON.parse(fs.readFileSync(path.join(storeDir(), `${name}.json`), 'utf8'));

/** Identity strings to look for: every createdBy/updatedBy value in the server's stores (+ e-mails in them). */
function identityNeedles(extra = []) {
  const vals = new Set(extra.filter(Boolean));
  for (const s of STORES) {
    let j; try { j = readStore(s); } catch { continue; }
    (function walk(v) {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (/By$/.test(k) && typeof x === 'string' && x !== 'System' && x.trim()) vals.add(x); walk(x); }
    })(j);
  }
  for (const v of [...vals]) for (const m of v.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) vals.add(m);
  return [...vals];
}
function assertNoIdentity(label, res, needles) {
  const keyHits = [...res.text.matchAll(/"([A-Za-z]+By(?:Email|Id|Name|User|UserId)?|admin(?:Email|Id|Name)|operator(?:Email|Id|Name))"\s*:/g)].map((m) => m[1]);
  const valHits = needles.filter((n) => res.text.includes(n));
  assert(keyHits.length === 0 && valHits.length === 0, `${label}: identity keys [${[...new Set(keyHits)].join(', ')}] values [${valHits.map((v) => v.replace(/^[^@(]*/, '…')).join(', ')}]`);
}
const strip = (o) => { const c = JSON.parse(JSON.stringify(o)); (function w(v) { if (Array.isArray(v)) v.forEach(w); else if (v && typeof v === 'object') for (const k of Object.keys(v)) { if (/[a-z]By$/.test(k)) delete v[k]; else w(v[k]); } })(c); return c; };

async function part2() {
  console.log('\nPart 2 — isolated HTTP server');
  const TARGET_GUARD = require('./lib/http-suite-target-guard');
  await TARGET_GUARD.assertIsolatedHttpTarget({ suite: 'test-public-content-identity-phaseG', baseUrl: BASE });
  const CTS = require('./lib/commerce-test-support');
  const { TEST_CREDS } = require('./lib/test-credentials');
  await CTS.startVerifyStub();
  const needles = identityNeedles([TEST_CREDS.admin.email]);
  console.log(`        (${needles.length} administrator identity strings collected from the server's stores)`);

  const courses = readStore('courses'), exams = readStore('exams'), subjects = readStore('subjects'), chapters = readStore('chapters'), topics = readStore('topics'), cs = readStore('course-subjects');
  const c2 = courses.find((c) => c.slug === C2), c1 = courses.find((c) => c.slug === C1);
  const activeExams = exams.filter((e) => e.isActive !== false);

  /** The public endpoint matrix: [label, method, path, body, expectedStatus, extraCheck]. */
  const matrix = () => {
    const m = [
      ['courses list', 'GET', '/api/courses', null, 200, (r) => { assert(r.text.includes(C2) && !r.text.includes(C1), 'C2 listed / C1 not listed'); const x = r.json.data.find((c) => c.slug === C2); assert(x && x.title && x.price !== undefined && x.isActive !== false, 'course fields'); }],
      ['courses search', 'GET', `/api/courses?search=${encodeURIComponent('JEE Main')}`, null, 200, (r) => assert(r.text.includes(C2))],
      ['courses filter exam', 'GET', `/api/courses?exam=${encodeURIComponent(c2.exam || '')}`, null, 200, (r) => assert(r.text.includes(C2))],
      ['courses filter index/mentorship/testSeries', 'GET', '/api/courses?showInIndex=true&mentorship=false&testSeries=false', null, 200, null],
      ['course detail by slug (nested curriculum)', 'GET', `/api/courses/${C2}`, null, 200, (r) => assert(r.json.data.slug === C2 && r.json.data.title === c2.title)],
      ['course detail by id', 'GET', `/api/courses/${c2.id}`, null, 200, (r) => assert(r.json.data.slug === C2)],
      ['course detail Course 1 (archived)', 'GET', `/api/courses/${C1}`, null, 404, null],
      ['exams list', 'GET', '/api/exams', null, 200, (r) => { assert.strictEqual(r.json.data.length, activeExams.length); assert.deepStrictEqual(r.json.data.map((e) => e.id).sort(), activeExams.map((e) => e.id).sort()); }],
      ...activeExams.map((e) => [`exam detail ${e.slug} (nested courses)`, 'GET', `/api/exams/${e.slug}`, null, 200, (r) => { assert(r.json.data.slug === e.slug && Array.isArray(r.json.data.courses)); assert(!r.text.includes(C1)); }]),
      ['subjects list', 'GET', '/api/subjects', null, 200, (r) => { for (const s of r.json.data) { const st = subjects.find((x) => x.id === s.id); assert(st, 'unknown subject'); assert.deepStrictEqual(s, strip(st), `subject ${s.id} data changed`); } }],
      ['chapters list', 'GET', '/api/chapters', null, 200, (r) => { const act = chapters.filter((c) => c.isActive !== false); assert.strictEqual(r.json.data.length, act.length); for (const c of r.json.data) assert.deepStrictEqual(c, strip(chapters.find((x) => x.id === c.id)), `chapter ${c.id} data changed`); }],
      ...cs.slice(0, 6).map((p) => [`chapters course ${p.courseId} subject ${p.subjectId}`, 'GET', `/api/chapters?courseId=${p.courseId}&subjectId=${p.subjectId}`, null, 200, (r) => assert(Array.isArray(r.json.data))]),
      ['topics list', 'GET', '/api/topics', null, 200, (r) => { const act = topics.filter((t) => t.isActive !== false); assert.strictEqual(r.json.data.length, act.length); for (const t of r.json.data) assert.deepStrictEqual(t, strip(topics.find((x) => x.id === t.id)), `topic ${t.id} data changed`); }],
      ...chapters.slice(0, 7).map((c) => [`topics of chapter ${c.id}`, 'GET', `/api/topics?chapterId=${c.id}`, null, 200, (r) => assert(Array.isArray(r.json.data))]),
      ['legacy mastercourse/getsitecourse GET', 'GET', '/api/mastercourse/getsitecourse', null, 200, (r) => assert(r.text.includes(C2) && !r.text.includes(C1))],
      ['legacy mastercourse/getsitecourse POST {exam}', 'POST', '/api/mastercourse/getsitecourse', { exam: c2.exam }, 200, (r) => assert(r.text.includes(C2))],
      ['legacy getsitecoursedetail GET ?slug', 'GET', `/api/mastercourse/getsitecoursedetail?slug=${C2}`, null, 200, (r) => assert(r.json.data.slug === C2)],
      ['legacy getsitecoursedetail GET ?id', 'GET', `/api/mastercourse/getsitecoursedetail?id=${c2.id}`, null, 200, (r) => assert(r.json.data.slug === C2)],
      ['legacy getsitecoursedetail POST {slug}', 'POST', '/api/mastercourse/getsitecoursedetail', { slug: C2 }, 200, (r) => assert(r.json.data.slug === C2)],
      ['legacy getsitecoursedetail Course 1', 'GET', `/api/mastercourse/getsitecoursedetail?slug=${C1}`, null, 404, null],
      ['legacy masterexam/getexam GET', 'GET', '/api/masterexam/getexam', null, 200, (r) => assert.strictEqual(r.json.data.length, activeExams.length)],
      ['legacy masterexam/getexam POST', 'POST', '/api/masterexam/getexam', {}, 200, (r) => assert.strictEqual(r.json.data.length, activeExams.length)],
    ];
    return m;
  };
  const runMatrix = async (who, headers) => {
    for (const [label, method, p, body, status, check] of matrix()) {
      await test(`${who}: ${label} (${method} ${p.length > 70 ? p.slice(0, 70) + '…' : p})`, async () => {
        const r = await request(method, p, body, headers);
        assert.strictEqual(r.status, status, `status ${r.status}`);
        assertNoIdentity(label, r, needles);
        if (check) check(r);
      });
    }
  };

  console.log('\n-- A. anonymous');
  await runMatrix('A anon', {});

  console.log('\n-- B. student (fresh student, buys Course 2 through the local verify stub)');
  const email = `phaseg.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const reg = await request('POST', '/api/auth/register', { fullName: 'Phase G Student', email, password: TEST_CREDS.runPassword, targetExam: 'JEE' });
  const login = await request('POST', '/api/auth/login', { email, password: TEST_CREDS.runPassword });
  const sH = { Cookie: cookies(login), 'X-CSRF-Token': csrf(login) };
  await test('B student registered and logged in', () => assert([200, 201].includes(reg.status) && login.status === 200, `register ${reg.status} login ${login.status}`));
  await test('B Course 1 checkout refused (archived); Course 2 order + verified callback settles (no live PayU)', async () => {
    const r1 = await request('POST', '/api/checkout/create-order', { courseId: String(c1.id), fullName: 'Phase G Student', email, phone: '9876543210', stateCode: 'KA' }, sH);
    assert(r1.status >= 400 && /NOT_PURCHASABLE|purchas|archiv|inactive/i.test(r1.text), `C1 checkout ${r1.status}`);
    const r = await request('POST', '/api/checkout/create-order', { courseId: String(c2.id), fullName: 'Phase G Student', email, phone: '9876543210', stateCode: 'KA' }, sH);
    assert.strictEqual(r.status, 201, `create-order ${r.status} ${r.text.slice(0, 160)}`);
    const g = r.json.paymentGatewayPayload || (r.json.data && r.json.data.payuParams);
    const orderId = (r.json.order || r.json.data.order).id;
    const f = { status: 'success', txnid: g.txnid, amount: g.amount, productinfo: g.productinfo, firstname: g.firstname, email: g.email, udf1: g.udf1, udf2: orderId };
    const salt = process.env.PAYU_MERCHANT_SALT, key = process.env.PAYU_MERCHANT_KEY;
    const mihpayid = `PAYU_PHASEG_${Date.now()}`;
    CTS.registerVerifiedTransaction(g.txnid, { amount: g.amount, udf1: g.udf1, udf2: orderId, mihpayid });
    const cb = await request('POST', '/api/payment/payu-callback', new URLSearchParams({ ...f, mihpayid, hash: CTS.payuReverseHash(f, salt, key), key }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded' });
    assert(cb.status === 303 && /payment-success/.test(cb.headers.location || ''), `callback ${cb.status} ${cb.headers.location}`);
  });
  await runMatrix('B student', sH);
  for (const [p, check] of [
    ['/api/student/courses', (r) => assert(r.text.includes(C2) || /"(course)?[iI]d"\s*:\s*"?2"?/.test(r.text), 'Course 2 not in student courses')],
    ['/api/student/dashboard', null], [`/api/student/classroom/${c2.id}`, (r) => assert(r.json && r.json.success === true, 'classroom not available')],
    [`/api/student/progress/courses/${c2.id}`, null], ['/api/student/progress/summary', null], ['/api/student/tests', null], ['/api/student/orders', null], ['/api/auth/me', null],
  ]) {
    await test(`B student API ${p}: 200, no administrator identity`, async () => {
      const r = await request('GET', p, null, sH); assert.strictEqual(r.status, 200, `status ${r.status} ${r.text.slice(0, 120)}`); assertNoIdentity(p, r, needles); if (check) check(r);
    });
  }

  console.log('\n-- C. administrator audit access');
  const al = await request('POST', '/api/auth/login', { email: TEST_CREDS.admin.email, password: TEST_CREDS.admin.password });
  const aH = { Cookie: cookies(al), 'X-CSRF-Token': csrf(al) };
  await test('C admin logged in', () => assert.strictEqual(al.status, 200));
  for (const g of ['courses', 'exams', 'subjects', 'chapters', 'topics']) {
    await test(`C /api/admin/${g}: admin 200 WITH audit metadata; anonymous 401; student 403`, async () => {
      const a = await request('GET', `/api/admin/${g}`, null, aH);
      assert.strictEqual(a.status, 200, `admin ${a.status}`); assert(/"updatedBy"\s*:/.test(a.text), 'admin response lost updatedBy');
      const n = await request('GET', `/api/admin/${g}`); assert.strictEqual(n.status, 401, `anonymous ${n.status}`); assert(!/"updatedBy"/.test(n.text));
      const s = await request('GET', `/api/admin/${g}`, null, sH); assert.strictEqual(s.status, 403, `student ${s.status}`); assert(!/"updatedBy"/.test(s.text));
    });
  }
  await test('C future admin edit: updatedBy records the admin; public /api/subjects shows the edit but not the identity', async () => {
    const target = subjects.find((s) => s.isActive !== false);
    const cur = await request('GET', `/api/admin/subjects/${target.id}`, null, aH); assert.strictEqual(cur.status, 200);
    const marker = `Phase G edit ${Date.now()}`;
    const put = await request('PUT', `/api/admin/subjects/${target.id}`, { ...cur.json.data, description: marker }, aH);
    assert.strictEqual(put.status, 200, `PUT ${put.status} ${put.text.slice(0, 160)}`);
    const after = await request('GET', `/api/admin/subjects/${target.id}`, null, aH);
    assert(String(after.json.data.updatedBy).includes(TEST_CREDS.admin.email), 'admin edit did not record the admin identity');
    const pub = await request('GET', '/api/subjects');
    assert(pub.text.includes(marker), 'public API does not show the edit');
    assertNoIdentity('public subjects after admin edit', pub, identityNeedles([TEST_CREDS.admin.email, after.json.data.updatedBy]));
  });

  console.log('\n-- D. regression');
  await test('D Course 1 archived in the server store; Course 2 active', () => { assert(c1 && c1.isActive === false && c1.archivedAt); assert(c2 && c2.isActive !== false); });
  CTS.stopVerifyStub();
}

(async () => {
  console.log('10Q Phase G — public content administrator-identity protection');
  await part1();
  if (PORT) await part2(); else console.log('\n(Part 2 skipped: PORT not set)');
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
