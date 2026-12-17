#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Reusable Video & Document Library + Course Page CMS: HTTP verification.
//
//   1. node scripts/test-resource-library.js --seed   (ISOLATED_ENV_ROOT set; server NOT running)
//      adds two synthetic active courses (#4, #5) with chapters / topics to the isolated stores.
//   2. ISOLATED_ENV_ROOT=<env> ISOLATED_PORT=<port> node scripts/test-resource-library.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with
// its synthetic accounts. Records it creates are labelled "[LIB-SUITE]".
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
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
const TAG = '[LIB-SUITE]';
const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p)) || path.join(DATA, 'data', `${name}.json`);
const readStore = (name) => { const f = storeFile(name); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };
const writeStore = (name, rows) => fs.writeFileSync(storeFile(name), JSON.stringify(rows, null, 2));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ------------------------------------------------------------------ seed (server must be stopped)
if (process.argv.includes('--seed')) {
  const courses = readStore('courses');
  if (courses.some((c) => c.id === 4)) { console.log('seed: already present'); process.exit(0); }
  const base = courses.find((c) => c.id === 2);
  const now = new Date().toISOString();
  for (const id of [4, 5]) courses.push({ ...base, id, title: `${TAG} Course ${id}`, slug: `lib-suite-course-${id}`, isActive: true, createdAt: now, updatedAt: now });
  writeStore('courses', courses);
  const cs = readStore('course-subjects');
  let csId = Math.max(0, ...cs.map((r) => r.id));
  for (const id of [4, 5]) cs.push({ id: ++csId, courseId: id, subjectId: 1, displayOrder: 1, createdAt: now, updatedAt: now });
  writeStore('course-subjects', cs);
  const ch = readStore('chapters');
  const ch5 = ch.find((c) => c.id === 5);
  ch.push({ ...ch5, id: 101, courseId: 4, subjectId: 1, chapterName: `${TAG} Ch 101`, displayOrder: 1 });
  ch.push({ ...ch5, id: 102, courseId: 5, subjectId: 1, chapterName: `${TAG} Ch 102`, displayOrder: 1 });
  writeStore('chapters', ch);
  const tp = readStore('topics');
  const t9 = tp.find((t) => t.id === 9);
  tp.push({ ...t9, id: 201, courseId: 4, subjectId: 1, chapterId: 101, topicName: `${TAG} Topic 201`, displayOrder: 1 });
  tp.push({ ...t9, id: 202, courseId: 5, subjectId: 1, chapterId: 102, topicName: `${TAG} Topic 202`, displayOrder: 1 });
  tp.push({ ...t9, id: 203, courseId: 4, subjectId: 1, chapterId: 101, topicName: `${TAG} Topic 203`, displayOrder: 2 });
  writeStore('topics', tp);
  console.log('seed: courses 4, 5; chapters 101, 102; topics 201, 202, 203');
  process.exit(0);
}

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async raw(method, url, { body, form, headers = {} } = {}) {
    const h = { Origin: BASE, cookie: this.cookie(), ...headers };
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
    this.absorb(res);
    return res;
  }
  async req(method, url, body, opts = {}) {
    const res = await this.raw(method, url, { body, ...opts });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null; try { json = JSON.parse(text); } catch { /* html / pdf */ }
    return { status: res.status, json, text: text.slice(0, 600), buf, headers: res.headers };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status} ${r.text}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL']); console.log(`FAIL ${id} ${title}\n     ${String(e.stack || e.message).split('\n').slice(0, 4).join('\n     ')}`); }
}
const key = (p) => `${p}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
function pdf(label) {
  const body = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n% ${label} ${crypto.randomBytes(8).toString('hex')}\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
function walkItems(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => walkItems(n, out));
  else if (node && typeof node === 'object') {
    if (typeof node.key === 'string' && 'id' in node) out.push(node);
    Object.values(node).forEach((v) => walkItems(v, out));
  }
  return out;
}

(async () => {
  const A = new Session('super-admin');
  const S = new Session('student');          // enrolled in courses 2 and 4
  const N = new Session('standard-student'); // no entitlement
  const F = new Session('faculty');
  const anon = new Session('anonymous');
  await A.login(creds.admin); await S.login(creds.student); await N.login(creds.standardStudent); await F.login(creds.faculty);
  const ctx = {};
  const coursesBefore = sha(fs.readFileSync(storeFile('courses')));
  const videosCountBefore = readStore('videos').length;

  const grant = (userId, productKey) => A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId, courseId: productKey, reason: `${TAG} library suite (isolated environment)`, idempotencyKey: key('lib') });

  // ================================================================ VIDEO LIBRARY
  await step('V0', 'library list: admin 200; faculty / student / anonymous refused', async () => {
    const r = await A.req('GET', '/api/admin/library/videos');
    assert.strictEqual(r.status, 200, r.text);
    assert.ok(r.json.data.some((v) => v.id === 1), 'video 1 listed');
    assert.ok(r.json.options.courses.some((c) => c.id === 4), 'seeded course 4 in options');
    assert.ok([401, 403].includes((await F.req('GET', '/api/admin/library/videos')).status));
    assert.ok([401, 403].includes((await S.req('GET', '/api/admin/library/videos')).status));
    assert.ok([401, 403].includes((await anon.req('GET', '/api/admin/library/videos')).status));
    assert.strictEqual((await A.req('GET', '/api/admin/library/nonsense')).status, 404);
  });

  await step('V1', 'one video assigned to three courses (with subject / chapter / topic / order) in one request', async () => {
    const r = await A.req('POST', '/api/admin/library/videos/1/assignments', { destinations: [
      { courseId: 2, subjectId: 1, chapterId: 5, topicId: 9, displayOrder: 3 },
      { courseId: 4, subjectId: 1, chapterId: 101, topicId: 201, displayOrder: 1 },
      { courseId: 5, subjectId: 1, chapterId: 102, topicId: null, displayOrder: 2 },
    ] });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.created + r.json.reactivated, 3);
    const rows = readStore('video-assignments').filter((a) => a.resourceId === 1 && a.status === 'ACTIVE');
    ctx.a2 = rows.find((a) => a.courseId === 2).id; ctx.a4 = rows.find((a) => a.courseId === 4).id; ctx.a5 = rows.find((a) => a.courseId === 5).id;
    assert.ok(ctx.a2 && ctx.a4 && ctx.a5);
    assert.strictEqual(readStore('videos').length, videosCountBefore, 'no video copies created');
    const l = await A.req('GET', '/api/admin/library/videos?courseId=4');
    const v1 = l.json.data.find((v) => v.id === 1);
    assert.ok(v1 && v1.assignmentCount >= 3 && v1.courseIds.includes(2) && v1.courseIds.includes(5), 'count + assigned courses shown');
  });

  await step('V2', 'duplicates refused (existing, within one request, own placement); nothing partially saved', async () => {
    const before = readStore('video-assignments').length;
    const dup = await A.req('POST', '/api/admin/library/videos/1/assignments', { destinations: [{ courseId: 2, subjectId: 1, chapterId: 5, topicId: 9, displayOrder: 1 }] });
    assert.ok(dup.status >= 400 && dup.json.errors?.length, `existing duplicate: ${dup.status} ${dup.text}`);
    const inReq = await A.req('POST', '/api/admin/library/videos/1/assignments', { destinations: [
      { courseId: 4, subjectId: 1, chapterId: 101, topicId: 203, displayOrder: 1 },
      { courseId: 4, subjectId: 1, chapterId: 101, topicId: 203, displayOrder: 2 },
    ] });
    assert.ok(inReq.status >= 400, `in-request duplicate: ${inReq.status}`);
    const own = await A.req('POST', '/api/admin/library/videos/4/assignments', { destinations: [{ courseId: 1, subjectId: 1, chapterId: 1, topicId: 2, displayOrder: 1 }] });
    assert.ok(own.status >= 400, `own placement duplicate: ${own.status} ${own.text}`);
    assert.strictEqual(readStore('video-assignments').length, before, 'all-or-nothing');
  });

  await step('V3', 'invalid containment chain refused (chapter of another course, topic of another chapter, unknown course)', async () => {
    for (const d of [
      { courseId: 4, subjectId: 1, chapterId: 5, topicId: null },
      { courseId: 4, subjectId: 1, chapterId: 101, topicId: 9 },
      { courseId: 999, subjectId: 1, chapterId: 101, topicId: null },
      { courseId: 4, subjectId: 2, chapterId: 101, topicId: null },
    ]) {
      const r = await A.req('POST', '/api/admin/library/videos/2/assignments', { destinations: [{ ...d, displayOrder: 1 }] });
      assert.ok(r.status >= 400, `${JSON.stringify(d)} → ${r.status}`);
    }
  });

  await step('V4', 'same video in two topics of one course when explicitly chosen', async () => {
    const r = await A.req('POST', '/api/admin/library/videos/1/assignments', { destinations: [{ courseId: 4, subjectId: 1, chapterId: 101, topicId: 203, displayOrder: 5 }] });
    assert.strictEqual(r.status, 200, r.text);
    ctx.a4b = readStore('video-assignments').find((a) => a.resourceId === 1 && a.topicId === 203).id;
  });

  await step('V5', 'central edit: title + Vimeo link with privacy hash updates the one master record', async () => {
    const r = await A.req('PUT', '/api/admin/videos/1', { title: `${TAG} Mechanics master`, vimeoVideoId: 'https://vimeo.com/824804225/ab12cd34ef' });
    assert.strictEqual(r.status, 200, r.text);
    let v = readStore('videos').find((x) => x.id === 1);
    assert.strictEqual(v.vimeoHash, 'ab12cd34ef', `hash stored: ${v.vimeoHash}`);
    const r2 = await A.req('PUT', '/api/admin/videos/1', { title: `${TAG} Mechanics master (edited)` });
    assert.strictEqual(r2.status, 200);
    v = readStore('videos').find((x) => x.id === 1);
    assert.strictEqual(v.vimeoHash, 'ab12cd34ef', 'privacy hash intact after a title edit');
    assert.strictEqual(readStore('videos').length, videosCountBefore, 'no duplicates');
    const l = await A.req('GET', '/api/admin/library/videos?q=Mechanics%20master');
    const item = l.json.data.find((x) => x.id === 1);
    assert.ok(item.title.endsWith('(edited)') && item.placements.length >= 4, 'every placement shows the edited master');
  });

  await step('V6', 'reassign (destination + order) and remove one assignment; others untouched; re-assign reactivates', async () => {
    const p = await A.req('PATCH', `/api/admin/library/videos/assignments/${ctx.a5}`, { courseId: 5, subjectId: 1, chapterId: 102, topicId: 202, displayOrder: 7 });
    assert.strictEqual(p.status, 200, p.text);
    let row = readStore('video-assignments').find((a) => a.id === ctx.a5);
    assert.ok(row.topicId === 202 && row.displayOrder === 7);
    const d = await A.req('DELETE', `/api/admin/library/videos/assignments/${ctx.a5}`);
    assert.strictEqual(d.status, 200, d.text);
    row = readStore('video-assignments').find((a) => a.id === ctx.a5);
    assert.strictEqual(row.status, 'REMOVED');
    assert.ok(readStore('video-assignments').filter((a) => a.resourceId === 1 && a.status === 'ACTIVE').length === 3, 'other assignments unchanged');
    const again = await A.req('POST', '/api/admin/library/videos/1/assignments', { destinations: [{ courseId: 5, subjectId: 1, chapterId: 102, topicId: 202, displayOrder: 7 }] });
    assert.strictEqual(again.status, 200, again.text);
    assert.strictEqual(again.json.reactivated, 1, 'same row reactivated');
    assert.strictEqual(readStore('video-assignments').find((a) => a.id === ctx.a5).status, 'ACTIVE');
    await A.req('DELETE', `/api/admin/library/videos/assignments/${ctx.a5}`); // leave it removed for V8
  });

  await step('V7', 'entitlements: student enrolled in courses 2 and 4 only', async () => {
    for (const c of ['2', '4']) {
      const g = await grant(creds.student.id, c);
      assert.ok([200, 201, 409].includes(g.status), `grant ${c}: ${g.status} ${g.text}`);
    }
  });

  await step('V8', 'playback authorised per course; IDs / assignment ids cannot cross courses', async () => {
    const ok2 = await S.req('GET', `/api/student/classroom/2/video/1?assignment=${ctx.a2}`);
    assert.strictEqual(ok2.status, 200, ok2.text);
    assert.strictEqual(ok2.json.data?.key || ok2.json.key || ok2.json.data?.video?.key, `1@a${ctx.a2}`, `key in ${ok2.text.slice(0, 200)}`);
    const ok4 = await S.req('GET', `/api/student/classroom/4/video/1?assignment=${ctx.a4}`);
    assert.strictEqual(ok4.status, 200, ok4.text);
    assert.strictEqual((await S.req('GET', `/api/student/classroom/2/video/1?assignment=${ctx.a4}`)).status, 403, 'assignment of course 4 used under course 2');
    assert.ok([403, 404].includes((await S.req('GET', '/api/student/classroom/2/video/1')).status), 'no own placement in course 2');
    assert.strictEqual((await S.req('GET', `/api/student/classroom/5/video/1?assignment=${ctx.a5}`)).status, 403, 'not enrolled in course 5 / removed assignment');
    assert.strictEqual((await N.req('GET', `/api/student/classroom/2/video/1?assignment=${ctx.a2}`)).status, 403, 'student without entitlement');
    assert.strictEqual((await anon.req('GET', `/api/student/classroom/2/video/1?assignment=${ctx.a2}`)).status, 401);
    assert.strictEqual((await S.req('GET', '/api/student/classroom/2/video/1?assignment=abc')).status, 400);
  });

  await step('V9', 'classroom lists the assigned video in each course with its own key; progress not merged', async () => {
    const c2 = await S.req('GET', '/api/student/classroom/2');
    const c4 = await S.req('GET', '/api/student/classroom/4');
    assert.strictEqual(c2.status, 200, c2.text); assert.strictEqual(c4.status, 200, c4.text);
    const i2 = walkItems(c2.json).find((x) => x.key === `1@a${ctx.a2}`);
    const i4 = walkItems(c4.json).find((x) => x.key === `1@a${ctx.a4}`);
    const i4b = walkItems(c4.json).find((x) => x.key === `1@a${ctx.a4b}`);
    assert.ok(i2 && i4 && i4b, 'listed in course 2 and twice in course 4');
    assert.ok(!walkItems(c2.json).some((x) => x.key === `1@a${ctx.a5}`), 'removed assignment not listed');
    // Opening the video in course 2 (V8) records IN_PROGRESS for that placement only.
    assert.strictEqual(i2.status, 'IN_PROGRESS', `course 2 status ${i2.status}`);
    assert.ok(!i4b.status || i4b.status === 'NOT_STARTED', `course 4 topic 203 untouched (${i4b.status})`);
    const w = await S.req('POST', '/api/student/progress/video-watch', { courseId: 2, videoId: `1@a${ctx.a2}`, positionSeconds: 30 });
    assert.ok(w.status < 500, `watch ledger accepts the placement key: ${w.status} ${w.text}`);
    const wx = await S.req('POST', '/api/student/progress/video-watch', { courseId: 2, videoId: `1@a${ctx.a4}`, positionSeconds: 30 });
    assert.ok(wx.status >= 400 && wx.status < 500, `foreign placement key refused: ${wx.status}`);
  });

  await step('V10', 'deleting a video with assignments is refused; archived video cannot be assigned and is hidden', async () => {
    const d = await A.req('DELETE', '/api/admin/videos/1');
    assert.ok(d.status >= 400, `delete refused: ${d.status}`);
    assert.ok(readStore('videos').some((v) => v.id === 1));
    assert.strictEqual((await A.req('PUT', '/api/admin/videos/2', { status: 'Archived' })).status, 200);
    const r = await A.req('POST', '/api/admin/library/videos/2/assignments', { destinations: [{ courseId: 4, subjectId: 1, chapterId: 101, topicId: null, displayOrder: 1 }] });
    assert.ok(r.status >= 400, 'archived video not assignable');
    assert.strictEqual((await A.req('PUT', '/api/admin/videos/2', { status: 'Published' })).status, 200);
  });

  // ================================================================ DOCUMENT LIBRARY
  await step('D1', 'upload a PDF into the library (one physical file)', async () => {
    const fd = new FormData();
    fd.append('file', new Blob([pdf('doc-one')], { type: 'application/pdf' }), 'lib-suite-notes.pdf');
    const r = await A.req('POST', '/api/admin/pdf-library', undefined, { form: fd });
    assert.ok([200, 201].includes(r.status), r.text);
    ctx.doc = r.json.data.id;
    const l = await A.req('GET', '/api/admin/library/documents');
    assert.ok(l.json.data.some((d) => d.id === ctx.doc));
  });

  await step('D2', 'assign the document to two courses; authorised per course; guessed ids refused', async () => {
    const r = await A.req('POST', `/api/admin/library/documents/${ctx.doc}/assignments`, { destinations: [
      { courseId: 2, subjectId: 1, chapterId: 5, topicId: 9, displayOrder: 1, note: 'Revise before the mock' },
      { courseId: 5, subjectId: 1, chapterId: 102, topicId: null, displayOrder: 1 },
    ] });
    assert.strictEqual(r.status, 200, r.text);
    const rows = readStore('document-assignments').filter((a) => a.resourceId === ctx.doc);
    ctx.d2 = rows.find((a) => a.courseId === 2).id; ctx.d5 = rows.find((a) => a.courseId === 5).id;
    const ok = await S.req('GET', `/api/student/classroom/2/document/${ctx.doc}?assignment=${ctx.d2}`);
    assert.strictEqual(ok.status, 200, ok.text);
    assert.ok(ok.buf.slice(0, 5).toString() === '%PDF-', 'PDF bytes streamed');
    ctx.docSha1 = sha(ok.buf);
    assert.strictEqual((await S.req('GET', `/api/student/classroom/5/document/${ctx.doc}?assignment=${ctx.d5}`)).status, 403, 'not enrolled in course 5');
    assert.strictEqual((await S.req('GET', `/api/student/classroom/2/document/${ctx.doc}?assignment=${ctx.d5}`)).status, 403, 'assignment of another course');
    assert.ok([403, 404].includes((await S.req('GET', `/api/student/classroom/2/document/${ctx.doc}`)).status), 'library-only document without assignment');
    assert.strictEqual((await N.req('GET', `/api/student/classroom/2/document/${ctx.doc}?assignment=${ctx.d2}`)).status, 403);
    assert.strictEqual((await anon.req('GET', `/api/student/classroom/2/document/${ctx.doc}?assignment=${ctx.d2}`)).status, 401);
  });

  await step('D3', 'replace requires confirmation; replaced file served everywhere; old file kept', async () => {
    const fd0 = new FormData();
    fd0.append('file', new Blob([pdf('doc-two')], { type: 'application/pdf' }), 'v2.pdf');
    const no = await A.req('POST', `/api/admin/library/documents/${ctx.doc}/replace`, undefined, { form: fd0 });
    assert.strictEqual(no.status, 428, `no confirmation: ${no.status} ${no.text}`);
    const before = readStore('documents').find((d) => d.id === ctx.doc);
    const fd = new FormData();
    fd.append('file', new Blob([pdf('doc-two')], { type: 'application/pdf' }), 'v2.pdf');
    fd.append('confirm', 'REPLACE');
    const r = await A.req('POST', `/api/admin/library/documents/${ctx.doc}/replace`, undefined, { form: fd });
    assert.strictEqual(r.status, 200, r.text);
    const after = readStore('documents').find((d) => d.id === ctx.doc);
    assert.notStrictEqual(after.storedFilename, before.storedFilename);
    assert.ok(Array.isArray(after.fileHistory) && after.fileHistory.some((h) => h.storedFilename === before.storedFilename), 'history recorded');
    const files = [];
    (function walk(d) { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(e.name); } })(DATA);
    assert.ok(files.includes(before.storedFilename), 'old physical file not deleted');
    const s = await S.req('GET', `/api/student/classroom/2/document/${ctx.doc}?assignment=${ctx.d2}`);
    assert.strictEqual(s.status, 200);
    assert.notStrictEqual(sha(s.buf), ctx.docSha1, 'new file served');
  });

  await step('D4', 'PDF progress per placement; deleting a document with assignments refused; archive hides it', async () => {
    const p = await S.req('POST', '/api/student/progress/content', { courseId: 2, contentType: 'PDF', contentIdentifier: `${ctx.doc}@a${ctx.d2}`, status: 'COMPLETED' });
    assert.ok(p.status === 200 && p.json.success, `completion: ${p.status} ${p.text}`);
    const bad = await S.req('POST', '/api/student/progress/content', { courseId: 2, contentType: 'PDF', contentIdentifier: `${ctx.doc}@a${ctx.d5}`, status: 'COMPLETED' });
    assert.ok(bad.status >= 400, `foreign placement key refused: ${bad.status}`);
    const c2 = await S.req('GET', '/api/student/classroom/2');
    const item = walkItems(c2.json).find((x) => x.key === `${ctx.doc}@a${ctx.d2}`);
    assert.ok(item && item.status === 'COMPLETED', `listed as completed (${item && item.status})`);
    const del = await A.req('DELETE', `/api/admin/documents/${ctx.doc}`);
    assert.ok(del.status >= 400, `delete refused: ${del.status}`);
    assert.strictEqual((await A.req('PUT', `/api/admin/documents/${ctx.doc}`, { status: 'Archived' })).status, 200);
    assert.ok([403, 404].includes((await S.req('GET', `/api/student/classroom/2/document/${ctx.doc}?assignment=${ctx.d2}`)).status), 'archived document not served');
    assert.strictEqual((await A.req('PUT', `/api/admin/documents/${ctx.doc}`, { status: 'Published' })).status, 200);
  });

  // ================================================================ COURSE PAGE CMS
  const slug2 = readStore('courses').find((c) => c.id === 2).slug;
  const pageHtml = async () => (await fetch(`${BASE}/courses/${slug2}`, { cache: 'no-store' })).text();
  const titleOf = (html) => (html.match(/<title>([^<]*)<\/title>/) || [])[1];

  await step('C1', 'page editor GET; course without a page renders as before', async () => {
    const r = await A.req('GET', '/api/admin/course-pages/2');
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.page, null);
    ctx.baseHtml = await pageHtml();
    ctx.baseTitle = titleOf(ctx.baseHtml);
    assert.ok(ctx.baseTitle, 'baseline title');
    assert.ok([401, 403].includes((await F.req('PUT', '/api/admin/course-pages/2', { action: 'autosave', sections: {} })).status), 'faculty refused');
    assert.ok([401, 403].includes((await S.req('GET', '/api/admin/course-pages/2')).status), 'student refused');
  });

  const sections = {
    hero: { heading: `${TAG} Hero heading`, subheading: 'Sub', descriptionHtml: '<p>Safe <strong>text</strong></p><script>alert(1)</script><img src=x onerror="alert(2)">', ctaText: 'Book a demo', ctaHref: 'javascript:alert(3)', desktopImage: '', mobileImage: '', imageAlt: '', background: 'navy' },
    highlights: [{ title: 'H1', text: 'one' }, { title: 'H2', text: 'two' }],
    features: [{ icon: 'video', title: 'Recorded lectures', text: 'x' }],
    curriculum: { title: 'Curriculum', introHtml: '<p>Intro</p>', showCounts: true },
    inclusions: [],
    faqs: [{ question: `${TAG} Is there a refund?`, answer: 'As per the refund policy.' }],
    testimonials: [{ name: 'A Student', context: 'BITSAT', quote: 'Helpful', rating: 5, published: true }, { name: 'Hidden', context: '', quote: 'Not yet', rating: null, published: false }],
    seo: { title: `${TAG} SEO title`, description: '', canonical: '', ogTitle: '', ogDescription: '', ogImage: '', robotsIndex: true, robotsFollow: true, faqSchema: true },
    related: { courseIds: [4, 999], examSlugs: [], testSeriesIds: [], blogIds: [] },
  };

  await step('C2', 'autosave sanitises: script / handlers removed, unsafe CTA link reported and cleared', async () => {
    const r = await A.req('PUT', '/api/admin/course-pages/2', { action: 'autosave', sections });
    assert.strictEqual(r.status, 200, r.text);
    const d = r.json.page.draft;
    assert.ok(!/script|onerror/i.test(d.hero.descriptionHtml), d.hero.descriptionHtml);
    assert.strictEqual(d.hero.ctaHref, '');
    assert.ok(r.json.issues.some((i) => i.field === 'hero.ctaHref'));
    assert.strictEqual(r.json.page.revisions.length, 0, 'autosave adds no revision');
    assert.strictEqual(titleOf(await pageHtml()), ctx.baseTitle, 'draft is not public');
  });

  await step('C3', 'publish refused while problems remain; clean publish goes live with FAQ structured data', async () => {
    const bad = await A.req('PUT', '/api/admin/course-pages/2', { action: 'publish', sections });
    assert.strictEqual(bad.status, 422);
    const clean = { ...sections, hero: { ...sections.hero, ctaHref: '#faq' } };
    const r = await A.req('PUT', '/api/admin/course-pages/2', { action: 'publish', sections: clean });
    assert.strictEqual(r.status, 200, r.text);
    const html = await pageHtml();
    assert.ok(html.includes(`${TAG} Hero heading`), 'hero heading rendered');
    assert.strictEqual(titleOf(html), `${TAG} SEO title | 10Q Challenge`);
    assert.ok(/"@type":"FAQPage"/.test(html) && html.includes('Is there a refund?'), 'FAQPage JSON-LD');
    assert.ok(html.includes('A Student') && !html.includes('Not yet'), 'only published testimonials');
    assert.ok(!html.includes('alert(1)') && !html.includes('onerror'), 'no injected script');
    assert.ok(html.includes(`${TAG} Course 4`), 'validated related course shown');
    const desc = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1];
    const baseDesc = (ctx.baseHtml.match(/<meta name="description" content="([^"]*)"/) || [])[1];
    assert.strictEqual(desc, baseDesc, 'empty SEO description keeps the existing one');
  });

  await step('C4', 'explicit save adds a revision; restore copies it to the draft; unpublish restores the original page', async () => {
    const s = await A.req('PUT', '/api/admin/course-pages/2', { action: 'save', sections: { ...sections, hero: { ...sections.hero, ctaHref: '', heading: 'Second draft' } } });
    assert.strictEqual(s.status, 200, s.text);
    const revs = s.json.page.revisions;
    assert.ok(revs.length >= 2 && revs[0].action === 'SAVE');
    const pub = revs.find((x) => x.action === 'PUBLISH');
    const r = await A.req('PUT', '/api/admin/course-pages/2', { action: 'restore', revisionId: pub.id });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.page.draft.hero.heading, `${TAG} Hero heading`);
    const u = await A.req('PUT', '/api/admin/course-pages/2', { action: 'unpublish' });
    assert.strictEqual(u.status, 200, u.text);
    const html = await pageHtml();
    assert.strictEqual(titleOf(html), ctx.baseTitle, 'original title back');
    assert.ok(!html.includes(`${TAG} Hero heading`) && !/"@type":"FAQPage"/.test(html));
  });

  await step('C5', 'preview: admin renders unsaved sections; student refused; /preview needs an admin session', async () => {
    const p = await A.req('PUT', '/api/admin/course-pages/2/preview', { sections: { ...sections, hero: { ...sections.hero, heading: 'Preview only' } } });
    assert.strictEqual(p.status, 200, p.text);
    assert.strictEqual(p.json.props.page.hero.heading, 'Preview only');
    assert.ok([401, 403].includes((await S.req('PUT', '/api/admin/course-pages/2/preview', { sections })).status));
    const g = await anon.req('GET', '/preview/course/2');
    assert.ok([302, 307, 308].includes(g.status) && /\/login/.test(g.headers.get('location') || ''), `anonymous preview redirected (${g.status})`);
  });

  await step('C6', 'course records are not modified by library or page-editor operations', async () => {
    assert.strictEqual(sha(fs.readFileSync(storeFile('courses'))), coursesBefore);
  });

  const failed = results.filter((r) => r[1] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
