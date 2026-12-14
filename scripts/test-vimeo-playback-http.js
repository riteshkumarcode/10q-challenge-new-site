#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Vimeo playback pipeline: HTTP / multi-session verification.
//
//   ISOLATED_ENV_ROOT=<env from scripts/prepare-http-suite-env.js>  ISOLATED_PORT=<port of
//   scripts/start-isolated-server.js>  node scripts/test-vimeo-playback-http.js
//
// Runs ONLY against a registered isolated environment with its synthetic accounts. Creates one
// labelled chapter "[VIMEO-SUITE] …" (Course 2 › Physics) per run. Covers: Video Master create / edit
// with every supported Vimeo link form (hash kept, original link kept, tracking parameters dropped,
// invalid links refused); the PDF import storing the hash and showing the playback URL; duplicates
// with a different privacy hash; previously saved records played through the compatibility layer
// without being rewritten; the student playback API (official embed URL) and its entitlement check;
// the administrator Vimeo embed check (real Vimeo oEmbed API, read-only for video records).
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
const TAG = '[VIMEO-SUITE]';
const SAMPLE = '1222056240';

const storeFile = (name) => [path.join(DATA, 'data', `${name}.json`), path.join(DATA, `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const f = storeFile(name); return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : []; };

class Session {
  constructor(name) { this.name = name; this.jar = new Map(); this.csrf = null; }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  absorb(res) { for (const c of res.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } }
  async req(method, url, body) {
    const h = { Origin: BASE, cookie: this.cookie() };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    this.absorb(res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text: text.slice(0, 500) };
  }
  async login(acct) {
    const r = await this.req('POST', '/api/auth/login', { email: acct.email, password: acct.password });
    assert.strictEqual(r.status, 200, `${this.name} login: ${r.status}`);
    this.csrf = (await this.req('GET', '/api/auth/csrf')).json.csrfToken;
  }
}

const results = [];
async function step(id, title, fn) {
  try { await fn(); results.push([id, 'PASS']); console.log(`PASS ${id} ${title}`); }
  catch (e) { results.push([id, 'FAIL']); console.log(`FAIL ${id} ${title}\n     ${String(e.stack || e.message).split('\n').slice(0, 4).join('\n     ')}`); }
}

(async () => {
  const A = new Session('super-admin'); const S = new Session('student (Course 2)'); const N = new Session('student without Course 2'); const anon = new Session('anonymous');
  await A.login(creds.admin); await S.login(creds.student); await N.login(creds.standardStudent);
  const runBase = 3000000000 + Math.floor(Math.random() * 6e8);
  const rid = (n) => String(runBase + n);
  const ctx = {};
  const video = (id) => readStore('videos').find((v) => Number(v.id) === Number(id));
  const playback = async (s, videoId) => s.req('GET', `/api/student/classroom/2/video/${videoId}`);
  const create = (link, extra = {}) => A.req('POST', '/api/admin/videos', {
    title: `${TAG} ${extra.title || link}`, provider: 'VIMEO', providerVideoId: link, vimeoVideoId: link, courseId: 2, subjectId: 1,
    chapterId: ctx.chapterId, topicId: ctx.topicId, status: 'Published', durationMinutes: 13, ...extra,
  });

  await step('P0', 'set up a labelled Course 2 › Physics chapter + topic; Course 2 grant for the student', async () => {
    const ch = await A.req('POST', '/api/admin/chapters', { courseId: 2, subjectId: 1, chapterName: `${TAG} Playback ${runBase}`, isActive: true });
    assert.strictEqual(ch.status, 201, ch.text); ctx.chapterId = ch.json.data.id;
    const t = await A.req('POST', '/api/admin/topics', { courseId: 2, subjectId: 1, chapterId: ctx.chapterId, topicName: 'Kinematics Basics', isActive: true });
    assert.strictEqual(t.status, 201, t.text); ctx.topicId = t.json.data.id;
    const t2 = await A.req('POST', '/api/admin/topics', { courseId: 2, subjectId: 1, chapterId: ctx.chapterId, topicName: 'Projectile Motion', isActive: true });
    ctx.topic2 = t2.json.data.id;
    const g = await A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId: creds.student.id, courseId: '2', reason: `${TAG} playback check (isolated environment)`, idempotencyKey: `vs_${Date.now()}_${crypto.randomBytes(4).toString('hex')}` });
    assert.ok([200, 201, 409].includes(g.status), g.text);
    ctx.videosBefore = new Map(readStore('videos').map((v) => [v.id, JSON.stringify(v)]));
  });

  await step('P1', 'manual create — public link: id stored, no hash, official player URL served', async () => {
    const r = await create(`https://vimeo.com/${rid(1)}`, { title: 'public' });
    assert.strictEqual(r.status, 201, r.text);
    const v = video(r.json.data.id);
    assert.deepStrictEqual([v.vimeoVideoId, v.vimeoHash, v.videoUrl, v.sourceUrl], [rid(1), undefined, `https://vimeo.com/${rid(1)}`, `https://vimeo.com/${rid(1)}`]);
    const p = await playback(S, v.id);
    assert.strictEqual(p.status, 200, p.text);
    assert.strictEqual(p.json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${rid(1)}`);
    assert.strictEqual(p.json.data.playbackConfig.vimeoHash, null);
    ctx.publicVideo = v.id;
  });

  await step('P2', 'manual create — sample link with tracking parameters (?fl=ip&fe=ec): original kept, playback URL clean', async () => {
    const r = await create(`https://vimeo.com/${SAMPLE}?fl=ip&fe=ec`, { title: 'sample with tracking parameters' });
    assert.strictEqual(r.status, 201, r.text);
    const v = video(r.json.data.id);
    assert.strictEqual(v.vimeoVideoId, SAMPLE); assert.strictEqual(v.vimeoHash, undefined, 'fl / fe never treated as a hash');
    assert.strictEqual(v.sourceUrl, `https://vimeo.com/${SAMPLE}?fl=ip&fe=ec`, 'original link preserved');
    const p = await playback(S, v.id);
    assert.strictEqual(p.json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${SAMPLE}`);
    ctx.sampleVideo = v.id;
  });

  await step('P3', 'manual create — unlisted share link /<id>/<hash>: hash stored and served as ?h=', async () => {
    const r = await create(`https://vimeo.com/${rid(3)}/0a1b2c3d4e?share=copy`, { title: 'unlisted' });
    assert.strictEqual(r.status, 201, r.text);
    const v = video(r.json.data.id);
    assert.deepStrictEqual([v.vimeoVideoId, v.vimeoHash, v.videoUrl], [rid(3), '0a1b2c3d4e', `https://vimeo.com/${rid(3)}/0a1b2c3d4e`]);
    const p = await playback(S, v.id);
    assert.strictEqual(p.json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${rid(3)}?h=0a1b2c3d4e`);
    ctx.unlisted = v.id;
  });

  await step('P4', 'manual create — player link with ?h= and the plain player link', async () => {
    const r = await create(`https://player.vimeo.com/video/${rid(4)}?h=abc123def0&badge=0`, { title: 'player with hash' });
    assert.strictEqual(r.status, 201, r.text);
    assert.strictEqual(video(r.json.data.id).vimeoHash, 'abc123def0');
    assert.strictEqual((await playback(S, r.json.data.id)).json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${rid(4)}?h=abc123def0`);
    const r2 = await create(`https://player.vimeo.com/video/${rid(5)}`, { title: 'player plain' });
    assert.strictEqual(r2.status, 201, r2.text);
    assert.strictEqual((await playback(S, r2.json.data.id)).json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${rid(5)}`);
  });

  await step('P5', 'manual create — invalid links refused, nothing stored', async () => {
    const n = readStore('videos').length;
    for (const link of ['https://vimeo.com/channels/staffpicks', 'https://youtube.com/watch?v=abcdefghijk', 'https://vimeo.com/12']) {
      const r = await create(link, { title: 'invalid' });
      assert.strictEqual(r.status, 400, `${link}: ${r.status}`);
    }
    assert.strictEqual(readStore('videos').length, n);
  });

  await step('P6', 'edit: re-saving with the bare id keeps the hash; a new share link updates it; a mismatching link is refused', async () => {
    const id = ctx.unlisted;
    let r = await A.req('PUT', `/api/admin/videos/${id}`, { title: `${TAG} unlisted (renamed)`, providerVideoId: rid(3), vimeoVideoId: rid(3) });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(video(id).vimeoHash, '0a1b2c3d4e', 'hash kept'); assert.strictEqual(video(id).topicId, ctx.topicId, 'topic unchanged');
    r = await A.req('PUT', `/api/admin/videos/${id}`, { providerVideoId: rid(3), vimeoVideoId: rid(3), videoUrl: `https://vimeo.com/${rid(3)}/ffff000011` });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(video(id).vimeoHash, 'ffff000011');
    r = await A.req('PUT', `/api/admin/videos/${id}`, { providerVideoId: rid(3), vimeoVideoId: rid(3), videoUrl: `https://vimeo.com/${rid(99)}/ffff000011` });
    assert.strictEqual(r.status, 400, `mismatch: ${r.status}`);
    assert.strictEqual(video(id).vimeoHash, 'ffff000011', 'unchanged after the refused edit');
    // Editing other fields only (no link fields) never touches the stored link.
    const before = video(id);
    r = await A.req('PUT', `/api/admin/videos/${id}`, { description: 'edited description only' });
    assert.strictEqual(r.status, 200, r.text);
    const after = video(id);
    assert.deepStrictEqual([after.vimeoVideoId, after.vimeoHash, after.videoUrl, after.sourceUrl], [before.vimeoVideoId, before.vimeoHash, before.videoUrl, before.sourceUrl]);
  });

  await step('P7', 'PDF import: preview shows the playback URL; commit stores hash + original link', async () => {
    const rows = [
      { rowNo: 1, topic: 'Kinematics Basics', title: `${TAG} imported unlisted`, url: `https://vimeo.com/${rid(7)}/abcdef1234` },
      { rowNo: 2, topic: 'Kinematics Basics', title: `${TAG} imported tracking`, url: `https://vimeo.com/${rid(8)}?fl=ip&fe=ec` },
    ];
    const scope = { courseId: 2, subjectId: 1, chapterId: ctx.chapterId };
    const pv = await A.req('POST', '/api/admin/videos/import/preview', { ...scope, rows });
    assert.strictEqual(pv.status, 200, pv.text);
    assert.deepStrictEqual(pv.json.data.rows.map((r) => r.vimeo.embedUrl), [`https://player.vimeo.com/video/${rid(7)}?h=abcdef1234`, `https://player.vimeo.com/video/${rid(8)}`]);
    const c = await A.req('POST', '/api/admin/videos/import/commit', { importToken: `vs_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`, fileName: 'vimeo-suite.pdf', ...scope, rows, videoStatus: 'Published' });
    assert.strictEqual(c.status, 201, c.text);
    const [a, b] = c.json.data.rows.map((r) => video(r.videoId));
    assert.deepStrictEqual([a.vimeoHash, a.sourceUrl], ['abcdef1234', `https://vimeo.com/${rid(7)}/abcdef1234`]);
    assert.deepStrictEqual([b.vimeoHash, b.sourceUrl, b.videoUrl], [undefined, `https://vimeo.com/${rid(8)}?fl=ip&fe=ec`, `https://vimeo.com/${rid(8)}`]);
    assert.strictEqual((await playback(S, a.id)).json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${rid(7)}?h=abcdef1234`);
    ctx.importedUnlisted = a.id; ctx.importedPublic = b.id;
  });

  await step('P8', 'import duplicate with a DIFFERENT privacy hash: flagged, applied only by a confirmed update, change recorded', async () => {
    const scope = { courseId: 2, subjectId: 1, chapterId: ctx.chapterId };
    const row = { rowNo: 1, topic: 'Kinematics Basics', title: `${TAG} imported unlisted`, url: `https://vimeo.com/${rid(7)}/1234abcdef` };
    const pv = await A.req('POST', '/api/admin/videos/import/preview', { ...scope, rows: [row] });
    const pr = pv.json.data.rows[0];
    assert.strictEqual(pr.status, 'DUPLICATE_EXISTING'); assert.ok(/DIFFERENT privacy hash/.test(pr.problems.join(' ')), pr.problems.join(' '));
    const dup = pr.duplicates[0]; assert.strictEqual(dup.hash, 'abcdef1234');
    const tok = () => `vs_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const skip = await A.req('POST', '/api/admin/videos/import/commit', { importToken: tok(), fileName: 'dup.pdf', ...scope, rows: [row] });
    assert.strictEqual(skip.json.data.rows[0].result, 'SKIPPED'); assert.strictEqual(video(ctx.importedUnlisted).vimeoHash, 'abcdef1234', 'default skip keeps the working link');
    const noConfirm = await A.req('POST', '/api/admin/videos/import/commit', { importToken: tok(), fileName: 'dup.pdf', ...scope, rows: [{ ...row, action: 'update', updateVideoId: dup.videoId, expectedUpdatedAt: dup.updatedAt }] });
    assert.strictEqual(noConfirm.json.data.rows[0].result, 'FAILED'); assert.strictEqual(video(ctx.importedUnlisted).vimeoHash, 'abcdef1234');
    const ok = await A.req('POST', '/api/admin/videos/import/commit', { importToken: tok(), fileName: 'dup.pdf', ...scope, rows: [{ ...row, action: 'update', updateVideoId: dup.videoId, confirmUpdate: true, expectedUpdatedAt: dup.updatedAt }] });
    assert.strictEqual(ok.json.data.rows[0].result, 'UPDATED', ok.text);
    assert.deepStrictEqual(ok.json.data.rows[0].changes.playbackUrl, { from: `https://player.vimeo.com/video/${rid(7)}?h=abcdef1234`, to: `https://player.vimeo.com/video/${rid(7)}?h=1234abcdef` });
    assert.strictEqual(video(ctx.importedUnlisted).vimeoHash, '1234abcdef');
    // A row WITHOUT a hash never removes the stored one.
    const pv2 = await A.req('POST', '/api/admin/videos/import/preview', { ...scope, rows: [{ ...row, url: `https://vimeo.com/${rid(7)}`, title: `${TAG} renamed again` }] });
    const d2 = pv2.json.data.rows[0].duplicates[0];
    const keep = await A.req('POST', '/api/admin/videos/import/commit', { importToken: tok(), fileName: 'dup.pdf', ...scope, rows: [{ ...row, url: `https://vimeo.com/${rid(7)}`, title: `${TAG} renamed again`, action: 'update', updateVideoId: d2.videoId, confirmUpdate: true, expectedUpdatedAt: d2.updatedAt }] });
    assert.strictEqual(keep.json.data.rows[0].result, 'UPDATED'); assert.ok(!keep.json.data.rows[0].changes.playbackUrl);
    assert.strictEqual(video(ctx.importedUnlisted).vimeoHash, '1234abcdef', 'stored hash kept');
  });

  await step('P9', 'previously saved records play without re-entry and are not rewritten (compatibility layer)', async () => {
    // Records written before this change: hash only inside videoUrl (earlier PDF imports), or only a numeric id.
    // On a fresh environment every record was written by the new code, so the suite seeds two records in
    // the exact pre-change shape (no vimeoHash / sourceUrl fields) directly into the ISOLATED store
    // (guarded above: registered environment outside the repository; the server reads it from disk).
    const legacyOf = () => readStore('videos').filter((v) => !('vimeoHash' in v) && !('sourceUrl' in v) && String(v.provider || 'VIMEO').toUpperCase() === 'VIMEO' && Number(v.courseId) === 2 && v.status === 'Published');
    const hasHashUrl = (v) => /vimeo\.com\/\d+\/[0-9a-f]{6,}/i.test(String(v.videoUrl || ''));
    const isPlain = (v) => !v.videoUrl || /^https:\/\/vimeo\.com\/\d+$/.test(v.videoUrl);
    if (!legacyOf().some(hasHashUrl) || !legacyOf().some(isPlain)) {
      const file = storeFile('videos');
      const all = JSON.parse(fs.readFileSync(file, 'utf8'));
      const template = all.find((v) => Number(v.id) === Number(ctx.publicVideo));
      assert.ok(template, 'suite video available as a template');
      let next = Math.max(...all.map((v) => Number(v.id) || 0)) + 1;
      const now = new Date().toISOString();
      const mk = (title, vimeoId, videoUrl) => {
        const r = { ...template, id: next++, title: `${TAG} ${title}`, providerVideoId: vimeoId, vimeoVideoId: vimeoId, createdAt: now, updatedAt: now };
        delete r.vimeoHash; delete r.sourceUrl;
        if (videoUrl) r.videoUrl = videoUrl; else delete r.videoUrl;
        return r;
      };
      all.push(mk('legacy import with hash in videoUrl', rid(90), `https://vimeo.com/${rid(90)}/9f8e7d6c5b`), mk('legacy numeric-id only', rid(91), null));
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(all, null, 2)); fs.renameSync(tmp, file);
    }
    const legacy = legacyOf();
    const withHash = legacy.find(hasHashUrl);
    const plain = legacy.find(isPlain);
    assert.ok(withHash && plain, 'legacy fixtures present (earlier import suite records)');
    const before = [JSON.stringify(video(withHash.id)), JSON.stringify(video(plain.id))];
    const h = String(withHash.videoUrl).match(/vimeo\.com\/(\d+)\/([0-9a-f]+)/i);
    const p1 = await playback(S, withHash.id);
    assert.strictEqual(p1.status, 200, p1.text);
    assert.strictEqual(p1.json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${h[1]}?h=${h[2]}`);
    const p2 = await playback(S, plain.id);
    assert.strictEqual(p2.json.data.playbackConfig.embedUrl, `https://player.vimeo.com/video/${plain.vimeoVideoId}`);
    assert.deepStrictEqual([JSON.stringify(video(withHash.id)), JSON.stringify(video(plain.id))], before, 'records unchanged by playback');
  });

  await step('P10', 'topic mapping: each video is served under its own topic / chapter in the classroom', async () => {
    const cls = await S.req('GET', '/api/student/classroom/2');
    assert.strictEqual(cls.status, 200, cls.text);
    const chapters = JSON.stringify(cls.json.data);
    for (const id of [ctx.publicVideo, ctx.unlisted, ctx.importedUnlisted]) assert.ok(chapters.includes(`"id":${id},`), `video ${id} listed`);
    for (const id of [ctx.publicVideo, ctx.unlisted, ctx.importedUnlisted]) {
      const v = video(id); assert.strictEqual(Number(v.topicId), ctx.topicId); assert.strictEqual(Number(v.chapterId), ctx.chapterId);
    }
  });

  await step('P11', 'entitlement: student without Course 2 is refused the playback config; anonymous 401', async () => {
    const r = await playback(N, ctx.unlisted);
    assert.ok([401, 403].includes(r.status), `no-course student: ${r.status}`);
    assert.ok(!r.text.includes('player.vimeo.com'), 'no embed URL leaked');
    assert.strictEqual((await playback(anon, ctx.unlisted)).status, 401);
  });

  await step('P12', 'refresh / reopen: a new session gets the same playback URL', async () => {
    const S2 = new Session('student (second browser)'); await S2.login(creds.student);
    const a = (await playback(S, ctx.unlisted)).json.data.playbackConfig.embedUrl;
    const b = (await playback(S2, ctx.unlisted)).json.data.playbackConfig.embedUrl;
    assert.strictEqual(a, b);
  });

  await step('P13', 'admin Vimeo check (real Vimeo oEmbed): sample EMBEDDABLE, unknown id flagged; records untouched; students refused', async () => {
    const bogus = await create(`https://vimeo.com/${rid(13)}`, { title: 'not on vimeo' });
    const ids = [ctx.sampleVideo, bogus.json.data.id, ctx.unlisted];
    const snap = ids.map((id) => JSON.stringify(video(id)));
    const r = await A.req('POST', '/api/admin/videos/vimeo-check', { videoIds: ids });
    assert.strictEqual(r.status, 200, r.text);
    const by = Object.fromEntries(r.json.data.map((x) => [x.videoId, x]));
    assert.strictEqual(by[ctx.sampleVideo].status, 'EMBEDDABLE', JSON.stringify(by[ctx.sampleVideo]));
    assert.strictEqual(by[ctx.sampleVideo].needsReview, false);
    assert.strictEqual(by[bogus.json.data.id].status, 'HASH_REQUIRED_OR_NOT_FOUND'); assert.strictEqual(by[bogus.json.data.id].needsReview, true);
    assert.strictEqual(by[ctx.unlisted].status, 'NOT_FOUND', 'made-up hash on a made-up id');
    assert.deepStrictEqual(ids.map((id) => JSON.stringify(video(id))), snap, 'video records unchanged by the check');
    const stored = (await A.req('GET', '/api/admin/videos/vimeo-check')).json.data;
    assert.strictEqual(stored[String(ctx.sampleVideo)].status, 'EMBEDDABLE');
    assert.strictEqual((await S.req('POST', '/api/admin/videos/vimeo-check', {})).status, 403);
    assert.strictEqual((await anon.req('GET', '/api/admin/videos/vimeo-check')).status, 401);
  });

  await step('P14', 'videos that existed before the suite are unchanged', async () => {
    const now = new Map(readStore('videos').map((v) => [v.id, JSON.stringify(v)]));
    for (const [id, json] of ctx.videosBefore) assert.strictEqual(now.get(id), json, `video #${id} changed`);
  });

  const failed = results.filter((r) => r[1] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
