#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Bulk PDF upload & assignment (PDF Library): HTTP / multi-session verification
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-pdf-library-http.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) on
// loopback, with that environment's synthetic accounts. Covers the feature's test plan 1–18:
// uploads (single / multiple / duplicate / invalid / oversized / interrupted / retry), bulk
// assignment to videos and test series, reuse, duplicate-assignment prevention, unassignment,
// deletion safeguards, persistence across sessions, admin authorisation and student access rules.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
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

const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };
const rawStore = (name) => { const f = storeFile(name); return f ? fs.readFileSync(f, 'utf8') : ''; };
const pdfDir = () => [path.join(DATA, 'storage', 'documents'), path.join(DATA, 'documents')].find((d) => fs.existsSync(d));
const storedFiles = () => (pdfDir() ? fs.readdirSync(pdfDir()).filter((f) => !f.startsWith('.')).sort() : []);

/** A small but structurally valid PDF with unique content. */
function makePdf(label) {
  const text = `${label} ${crypto.randomBytes(6).toString('hex')}`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n` +
    `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R>>endobj\n` +
    `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj\n` +
    `trailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1');
}

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body, extra = {}) {
    const headers = { Origin: BASE, cookie: this.cookie(), ...(extra.headers || {}) };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + url, { method, headers, body: payload, redirect: 'manual' });
    this.absorb(res);
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch { /* binary */ }
    return { status: res.status, json, buf, headers: res.headers, text: buf.toString('utf8').slice(0, 400) };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
  upload(buffer, filename, type = 'application/pdf') {
    const fd = new FormData();
    fd.append('file', new Blob([buffer], { type }), filename);
    return this.req('POST', '/api/admin/pdf-library', fd);
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL']); console.log(`FAIL ${id} ${title}\n     ${e.message.split('\n').join('\n     ')}`); }
}

