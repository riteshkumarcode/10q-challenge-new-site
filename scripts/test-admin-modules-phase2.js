#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PHASE 2 ADMIN MODULE ACCEPTANCE (real route handlers, isolated)
//
// Calls the REAL admin API route handlers (via jiti) for the academic hierarchy, question
// bank, test series, coupons, settings and enrolments, then checks the data persisted to
// disk. Isolation:
//   - process.chdir() into a fresh OS temp directory BEFORE any module loads, so every
//     multi-path JSON write (cwd/data, cwd/frontend/data, cwd/../data) lands inside temp;
//   - DATA_STORE_DIR = temp copy of the current frontend/data files;
//   - TEST_DATABASE_MODE=isolated with a disposable SQLite file;
//   - the repository's frontend/data and data folders are hashed before and after and must
//     be byte-identical.
// Usage: node scripts/test-admin-modules-phase2.js
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');

function hashDir(dir) {
  if (!fs.existsSync(dir)) return 'missing';
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p));
  }
  return h.digest('hex');
}

if (!process.argv.includes('--main')) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-modules-'));
  const before = { fe: hashDir(path.join(frontendDir, 'data')), root: hashDir(path.join(repoRoot, 'data')) };
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, MODULES_TEST_PARENT: parent } });
  const after = { fe: hashDir(path.join(frontendDir, 'data')), root: hashDir(path.join(repoRoot, 'data')) };
  const untouched = before.fe === after.fe && before.root === after.root;
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository frontend/data and data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.MODULES_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) {
  if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
}
// Schema migrations are located relative to cwd (cwd/../migrations), as in production.
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = parent;
process.env.TEST_SQLITE_PATH = path.join(parent, 'auth.db');
process.env.DATA_STORE_DIR = store;
process.env.TEST_PGLITE_DIR = path.join(parent, 'pglite-commerce'); // isolated commerce/learning engine
process.env.CONTENT_DATA_STORE_DIR = path.join(parent, 'content'); // isolated content engine
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'modules-test-' + crypto.randomBytes(24).toString('hex');
delete process.env.DATABASE_URL;

const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const readStore = (f) => JSON.parse(fs.readFileSync(path.join(store, f), 'utf8'));
function idOf(body) {
  const seen = new Set();
  const walk = (o) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return undefined;
    seen.add(o);
    if (Number.isInteger(o.id) && o.id > 0) return o.id;
    for (const k of ['data', 'course', 'subject', 'chapter', 'topic', 'question', 'test', 'testSeries', 'coupon', 'exam']) { const v = walk(o[k]); if (v) return v; }
    return undefined;
  };
  return walk(body);
}

