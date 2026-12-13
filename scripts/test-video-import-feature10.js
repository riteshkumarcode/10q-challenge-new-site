#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Video Master bulk import from a structured PDF: HTTP / multi-session verification.
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-video-import-feature10.js
//
// Runs ONLY against a registered isolated environment (marker file, outside the repository) with
// its synthetic accounts. It creates one labelled chapter "[VIMPORT-SUITE] …" with ten topics per
// run and imports the synthetic fixtures in scripts/fixtures/video-import/. Re-runnable: apart
// from the owner's sample link (https://vimeo.com/1222056240?fl=ip&fe=ec), every Vimeo id is
// rewritten to a per-run number so that repeated runs do not collide.
// The Vimeo ids are NOT checked against Vimeo: only the stored mapping (id, canonical URL, topic).
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures', 'video-import');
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
const TAG = '[VIMPORT-SUITE]';
const SAMPLE_URL = 'https://vimeo.com/1222056240?fl=ip&fe=ec';
const SAMPLE_ID = '1222056240';

const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };
const listFiles = (dir) => { const out = []; const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(p); } }; walk(dir); return out.sort(); };

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async raw(method, url, body, headers = {}) {
    const h = { Origin: BASE, cookie: this.cookie(), ...headers };
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
    this.absorb(res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text: text.slice(0, 600) };
  }
  req(method, url, body) { return this.raw(method, url, body === undefined ? undefined : JSON.stringify(body), body === undefined ? {} : { 'content-type': 'application/json' }); }
  upload(file, name, type = 'application/pdf') {
    const fd = new FormData();
    fd.append('file', new Blob([Buffer.isBuffer(file) ? file : fs.readFileSync(file)], { type }), name || path.basename(file));
    return this.raw('POST', '/api/admin/videos/import/extract', fd);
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
const token = (p) => `${p}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

(async () => {
  const A = new Session('super-admin');
  const A2 = new Session('super-admin (second browser)');
  const S = new Session('student');
  const F = new Session('faculty');
  const anon = new Session('anonymous');
  await A.login(creds.admin); await S.login(creds.student); await F.login(creds.faculty);
  const ctx = {};
  // Per-run Vimeo id base (10 digits) so repeated runs never collide with earlier imports.
  const runBase = 3000000000 + Math.floor(Math.random() * 6e8);
  const runId = (n) => String(runBase + n);
  const rewriteIds = (rows) => rows.map((r) => ({ ...r, url: r.url.replace(/1222056(\d{3})/, (_m, d) => runId(Number(d))) }));

  // Baselines: existing videos, documents and stored files are never changed by an import.
  const videosBefore = new Map(readStore('videos').map((v) => [v.id, JSON.stringify(v)]));
  const docsBefore = JSON.stringify(readStore('documents'));
  const docFilesBefore = JSON.stringify([...listFiles(path.join(DATA, 'storage')), ...listFiles(path.join(ROOT, 'storage'))]);
  const topicsCount = () => readStore('topics').length;

  const extract = async (file) => { const r = await A.upload(path.join(FIX, file)); assert.strictEqual(r.status, 200, `${file}: ${r.status} ${r.text}`); return r.json.data; };
  const preview = async (rows, s = A) => { const r = await s.req('POST', '/api/admin/videos/import/preview', { ...ctx.scope, rows }); assert.strictEqual(r.status, 200, r.text); return r.json.data; };
  const commit = (rows, extra = {}, s = A) => s.req('POST', '/api/admin/videos/import/commit', { importToken: token('vimp'), fileName: 'suite.pdf', ...ctx.scope, videoStatus: 'Published', rows, ...extra });
  const video = (id) => readStore('videos').find((v) => Number(v.id) === Number(id));

  // ------------------------------------------------------------------ setup: chapter + 10 topics
  await step('V0', 'set up a labelled Course 2 › Physics chapter with ten topics (Topic Master API)', async () => {
    const ch = await A.req('POST', '/api/admin/chapters', { courseId: 2, subjectId: 1, chapterName: `${TAG} Motion in a Straight Line ${runBase}`, isActive: true });
    assert.strictEqual(ch.status, 201, ch.text);
    const chapterId = ch.json.data.id;
    ctx.scope = { courseId: 2, subjectId: 1, chapterId };
    ctx.topics = {};
    for (const name of ['Introduction to Motion', 'Distance and Displacement', 'Speed and Velocity', 'Acceleration', 'Equations of Motion', 'Graphical Representation', 'Relative Motion', 'Numerical Applications', 'Practice Problems', 'Chapter Revision']) {
      const t = await A.req('POST', '/api/admin/topics', { courseId: 2, subjectId: 1, chapterId, topicName: name, isActive: true });
      assert.strictEqual(t.status, 201, `${name}: ${t.text}`);
      ctx.topics[name] = t.json.data.id;
    }
    // A topic in another chapter, used to prove manual matches stay inside the chosen chapter.
    ctx.foreignTopic = readStore('topics').find((t) => Number(t.chapterId) !== Number(chapterId));
    assert.ok(ctx.foreignTopic);
  });

  // ------------------------------------------------------------------ 1. one row, the sample link
  await step('V1', 'one-row PDF with the sample link: extracted, matched, stored as id 1222056240 without query parameters', async () => {
    const d = await extract('one-row.pdf');
    assert.strictEqual(d.rows.length, 1); assert.strictEqual(d.rows[0].url, SAMPLE_URL); assert.ok(/^[0-9a-f]{64}$/.test(d.fileSha256));
    const pv = await preview(d.rows);
    const row = pv.rows[0];
    assert.strictEqual(row.vimeo.id, SAMPLE_ID); assert.strictEqual(row.vimeo.canonicalUrl, `https://vimeo.com/${SAMPLE_ID}`);
    assert.strictEqual(row.match.method, 'EXACT'); assert.strictEqual(row.match.topicId, ctx.topics['Introduction to Motion']);
    const existing = readStore('videos').find((v) => String(v.vimeoVideoId) === SAMPLE_ID);
    if (existing) {
      // Re-run on the same environment: the sample video exists from the first run → offered as a duplicate.
      assert.strictEqual(row.status, 'DUPLICATE_EXISTING'); ctx.sampleVideoId = existing.id; return;
    }
    assert.strictEqual(row.status, 'READY', JSON.stringify(row.problems));
    const c = await commit(d.rows, { fileName: 'one-row.pdf', fileSha256: d.fileSha256 });
    assert.strictEqual(c.status, 201, c.text);
    assert.deepStrictEqual(c.json.data.totals, { detected: 1, created: 1, updated: 0, skipped: 0, failed: 0 });
    const v = video(c.json.data.rows[0].videoId);
    assert.strictEqual(v.vimeoVideoId, SAMPLE_ID); assert.strictEqual(v.provider, 'VIMEO');
    assert.ok(!String(v.videoUrl).includes('?'), `no query string stored: ${v.videoUrl}`);
    assert.strictEqual(Number(v.topicId), ctx.topics['Introduction to Motion']); assert.strictEqual(Number(v.chapterId), ctx.scope.chapterId);
    ctx.sampleVideoId = v.id;
  });

  // ------------------------------------------------------------------ 2. ten rows
  await step('V2', 'ten-row PDF (wrapped header, Course/Subject/Chapter lines, mixed URL forms): all ten matched and created in order', async () => {
    const d = await extract('ten-rows.pdf');
    assert.strictEqual(d.rows.length, 10); assert.strictEqual(d.defaults.subject, 'Physics');
    const rows = rewriteIds(d.rows);
    const pv = await preview(rows);
    assert.ok(pv.rows.every((r) => r.status === 'READY'), JSON.stringify(pv.rows.map((r) => [r.rowNo, r.status, r.problems])));
    assert.strictEqual(pv.rows[1].match.method, 'NORMALIZED', '"distance and DISPLACEMENT" normalised');
    assert.strictEqual(pv.rows[2].vimeo.id, runId(242)); assert.strictEqual(pv.rows[2].vimeo.hash, 'abc123def0', 'player URL ?h= hash kept');
    assert.strictEqual(pv.rows[3].vimeo.canonicalUrl, `https://vimeo.com/${runId(243)}/0a1b2c3d4e`, 'unlisted /id/hash form');
    ctx.tenToken = token('vimp');
    const c = await commit(rows, { importToken: ctx.tenToken, fileName: 'ten-rows.pdf', fileSha256: d.fileSha256 });
    assert.strictEqual(c.status, 201, c.text);
    assert.strictEqual(c.json.data.totals.created, 10, JSON.stringify(c.json.data.totals));
    ctx.tenIds = c.json.data.rows.map((r) => r.videoId);
    ctx.tenIds.forEach((id, i) => {
      const v = video(id);
      assert.strictEqual(Number(v.displayOrder), i + 1, 'sequence → display order');
      assert.strictEqual(v.vimeoVideoId, runId(240 + i));
      assert.ok(!String(v.videoUrl).includes('?'));
    });
  });

  // ------------------------------------------------------------------ 3/4/5. invalid URL, unmatched topic, duplicate
  await step('V3', 'mixed PDF: duplicate id, unknown topic (not auto-created), YouTube link, Vimeo link without id, wrapped title', async () => {
    const before = topicsCount();
    const d = await extract('mixed.pdf');
    assert.strictEqual(d.rows.length, 5);
    assert.ok(d.rows[4].title.startsWith('A very long video title') && d.rows[4].title.endsWith('in the PDF'), 'wrapped title joined');
    const rows = d.rows.map((r, i) => (i === 0 ? r : rewriteIds([r])[0])); // row 1 keeps the sample id
    const pv = await preview(rows);
    const st = pv.rows.map((r) => r.status);
    assert.deepStrictEqual(st, ['DUPLICATE_EXISTING', 'UNMATCHED_TOPIC', 'INVALID_URL', 'INVALID_URL', 'READY'], JSON.stringify(st));
    assert.ok(pv.rows[0].duplicates.some((x) => x.videoId === ctx.sampleVideoId));
    // Manual correction must stay inside the chosen chapter.
    const bad = await preview([{ ...rows[1], topicId: Number(ctx.foreignTopic.id) }]);
    assert.notStrictEqual(bad.rows[0].status, 'READY', 'topic from another chapter refused');
    const fixed = rows.map((r, i) => (i === 1 ? { ...r, topicId: ctx.topics['Relative Motion'] } : r));
    const pv2 = await preview(fixed);
    assert.strictEqual(pv2.rows[1].status, 'READY'); assert.strictEqual(pv2.rows[1].match.method, 'MANUAL');
    const c = await commit(fixed, { fileName: 'mixed.pdf' });
    assert.strictEqual(c.status, 201, c.text);
    assert.deepStrictEqual(c.json.data.rows.map((r) => r.result), ['SKIPPED', 'CREATED', 'SKIPPED', 'SKIPPED', 'CREATED']);
    assert.strictEqual(topicsCount(), before, 'no topic was created');
    assert.strictEqual(readStore('videos').filter((v) => String(v.vimeoVideoId) === SAMPLE_ID).length, 1, 'duplicate not created');
    ctx.mixedCreated = c.json.data.rows.filter((r) => r.videoId).map((r) => r.videoId);
  });

  await step('V4', 'duplicate update: refused without confirmation and with a stale timestamp; applied only when confirmed', async () => {
    const rows = [{ rowNo: 1, topic: 'Introduction to Motion', title: `${TAG} Introduction to Motion (updated ${runBase})`, url: SAMPLE_URL }];
    const pv = await preview(rows);
    const dup = pv.rows[0].duplicates.find((x) => x.videoId === ctx.sampleVideoId);
    assert.ok(dup && pv.rows[0].status === 'DUPLICATE_EXISTING');
    const beforeJson = JSON.stringify(video(ctx.sampleVideoId));
    const count = readStore('videos').length;
    const noConfirm = await commit([{ ...rows[0], action: 'update', updateVideoId: dup.videoId, expectedUpdatedAt: dup.updatedAt }]);
    assert.strictEqual(noConfirm.json.data.rows[0].result, 'FAILED');
    const stale = await commit([{ ...rows[0], action: 'update', updateVideoId: dup.videoId, confirmUpdate: true, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' }]);
    assert.strictEqual(stale.json.data.rows[0].result, 'FAILED'); assert.ok(/changed after the preview/.test(stale.json.data.rows[0].message));
    assert.strictEqual(JSON.stringify(video(ctx.sampleVideoId)), beforeJson, 'untouched after refused updates');
    const facultyTry = await commit([{ ...rows[0], action: 'update', updateVideoId: dup.videoId, confirmUpdate: true, expectedUpdatedAt: dup.updatedAt }], {}, F);
    assert.ok([401, 403].includes(facultyTry.status), `faculty: ${facultyTry.status}`);
    const ok = await commit([{ ...rows[0], action: 'update', updateVideoId: dup.videoId, confirmUpdate: true, expectedUpdatedAt: dup.updatedAt }]);
    assert.strictEqual(ok.json.data.rows[0].result, 'UPDATED', ok.text);
    assert.ok(ok.json.data.rows[0].changes.title, 'change recorded');
    assert.strictEqual(video(ctx.sampleVideoId).title, rows[0].title);
    assert.strictEqual(video(ctx.sampleVideoId).vimeoVideoId, SAMPLE_ID);
    assert.strictEqual(readStore('videos').length, count, 'update creates no video');
  });

  await step('V5', 'same Vimeo id twice in one file: second row flagged DUPLICATE_IN_FILE and not created', async () => {
    const rows = [
      { rowNo: 1, topic: 'Acceleration', title: `${TAG} in-file A`, url: `https://vimeo.com/${runId(501)}` },
      { rowNo: 2, topic: 'Acceleration', title: `${TAG} in-file B`, url: `https://player.vimeo.com/video/${runId(501)}` },
    ];
    const pv = await preview(rows);
    assert.deepStrictEqual(pv.rows.map((r) => r.status), ['READY', 'DUPLICATE_IN_FILE']); assert.strictEqual(pv.rows[1].duplicateOfRow, 1);
    const c = await commit(rows.map((r) => ({ ...r, action: 'create' })));
    assert.deepStrictEqual(c.json.data.rows.map((r) => r.result), ['CREATED', 'FAILED']);
    assert.strictEqual(readStore('videos').filter((v) => v.vimeoVideoId === runId(501)).length, 1);
  });

  await step('V6', 'failed row retried after correction; the same confirmation token is idempotent', async () => {
    const row = { rowNo: 1, topic: 'Practice Problems', title: `${TAG} retry`, url: 'https://vimeo.com/abc' };
    const first = await commit([{ ...row, action: 'create' }]);
    assert.strictEqual(first.json.data.totals.failed, 1);
    const retry = await commit([{ ...row, url: `https://vimeo.com/${runId(601)}`, action: 'create' }]);
    assert.strictEqual(retry.json.data.totals.created, 1, retry.text);
    const count = readStore('videos').length;
    const again = await commit([], { importToken: ctx.tenToken });
    assert.strictEqual(again.status, 200); assert.strictEqual(again.json.duplicateRequest, true);
    assert.strictEqual(readStore('videos').length, count, 'repeat submission created nothing');
  });

  await step('V7', 'videos that existed before the suite are unchanged', async () => {
    const now = new Map(readStore('videos').map((v) => [v.id, JSON.stringify(v)]));
    for (const [id, json] of videosBefore) {
      if (id === ctx.sampleVideoId) continue; // created (and updated) by this suite on its first run
      assert.strictEqual(now.get(id), json, `video #${id} changed`);
    }
  });

  await step('V8', 'imported videos appear under their topics (admin) and in the enrolled student\'s classroom chapter', async () => {
    const list = (await A.req('GET', '/api/admin/videos')).json.data;
    const mine = list.filter((v) => Number(v.chapterId) === ctx.scope.chapterId);
    for (const [name, id] of Object.entries(ctx.topics)) {
      if (name === 'Introduction to Motion') continue;
      assert.ok(mine.some((v) => Number(v.topicId) === id), `topic "${name}" has a video`);
    }
    // The student account holds a Course 2 entitlement (granted by the selling suite / grant below).
    await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: creds.student.id, courseId: '2', reason: `${TAG} classroom check (isolated environment)`, idempotencyKey: token('vg') });
    const cls = await S.req('GET', '/api/student/classroom/2');
    assert.strictEqual(cls.status, 200, cls.text);
    const chapters = JSON.stringify(cls.json.data);
    for (const id of ctx.tenIds) assert.ok(chapters.includes(`"id":${id},`), `video ${id} in classroom`);
  });

  await step('V9', 'a second administrator session sees the same videos and history', async () => {
    await A2.login(creds.admin);
    const h = (await A2.req('GET', '/api/admin/videos/import/history')).json.data;
    assert.ok(h.some((x) => x.importToken === ctx.tenToken));
    const list = (await A2.req('GET', '/api/admin/videos')).json.data;
    assert.ok(ctx.tenIds.every((id) => list.some((v) => v.id === id)));
  });

  await step('V10', 'import history: file name, date, admin, detected/created/updated/skipped/failed, newest first', async () => {
    const h = (await A.req('GET', '/api/admin/videos/import/history')).json.data;
    const rec = h.find((x) => x.importToken === ctx.tenToken);
    assert.strictEqual(rec.fileName, 'ten-rows.pdf'); assert.ok(rec.importedAt && rec.admin && rec.admin.email);
    assert.deepStrictEqual(Object.keys(rec.totals).sort(), ['created', 'detected', 'failed', 'skipped', 'updated']);
    for (let i = 1; i < h.length; i++) assert.ok(h[i - 1].importedAt >= h[i].importedAt, 'newest first');
    assert.strictEqual(h.filter((x) => x.importToken === ctx.tenToken).length, 1, 'idempotent replay not recorded twice');
  });

  await step('V11', 'line-by-line and 40-row multi-page PDFs read; scanned → 422 OCR_REQUIRED; non-PDF → 400', async () => {
    const lines = await extract('lines.pdf');
    assert.strictEqual(lines.layout, 'LINE_BY_LINE'); assert.strictEqual(lines.rows.length, 3);
    const multi = await extract('multi-page.pdf');
    assert.strictEqual(multi.rows.length, 40); assert.strictEqual(multi.pageCount, 2);
    const scanned = await A.upload(path.join(FIX, 'scanned.pdf'));
    assert.strictEqual(scanned.status, 422); assert.strictEqual(scanned.json.code, 'OCR_REQUIRED');
    const notPdf = await A.upload(Buffer.from('Title,URL\nx,https://vimeo.com/123456\n'), 'list.pdf');
    assert.strictEqual(notPdf.status, 400); assert.strictEqual(notPdf.json.code, 'NOT_PDF');
  });

  await step('V12', 'security: students, faculty and anonymous users cannot use any import endpoint', async () => {
    for (const s of [S, F, anon]) {
      const e = await s.upload(path.join(FIX, 'one-row.pdf'));
      const p = await s.req('POST', '/api/admin/videos/import/preview', { ...ctx.scope, rows: [] });
      const c = await s.req('POST', '/api/admin/videos/import/commit', { importToken: token('x'), ...ctx.scope, rows: [] });
      const h = await s.req('GET', '/api/admin/videos/import/history');
      for (const r of [e, p, c, h]) assert.ok([401, 403].includes(r.status), `${s.name}: ${r.status}`);
    }
  });

  await step('V13', 'the import PDF is not stored: no document record, no stored file, not in the PDF Library', async () => {
    assert.strictEqual(JSON.stringify(readStore('documents')), docsBefore, 'documents unchanged');
    assert.strictEqual(JSON.stringify([...listFiles(path.join(DATA, 'storage')), ...listFiles(path.join(ROOT, 'storage'))]), docFilesBefore, 'stored files unchanged');
    const lib = await A.req('GET', '/api/admin/documents');
    assert.ok(!JSON.stringify(lib.json || {}).includes('ten-rows.pdf'));
  });

  await step('V14', 'individual video create / edit still works', async () => {
    const r = await A.req('POST', '/api/admin/videos', { title: `${TAG} single video`, provider: 'VIMEO', vimeoVideoId: runId(701), courseId: 2, subjectId: 1, chapterId: ctx.scope.chapterId, topicId: ctx.topics['Chapter Revision'], status: 'Draft', durationMinutes: 10 });
    assert.strictEqual(r.status, 201, r.text);
    const u = await A.req('PUT', `/api/admin/videos/${r.json.data.id}`, { title: `${TAG} single video (edited)` });
    assert.strictEqual(u.status, 200, u.text);
    assert.strictEqual(video(r.json.data.id).title, `${TAG} single video (edited)`);
    // A duplicate id appears in the bulk preview as an existing duplicate.
    const pv = await preview([{ rowNo: 1, topic: 'Chapter Revision', title: 'x', url: `https://vimeo.com/${runId(701)}` }]);
    assert.strictEqual(pv.rows[0].status, 'DUPLICATE_EXISTING');
  });

  const failed = results.filter((r) => r[1] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
