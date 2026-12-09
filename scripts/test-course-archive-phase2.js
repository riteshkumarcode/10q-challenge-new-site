#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — archive of testing-only course 1 (isolated copy only)
//
// Applies scripts/archive-test-course.js to a disposable copy of the data (under the gitignored
// isolated_acceptance_env/suites/) and verifies with the REAL route handlers that the archived
// course cannot appear in public listings, search, detail pages, sitemap or legacy course APIs,
// cannot be checked out or newly granted, while existing access and every related record are kept.
// The repository's data folders are hashed before and after and must be byte-identical.
// ==============================================================================
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');
const suitesDir = path.join(repoRoot, 'isolated_acceptance_env', 'suites');

function hashDir(dir) {
  if (!fs.existsSync(dir)) return 'missing';
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p)); }
  return h.digest('hex');
}

if (!process.argv.includes('--main')) {
  fs.mkdirSync(suitesDir, { recursive: true });
  const parent = fs.mkdtempSync(path.join(suitesDir, 'archive-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, ARCHIVE_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.ARCHIVE_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(suitesDir) + path.sep)) { console.error('[GUARD] sandbox parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });

// Explicit fixture: every course in the sandbox store starts ACTIVE and un-archived. The
// development store has Course 1 archived on purpose (owner decision 2026-12-04); the suite
// archives inside the sandbox only.
{
  const cf = path.join(store, 'courses.json');
  const cs = JSON.parse(fs.readFileSync(cf, 'utf8')).map(({ archivedAt, archiveReason, ...c }) => ({ ...c, isActive: true }));
  fs.writeFileSync(cf, JSON.stringify(cs, null, 2));
}
process.chdir(work);
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'archive-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;

{ // one module instance per .ts file under jiti on Windows (see scripts/test-contact-enquiry-pg.js)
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
const COURSE = '1';

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const { PricingEngine } = await load('@/lib/commerce/pricing');
  const { LearningProgressService } = await load('@/lib/learning/progress-service');
  const R = {
    list: await load('@/app/api/courses/route'),
    detail: await load('@/app/api/courses/[slug]/route'),
    siteCourse: await load('@/app/api/mastercourse/getsitecourse/route'),
    checkout: await load('@/app/api/checkout/create-order/route'),
    corrections: await load('@/app/api/admin/enrollments/corrections/route'),
    sitemap: await load('@/app/sitemap'),
  };
  const pw = await hashPassword('Archive-Test-2026x');
  const stamp = Date.now().toString(36);
  const sup = AuthDb.createUser({ fullName: 'Super', email: `super-${stamp}@test.invalid`, passwordHash: pw, role: 'ADMIN', adminRole: 'SUPER_ADMIN', isActive: true });
  const enrolled = AuthDb.createUser({ fullName: 'Enrolled Student', email: `enr-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
  const buyer = AuthDb.createUser({ fullName: 'Late Buyer', email: `buy-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
  const tok = { super: (await session.createAuthSession(sup, '127.0.0.1', 't')).token, buyer: (await session.createAuthSession(buyer, '127.0.0.1', 't')).token };
  const call = async (handler, url, { method = 'GET', body, token, params } = {}) => {
    const h = new Headers({ origin: 'http://localhost:3000' });
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const res = params ? await handler(req, { params: Promise.resolve(params) }) : await handler(req);
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const courses = () => JSON.parse(fs.readFileSync(path.join(store, 'courses.json'), 'utf8'));
  const slug = courses().find((c) => String(c.id) === COURSE).slug;
  const sitemapHas = () => R.sitemap.default().some((e) => String(e.url).includes(`/courses/${slug}`));
  const counts = () => Object.fromEntries(['chapters.json', 'topics.json', 'videos.json', 'documents.json', 'course-subjects.json', 'doubts.json'].map((f) => [f, JSON.parse(fs.readFileSync(path.join(store, f), 'utf8')).filter((r) => String(r.courseId) === COURSE).length]));
  const db = await getCommerceDb();

  console.log('\n1. Before archive (baseline)');
  let depsBefore;
  await test('course 1 is listed, searchable, has a detail page and is in the sitemap', async () => {
    const l = await call(R.list.GET, '/api/courses');
    assert(l.text.includes(slug), 'listed');
    assert((await call(R.list.GET, `/api/courses?search=${encodeURIComponent('BITSAT 2026 Master')}`)).text.includes(slug), 'searchable');
    assert((await call(R.detail.GET, `/api/courses/${slug}`, { params: { slug } })).status === 200, 'detail');
    assert(sitemapHas(), 'sitemap');
    assert(PricingEngine.isPurchasable(PricingEngine.getAuthoritativeCourse(COURSE)).purchasable, 'purchasable');
    depsBefore = counts();
  });
  await test('seed: one existing settled enrolment for course 1 (historical access)', async () => {
    const o = (await db.query(`INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, billing_full_name, billing_email, billing_state_code, status, tax_inclusive_amount) VALUES ($1,$2,'1',4999,0,4999,'E','e@test.invalid','KA','PENDING_PAYMENT',4999) RETURNING id`, [`AR-${stamp}`, enrolled.id])).rows[0].id;
    const a = (await db.query(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status) VALUES ($1,$2,4999,'SUBMITTED_TO_GATEWAY') RETURNING id`, [o, `ARTXN-${stamp}`])).rows[0].id;
    await db.query(`SELECT * FROM commerce.settle_payment_authoritative($1,$2,$3,4999,NOW(),'{}'::jsonb)`, [o, a, `arpay-${stamp}`]);
    assert(await LearningProgressService.isStudentEligibleForCourse(enrolled.id, 1));
  });

  console.log('\n2. Archive operation (dry run, then apply, then re-apply)');
  const script = path.join(repoRoot, 'scripts', 'archive-test-course.js');
  await test('dry run changes nothing', async () => {
    const before = fs.readFileSync(path.join(store, 'courses.json'), 'utf8');
    execFileSync(process.execPath, [script, '--course', COURSE, '--data-dir', store], { stdio: 'pipe' });
    assert(fs.readFileSync(path.join(store, 'courses.json'), 'utf8') === before);
  });
  await test('refuses production and directories outside the repository', async () => {
    const r1 = spawnSync(process.execPath, [script, '--course', COURSE, '--data-dir', store, '--apply'], { env: { ...process.env, NODE_ENV: 'production' } });
    const r2 = spawnSync(process.execPath, [script, '--course', COURSE, '--data-dir', require('os').tmpdir(), '--apply'], { env: { ...process.env, NODE_ENV: 'test' } });
    assert(r1.status === 2 && r2.status === 2, `prod=${r1.status} outside=${r2.status}`);
  });
  await test('apply archives only the flag (isActive=false, archivedAt, reason) and writes a backup', async () => {
    execFileSync(process.execPath, [script, '--course', COURSE, '--data-dir', store, '--apply'], { stdio: 'pipe', env: { ...process.env, NODE_ENV: 'test' } });
    const c = courses().find((x) => String(x.id) === COURSE);
    assert(c.isActive === false && c.archivedAt && c.archiveReason, JSON.stringify(c).slice(0, 200));
    assert(c.title && c.slug === slug, 'course record kept');
    assert(fs.readdirSync(store).some((f) => f.startsWith('courses.json.bak-')), 'backup written');
  });
  await test('re-applying is a no-op', async () => {
    const before = fs.readFileSync(path.join(store, 'courses.json'), 'utf8');
    execFileSync(process.execPath, [script, '--course', COURSE, '--data-dir', store, '--apply'], { stdio: 'pipe', env: { ...process.env, NODE_ENV: 'test' } });
    assert(fs.readFileSync(path.join(store, 'courses.json'), 'utf8') === before);
  });

  console.log('\n3. After archive: hidden everywhere, no checkout or new enrolment');
  await test('not in public listing, search, sitemap or legacy site-course API; detail page 404', async () => {
    assert(!(await call(R.list.GET, '/api/courses')).text.includes(slug), 'listing');
    assert(!(await call(R.list.GET, `/api/courses?search=${encodeURIComponent('BITSAT 2026 Master')}`)).text.includes(slug), 'search');
    assert(!sitemapHas(), 'sitemap');
    const site = await call(R.siteCourse.GET, '/api/mastercourse/getsitecourse');
    assert(!site.text.includes(slug), 'legacy site course API');
    const d = await call(R.detail.GET, `/api/courses/${slug}`, { params: { slug } });
    assert(d.status === 404, `detail -> ${d.status}`);
  });
  await test('checkout refuses the archived course (no order created)', async () => {
    const before = (await db.query(`SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1`, [buyer.id])).rows[0].c;
    const r = await call(R.checkout.POST, '/api/checkout/create-order', { method: 'POST', token: tok.buyer, body: { courseId: COURSE, fullName: 'Late Buyer', email: buyer.email, phone: '9876543210', stateCode: 'KA' } });
    const after = (await db.query(`SELECT COUNT(*)::int c FROM commerce.orders WHERE user_id = $1`, [buyer.id])).rows[0].c;
    assert(r.status >= 400 && after === before, `checkout -> ${r.status} ${JSON.stringify(r.body).slice(0, 160)}; orders ${before}->${after}`);
    assert(!PricingEngine.isPurchasable(PricingEngine.getAuthoritativeCourse(COURSE)).purchasable);
  });
  await test('Super Admin complimentary grant to the archived course is refused', async () => {
    const r = await call(R.corrections.POST, '/api/admin/enrollments/corrections', { method: 'POST', token: tok.super, body: { action: 'COMPLIMENTARY_GRANT', userId: buyer.id, courseId: COURSE, reason: 'Trying to grant an archived course', idempotencyKey: crypto.randomUUID() } });
    assert(r.status === 409 && r.body.code === 'COURSE_NOT_ACTIVE', JSON.stringify(r.body));
  });
  await test('existing enrolment and classroom eligibility are preserved (no automatic revocation)', async () => {
    const e = (await db.query(`SELECT access_state FROM commerce.enrollments WHERE user_id = $1 AND course_id = '1'`, [enrolled.id])).rows[0];
    assert(e && ['ACTIVE', 'PROVISIONED'].includes(e.access_state) && (await LearningProgressService.isStudentEligibleForCourse(enrolled.id, 1)));
  });
  await test('no cascade: chapters, topics, videos, documents, subject links and doubts unchanged', async () => {
    assert(JSON.stringify(counts()) === JSON.stringify(depsBefore), `${JSON.stringify(depsBefore)} -> ${JSON.stringify(counts())}`);
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
