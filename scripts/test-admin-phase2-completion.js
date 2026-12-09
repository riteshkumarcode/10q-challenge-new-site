#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PHASE 2 COMPLETION ACCEPTANCE (real route handlers, isolated)
//
// Exercises the REAL admin API route handlers (loaded with jiti) end to end:
//   1. Academic CRUD for exams, courses, subjects, chapters, topics, questions, test papers,
//      videos and documents: create, read, update, deactivate, delete, dependency guards,
//      server-side validation, persistence (disk + a second admin session).
//   2. Recycle bin: delete -> snapshot -> restore (same id, relationships re-validated).
//   3. Detailed audit history: before/after/result rows, no secrets, append-only.
//   4. Question import (preview / all-or-nothing commit / row errors / duplicates) and exports.
//   5. Reports on seeded commerce/learning data with exact expected figures.
//   6. Financial admin APIs (orders, payments, refunds, settlements, invoices) and the
//      absence of any manual "mark paid" capability.
// Isolation: process.chdir() into OS temp before any module loads; DATA_STORE_DIR, SQLite,
// PGlite and content stores are temp copies; the repo data folders are hashed before/after.
// Usage: node scripts/test-admin-phase2-completion.js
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-completion-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'storage', 'documents')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, COMPLETION_TEST_PARENT: parent } });
  const after = watched.map(hashDir);
  const untouched = before.every((h, i) => h === after[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders and document storage are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.COMPLETION_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) {
  if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
}
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = parent;
process.env.TEST_SQLITE_PATH = path.join(parent, 'auth.db');
process.env.DATA_STORE_DIR = store;
process.env.TEST_PGLITE_DIR = path.join(parent, 'pglite-commerce');
process.env.CONTENT_DATA_STORE_DIR = path.join(parent, 'content');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'completion-test-' + crypto.randomBytes(24).toString('hex');
delete process.env.DATABASE_URL;

// Test-harness only: jiti on Windows caches one .ts file under two spellings (relative "D:\..." vs
// "@/" alias "D:/..."), which would create two PGlite engines on one directory (e.g. the admin course
// route reaches lib/commerce/db.ts through order-service.ts). Next.js bundles never do this. One module
// instance per file (same technique as scripts/test-entitlement-rules-phase2.js).
{
  const Module = require('module');
  const slots = new Map();
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.') && e.name !== 'dist') walk(p); continue; }
      if (!/.(ts|tsx)$/.test(e.name)) continue;
      for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
    }
  })(path.join(frontendDir, 'lib'));
}
const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const readStore = (f) => { const p = path.join(store, f); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : []; };
const writeStore = (f, v) => fs.writeFileSync(path.join(store, f), JSON.stringify(v, null, 2));
function idOf(body) {
  const seen = new Set();
  const walk = (o) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return undefined;
    seen.add(o);
    if (Number.isInteger(o.id) && o.id > 0) return o.id;
    for (const v of Object.values(o)) { const r = walk(v); if (r) return r; }
    return undefined;
  };
  return walk(body && body.data !== undefined ? body.data : body);
}