(async () => {
  const A = new Session('admin-A');
  const B = new Session('admin-B');
  const S1 = new Session('student-enrolled');
  const S2 = new Session('student-not-enrolled');
  await A.login(creds.admin); await B.login(creds.admin);
  await S1.login(creds.student); await S2.login(creds.secondStudent);
  const student1Id = creds.student.id;

  const ctx = {};
  const chapters = readStore('chapters');
  const cs = readStore('course-subjects');
  const course2Chapter = chapters.find((c) => Number(c.courseId) === 2 && cs.some((x) => Number(x.courseId) === 2 && Number(x.subjectId) === Number(c.subjectId)));
  assert.ok(course2Chapter, 'a course-2 chapter exists in the fixture');
  const uploadOk = (r, label) => { assert.ok([200, 201].includes(r.status) && r.json?.success, `${label}: ${r.status} ${r.text}`); return r.json.data; };

  // ---------------------------------------------------------------- fixtures through the real APIs
  await step('F0', 'fixtures: two Published course-2 videos; course 2 granted to the enrolled student', async () => {
    for (const [k, title] of [['v1', 'PDF suite lecture 1'], ['v2', 'PDF suite lecture 2']]) {
      const r = await A.req('POST', '/api/admin/videos', { title: `${title} ${Date.now()}`, provider: 'VIMEO', providerVideoId: String(76979871 + (k === 'v2' ? 1 : 0)), courseId: 2, subjectId: course2Chapter.subjectId, chapterId: course2Chapter.id, durationMinutes: 10, status: 'Published' });
      assert.ok([200, 201].includes(r.status), `create video: ${r.status} ${r.text}`);
      ctx[k] = (r.json.data || r.json.video).id;
    }
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: student1Id, courseId: '2', reason: 'PDF library access verification (isolated env)', idempotencyKey: `pdfsuite_course2_${Date.now()}` });
    assert.ok([200, 201].includes(g.status) || (g.status === 409 && g.json?.code === 'ENROLMENT_EXISTS'), `grant course 2: ${g.status} ${g.text}`); // 409: granted by an earlier run
  });

  // ---------------------------------------------------------------- uploads (1, 2, 7, 16)
  await step('1', 'Video Management: upload one PDF (stored once, private, library-only)', async () => {
    const before = storedFiles().length;
    ctx.p1 = uploadOk(await A.upload(makePdf('Physics Notes'), 'Physics Notes.pdf'), 'upload');
    assert.strictEqual(storedFiles().length, before + 1, 'exactly one physical file added');
    const rec = readStore('documents').find((d) => d.id === ctx.p1.id);
    assert.ok(rec && rec.libraryOnly === true && rec.contentSha256 && rec.sizeBytes > 0 && rec.createdBy, 'record with library fields + uploader');
    assert.ok(!fs.existsSync(path.join(REPO, 'frontend', 'public', rec.storedFilename)), 'not in the public web root');
  });

  await step('2', 'Video Management: upload multiple PDFs (one request per file)', async () => {
    ctx.vp = [];
    for (const n of ['Chemistry Notes.pdf', 'Mathematics Notes.pdf', 'Biology Notes.pdf']) ctx.vp.push(uploadOk(await A.upload(makePdf(n), n), n).id);
    assert.strictEqual(new Set(ctx.vp).size, 3);
  });

  await step('16a', 'failed uploads are reported per file and store nothing (bad type, fake PDF, empty, oversized)', async () => {
    const files = storedFiles().length; const docs = readStore('documents').length;
    const cases = [
      [Buffer.from('hello'), 'notes.txt', 'text/plain', 415],
      [makePdf('x'), 'sheet.pdf', 'text/html', 415],
      [Buffer.from('<html>not a pdf</html>'.repeat(10)), 'fake.pdf', 'application/pdf', 422],
      [Buffer.alloc(0), 'empty.pdf', 'application/pdf', 400],
      [Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(26 * 1024 * 1024, 32), Buffer.from('\n%%EOF\n')]), 'huge.pdf', 'application/pdf', 413],
    ];
    for (const [buf, name, type, code] of cases) {
      const r = await A.upload(buf, name, type);
      assert.strictEqual(r.status, code, `${name}: expected ${code}, got ${r.status} ${r.text}`);
      assert.ok(r.json && r.json.success === false && r.json.error, `${name}: clear error message`);
    }
    assert.strictEqual(storedFiles().length, files, 'no file left behind');
    assert.strictEqual(readStore('documents').length, docs, 'no record created');
  });

  await step('16b', 'interrupted upload stores nothing; retrying only the failed file succeeds without re-uploading the others', async () => {
    const files = storedFiles().length; const docs = readStore('documents').length;
    await new Promise((resolve) => {
      const boundary = '----pdfsuite' + Date.now();
      const r = http.request({ host: 'localhost', port: PORT, method: 'POST', path: '/api/admin/pdf-library', headers: { Origin: BASE, cookie: A.cookie(), 'x-csrf-token': A.csrf, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': 500000 } });
      r.on('error', () => resolve()); r.on('response', (res) => { res.resume(); res.on('end', resolve); });
      r.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cut.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\n` + 'x'.repeat(2000));
      setTimeout(() => { r.destroy(); resolve(); }, 300);
    });
    await new Promise((r) => setTimeout(r, 1500));
    assert.strictEqual(readStore('documents').length, docs, 'no record from the interrupted upload');
    assert.strictEqual(storedFiles().filter((f) => !f.includes('.part-')).length, files, 'no file from the interrupted upload');
    assert.ok(!storedFiles().some((f) => f.includes('.part-')), 'no partial temp file left');
    const retry = uploadOk(await A.upload(makePdf('Retry Notes'), 'Retry Notes.pdf'), 'retry');
    assert.strictEqual(readStore('documents').length, docs + 1, 'only the retried file was added');
    ctx.retry = retry.id;
  });

  await step('dup', 'duplicate upload (identical content) reuses the existing PDF — no second physical file', async () => {
    const buf = makePdf('Duplicate Check');
    const first = uploadOk(await A.upload(buf, 'Dup A.pdf'), 'first');
    const files = storedFiles().length;
    const again = await B.upload(buf, 'Dup B (renamed).pdf');
    assert.strictEqual(again.status, 200); assert.strictEqual(again.json.duplicate, true);
    assert.strictEqual(again.json.data.id, first.id, 'same library record returned');
    assert.strictEqual(storedFiles().length, files, 'no new file');
    ctx.dup = first.id;
  });

  await step('7', 'Test Series Management: upload multiple PDFs', async () => {
    ctx.tp = [];
    for (const n of ['Mock 1 Solutions.pdf', 'Mock 1 Answer Key.pdf']) ctx.tp.push(uploadOk(await A.upload(makePdf(n), n), n).id);
  });

  // ---------------------------------------------------------------- video assignments (3–6)
  const assign = (S, type, documentIds, targetIds) => S.req('POST', `/api/admin/pdf-library/assignments?targetType=${type}`, { documentIds, targetIds });
  const pairs = () => readStore('pdf-assignments').map((a) => `${a.documentId}|${a.targetType}|${a.targetId}`);

  await step('3', 'assign multiple PDFs to one video', async () => {
    const r = await assign(A, 'VIDEO', [ctx.p1.id, ctx.vp[0]], [ctx.v1]);
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.created, 2);
  });

  await step('4', 'assign multiple PDFs to multiple videos (existing pair skipped, never duplicated)', async () => {
    const r = await assign(B, 'VIDEO', [ctx.p1.id, ctx.vp[1]], [ctx.v1, ctx.v2]);
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.created, 3); assert.strictEqual(r.json.skippedExisting, 1);
    const p = pairs(); assert.strictEqual(new Set(p).size, p.length, 'no duplicate pairs in the store');
  });

  await step('5', 'reuse an existing PDF for another video: no new file, one more assignment', async () => {
    const files = storedFiles().length;
    const r = await assign(A, 'VIDEO', [ctx.retry], [ctx.v2]);
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.created, 1);
    assert.strictEqual(storedFiles().length, files);
  });

  await step('hier', 'invalid associations are refused and change nothing (unknown video, chapter material of another course)', async () => {
    const before = rawStore('pdf-assignments');
    const unknown = await assign(A, 'VIDEO', [ctx.p1.id], [999999]);
    assert.strictEqual(unknown.status, 404, unknown.text);
    const course1Doc = readStore('documents').find((d) => !d.libraryOnly && Number(d.courseId) === 1 && d.chapterId);
    if (course1Doc) {
      const cross = await assign(A, 'VIDEO', [course1Doc.id], [ctx.v1]);
      assert.strictEqual(cross.status, 400, cross.text); assert.match(cross.json.error, /course/i);
    }
    const mixed = await assign(A, 'VIDEO', [ctx.p1.id, 999998], [ctx.v1]);
    assert.strictEqual(mixed.status, 404, 'one bad id refuses the whole operation');
    assert.strictEqual(rawStore('pdf-assignments'), before, 'store byte-identical');
  });

  await step('6', 'remove a video assignment without deleting the PDF or its file', async () => {
    const a = readStore('pdf-assignments').find((x) => x.documentId === ctx.vp[1] && x.targetType === 'VIDEO' && x.targetId === ctx.v2);
    const file = readStore('documents').find((d) => d.id === ctx.vp[1]).storedFilename;
    const r = await A.req('DELETE', '/api/admin/pdf-library/assignments?targetType=VIDEO', { assignmentIds: [a.id] });
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.removed, 1);
    assert.ok(readStore('documents').some((d) => d.id === ctx.vp[1]), 'PDF record kept');
    assert.ok(storedFiles().includes(file), 'file kept');
    const wrongType = await A.req('DELETE', '/api/admin/pdf-library/assignments?targetType=TEST_SERIES', { assignmentIds: [readStore('pdf-assignments').find((x) => x.targetType === 'VIDEO').id] });
    assert.strictEqual(wrongType.status, 400, 'cannot remove a video assignment through the test-series module');
  });

  // ---------------------------------------------------------------- test series assignments (8–12)
  await step('8', 'assign multiple PDFs to one test series', async () => {
    const r = await assign(A, 'TEST_SERIES', ctx.tp, [3]);
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.created, 2);
  });
  await step('9', 'assign PDFs to multiple test series (any course; series without course allowed for library PDFs)', async () => {
    const r = await assign(B, 'TEST_SERIES', [ctx.tp[0]], [1, 2, 4]);
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.created, 3);
  });
  await step('10', 'reuse a PDF uploaded in Video Management for a test series (same file, both modules)', async () => {
    const files = storedFiles().length;
    const r = await assign(A, 'TEST_SERIES', [ctx.p1.id], [3]);
    assert.strictEqual(r.status, 200, r.text); assert.strictEqual(r.json.created, 1);
    assert.strictEqual(storedFiles().length, files);
    const lib = (await A.req('GET', '/api/admin/pdf-library')).json.data.find((d) => d.id === ctx.p1.id);
    assert.ok(lib.videoCount >= 2 && lib.testSeriesCount === 1, `counts ${lib.videoCount}/${lib.testSeriesCount}`);
  });
  await step('11', 'duplicate assignments are prevented (repeat request creates nothing)', async () => {
    const before = rawStore('pdf-assignments');
    const r = await assign(A, 'TEST_SERIES', ctx.tp, [3]);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.json.created, 0); assert.strictEqual(r.json.skippedExisting, 2);
    assert.strictEqual(rawStore('pdf-assignments'), before, 'store unchanged');
  });
  await step('12', 'remove a test-series assignment without deleting the PDF', async () => {
    const a = readStore('pdf-assignments').find((x) => x.documentId === ctx.tp[0] && x.targetType === 'TEST_SERIES' && x.targetId === 4);
    const r = await B.req('DELETE', '/api/admin/pdf-library/assignments?targetType=TEST_SERIES', { assignmentIds: [a.id] });
    assert.strictEqual(r.status, 200, r.text);
    assert.ok(readStore('documents').some((d) => d.id === ctx.tp[0]));
  });

  // ---------------------------------------------------------------- persistence / sessions (13, 14)
  await step('13', 'after "refresh": a brand-new session sees the same library and assignments as the store on disk', async () => {
    const C = new Session('admin-C'); await C.login(creds.admin);
    const lib = (await C.req('GET', '/api/admin/pdf-library')).json.data;
    const disk = readStore('pdf-assignments');
    const apiCount = lib.reduce((n, d) => n + d.assignmentCount, 0);
    assert.strictEqual(apiCount, disk.length, 'API assignment count = stored records');
    for (const id of [ctx.p1.id, ...ctx.vp, ...ctx.tp, ctx.retry, ctx.dup]) assert.ok(lib.some((d) => d.id === id), `PDF ${id} listed`);
  });
  await step('14', "admin B sees admin A's uploads and assignments immediately (no browser state)", async () => {
    const lib = (await B.req('GET', '/api/admin/pdf-library')).json.data;
    const p1 = lib.find((d) => d.id === ctx.p1.id);
    assert.ok(p1.assignments.some((a) => a.targetType === 'VIDEO' && a.targetId === ctx.v1 && a.targetTitle));
    const counts = (await B.req('GET', '/api/admin/pdf-library/assignments?targetType=VIDEO')).json.data;
    assert.ok(counts[ctx.v1] >= 2, 'per-video counts for the Video Management table');
  });

  // ---------------------------------------------------------------- authorisation & student access (15)
  await step('15a', 'admin APIs: anonymous 401/403, students 403, CSRF required', async () => {
    const anon = new Session('anon');
    assert.ok([401, 403].includes((await anon.req('GET', '/api/admin/pdf-library')).status));
    assert.strictEqual((await S1.req('GET', '/api/admin/pdf-library')).status, 403);
    assert.strictEqual((await S1.upload(makePdf('s'), 's.pdf')).status, 403);
    assert.strictEqual((await assign(S1, 'VIDEO', [ctx.p1.id], [ctx.v1])).status, 403);
    const noCsrf = await fetch(`${BASE}/api/admin/pdf-library/assignments?targetType=VIDEO`, { method: 'POST', headers: { Origin: BASE, cookie: A.cookie(), 'content-type': 'application/json' }, body: JSON.stringify({ documentIds: [ctx.p1.id], targetIds: [ctx.v2] }) });
    assert.strictEqual(noCsrf.status, 403, 'CSRF token required');
  });

  await step('15b', 'video PDFs: enrolled student can list and read them; not-enrolled student cannot', async () => {
    const play = await S1.req('GET', `/api/student/classroom/2/video/${ctx.v1}`);
    assert.strictEqual(play.status, 200, play.text);
    const att = play.json.data.attachments;
    assert.ok(Array.isArray(att) && att.some((a) => a.id === ctx.p1.id), 'attachments listed with the video');
    assert.ok(att.every((a) => !('createdBy' in a) && !('storedFilename' in a)), 'no admin identity / storage names exposed');
    const pdf = await S1.req('GET', att.find((a) => a.id === ctx.p1.id).streamUrl);
    assert.strictEqual(pdf.status, 200); assert.strictEqual(pdf.headers.get('content-type'), 'application/pdf');
    assert.strictEqual(pdf.buf.subarray(0, 5).toString(), '%PDF-');
    const ranged = await S1.req('GET', att[0].streamUrl, undefined, { headers: { Range: 'bytes=0-9' } });
    assert.strictEqual(ranged.status, 206); assert.strictEqual(ranged.buf.length, 10);
    assert.strictEqual((await S2.req('GET', `/api/student/classroom/2/video/${ctx.v1}/pdf/${ctx.p1.id}`)).status, 403, 'not enrolled');
    assert.strictEqual((await S1.req('GET', `/api/student/classroom/2/video/${ctx.v2}/pdf/${ctx.tp[1]}`)).status, 404, 'PDF not assigned to this video');
    assert.strictEqual((await S1.req('GET', `/api/student/classroom/1/video/${ctx.v1}/pdf/${ctx.p1.id}`)).status, 403, 'wrong course in URL');
    assert.notStrictEqual((await S1.req('GET', `/api/student/classroom/2/document/${ctx.p1.id}`)).status, 200, 'library PDF not reachable as course material');
    const stored = readStore('documents').find((d) => d.id === ctx.p1.id).storedFilename;
    for (const guess of [`/documents/${stored}`, `/storage/documents/${stored}`, `/uploads/${stored}`]) {
      const g = await S1.req('GET', guess);
      assert.ok(!(g.status === 200 && g.buf.subarray(0, 5).toString() === '%PDF-'), `guessed URL ${guess} must not serve the PDF`);
    }
  });

  await step('15c', 'publication rules: a Draft video or a Draft PDF is not served to students', async () => {
    const draftV = await A.req('PUT', `/api/admin/videos/${ctx.v2}`, { status: 'Draft' });
    assert.strictEqual(draftV.status, 200, draftV.text);
    assert.strictEqual((await S1.req('GET', `/api/student/classroom/2/video/${ctx.v2}/pdf/${ctx.p1.id}`)).status, 404, 'Draft video');
    await A.req('PUT', `/api/admin/videos/${ctx.v2}`, { status: 'Published' });
    const draftD = await A.req('PUT', `/api/admin/documents/${ctx.vp[0]}`, { status: 'Draft' });
    assert.strictEqual(draftD.status, 200, draftD.text);
    assert.strictEqual((await S1.req('GET', `/api/student/classroom/2/video/${ctx.v1}/pdf/${ctx.vp[0]}`)).status, 404, 'Draft PDF');
    const list = (await S1.req('GET', `/api/student/classroom/2/video/${ctx.v1}`)).json.data.attachments;
    assert.ok(!list.some((a) => a.id === ctx.vp[0]), 'Draft PDF not listed');
    assert.strictEqual(readStore('documents').find((d) => d.id === ctx.vp[0]).libraryOnly, true, 'still a library PDF after a metadata edit');
    await A.req('PUT', `/api/admin/documents/${ctx.vp[0]}`, { status: 'Published' });
  });

  await step('15d', 'test-series PDFs: paid series needs entitlement (402), granted student can read them', async () => {
    const paper = readStore('test-series').find((t) => t.id === 3);
    // Final LMS rule: a course-linked series is opened only by its course entitlement (403
    // COURSE_ENROLMENT_REQUIRED, never sold separately); an independent paid series needs a purchase (402).
    const linked = paper.courseId !== undefined && paper.courseId !== null && Number(paper.courseId) > 0;
    if (linked || Number(paper.price) > 0) {
      const expected = linked ? 403 : 402;
      const r = await S2.req('GET', '/api/student/tests/3/pdfs');
      assert.strictEqual(r.status, expected, `unentitled: ${r.status}`);
      assert.strictEqual((await S2.req('GET', `/api/student/tests/3/pdfs/${ctx.tp[0]}`)).status, expected);
    }
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: student1Id, courseId: 'TS:3', reason: 'PDF library test-series access verification', idempotencyKey: `pdfsuite_ts3_${Date.now()}` });
    assert.ok([200, 201].includes(g.status) || (g.status === 409 && g.json?.code === 'ENROLMENT_EXISTS'), `grant TS:3: ${g.status} ${g.text}`); // 409: granted by an earlier run
    const list = await S1.req('GET', '/api/student/tests/3/pdfs');
    assert.strictEqual(list.status, 200, list.text);
    const listed = list.json.data.map((x) => x.id);
    for (const id of [...ctx.tp, ctx.p1.id]) assert.ok(listed.includes(id), `PDF ${id} listed`);
    const docsNow = readStore('documents');
    const assignedTo3 = new Set(readStore('pdf-assignments').filter((a) => a.targetType === 'TEST_SERIES' && a.targetId === 3).map((a) => a.documentId));
    for (const id of listed) {
      assert.ok(assignedTo3.has(id), `listed PDF ${id} is assigned to series 3`);
      assert.strictEqual(docsNow.find((d) => d.id === id)?.status, 'Published', `listed PDF ${id} is Published`);
    }
    const pdf = await S1.req('GET', list.json.data[0].streamUrl);
    assert.strictEqual(pdf.status, 200); assert.strictEqual(pdf.buf.subarray(0, 5).toString(), '%PDF-');
    assert.strictEqual((await S1.req('GET', `/api/student/tests/3/pdfs/${ctx.vp[1]}`)).status, 404, 'PDF not assigned to this series');
  });

  // ---------------------------------------------------------------- deletion safeguards (17)
  await step('17', 'a PDF in use cannot be deleted; after its assignments are removed it can (recycle bin), file never duplicated', async () => {
    const doc = readStore('documents').find((d) => d.id === ctx.retry);
    const blocked = await A.req('DELETE', `/api/admin/documents/${ctx.retry}`);
    assert.strictEqual(blocked.status, 400, blocked.text); assert.match(blocked.json.error, /assigned/);
    assert.ok(storedFiles().includes(doc.storedFilename), 'file still present');
    const ids = readStore('pdf-assignments').filter((a) => a.documentId === ctx.retry);
    for (const t of ['VIDEO', 'TEST_SERIES']) {
      const mine = ids.filter((a) => a.targetType === t).map((a) => a.id);
      if (mine.length) assert.strictEqual((await A.req('DELETE', `/api/admin/pdf-library/assignments?targetType=${t}`, { assignmentIds: mine })).status, 200);
    }
    const del = await A.req('DELETE', `/api/admin/documents/${ctx.retry}`);
    assert.strictEqual(del.status, 200, del.text);
    assert.ok(!readStore('documents').some((d) => d.id === ctx.retry), 'record removed');
    const unused = await A.req('DELETE', `/api/admin/documents/${ctx.dup}`);
    assert.strictEqual(unused.status, 200, 'an unused PDF is deletable');
  });

  // ---------------------------------------------------------------- regression (18) + integrity
  await step('18', 'existing Video / Test Series / Document management and the student course views still work', async () => {
    for (const p of ['/api/admin/videos', '/api/admin/test-series', '/api/admin/documents', '/admin/videos', '/admin/test-series', '/admin/pdf-library', '/admin/documents']) {
      assert.strictEqual((await A.req('GET', p)).status, 200, p);
    }
    const upd = await A.req('PUT', `/api/admin/videos/${ctx.v1}`, { title: `PDF suite lecture 1 (edited ${Date.now()})` });
    assert.strictEqual(upd.status, 200, `video edit: ${upd.text}`);
    const cur = await S1.req('GET', '/api/student/classroom/2');
    assert.strictEqual(cur.status, 200, cur.text);
    const docIds = JSON.stringify(cur.json).match(/"documentId"\s*:\s*\d+|"id"\s*:\s*\d+/g) || [];
    const libIds = new Set(readStore('documents').filter((d) => d.libraryOnly).map((d) => d.id));
    const subjects = cur.json.data?.subjects;
    assert.ok(Array.isArray(subjects) && subjects.length > 0 && subjects.every((s) => Array.isArray(s.chapters) && s.chapters.every((c) => Array.isArray(c.documents))), 'classroom response has subjects → chapters → documents');
    const chapterDocs = subjects.flatMap((s) => s.chapters.flatMap((c) => c.documents));
    assert.ok(!chapterDocs.some((d) => libIds.has(Number(d.id))), 'library PDFs are not listed as chapter study material');
    void docIds;
    const dash = await S1.req('GET', '/api/student/dashboard');
    assert.strictEqual(dash.status, 200, dash.text);
  });

  await step('INT', 'integrity: every assignment references an existing PDF; no duplicate pairs; every library record has its file', async () => {
    const docs = new Map(readStore('documents').map((d) => [d.id, d]));
    const rows = readStore('pdf-assignments');
    const keys = rows.map((a) => `${a.documentId}|${a.targetType}|${a.targetId}`);
    assert.strictEqual(new Set(keys).size, keys.length);
    for (const a of rows) assert.ok(docs.has(a.documentId), `assignment ${a.id} → PDF ${a.documentId}`);
    const files = new Set(storedFiles());
    for (const d of docs.values()) if (d.libraryOnly) assert.ok(files.has(d.storedFilename), `file for ${d.id}`);
    const shas = [...docs.values()].filter((d) => d.contentSha256).map((d) => d.contentSha256);
    assert.strictEqual(new Set(shas).size, shas.length, 'no two library records with identical content');
  });

  const failed = results.filter((r) => r[1] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