(async () => {
  const session = await load('lib/auth/session.ts');
  const { AuthDb } = await load('lib/auth/database.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  const R = {
    courses: await load('app/api/admin/courses/route.ts'),
    course: await load('app/api/admin/courses/[id]/route.ts'),
    courseSubjects: await load('app/api/admin/courses/[id]/subjects/route.ts'),
    exams: await load('app/api/admin/exams/route.ts'),
    subjects: await load('app/api/admin/subjects/route.ts'),
    subject: await load('app/api/admin/subjects/[id]/route.ts'),
    chapters: await load('app/api/admin/chapters/route.ts'),
    topics: await load('app/api/admin/topics/route.ts'),
    questions: await load('app/api/admin/questions/route.ts'),
    question: await load('app/api/admin/questions/[id]/route.ts'),
    tests: await load('app/api/admin/test-series/route.ts'),
    test: await load('app/api/admin/test-series/[id]/route.ts'),
    testQuestions: await load('app/api/admin/test-series/[id]/questions/route.ts'),
    publicTests: await load('app/api/test-series/route.ts'),
    coupons: await load('app/api/admin/coupons/route.ts'),
    settings: await load('app/api/admin/settings/route.ts'),
    overview: await load('app/api/admin/overview/route.ts'),
    enrollments: await load('app/api/admin/enrollments/route.ts'),
    enquiries: await load('app/api/admin/enquiries/route.ts'),
    enquiry: await load('app/api/admin/enquiries/[id]/route.ts'),
  };
  const enquiriesLib = await load('lib/site/enquiries.ts');

  const hash = await hashPassword('Modules-Test-2026');
  const mk = (n, adminRole) => AuthDb.createUser({ fullName: n, email: `${n}-${Date.now()}@test.invalid`, passwordHash: hash, role: 'ADMIN', adminRole, isActive: true });
  const tok = {
    super: (await session.createAuthSession(mk('super', 'SUPER_ADMIN'), '127.0.0.1', 't')).token,
    academic: (await session.createAuthSession(mk('academic', 'ACADEMIC_MANAGER'), '127.0.0.1', 't')).token,
    finance: (await session.createAuthSession(mk('finance', 'FINANCE_MANAGER'), '127.0.0.1', 't')).token,
  };
  const call = async (handler, url, { method = 'GET', body, token = tok.super, params } = {}) => {
    const h = new Headers({ authorization: `Bearer ${token}` });
    if (body !== undefined) h.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const res = params ? await handler(req, { params: Promise.resolve(params) }) : await handler(req);
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const okStatus = (r) => r.status >= 200 && r.status < 300 && r.body.success !== false;
  const stamp = Date.now().toString(36).toUpperCase();
  const ids = {};

  console.log('\n1. Exam and Course Master');
  await test('create exam (persists)', async () => {
    const r = await call(R.exams.POST, '/api/admin/exams', { method: 'POST', body: { examName: `P2 Exam ${stamp}`, slug: `p2-exam-${stamp.toLowerCase()}`, description: 'Phase 2 acceptance exam' } });
    assert(okStatus(r), JSON.stringify(r.body));
    ids.exam = idOf(r.body);
    assert(readStore('exams.json').some((e) => e.slug === `p2-exam-${stamp.toLowerCase()}`), 'exam persisted');
  });
  await test('create course (persists to DATA_STORE_DIR)', async () => {
    const r = await call(R.courses.POST, '/api/admin/courses', { method: 'POST', body: { title: `P2 Course ${stamp}`, exam: 'BITSAT', examTag: 'BITSAT', originalPrice: 3000, discountedPrice: 2500, isActive: true } });
    assert(okStatus(r), JSON.stringify(r.body));
    ids.course = idOf(r.body);
    assert(ids.course && readStore('courses.json').some((c) => c.id === ids.course), 'course persisted');
  });
  await test('course validation: discounted price above original rejected', async () => {
    const r = await call(R.courses.POST, '/api/admin/courses', { method: 'POST', body: { title: `Bad ${stamp}`, exam: 'BITSAT', originalPrice: 100, discountedPrice: 500 } });
    assert(r.status >= 400 && !readStore('courses.json').some((c) => c.title === `Bad ${stamp}`));
  });
  await test('update course (persists)', async () => {
    const r = await call(R.course.PUT, `/api/admin/courses/${ids.course}`, { method: 'PUT', params: { id: String(ids.course) }, body: { title: `P2 Course ${stamp} Updated`, exam: 'BITSAT', originalPrice: 3000, discountedPrice: 2000 } });
    assert(okStatus(r), JSON.stringify(r.body));
    const c = readStore('courses.json').find((x) => x.id === ids.course);
    assert(c.title.endsWith('Updated') && Number(c.discountedPrice) === 2000, JSON.stringify(c));
  });

  console.log('\n2. Subject Master and course assignment (many-to-many)');
  await test('create two subjects', async () => {
    for (const k of ['A', 'B']) {
      const r = await call(R.subjects.POST, '/api/admin/subjects', { method: 'POST', body: { subjectCode: `P2${k}${stamp}`, subjectName: `P2 Subject ${k} ${stamp}` } });
      assert(okStatus(r), JSON.stringify(r.body));
      ids[`subject${k}`] = idOf(r.body);
    }
    assert(ids.subjectA && ids.subjectB);
  });
  await test('duplicate subject code rejected', async () => {
    const r = await call(R.subjects.POST, '/api/admin/subjects', { method: 'POST', body: { subjectCode: `P2A${stamp}`, subjectName: 'Another name' } });
    assert(r.status >= 400);
  });
  await test('assign subject A (only) to the course (persists)', async () => {
    const r = await call(R.courseSubjects.PUT, `/api/admin/courses/${ids.course}/subjects`, { method: 'PUT', params: { id: String(ids.course) }, body: { subjectIds: [ids.subjectA] } });
    assert(okStatus(r), JSON.stringify(r.body));
    const links = readStore('course-subjects.json');
    assert(links.some((l) => Number(l.courseId) === ids.course && Number(l.subjectId) === ids.subjectA));
  });

  console.log('\n3. Chapter and Topic Master (server-side hierarchy validation)');
  await test('chapter under an assigned subject is created', async () => {
    const r = await call(R.chapters.POST, '/api/admin/chapters', { method: 'POST', body: { courseId: ids.course, subjectId: ids.subjectA, chapterName: `P2 Chapter ${stamp}` } });
    assert(okStatus(r), JSON.stringify(r.body));
    ids.chapter = idOf(r.body);
  });
  await test('chapter under a subject NOT assigned to the course is rejected', async () => {
    const r = await call(R.chapters.POST, '/api/admin/chapters', { method: 'POST', body: { courseId: ids.course, subjectId: ids.subjectB, chapterName: `Bad Chapter ${stamp}` } });
    assert(r.status >= 400 && /not assigned/i.test(r.body.error || ''), JSON.stringify(r.body));
  });
  await test('topic under the correct chapter is created', async () => {
    const r = await call(R.topics.POST, '/api/admin/topics', { method: 'POST', body: { courseId: ids.course, subjectId: ids.subjectA, chapterId: ids.chapter, topicName: `P2 Topic ${stamp}` } });
    assert(okStatus(r), JSON.stringify(r.body));
    ids.topic = idOf(r.body);
  });
  await test('topic with an invalid chapter / hierarchy is rejected', async () => {
    const r1 = await call(R.topics.POST, '/api/admin/topics', { method: 'POST', body: { courseId: ids.course, subjectId: ids.subjectA, chapterId: 99999999, topicName: 'x' } });
    const r2 = await call(R.topics.POST, '/api/admin/topics', { method: 'POST', body: { courseId: ids.course, subjectId: ids.subjectB, chapterId: ids.chapter, topicName: 'x' } });
    assert(r1.status >= 400 && r2.status >= 400);
  });
  await test('subject assigned to a course cannot be deleted', async () => {
    const r = await call(R.subject.DELETE, `/api/admin/subjects/${ids.subjectA}`, { method: 'DELETE', params: { id: String(ids.subjectA) } });
    assert(r.status >= 400 && readStore('subjects.json').some((s) => s.id === ids.subjectA));
  });

  console.log('\n4. Question Bank');
  const objective = (extra = {}) => ({ questionType: 'objective', courseId: ids.course, subjectId: ids.subjectA, chapterId: ids.chapter, topicId: ids.topic, questionContent: `P2 Q ${stamp} what is 2+2?`, optionA: '3', optionB: '4', optionC: '5', optionD: '6', correctOption: 'B', explanation: 'Basic arithmetic.', marks: 3, negativeMarks: 1, difficulty: 'Low', ...extra });
  await test('objective question created and persisted with answer data', async () => {
    const r = await call(R.questions.POST, '/api/admin/questions', { method: 'POST', body: objective() });
    assert(okStatus(r), JSON.stringify(r.body));
    ids.question = idOf(r.body);
    const q = readStore('questions.json').find((x) => x.id === ids.question);
    assert(q && q.correctOption === 'B' && Number(q.marks) === 3);
  });
  await test('numerical question created', async () => {
    const r = await call(R.questions.POST, '/api/admin/questions', { method: 'POST', body: { questionType: 'numerical', courseId: ids.course, subjectId: ids.subjectA, chapterId: ids.chapter, questionContent: `P2 N ${stamp}`, rangeFrom: 9.5, rangeTo: 10.5, marks: 4 } });
    assert(okStatus(r), JSON.stringify(r.body));
  });
  await test('invalid correct option / missing options / bad range / bad type / bad hierarchy are rejected', async () => {
    const bad = [
      objective({ correctOption: 'E' }),
      objective({ optionD: '' }),
      { questionType: 'numerical', courseId: ids.course, subjectId: ids.subjectA, chapterId: ids.chapter, questionContent: 'n', rangeFrom: 5, rangeTo: 1 },
      objective({ questionType: 'essay' }),
      objective({ subjectId: ids.subjectB }),
    ];
    for (const b of bad) { const r = await call(R.questions.POST, '/api/admin/questions', { method: 'POST', body: b }); assert(r.status >= 400, `accepted: ${JSON.stringify(b).slice(0, 80)}`); }
  });
  await test('question update persists', async () => {
    const r = await call(R.question.PUT, `/api/admin/questions/${ids.question}`, { method: 'PUT', params: { id: String(ids.question) }, body: objective({ correctOption: 'B', explanation: 'Updated explanation.' }) });
    assert(okStatus(r), JSON.stringify(r.body));
    assert(readStore('questions.json').find((x) => x.id === ids.question).explanation === 'Updated explanation.');
  });

  console.log('\n5. Test Series');
  await test('draft test series created', async () => {
    const r = await call(R.tests.POST, '/api/admin/test-series', { method: 'POST', body: { title: `P2 Test ${stamp}`, durationMinutes: 60, examTag: 'BITSAT', status: 'Draft', price: 0 } });
    assert(okStatus(r), JSON.stringify(r.body));
    ids.test = idOf(r.body);
  });
  await test('zero-duration test rejected; publishing with no questions rejected', async () => {
    assert((await call(R.tests.POST, '/api/admin/test-series', { method: 'POST', body: { title: 'bad', durationMinutes: 0 } })).status >= 400);
    const r = await call(R.test.PUT, `/api/admin/test-series/${ids.test}`, { method: 'PUT', params: { id: String(ids.test) }, body: { status: 'Published' } });
    assert(r.status >= 400, JSON.stringify(r.body));
  });
  await test('question linker rejects unknown question IDs', async () => {
    const r = await call(R.testQuestions.PUT, `/api/admin/test-series/${ids.test}/questions`, { method: 'PUT', params: { id: String(ids.test) }, body: { questionIds: [99999999] } });
    assert(r.status >= 400);
  });
  await test('questions linked and test published (persists)', async () => {
    const l = await call(R.testQuestions.PUT, `/api/admin/test-series/${ids.test}/questions`, { method: 'PUT', params: { id: String(ids.test) }, body: { questionIds: [ids.question] } });
    assert(okStatus(l), JSON.stringify(l.body));
    const p = await call(R.test.PUT, `/api/admin/test-series/${ids.test}`, { method: 'PUT', params: { id: String(ids.test) }, body: { status: 'Published' } });
    assert(okStatus(p), JSON.stringify(p.body));
    const t = readStore('test-series.json').find((x) => x.id === ids.test);
    assert(t.status === 'Published' && (t.questionIds || []).map(Number).includes(ids.question));
  });
  await test('public test-series API lists it without question IDs, answers or explanations', async () => {
    const res = await R.publicTests.GET(new NextRequest('http://localhost:3000/api/test-series'));
    const text = JSON.stringify(await res.json());
    assert(text.includes(`P2 Test ${stamp}`), 'published test visible');
    assert(!/correctOption|explanation|questionIds|"optionA"/.test(text), 'no answer data');
  });

  console.log('\n6. Coupons, settings and permissions on real handlers');
  await test('coupon created; duplicate code rejected; >100% rejected', async () => {
    const code = `P2C${stamp}`;
    assert(okStatus(await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.finance, body: { code, discountType: 'FLAT', discountValue: 100, isActive: true } })));
    assert((await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.finance, body: { code, discountType: 'FLAT', discountValue: 100 } })).status >= 400);
    assert((await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.finance, body: { code: `${code}X`, discountType: 'PERCENTAGE', discountValue: 150 } })).status >= 400);
  });
  await test('academic manager cannot create coupons; finance cannot create chapters (403, nothing written)', async () => {
    const before = readStore('chapters.json').length;
    assert((await call(R.coupons.POST, '/api/admin/coupons', { method: 'POST', token: tok.academic, body: { code: `NOPE${stamp}`, discountType: 'FLAT', discountValue: 10 } })).status === 403);
    assert((await call(R.chapters.POST, '/api/admin/chapters', { method: 'POST', token: tok.finance, body: { courseId: ids.course, subjectId: ids.subjectA, chapterName: 'nope' } })).status === 403);
    assert(readStore('chapters.json').length === before);
  });
  await test('settings: super admin reads; no secrets in the response; non-super denied', async () => {
    const r = await call(R.settings.GET, '/api/admin/settings');
    assert(r.status === 200 && !/salt|secret|password|jwt|merchant_key|PAYU_/i.test(JSON.stringify(r.body)), JSON.stringify(r.body).slice(0, 200));
    assert((await call(R.settings.GET, '/api/admin/settings', { token: tok.academic })).status === 403);
  });

  console.log('\n7. Dashboard, enrolments and enquiries (real records only)');
  tok.content = (await session.createAuthSession(mk('content', 'CONTENT_MANAGER'), '127.0.0.1', 't')).token;
  tok.support = (await session.createAuthSession(mk('support', 'STUDENT_SUPPORT'), '127.0.0.1', 't')).token;
  await test('overview (super): real academic counts and available operational sections', async () => {
    const r = await call(R.overview.GET, '/api/admin/overview');
    assert(r.status === 200, JSON.stringify(r.body));
    const d = r.body.data;
    assert(d.counts.courses === readStore('courses.json').length && d.counts.questions === readStore('questions.json').length, 'counts match stored records');
    for (const k of ['students', 'enrolments', 'commerce', 'tests', 'content', 'enquiries']) assert(d.operations[k] && d.operations[k].available === true, `${k}: ${JSON.stringify(d.operations[k])}`);
    assert(d.operations.students.total === 0, 'isolated DB has no students');
    assert(d.operations.commerce.netRecognisedRevenue === 0 && d.operations.commerce.settledPayments.count === 0, 'no fabricated revenue');
    assert(!('lmsVersion' in d) && !('foundationReady' in d));
  });
  await test('overview (content manager): no student, commerce or enrolment data', async () => {
    const r = await call(R.overview.GET, '/api/admin/overview', { token: tok.content });
    const o = r.body.data.operations;
    assert(r.status === 200 && o.students === null && o.commerce === null && o.enrolments === null && o.content && o.content.available);
  });
  await test('enrolments register: 200 for finance/support, 403 for content; filters validated', async () => {
    const a = await call(R.enrollments.GET, '/api/admin/enrollments?page=1&pageSize=500&accessState=bogus', { token: tok.finance });
    assert(a.status === 200 && a.body.pageSize === 100 && Array.isArray(a.body.data), JSON.stringify(a.body).slice(0, 200));
    assert((await call(R.enrollments.GET, '/api/admin/enrollments', { token: tok.support })).status === 200);
    assert((await call(R.enrollments.GET, '/api/admin/enrollments', { token: tok.content })).status === 403);
    assert(!/POST|PUT|DELETE/.test(Object.keys(R.enrollments).join(',')), 'read-only: no write handlers exported');
  });
  await test('enquiries: list, search, status update persists and is audited; content manager read-only', async () => {
    const saved = await enquiriesLib.saveEnquiry({ name: 'P2 Enquirer', email: `p2-${stamp.toLowerCase()}@example.com`, phone: '', topic: 'Phase 2', message: 'Please share the BITSAT schedule.', consent: true }, { ip: '192.0.2.10', userAgent: 't', sourcePath: '/contact' });
    const list = await call(R.enquiries.GET, `/api/admin/enquiries?search=${encodeURIComponent('P2 Enquirer')}`, { token: tok.support });
    assert(list.status === 200 && list.body.total >= 1, JSON.stringify(list.body).slice(0, 200));
    const id = list.body.data[0].id;
    assert((await call(R.enquiry.PATCH, `/api/admin/enquiries/${id}`, { method: 'PATCH', token: tok.content, params: { id: String(id) }, body: { status: 'CLOSED' } })).status === 403);
    assert((await call(R.enquiry.PATCH, `/api/admin/enquiries/${id}`, { method: 'PATCH', token: tok.support, params: { id: String(id) }, body: { status: 'BOGUS' } })).status === 400);
    const up = await call(R.enquiry.PATCH, `/api/admin/enquiries/${id}`, { method: 'PATCH', token: tok.support, params: { id: String(id) }, body: { status: 'IN_PROGRESS' } });
    assert(up.status === 200, JSON.stringify(up.body));
    const again = await call(R.enquiries.GET, '/api/admin/enquiries?status=IN_PROGRESS', { token: tok.support });
    assert(again.body.data.some((e) => e.id === id), 'status persisted');
    const log = AuthDb.getDb().prepare("SELECT details FROM admin_activity_logs WHERE action = 'UPDATE_ENQUIRY_STATUS' AND entityId = ? ORDER BY id DESC LIMIT 1").get(String(id));
    assert(log && JSON.parse(log.details).after === 'IN_PROGRESS');
    void saved;
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