function minimalPdf(label) {
  const body = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\n% ${label}\ntrailer << /Root 1 0 R >>\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

(async () => {
  const session = await load('lib/auth/session.ts');
  const { AuthDb } = await load('lib/auth/database.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  // Same specifier as the route handlers, so seeds and handlers share ONE PGlite instance.
  const { getCommerceDb } = await jiti.import('@/lib/commerce/db');
  const { getPrivateDocumentStorageDir } = await load('lib/documents/storage.ts');
  const R = {
    courses: await load('app/api/admin/courses/route.ts'),
    course: await load('app/api/admin/courses/[id]/route.ts'),
    courseSubjects: await load('app/api/admin/courses/[id]/subjects/route.ts'),
    exams: await load('app/api/admin/exams/route.ts'),
    exam: await load('app/api/admin/exams/[id]/route.ts'),
    subjects: await load('app/api/admin/subjects/route.ts'),
    subject: await load('app/api/admin/subjects/[id]/route.ts'),
    chapters: await load('app/api/admin/chapters/route.ts'),
    chapter: await load('app/api/admin/chapters/[id]/route.ts'),
    topics: await load('app/api/admin/topics/route.ts'),
    topic: await load('app/api/admin/topics/[id]/route.ts'),
    questions: await load('app/api/admin/questions/route.ts'),
    question: await load('app/api/admin/questions/[id]/route.ts'),
    qImport: await load('app/api/admin/questions/import/route.ts'),
    tests: await load('app/api/admin/test-series/route.ts'),
    test: await load('app/api/admin/test-series/[id]/route.ts'),
    testQuestions: await load('app/api/admin/test-series/[id]/questions/route.ts'),
    videos: await load('app/api/admin/videos/route.ts'),
    video: await load('app/api/admin/videos/[id]/route.ts'),
    documents: await load('app/api/admin/documents/route.ts'),
    document: await load('app/api/admin/documents/[id]/route.ts'),
    bin: await load('app/api/admin/recycle-bin/route.ts'),
    restore: await load('app/api/admin/recycle-bin/[id]/restore/route.ts'),
    exportData: await load('app/api/admin/data-transfer/export/route.ts'),
    reports: await load('app/api/admin/reports/route.ts'),
    overview: await load('app/api/admin/overview/route.ts'),
    orders: await load('app/api/admin/orders/route.ts'),
    order: await load('app/api/admin/orders/[id]/route.ts'),
    payments: await load('app/api/admin/payments/route.ts'),
    refunds: await load('app/api/admin/refunds/route.ts'),
    settlements: await load('app/api/admin/settlements/route.ts'),
    invoices: await load('app/api/admin/invoices/route.ts'),
    settings: await load('app/api/admin/settings/route.ts'),
  };

  const hash = await hashPassword('Completion-Test-2026');
  const mk = (n, adminRole) => AuthDb.createUser({ fullName: n, email: `${n}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@test.invalid`, passwordHash: hash, role: 'ADMIN', adminRole, isActive: true });
  const users = { super: mk('super', 'SUPER_ADMIN'), super2: mk('super2', 'SUPER_ADMIN'), academic: mk('academic', 'ACADEMIC_MANAGER'), content: mk('content', 'CONTENT_MANAGER'), support: mk('support', 'STUDENT_SUPPORT'), finance: mk('finance', 'FINANCE_MANAGER') };
  const tok = {};
  for (const [k, u] of Object.entries(users)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;

  const call = async (handler, url, { method = 'GET', body, token = tok.super, params, form } = {}) => {
    const h = new Headers({ authorization: `Bearer ${token}` });
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { h.set('content-type', 'application/json'); payload = JSON.stringify(body); }
    const req = new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: payload });
    const res = params ? await handler(req, { params: Promise.resolve(params) }) : await handler(req);
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text, headers: res.headers };
  };
  const ok = (r) => r.status >= 200 && r.status < 300 && r.body.success !== false;
  const stamp = Date.now().toString(36).toUpperCase();
  const low = stamp.toLowerCase();
  const ids = {};
  const binEntry = async (type, entityId, token = tok.super) => {
    const r = await call(R.bin.GET, `/api/admin/recycle-bin?type=${type}`, { token });
    return (r.body.data || []).find((e) => Number(e.entityId) === Number(entityId) && e.status === 'DELETED');
  };
  const changeRows = (action, entityId) => AuthDb.getDb()
    .prepare("SELECT action, module, entityId, userId, details FROM admin_activity_logs WHERE action = ? AND (? IS NULL OR entityId = ?) AND details LIKE '%\"kind\":\"CHANGE\"%' ORDER BY id DESC")
    .all(action, entityId === null ? null : String(entityId), entityId === null ? null : String(entityId))
    .map((r) => ({ ...r, details: JSON.parse(r.details) }));

  // ------------------------------------------------------------------------
  console.log('\n1. Exam Master: CRUD, validation, deactivation, guarded delete, recycle + restore');
  await test('create exam; duplicate slug rejected; missing name rejected', async () => {
    const r = await call(R.exams.POST, '/api/admin/exams', { method: 'POST', body: { examName: `PC Exam ${stamp}`, slug: `pc-exam-${low}`, description: 'Completion exam' } });
    assert(ok(r), JSON.stringify(r.body)); ids.exam = idOf(r.body); assert(ids.exam, 'exam id');
    assert((await call(R.exams.POST, '/api/admin/exams', { method: 'POST', body: { examName: `PC Exam B ${stamp}`, slug: `pc-exam-${low}` } })).status >= 400, 'dup slug');
    assert((await call(R.exams.POST, '/api/admin/exams', { method: 'POST', body: { slug: `x-${low}` } })).status >= 400, 'missing name');
  });
  await test('update + deactivate exam persists (disk and a second admin session)', async () => {
    const r = await call(R.exam.PUT, `/api/admin/exams/${ids.exam}`, { method: 'PUT', params: { id: String(ids.exam) }, body: { examName: `PC Exam ${stamp}`, slug: `pc-exam-${low}`, description: 'Updated description', isActive: false } });
    assert(ok(r), JSON.stringify(r.body));
    const rec = readStore('exams.json').find((e) => e.id === ids.exam);
    assert(rec && rec.description === 'Updated description' && rec.isActive === false, JSON.stringify(rec));
    const g = await call(R.exam.GET, `/api/admin/exams/${ids.exam}`, { token: tok.super2, params: { id: String(ids.exam) } });
    assert(g.status === 200 && JSON.stringify(g.body).includes('Updated description'), JSON.stringify(g.body).slice(0, 200));
  });
  await test('invalid exam ids rejected server-side (400/404)', async () => {
    assert((await call(R.exam.PUT, '/api/admin/exams/abc', { method: 'PUT', params: { id: 'abc' }, body: { examName: 'x' } })).status >= 400);
    assert((await call(R.exam.DELETE, '/api/admin/exams/99999999', { method: 'DELETE', params: { id: '99999999' } })).status >= 400);
  });
  await test('audit: exam update row has actor, before/after of changed fields, SUCCESS', async () => {
    const row = changeRows('UPDATE_EXAM', ids.exam)[0];
    assert(row && row.userId === users.super.id && row.details.result === 'SUCCESS', JSON.stringify(row));
    assert(row.details.changedFields.includes('description') && row.details.before.description === 'Completion exam' && row.details.after.description === 'Updated description', JSON.stringify(row.details));
    assert(row.details.changedFields.includes('isActive'), 'isActive change recorded');
  });

  console.log('\n2. Course Master: create, update, deactivate; permanent delete disabled');
  await test('create two courses (BITSAT, COMEDK) and update/deactivate one', async () => {
    const a = await call(R.courses.POST, '/api/admin/courses', { method: 'POST', body: { title: `PC Course A ${stamp}`, exam: 'BITSAT', examTag: 'BITSAT', originalPrice: 3000, discountedPrice: 2500, isActive: true } });
    const b = await call(R.courses.POST, '/api/admin/courses', { method: 'POST', body: { title: `PC Course B ${stamp}`, exam: 'COMEDK', examTag: 'COMEDK', originalPrice: 2000, discountedPrice: 1500, isActive: true } });
    assert(ok(a) && ok(b), JSON.stringify([a.body, b.body]));
    ids.courseA = idOf(a.body); ids.courseB = idOf(b.body);
    const u = await call(R.course.PUT, `/api/admin/courses/${ids.courseB}`, { method: 'PUT', params: { id: String(ids.courseB) }, body: { title: `PC Course B ${stamp}`, exam: 'COMEDK', originalPrice: 2000, discountedPrice: 1500, isActive: false } });
    assert(ok(u), JSON.stringify(u.body));
    assert(readStore('courses.json').find((c) => c.id === ids.courseB).isActive === false, 'deactivated');
    await call(R.course.PUT, `/api/admin/courses/${ids.courseB}`, { method: 'PUT', params: { id: String(ids.courseB) }, body: { title: `PC Course B ${stamp}`, exam: 'COMEDK', originalPrice: 2000, discountedPrice: 1500, isActive: true } });
  });
  await test('course DELETE refused (archive only); record kept; REJECTED audit row', async () => {
    const r = await call(R.course.DELETE, `/api/admin/courses/${ids.courseA}`, { method: 'DELETE', params: { id: String(ids.courseA) } });
    assert(r.status === 400 && r.body.code === 'DELETION_DISABLED_USE_ARCHIVE', JSON.stringify(r.body));
    assert(readStore('courses.json').some((c) => c.id === ids.courseA));
    assert(changeRows('DELETE_COURSE', ids.courseA)[0].details.result === 'REJECTED');
  });
  await test('exam linked to a course cannot be deleted', async () => {
    const r = await call(R.exams.POST, '/api/admin/exams', { method: 'POST', body: { examName: `PCLinked ${stamp}`, slug: `pclinked-${low}` } });
    const eid = idOf(r.body);
    await call(R.courses.POST, '/api/admin/courses', { method: 'POST', body: { title: `PC Linked Course ${stamp}`, exam: `PCLinked ${stamp}`, examTag: `PCLinked ${stamp}`, originalPrice: 100, discountedPrice: 100, isActive: false } });
    const d = await call(R.exam.DELETE, `/api/admin/exams/${eid}`, { method: 'DELETE', params: { id: String(eid) } });
    assert(d.status === 400 && readStore('exams.json').some((e) => e.id === eid), JSON.stringify(d.body));
    assert(!(await binEntry('exam', eid)), 'no recycle entry for a refused delete');
  });
  await test('standalone exam: delete -> recycle bin -> restore with the same id', async () => {
    const d = await call(R.exam.DELETE, `/api/admin/exams/${ids.exam}`, { method: 'DELETE', params: { id: String(ids.exam) } });
    assert(ok(d), JSON.stringify(d.body));
    assert(!readStore('exams.json').some((e) => e.id === ids.exam), 'removed from active store');
    const entry = await binEntry('exam', ids.exam);
    assert(entry && entry.canRestore, 'recycle entry');
    const audit = changeRows('DELETE_EXAM', ids.exam)[0];
    assert(audit.details.before && audit.details.before.examName === `PC Exam ${stamp}` && audit.details.extra.recycleEntryId === entry.id, JSON.stringify(audit.details).slice(0, 300));
    const rs = await call(R.restore.POST, `/api/admin/recycle-bin/${entry.id}/restore`, { method: 'POST', params: { id: entry.id } });
    assert(ok(rs), JSON.stringify(rs.body));
    const back = readStore('exams.json').find((e) => e.id === ids.exam);
    assert(back && back.description === 'Updated description', 'restored with original data');
    const again = await call(R.restore.POST, `/api/admin/recycle-bin/${entry.id}/restore`, { method: 'POST', params: { id: entry.id } });
    assert(again.status === 409, 'second restore refused');
    assert(changeRows('RESTORE_RECORD', ids.exam)[0].details.result === 'REJECTED');
  });

  console.log('\n3. Subjects, chapters, topics: hierarchy, guards (DATA_STORE_DIR-aware), recycle + restore');
  await test('create subjects S1/S2/S3 and assign S1+S3 to course A', async () => {
    for (const k of ['1', '2', '3']) {
      const r = await call(R.subjects.POST, '/api/admin/subjects', { method: 'POST', body: { subjectCode: `PC${k}${stamp}`, subjectName: `PC Subject ${k} ${stamp}` } });
      assert(ok(r), JSON.stringify(r.body)); ids[`s${k}`] = idOf(r.body);
    }
    const a = await call(R.courseSubjects.PUT, `/api/admin/courses/${ids.courseA}/subjects`, { method: 'PUT', params: { id: String(ids.courseA) }, body: { subjectIds: [ids.s1, ids.s3] } });
    assert(ok(a), JSON.stringify(a.body));
    const audit = changeRows('ASSIGN_COURSE_SUBJECTS', ids.courseA)[0];
    assert(audit && JSON.stringify(audit.details.after.subjectIds) === JSON.stringify([ids.s1, ids.s3].sort((x, y) => x - y)), JSON.stringify(audit && audit.details));
  });
  await test('subject update persists; duplicate name rejected on update', async () => {
    const u = await call(R.subject.PUT, `/api/admin/subjects/${ids.s2}`, { method: 'PUT', params: { id: String(ids.s2) }, body: { subjectCode: `PC2${stamp}`, subjectName: `PC Subject 2 ${stamp} Renamed` } });
    assert(ok(u), JSON.stringify(u.body));
    assert(readStore('subjects.json').find((s) => s.id === ids.s2).subjectName.endsWith('Renamed'));
    const d = await call(R.subject.PUT, `/api/admin/subjects/${ids.s2}`, { method: 'PUT', params: { id: String(ids.s2) }, body: { subjectCode: `PC2${stamp}`, subjectName: `PC Subject 1 ${stamp}` } });
    assert(d.status >= 400, 'duplicate name accepted');
  });
  await test('chapters C1 (S1) and C3 (S3); chapter update persists', async () => {
    const c1 = await call(R.chapters.POST, '/api/admin/chapters', { method: 'POST', body: { courseId: ids.courseA, subjectId: ids.s1, chapterName: `PC Chapter 1 ${stamp}` } });
    const c3 = await call(R.chapters.POST, '/api/admin/chapters', { method: 'POST', body: { courseId: ids.courseA, subjectId: ids.s3, chapterName: `PC Chapter 3 ${stamp}` } });
    assert(ok(c1) && ok(c3), JSON.stringify([c1.body, c3.body]));
    ids.c1 = idOf(c1.body); ids.c3 = idOf(c3.body);
    const u = await call(R.chapter.PUT, `/api/admin/chapters/${ids.c1}`, { method: 'PUT', params: { id: String(ids.c1) }, body: { courseId: ids.courseA, subjectId: ids.s1, chapterName: `PC Chapter 1 ${stamp} Updated` } });
    assert(ok(u), JSON.stringify(u.body));
    assert(readStore('chapters.json').find((c) => c.id === ids.c1).chapterName.endsWith('Updated'));
  });
  await test('subject referenced only by a chapter (unassigned from course) cannot be deleted [guard reads DATA_STORE_DIR]', async () => {
    const un = await call(R.courseSubjects.PUT, `/api/admin/courses/${ids.courseA}/subjects`, { method: 'PUT', params: { id: String(ids.courseA) }, body: { subjectIds: [ids.s1] } });
    assert(ok(un), JSON.stringify(un.body));
    // Remove the cwd mirror the store layer creates, so the chapter reference exists ONLY in DATA_STORE_DIR
    // (production layout). The old guard read cwd paths only and would have allowed this delete.
    fs.rmSync(path.join(work, 'data', 'chapters.json'), { force: true });
    fs.rmSync(path.join(work, 'frontend', 'data', 'chapters.json'), { force: true });
    const d = await call(R.subject.DELETE, `/api/admin/subjects/${ids.s3}`, { method: 'DELETE', params: { id: String(ids.s3) } });
    assert(d.status >= 400 && /chapter/i.test(d.body.error || ''), JSON.stringify(d.body));
    assert(readStore('subjects.json').some((s) => s.id === ids.s3), 'subject kept');
    await call(R.courseSubjects.PUT, `/api/admin/courses/${ids.courseA}/subjects`, { method: 'PUT', params: { id: String(ids.courseA) }, body: { subjectIds: [ids.s1, ids.s3] } });
  });
  await test('topics T1 (C1) and T3 (C3); topic update persists; topic under wrong chapter rejected', async () => {
    const t1 = await call(R.topics.POST, '/api/admin/topics', { method: 'POST', body: { courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c1, topicName: `PC Topic 1 ${stamp}` } });
    const t3 = await call(R.topics.POST, '/api/admin/topics', { method: 'POST', body: { courseId: ids.courseA, subjectId: ids.s3, chapterId: ids.c3, topicName: `PC Topic 3 ${stamp}` } });
    assert(ok(t1) && ok(t3), JSON.stringify([t1.body, t3.body]));
    ids.t1 = idOf(t1.body); ids.t3 = idOf(t3.body);
    const u = await call(R.topic.PUT, `/api/admin/topics/${ids.t1}`, { method: 'PUT', params: { id: String(ids.t1) }, body: { courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c1, topicName: `PC Topic 1 ${stamp} Updated` } });
    assert(ok(u), JSON.stringify(u.body));
    assert(readStore('topics.json').find((t) => t.id === ids.t1).topicName.endsWith('Updated'));
    assert((await call(R.topics.POST, '/api/admin/topics', { method: 'POST', body: { courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c3, topicName: 'wrong' } })).status >= 400);
  });
  await test('chapter with a topic cannot be deleted', async () => {
    const d = await call(R.chapter.DELETE, `/api/admin/chapters/${ids.c3}`, { method: 'DELETE', params: { id: String(ids.c3) } });
    assert(d.status >= 400 && /topic/i.test(d.body.error || ''), JSON.stringify(d.body));
  });
  await test('restore ordering: deleted topic cannot come back before its chapter; then both restore', async () => {
    assert(ok(await call(R.topic.DELETE, `/api/admin/topics/${ids.t3}`, { method: 'DELETE', params: { id: String(ids.t3) } })));
    assert(ok(await call(R.chapter.DELETE, `/api/admin/chapters/${ids.c3}`, { method: 'DELETE', params: { id: String(ids.c3) } })));
    const te = await binEntry('topic', ids.t3); const ce = await binEntry('chapter', ids.c3);
    assert(te && ce, 'both in bin');
    const early = await call(R.restore.POST, `/api/admin/recycle-bin/${te.id}/restore`, { method: 'POST', params: { id: te.id } });
    assert(early.status === 409 && /chapter/i.test(early.body.error || ''), JSON.stringify(early.body));
    assert(!readStore('topics.json').some((t) => t.id === ids.t3), 'not restored');
    assert(ok(await call(R.restore.POST, `/api/admin/recycle-bin/${ce.id}/restore`, { method: 'POST', params: { id: ce.id } })));
    assert(ok(await call(R.restore.POST, `/api/admin/recycle-bin/${te.id}/restore`, { method: 'POST', params: { id: te.id } })));
    const t = readStore('topics.json').find((x) => x.id === ids.t3);
    assert(t && Number(t.chapterId) === ids.c3, 'topic restored under its original chapter');
  });

  console.log('\n4. Question Bank: CRUD, validation, guards, recycle + restore');
  const objective = (extra = {}) => ({ questionType: 'objective', courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c1, topicId: ids.t1, questionContent: `PC Q ${stamp} value of 3+4?`, optionA: '6', optionB: '7', optionC: '8', optionD: '9', correctOption: 'B', explanation: 'Addition.', marks: 4, negativeMarks: 1, difficulty: 'Low', ...extra });
  await test('create objective question; invalid difficulty rejected (create and update)', async () => {
    const r = await call(R.questions.POST, '/api/admin/questions', { method: 'POST', body: objective() });
    assert(ok(r), JSON.stringify(r.body)); ids.q1 = idOf(r.body);
    assert(readStore('questions.json').find((q) => q.id === ids.q1).difficulty === 'Low');
    assert((await call(R.questions.POST, '/api/admin/questions', { method: 'POST', body: objective({ questionContent: `PC other ${stamp}`, difficulty: 'easy' }) })).status === 400);
    assert((await call(R.question.PUT, `/api/admin/questions/${ids.q1}`, { method: 'PUT', params: { id: String(ids.q1) }, body: objective({ difficulty: 'tricky' }) })).status >= 400);
    assert(readStore('questions.json').find((q) => q.id === ids.q1).difficulty === 'Low', 'unchanged');
  });
  await test('question update persists and is audited with before/after (correct option change)', async () => {
    const u = await call(R.question.PUT, `/api/admin/questions/${ids.q1}`, { method: 'PUT', params: { id: String(ids.q1) }, body: objective({ correctOption: 'B', explanation: 'Seven.', difficulty: 'High' }) });
    assert(ok(u), JSON.stringify(u.body));
    const q = readStore('questions.json').find((x) => x.id === ids.q1);
    assert(q.explanation === 'Seven.' && q.difficulty === 'High');
    const row = changeRows('UPDATE_QUESTION', ids.q1)[0];
    assert(row.details.changedFields.includes('explanation') && row.details.after.difficulty === 'High' && row.details.before.difficulty === 'Low', JSON.stringify(row.details));
  });
  await test('topic and chapter referenced by a question cannot be deleted (new guards)', async () => {
    const t = await call(R.topic.DELETE, `/api/admin/topics/${ids.t1}`, { method: 'DELETE', params: { id: String(ids.t1) } });
    assert(t.status >= 400 && /question/i.test(t.body.error || ''), JSON.stringify(t.body));
    const r = await call(R.questions.POST, '/api/admin/questions', { method: 'POST', body: { questionType: 'numerical', courseId: ids.courseA, subjectId: ids.s3, chapterId: ids.c3, questionContent: `PC N ${stamp}`, rangeFrom: 1, rangeTo: 2, difficulty: 'Medium' } });
    assert(ok(r), JSON.stringify(r.body)); ids.qN = idOf(r.body);
    const c = await call(R.chapter.DELETE, `/api/admin/chapters/${ids.c3}`, { method: 'DELETE', params: { id: String(ids.c3) } });
    assert(c.status >= 400, JSON.stringify(c.body));
  });
  await test('content manager cannot delete a question; finance cannot read the question bank (403)', async () => {
    assert((await call(R.question.DELETE, `/api/admin/questions/${ids.q1}`, { method: 'DELETE', token: tok.content, params: { id: String(ids.q1) } })).status === 403);
    assert((await call(R.questions.GET, '/api/admin/questions', { token: tok.finance })).status === 403);
    assert(readStore('questions.json').some((q) => q.id === ids.q1));
  });
  await test('unreferenced question: academic manager deletes -> bin -> restores (same id, same answer data)', async () => {
    assert(ok(await call(R.question.DELETE, `/api/admin/questions/${ids.qN}`, { method: 'DELETE', token: tok.academic, params: { id: String(ids.qN) } })));
    assert(!readStore('questions.json').some((q) => q.id === ids.qN));
    const e = await binEntry('question', ids.qN, tok.academic);
    assert(e && e.canRestore, 'academic sees + can restore');
    assert((await call(R.bin.GET, '/api/admin/recycle-bin', { token: tok.finance })).status === 403, 'finance cannot open the recycle bin');
    assert((await call(R.bin.GET, '/api/admin/recycle-bin', { token: tok.content })).status === 403, 'content manager cannot open the recycle bin');
    assert((await call(R.restore.POST, `/api/admin/recycle-bin/${e.id}/restore`, { method: 'POST', token: tok.finance, params: { id: e.id } })).status === 403, 'finance cannot restore');
    assert(ok(await call(R.restore.POST, `/api/admin/recycle-bin/${e.id}/restore`, { method: 'POST', token: tok.academic, params: { id: e.id } })));
    const q = readStore('questions.json').find((x) => x.id === ids.qN);
    assert(q && q.rangeFrom === '1' && q.rangeTo === '2', JSON.stringify(q));
  });

  console.log('\n5. Test papers: CRUD, publish rules, attempt guard (DATA_STORE_DIR-aware), recycle + restore');
  await test('create, link question, publish, update duration (persisted)', async () => {
    const r = await call(R.tests.POST, '/api/admin/test-series', { method: 'POST', body: { title: `PC Test ${stamp}`, durationMinutes: 30, examTag: 'BITSAT', status: 'Draft', price: 0 } });
    assert(ok(r), JSON.stringify(r.body)); ids.test = idOf(r.body);
    assert(ok(await call(R.testQuestions.PUT, `/api/admin/test-series/${ids.test}/questions`, { method: 'PUT', params: { id: String(ids.test) }, body: { questionIds: [ids.q1] } })));
    assert(ok(await call(R.test.PUT, `/api/admin/test-series/${ids.test}`, { method: 'PUT', params: { id: String(ids.test) }, body: { status: 'Published', durationMinutes: 45 } })));
    const t = readStore('test-series.json').find((x) => x.id === ids.test);
    assert(t.status === 'Published' && Number(t.durationMinutes) === 45 && t.questionIds.map(Number).includes(ids.q1), JSON.stringify(t));
    assert(changeRows('LINK_TEST_QUESTIONS', ids.test).length >= 1, 'link audited');
  });
  await test('question used by a test paper cannot be deleted', async () => {
    const d = await call(R.question.DELETE, `/api/admin/questions/${ids.q1}`, { method: 'DELETE', params: { id: String(ids.q1) } });
    assert(d.status === 409, JSON.stringify(d.body));
  });
  await test('test paper with student attempts (stored only in DATA_STORE_DIR) cannot be deleted', async () => {
    for (const m of [path.join(work, 'data', 'test-attempts.json'), path.join(work, 'frontend', 'data', 'test-attempts.json')]) fs.rmSync(m, { force: true });
    const attempts = readStore('test-attempts.json');
    attempts.push(
      { id: `att_pc_${low}_1`, studentId: 90001, studentName: 'Seed A', studentEmail: 'a@test.invalid', paperId: ids.test, paperTitle: `PC Test ${stamp}`, examTag: 'BITSAT', targetYear: 2026, durationMinutes: 45, totalQuestions: 1, totalMarks: 4, startedAt: '2026-03-12T05:00:00.000Z', expiresAt: '2026-03-12T05:45:00.000Z', status: 'COMPLETED', submittedAt: '2026-03-12T05:30:00.000Z', result: { finalScore: 3, maximumMarks: 4 }, createdAt: '2026-03-12T05:00:00.000Z', updatedAt: '2026-03-12T05:30:00.000Z' },
      { id: `att_pc_${low}_2`, studentId: 90002, studentName: 'Seed B', studentEmail: 'b@test.invalid', paperId: ids.test, paperTitle: `PC Test ${stamp}`, examTag: 'BITSAT', targetYear: 2026, durationMinutes: 45, totalQuestions: 1, totalMarks: 4, startedAt: '2026-03-13T05:00:00.000Z', expiresAt: '2026-03-13T05:45:00.000Z', status: 'IN_PROGRESS', createdAt: '2026-03-13T05:00:00.000Z', updatedAt: '2026-03-13T05:00:00.000Z' },
    );
    writeStore('test-attempts.json', attempts);
    const d = await call(R.test.DELETE, `/api/admin/test-series/${ids.test}`, { method: 'DELETE', params: { id: String(ids.test) } });
    assert(d.status === 400 && /attempt/i.test(d.body.error || ''), JSON.stringify(d.body));
    assert(readStore('test-series.json').some((t) => t.id === ids.test));
  });
  await test('draft paper without attempts: delete -> restore blocked while its question is missing -> restored after', async () => {
    const qr = await call(R.questions.POST, '/api/admin/questions', { method: 'POST', body: objective({ questionContent: `PC Q2 ${stamp} value of 5+5?` }) });
    ids.q2 = idOf(qr.body);
    const r = await call(R.tests.POST, '/api/admin/test-series', { method: 'POST', body: { title: `PC Draft ${stamp}`, durationMinutes: 20, examTag: 'BITSAT', status: 'Draft', price: 0 } });
    ids.draft = idOf(r.body);
    assert(ok(await call(R.testQuestions.PUT, `/api/admin/test-series/${ids.draft}/questions`, { method: 'PUT', params: { id: String(ids.draft) }, body: { questionIds: [ids.q2] } })));
    assert(ok(await call(R.test.DELETE, `/api/admin/test-series/${ids.draft}`, { method: 'DELETE', params: { id: String(ids.draft) } })));
    assert(ok(await call(R.question.DELETE, `/api/admin/questions/${ids.q2}`, { method: 'DELETE', params: { id: String(ids.q2) } })), 'q2 now unreferenced');
    const te = await binEntry('test_series', ids.draft); const qe = await binEntry('question', ids.q2);
    const early = await call(R.restore.POST, `/api/admin/recycle-bin/${te.id}/restore`, { method: 'POST', params: { id: te.id } });
    assert(early.status === 409 && /question/i.test(early.body.error || ''), JSON.stringify(early.body));
    assert(ok(await call(R.restore.POST, `/api/admin/recycle-bin/${qe.id}/restore`, { method: 'POST', params: { id: qe.id } })));
    assert(ok(await call(R.restore.POST, `/api/admin/recycle-bin/${te.id}/restore`, { method: 'POST', params: { id: te.id } })));
    assert(readStore('test-series.json').find((t) => t.id === ids.draft).questionIds.map(Number).includes(ids.q2));
  });

  console.log('\n6. Videos and documents: CRUD, validation, recycle + restore (document PDF restored)');
  await test('video: create, invalid provider id rejected, update persists, delete -> restore', async () => {
    const bad = await call(R.videos.POST, '/api/admin/videos', { method: 'POST', body: { title: 'bad', provider: 'VIMEO', providerVideoId: '', courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c1 } });
    assert(bad.status === 400);
    const r = await call(R.videos.POST, '/api/admin/videos', { method: 'POST', body: { title: `PC Video ${stamp}`, provider: 'VIMEO', providerVideoId: '76979871', courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c1, durationMinutes: 12, status: 'Published' } });
    assert(ok(r), JSON.stringify(r.body)); ids.video = idOf(r.body);
    const u = await call(R.video.PUT, `/api/admin/videos/${ids.video}`, { method: 'PUT', params: { id: String(ids.video) }, body: { title: `PC Video ${stamp} Updated`, provider: 'VIMEO', providerVideoId: '76979871', courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c1, durationMinutes: 15 } });
    assert(ok(u), JSON.stringify(u.body));
    assert(readStore('videos.json').find((v) => v.id === ids.video).title.endsWith('Updated'));
    assert(ok(await call(R.video.DELETE, `/api/admin/videos/${ids.video}`, { method: 'DELETE', params: { id: String(ids.video) } })));
    const e = await binEntry('video', ids.video);
    assert(ok(await call(R.restore.POST, `/api/admin/recycle-bin/${e.id}/restore`, { method: 'POST', params: { id: e.id } })));
    assert(readStore('videos.json').find((v) => v.id === ids.video).title.endsWith('Updated'));
  });
  await test('document: non-PDF rejected; PDF upload; delete removes file; restore puts the same file back', async () => {
    const fakeForm = new FormData();
    fakeForm.set('file', new Blob([Buffer.from('<html>not a pdf</html>'.repeat(10))], { type: 'application/pdf' }), 'evil.pdf');
    fakeForm.set('title', 'Fake'); fakeForm.set('courseId', String(ids.courseA)); fakeForm.set('subjectId', String(ids.s1)); fakeForm.set('chapterId', String(ids.c1));
    assert((await call(R.documents.POST, '/api/admin/documents', { method: 'POST', form: fakeForm })).status === 400, 'non-PDF accepted');
    const pdf = minimalPdf(`completion ${stamp}`);
    const form = new FormData();
    form.set('file', new Blob([pdf], { type: 'application/pdf' }), `notes-${low}.pdf`);
    form.set('title', `PC Notes ${stamp}`); form.set('courseId', String(ids.courseA)); form.set('subjectId', String(ids.s1)); form.set('chapterId', String(ids.c1)); form.set('status', 'Published');
    const r = await call(R.documents.POST, '/api/admin/documents', { method: 'POST', form });
    assert(ok(r), JSON.stringify(r.body)); ids.doc = idOf(r.body);
    const rec = readStore('documents.json').find((d) => d.id === ids.doc);
    const filePath = path.join(getPrivateDocumentStorageDir(), rec.storedFilename);
    assert(path.resolve(filePath).startsWith(path.resolve(store)), 'document stored under DATA_STORE_DIR');
    assert(fs.existsSync(filePath), 'pdf saved');
    const original = fs.readFileSync(filePath);
    assert(ok(await call(R.document.DELETE, `/api/admin/documents/${ids.doc}`, { method: 'DELETE', params: { id: String(ids.doc) } })));
    assert(!fs.existsSync(filePath), 'pdf removed from live storage');
    const e = await binEntry('document', ids.doc);
    assert(e && e.hasFile, 'bin keeps a copy of the PDF');
    assert(ok(await call(R.restore.POST, `/api/admin/recycle-bin/${e.id}/restore`, { method: 'POST', params: { id: e.id } })));
    assert(fs.existsSync(filePath) && fs.readFileSync(filePath).equals(original), 'identical PDF restored');
    assert(readStore('documents.json').some((d) => d.id === ids.doc));
  });

  console.log('\n7. Audit integrity');
  await test('no audit row contains password hashes, tokens or secrets', async () => {
    const all = AuthDb.getDb().prepare('SELECT details FROM admin_activity_logs').all().map((r) => r.details || '').join('\n');
    assert(!/passwordHash|\$scrypt|csrfToken|"token"|PAYU_|merchant_?salt/i.test(all), 'sensitive value found in audit details');
    assert(!all.includes(hash), 'password hash present');
  });
  await test('audit rows are append-only (UPDATE and DELETE are blocked by the database)', async () => {
    const db = AuthDb.getDb();
    let upd = false, del = false;
    try { db.prepare("UPDATE admin_activity_logs SET action = 'X'").run(); } catch { upd = true; }
    try { db.prepare('DELETE FROM admin_activity_logs').run(); } catch { del = true; }
    assert(upd && del, `update blocked=${upd} delete blocked=${del}`);
  });
  await test('rejected create records the attempted values and REJECTED result', async () => {
    await call(R.subjects.POST, '/api/admin/subjects', { method: 'POST', body: { subjectCode: `PC1${stamp}`, subjectName: 'Dup code attempt' } });
    const row = changeRows('CREATE_SUBJECT', null).find((r) => r.details.result === 'REJECTED');
    assert(row && row.details.extra && row.details.extra.attempted && row.details.extra.attempted.subjectName === 'Dup code attempt', JSON.stringify(row && row.details));
  });
  await test('settings change is audited with before/after (Super Admin only)', async () => {
    const before = await call(R.settings.GET, '/api/admin/settings');
    assert(before.status === 200, JSON.stringify(before.body).slice(0, 200));
    const cur = before.body.data || before.body.settings || {};
    const name = typeof cur.platformName === 'string' ? cur.platformName : '10Q Challenge';
    const put = await call(R.settings.PUT, '/api/admin/settings', { method: 'PUT', body: { ...cur, platformName: `${name} ` .trim() + ' PC' } });
    if (put.status !== 200) throw new Error(`settings PUT ${put.status} ${JSON.stringify(put.body).slice(0, 200)}`);
    const row = changeRows('UPDATE_PLATFORM_SETTINGS', null)[0];
    assert(row && row.details.result === 'SUCCESS' && row.details.changedFields.length >= 1, JSON.stringify(row && row.details).slice(0, 300));
    assert((await call(R.settings.PUT, '/api/admin/settings', { method: 'PUT', token: tok.academic, body: { platformName: 'x' } })).status === 403);
  });

  console.log('\n8. Question import (all-or-nothing) and exports');
  const header = 'questionType,courseId,subjectId,chapterId,topicId,questionContent,optionA,optionB,optionC,optionD,correctOption,rangeFrom,rangeTo,marks,negativeMarks,explanation,difficulty,isActive';
  const row = (content, extra = {}) => {
    const d = { questionType: 'objective', courseId: ids.courseA, subjectId: ids.s1, chapterId: ids.c1, topicId: ids.t1, questionContent: content, optionA: '1', optionB: '2', optionC: '3', optionD: '4', correctOption: 'A', rangeFrom: '', rangeTo: '', marks: 4, negativeMarks: 1, explanation: 'Import test', difficulty: 'Medium', isActive: 'true', ...extra };
    return header.split(',').map((k) => { const v = String(d[k] ?? ''); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',');
  };
  await test('template download is the header only', async () => {
    const r = await call(R.qImport.GET, '/api/admin/questions/import', { token: tok.academic });
    assert(r.status === 200 && /questionType,courseId,subjectId,chapterId/.test(r.text) && r.text.trim().split(/\r?\n/).length === 1, r.text.slice(0, 120));
  });
  await test('unknown / missing columns rejected with a column report', async () => {
    const r = await call(R.qImport.POST, '/api/admin/questions/import', { method: 'POST', token: tok.academic, body: { mode: 'preview', csv: 'questionType,subject,chapterId\nobjective,1,1' } });
    assert(r.status === 400 && r.body.columnErrors.unknownColumns.includes('subject') && r.body.columnErrors.missingRequiredColumns.includes('subjectId'), JSON.stringify(r.body));
  });
  await test('preview of valid rows writes nothing', async () => {
    const before = readStore('questions.json').length;
    const csv = [header, row(`PC import A ${stamp}`), row(`PC import B, with "quotes" ${stamp}`)].join('\r\n');
    const r = await call(R.qImport.POST, '/api/admin/questions/import', { method: 'POST', token: tok.academic, body: { mode: 'preview', csv } });
    assert(r.status === 200 && r.body.success && r.body.validRows === 2 && r.body.written === false, JSON.stringify(r.body));
    assert(readStore('questions.json').length === before);
  });
  await test('commit with any invalid row writes NOTHING and lists every row error (hierarchy, option, type, duplicate)', async () => {
    const before = readStore('questions.json').length;
    const csv = [header,
      row(`PC import ok ${stamp}`),
      row(`PC import bad chapter ${stamp}`, { chapterId: 99999999 }),
      row(`PC import bad option ${stamp}`, { correctOption: 'Z' }),
      row(`PC import ok ${stamp}`),
      row(`PC Q ${stamp} value of 3+4?`),
      row(`PC import bad number ${stamp}`, { marks: 'four' }),
    ].join('\n');
    const r = await call(R.qImport.POST, '/api/admin/questions/import', { method: 'POST', token: tok.academic, body: { mode: 'commit', csv } });
    assert(r.status === 422 && r.body.written === false && r.body.createdCount === 0, JSON.stringify(r.body).slice(0, 300));
    const rowsWithErrors = r.body.errors.map((e) => e.row).sort();
    assert(JSON.stringify(rowsWithErrors) === JSON.stringify([2, 3, 4, 5, 6]), JSON.stringify(r.body.errors));
    assert(r.body.errors.find((e) => e.row === 4).error.includes('row 1'), 'within-file duplicate points at row 1');
    assert(/existing question/.test(r.body.errors.find((e) => e.row === 5).error), 'duplicate of existing question detected');
    assert(r.body.errors.every((e) => e.line === e.row + 1), 'spreadsheet line numbers');
    assert(readStore('questions.json').length === before, 'nothing written');
  });
  await test('valid commit writes all rows once; re-import is rejected as duplicates; audited', async () => {
    const before = readStore('questions.json').length;
    const csv = [header, row(`PC import C ${stamp}`), row(`PC import D ${stamp}`, { questionType: 'numerical', optionA: '', optionB: '', optionC: '', optionD: '', correctOption: '', rangeFrom: '2.5', rangeTo: '3.5' })].join('\n');
    const r = await call(R.qImport.POST, '/api/admin/questions/import', { method: 'POST', token: tok.academic, body: { mode: 'commit', csv } });
    assert(r.status === 200 && r.body.written && r.body.createdCount === 2, JSON.stringify(r.body));
    assert(readStore('questions.json').length === before + 2);
    const again = await call(R.qImport.POST, '/api/admin/questions/import', { method: 'POST', token: tok.academic, body: { mode: 'commit', csv } });
    assert(again.status === 422 && again.body.errors.length === 2 && readStore('questions.json').length === before + 2);
    const a = changeRows('IMPORT_QUESTIONS', null);
    assert(a.some((x) => x.details.result === 'SUCCESS' && x.details.after.createdCount === 2) && a.some((x) => x.details.result === 'REJECTED'));
  });
  await test('content manager cannot import questions (403)', async () => {
    assert((await call(R.qImport.POST, '/api/admin/questions/import', { method: 'POST', token: tok.content, body: { mode: 'preview', csv: header } })).status === 403);
  });
  await test('exports: permitted datasets per role; students CSV has no password data; formula injection neutralised', async () => {
    AuthDb.createUser({ fullName: '=HYPERLINK("http://x")', email: `inj-${low}@test.invalid`, passwordHash: hash, role: 'STUDENT', isActive: true, targetExam: 'BITSAT' });
    const list = await call(R.exportData.GET, '/api/admin/data-transfer/export', { token: tok.content });
    assert(list.status === 200 && !list.body.datasets.some((d) => d.key === 'students' || d.key === 'questions'), JSON.stringify(list.body));
    assert((await call(R.exportData.GET, '/api/admin/data-transfer/export?dataset=students', { token: tok.content })).status === 403);
    const s = await call(R.exportData.GET, '/api/admin/data-transfer/export?dataset=students', { token: tok.support });
    assert(s.status === 200 && s.text.replace(/^﻿/, '').startsWith('id,fullName,email,mobileNumber,targetExam,isActive,createdAt\r\n'), s.text.slice(0, 80));
    assert(!/passwordHash|scrypt/i.test(s.text) && !s.text.includes(hash), 'no password data');
    assert(s.text.includes(`"'=HYPERLINK(""http://x"")"`), 'formula cell prefixed');
    const q = await call(R.exportData.GET, '/api/admin/data-transfer/export?dataset=questions', { token: tok.academic });
    assert(q.status === 200 && q.text.includes(`PC import C ${stamp}`), 'questions export contains imported rows');
    const h = await call(R.exportData.GET, '/api/admin/data-transfer/export?dataset=hierarchy', { token: tok.academic });
    assert(h.status === 200 && h.text.includes(`PC Topic 1 ${stamp} Updated`), 'hierarchy reference');
    assert(changeRows('EXPORT_DATA', null).some((x) => x.details.extra && x.details.extra.dataset === 'students'), 'student export audited');
  });

  console.log('\n9. Reports and financial administration on seeded commerce data');
  const db = await getCommerceDb();
  const seedOrder = async (o) => (await db.query(
    `INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, coupon_code, billing_full_name, billing_email, billing_state_code, status, created_at, tax_inclusive_amount)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'Seed Buyer','buyer@test.invalid','KA',$8,$9,$6) RETURNING id`,
    [o.no, o.user, String(o.course), o.orig, o.disc, o.net, o.coupon || null, o.status, o.at])).rows[0].id;
  const seedAttempt = async (orderId, status, amt, at, txn) => (await db.query(
    `INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status, initiated_at) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [orderId, txn, amt, status, at])).rows[0].id;
  const seedPayment = async (orderId, attemptId, amt, st, at, gp) => (await db.query(
    `INSERT INTO commerce.payments (order_id, payment_attempt_id, gateway_name, gateway_payment_id, amount, settlement_status, settled_at) VALUES ($1,$2,'PAYU',$3,$4,$5,$6) RETURNING id`, [orderId, attemptId, gp, amt, st, at])).rows[0].id;
  await test('seed: 5 orders (retry, refund, failure, pending, legacy), attempts, payments, refunds, coupon, enrolments', async () => {
    const o1 = await seedOrder({ no: `PC-O1-${stamp}`, user: 70001, course: ids.courseA, orig: 3000, disc: 500, net: 2500, coupon: `PCSAVE${stamp}`, status: 'PAID', at: '2026-03-10T05:00:00Z' });
    await seedAttempt(o1, 'FAILED', 2500, '2026-03-10T05:01:00Z', `TXN1F${stamp}`);
    const a1 = await seedAttempt(o1, 'SUCCESS', 2500, '2026-03-10T05:10:00Z', `TXN1S${stamp}`);
    const p1 = await seedPayment(o1, a1, 2500, 'SETTLED', '2026-03-10T05:12:00Z', `pay1${stamp}`);
    const o2 = await seedOrder({ no: `PC-O2-${stamp}`, user: 70002, course: ids.courseA, orig: 2500, disc: 0, net: 2000, status: 'PARTIALLY_REFUNDED', at: '2026-03-20T05:00:00Z' });
    const a2 = await seedAttempt(o2, 'SUCCESS', 2000, '2026-03-20T05:01:00Z', `TXN2S${stamp}`);
    const p2 = await seedPayment(o2, a2, 2000, 'SETTLED', '2026-03-20T05:02:00Z', `pay2${stamp}`);
    await db.query(`INSERT INTO commerce.refunds (order_id, payment_id, refund_reference, amount, reason, status, initiated_by, created_at) VALUES ($1,$2,$3,500,'Seed partial refund','CONFIRMED',1,'2026-03-21T05:00:00Z')`, [o2, p2, `RF2${stamp}`]);
    await db.query(`INSERT INTO commerce.refunds (order_id, payment_id, refund_reference, amount, reason, status, initiated_by, created_at) VALUES ($1,$2,$3,100,'Seed pending refund','REQUESTED',1,'2026-03-25T05:00:00Z')`, [o1, p1, `RF1${stamp}`]);
    const o3 = await seedOrder({ no: `PC-O3-${stamp}`, user: 70003, course: ids.courseB, orig: 2000, disc: 0, net: 1500, status: 'FAILED', at: '2026-03-15T05:00:00Z' });
    await seedAttempt(o3, 'FAILED', 1500, '2026-03-15T05:01:00Z', `TXN3F${stamp}`);
    const o4 = await seedOrder({ no: `PC-O4-${stamp}`, user: 70004, course: ids.courseB, orig: 2000, disc: 0, net: 1500, status: 'PENDING_PAYMENT', at: '2026-04-02T05:00:00Z' });
    await seedAttempt(o4, 'INITIATED', 1500, '2026-04-02T05:01:00Z', `TXN4I${stamp}`);
    const o5 = await seedOrder({ no: `PC-O5-${stamp}`, user: 70005, course: ids.courseB, orig: 999, disc: 0, net: 999, status: 'PAID', at: '2025-12-01T05:00:00Z' });
    await seedPayment(o5, null, 999, 'UNVERIFIED_HISTORICAL', '2025-12-01T05:05:00Z', `legacy${stamp}`);
    const c = (await db.query(`INSERT INTO commerce.coupons (code, discount_type, discount_value) VALUES ($1,'FLAT',500) RETURNING id`, [`PCSAVE${stamp}`])).rows[0].id;
    await db.query(`INSERT INTO commerce.coupon_redemptions (coupon_id, student_id, order_id, discount_amount, redemption_status, redeemed_at) VALUES ($1,70001,$2,500,'CONFIRMED','2026-03-10T05:12:00Z')`, [c, o1]);
    await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, enrolled_at) VALUES ($1,70001,$2,'SETTLED','COMMERCE_ORDER','ACTIVE','2026-03-10T05:13:00Z')`, [o1, String(ids.courseA)]);
    await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, enrolled_at) VALUES ($1,70002,$2,'SETTLED','COMMERCE_ORDER','PROVISIONED','2026-03-20T05:03:00Z')`, [o2, String(ids.courseA)]);
    await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, enrolled_at) VALUES ($1,70005,$2,'UNVERIFIED_HISTORICAL','LEGACY_MIGRATION','ACTIVE','2025-12-01T05:06:00Z')`, [o5, String(ids.courseB)]);
    ids.o1 = o1;
  });
  const rep = async (q, token = tok.super) => call(R.reports.GET, `/api/admin/reports?${q}`, { token });
  const sum = (r, label) => { const s = r.body.data.summary.find((x) => x.label === label); if (!s) throw new Error(`summary '${label}' missing: ${r.body.data.summary.map((x) => x.label).join(' | ')}`); return s.value; };
  const MARCH = 'from=2026-03-01&to=2026-03-31';
  await test('revenue (March): settled 4500 − confirmed refunds 500 = 4000; unverified historical excluded', async () => {
    const r = await rep(`report=revenue&${MARCH}`, tok.finance);
    assert(r.status === 200, JSON.stringify(r.body));
    assert(sum(r, 'Settled payments (gross)') === 4500 && sum(r, 'Confirmed refunds') === 500 && sum(r, 'Net recognised revenue') === 4000 && sum(r, 'Settled payment count') === 2, JSON.stringify(r.body.data.summary));
    assert(sum(r, 'Unverified historical payments (not revenue)') === 0);
    const all = await rep('report=revenue', tok.finance);
    assert(sum(all, 'Net recognised revenue') === 4000 && sum(all, 'Unverified historical payments (not revenue)') === 999, JSON.stringify(all.body.data.summary));
  });
  await test('payments (March): 2 successful payments; 4 attempts incl. 2 failed — attempts never counted as payments', async () => {
    const r = await rep(`report=payments&${MARCH}`, tok.finance);
    assert(sum(r, 'Successful (SETTLED) payments') === 2 && sum(r, 'Successful payment amount') === 4500 && sum(r, 'Payment attempts') === 4 && sum(r, 'Failed attempts') === 2, JSON.stringify(r.body.data.summary));
  });
  await test('orders (March): 3 orders, 2 paid, 1 failed; course and exam filters', async () => {
    const r = await rep(`report=orders&${MARCH}`, tok.finance);
    assert(sum(r, 'Orders created') === 3 && sum(r, 'Paid orders') === 2 && sum(r, 'Failed or cancelled') === 1 && sum(r, 'Pending payment') === 0, JSON.stringify(r.body.data.summary));
    const b = await rep(`report=orders&${MARCH}&courseId=${ids.courseB}`, tok.finance);
    assert(sum(b, 'Orders created') === 1);
    const e = await rep(`report=orders&${MARCH}&exam=COMEDK`, tok.finance);
    assert(sum(e, 'Orders created') === 1 && e.body.data.rows[0].orderNumber === `PC-O3-${stamp}`, JSON.stringify(e.body.data.rows));
    const rev = await rep(`report=revenue&${MARCH}&courseId=${ids.courseB}`, tok.finance);
    assert(sum(rev, 'Net recognised revenue') === 0);
  });
  await test('refunds, coupons and enrolments (March)', async () => {
    const rf = await rep(`report=refunds&${MARCH}`, tok.finance);
    assert(sum(rf, 'Refund records') === 2 && sum(rf, 'Confirmed refund amount') === 500 && sum(rf, 'Requested / processing') === 1, JSON.stringify(rf.body.data.summary));
    const cp = await rep(`report=coupons&${MARCH}`, tok.finance);
    assert(sum(cp, 'Confirmed redemptions') === 1 && sum(cp, 'Discount given (confirmed)') === 500, JSON.stringify(cp.body.data.summary));
    const en = await rep(`report=enrolments&${MARCH}`, tok.support);
    assert(sum(en, 'Enrolment records') === 2 && sum(en, 'With course access (ACTIVE + PROVISIONED)') === 2, JSON.stringify(en.body.data.summary));
    const cw = en.body.data.breakdown.find((x) => x.label === 'Course-wise (with access)').rows;
    assert(cw.length === 1 && cw[0].count === 2 && cw[0].key === `PC Course A ${stamp}`, JSON.stringify(cw));
  });
  await test('test participation (March, BITSAT): 2 attempts, 2 students, 1 completed, average 75%', async () => {
    const r = await rep(`report=tests&${MARCH}&exam=BITSAT`, tok.academic);
    assert(r.status === 200 && sum(r, 'Attempts started') === 2 && sum(r, 'Students participating') === 2 && sum(r, 'Completed attempts') === 1, JSON.stringify(r.body.data && r.body.data.summary));
    const row = r.body.data.rows.find((x) => x.paperId === ids.test);
    assert(row && row.averageScorePercent === 75, JSON.stringify(row));
  });
  await test('registrations (today, IST) count real student accounts; exam filter applies', async () => {
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    AuthDb.createUser({ fullName: 'Reg One', email: `reg1-${low}@test.invalid`, passwordHash: hash, role: 'STUDENT', isActive: true, targetExam: 'COMEDK' });
    const expectedAll = AuthDb.getDb().prepare("SELECT COUNT(*) c FROM users WHERE role = 'STUDENT'").get().c;
    const r = await rep(`report=registrations&from=${today}&to=${today}`, tok.support);
    assert(sum(r, 'Students registered') === expectedAll, `${sum(r, 'Students registered')} vs ${expectedAll}`);
    const c = await rep(`report=registrations&from=${today}&to=${today}&exam=COMEDK`, tok.support);
    assert(sum(c, 'Students registered') === 1, JSON.stringify(c.body.data.summary));
  });
  await test('pending doubts report matches the doubt service', async () => {
    const r = await rep('report=doubts', tok.support);
    const { DoubtService } = await load('lib/doubts/service.ts');
    const { list } = await DoubtService.getAdminDoubts({});
    const open = list.filter((d) => !['RESOLVED', 'CLOSED'].includes(String(d.status).toUpperCase())).length;
    assert(r.status === 200 && sum(r, 'Pending doubts') === open, `${JSON.stringify(r.body.data && r.body.data.summary)} vs ${open}`);
  });
  await test('report validation, pagination, CSV export and permissions', async () => {
    assert((await rep('report=orders&from=2026-13-01')).status === 400);
    assert((await rep('report=orders&from=2026-03-31&to=2026-03-01')).status === 400);
    assert((await rep('report=bogus')).status === 400);
    const p = await rep(`report=orders&${MARCH}&pageSize=2&page=2`, tok.finance);
    assert(p.body.totalPages === 2 && p.body.data.rows.length === 1 && p.body.data.total === 3, JSON.stringify({ tp: p.body.totalPages, n: p.body.data.rows.length }));
    const csv = await rep(`report=orders&${MARCH}&format=csv`, tok.finance);
    assert(csv.status === 200 && /text\/csv/.test(csv.headers.get('content-type')) && csv.text.trim().split(/\r\n/).length === 4, csv.text.slice(0, 200));
    assert((await rep('report=revenue', tok.content)).status === 403, 'content manager blocked from revenue');
    assert((await rep('report=revenue', tok.academic)).status === 403, 'academic manager blocked from revenue');
    const list = await call(R.reports.GET, '/api/admin/reports', { token: tok.content });
    assert(list.status === 200 && !list.body.reports.some((x) => x.key === 'revenue'), JSON.stringify(list.body));
  });
  await test('dashboard overview recognises SETTLED revenue only (4000, not 4999)', async () => {
    const r = await call(R.overview.GET, '/api/admin/overview');
    const c = r.body.data.operations.commerce;
    assert(c.netRecognisedRevenue === 4000 && c.settledPayments.count === 2 && c.paymentsBySettlementStatus.UNVERIFIED_HISTORICAL.amount === 999, JSON.stringify(c).slice(0, 300));
  });
  await test('orders API: one row per order (retried order not duplicated); collections = settled payments', async () => {
    const r = await call(R.orders.GET, '/api/admin/orders', { token: tok.finance });
    assert(r.status === 200, JSON.stringify(r.body).slice(0, 200));
    const mine = r.body.data.filter((o) => String(o.orderNumber).endsWith(stamp));
    assert(mine.length === 5, `expected 5 orders, got ${mine.length}`);
    const o1 = mine.find((o) => o.orderNumber === `PC-O1-${stamp}`);
    assert(o1.attemptCount === 2 && o1.settlementStatus === 'SETTLED' && o1.couponCode === `PCSAVE${stamp}` && o1.netPayableAmount === 2500 && o1.totalRefunded === 100, JSON.stringify(o1));
    assert(r.body.metrics.totalOrders === r.body.data.length && r.body.metrics.totalRevenue === 4500, JSON.stringify(r.body.metrics));
    const one = await call(R.order.GET, `/api/admin/orders/${ids.o1}`, { token: tok.finance, params: { id: ids.o1 } });
    assert(one.status === 200, JSON.stringify(one.body).slice(0, 200));
  });
  await test('payments, refunds, settlements and invoices APIs return the seeded truth', async () => {
    const p = await call(R.payments.GET, '/api/admin/payments', { token: tok.finance });
    const mine = p.body.data.filter((x) => String(x.gatewayPaymentId).endsWith(stamp));
    assert(mine.length === 3 && mine.filter((x) => x.settlementStatus === 'SETTLED').reduce((s, x) => s + x.amount, 0) === 4500, JSON.stringify(mine));
    const rf = await call(R.refunds.GET, '/api/admin/refunds', { token: tok.finance });
    assert(rf.status === 200 && JSON.stringify(rf.body).includes(`RF2${stamp}`), JSON.stringify(rf.body).slice(0, 200));
    const st = await call(R.settlements.GET, '/api/admin/settlements', { token: tok.finance });
    assert(st.status === 200 && st.body.summary.grossCapturedAmount === 4500 && st.body.summary.successfulPaymentsCount === 2 && st.body.summary.totalRefundedAmount === 600, JSON.stringify(st.body.summary));
    const inv = await call(R.invoices.GET, '/api/admin/invoices', { token: tok.finance });
    assert(inv.status === 200 && Array.isArray(inv.body.invoices), JSON.stringify(inv.body).slice(0, 200));
    assert((await call(R.payments.GET, '/api/admin/payments', { token: tok.content })).status === 403, 'content manager blocked from payments');
  });
  await test('no admin route can mark an order or payment as paid', async () => {
    for (const [name, mod] of [['orders', R.orders], ['order', R.order], ['payments', R.payments]]) {
      const writers = Object.keys(mod).filter((k) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(k));
      assert(writers.length === 0, `${name} exports ${writers.join(',')}`);
    }
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
