#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.18: configurable, server-verified video completion
//
//   A  policy configuration: defaults, production fraction disabled until approved, overrides
//   B  completion boundary: required seconds for long / short / undated videos; watched = required-1
//      refused, watched = required accepted
//   C  playback accounting: natural play credited; seek forward, pause, replay, network gap,
//      duplicate reports earn nothing; duration change re-evaluated
//   D  routes (real handlers): opening never completes; reports before opening refused; completion
//      after verified coverage; duplicate completion idempotent; IDOR / non-enrolled refused
//   E  persistence: the ledger survives a database close / reopen (restart); historical COMPLETED
//      progress is preserved and not re-evaluated
// Real route handlers (jiti); isolated SQLite / PGlite / JSON store in a temp directory.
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
  for (const f of fs.readdirSync(dir).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p)); }
  return h.digest('hex');
}

if (!process.argv.includes('--main')) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-videocompl-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, VCP_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.VCP_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.writeFileSync(path.join(store, 'test-attempts.json'), '[]');
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'vcp-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;
for (const k of ['VIDEO_COMPLETION_MIN_SECONDS', 'VIDEO_COMPLETION_MIN_FRACTION', 'VIDEO_COMPLETION_FRACTION_ENFORCED']) delete process.env[k];

{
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

(async () => {
  const P = await load('@/lib/learning/video-policy');
  const W = await load('@/lib/learning/video-watch');
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb, closeCommerceDb } = await load('@/lib/commerce/db');
  const { checkContentInCourse } = await load('@/lib/learning/content-binding');
  const R = {
    play: await load('@/app/api/student/classroom/[courseId]/video/[videoId]/route'),
    watch: await load('@/app/api/student/progress/video-watch/route'),
    progress: await load('@/app/api/student/progress/content/route'),
  };

  console.log('\nA. Policy configuration');
  await test('defaults: 30 s, 80 %, fraction enforced outside production', async () => {
    const p = P.videoCompletionPolicy({ NODE_ENV: 'test' });
    assert(p.minSeconds === 30 && p.minFraction === 0.8 && p.fractionEnforced === true && p.source === 'default', JSON.stringify(p));
  });
  await test('production: fraction NOT enforced until approved (baseline only); explicit approval enables it', async () => {
    assert(P.videoCompletionPolicy({ NODE_ENV: 'production' }).fractionEnforced === false, 'prod default');
    assert(P.videoCompletionPolicy({ NODE_ENV: 'production', VIDEO_COMPLETION_FRACTION_ENFORCED: 'true' }).fractionEnforced === true, 'approved');
  });
  await test('overrides are range-checked (invalid values fall back to defaults)', async () => {
    const p = P.videoCompletionPolicy({ VIDEO_COMPLETION_MIN_SECONDS: '45', VIDEO_COMPLETION_MIN_FRACTION: '0.9' });
    const bad = P.videoCompletionPolicy({ VIDEO_COMPLETION_MIN_SECONDS: '-5', VIDEO_COMPLETION_MIN_FRACTION: '7' });
    assert(p.minSeconds === 45 && p.minFraction === 0.9 && bad.minSeconds === 30 && bad.minFraction === 0.8, JSON.stringify([p, bad]));
  });

  console.log('\nB. Completion boundary');
  const enforced = P.videoCompletionPolicy({ NODE_ENV: 'test' });
  const baseline = P.videoCompletionPolicy({ NODE_ENV: 'production' });
  await test('required seconds: 40-min video 1920 s (80 %) / 30 s baseline; 20-s video 20 s; undated 30 s', async () => {
    assert(P.requiredSeconds(2400, enforced) === 1920 && P.requiredSeconds(2400, baseline) === 30, 'long');
    assert(P.requiredSeconds(20, enforced) === 20 && P.requiredSeconds(20, baseline) === 20, 'short');
    assert(P.requiredSeconds(0, enforced) === 30 && P.requiredSeconds(0, baseline) === 30, 'undated');
  });
  await test('watched = required - 1 refused; watched = required accepted (exact boundary)', async () => {
    const mk = (s) => ({ ...P.emptyLedger(), intervals: [[0, s]] });
    assert(!P.evaluateCompletion(mk(1919), 2400, enforced).eligible && P.evaluateCompletion(mk(1920), 2400, enforced).eligible, '80 % boundary');
    assert(!P.evaluateCompletion(mk(29), 2400, baseline).eligible && P.evaluateCompletion(mk(30), 2400, baseline).eligible, '30 s boundary');
    assert(!P.evaluateCompletion(null, 2400, enforced).eligible, 'no ledger');
  });

  console.log('\nC. Playback accounting');
  const t0 = Date.parse('2026-12-05T10:00:00Z');
  const run = (steps) => { let l = P.emptyLedger(); const kinds = []; for (const [pos, sec] of steps) { const r = P.applyPositionReport(l, pos, t0 + sec * 1000); l = r.ledger; kinds.push(r.kind); } return { l, kinds }; };
  await test('natural playback is credited (10 s reports over 60 s -> 60 s)', async () => {
    const { l } = run([[0, 0], [10, 10], [20, 20], [30, 30], [40, 40], [50, 50], [60, 60]]);
    assert(P.coveredSeconds(l.intervals) === 60, String(P.coveredSeconds(l.intervals)));
  });
  await test('seeking forward earns nothing beyond real time', async () => {
    const { l, kinds } = run([[0, 0], [10, 10], [1500, 20], [1510, 30]]);
    assert(P.coveredSeconds(l.intervals) === 20 && kinds.includes('SEEK') && l.seeks === 1, JSON.stringify([P.coveredSeconds(l.intervals), kinds]));
  });
  await test('pausing earns nothing and is not written (unchanged report)', async () => {
    let l = run([[0, 0], [10, 10]]).l;
    const r = P.applyPositionReport(l, 10, t0 + 40_000);
    assert(r.kind === 'PAUSED' && r.changed === false && r.credited === 0, JSON.stringify(r).slice(0, 120));
  });
  await test('replaying the same part is never counted twice', async () => {
    const { l } = run([[0, 0], [10, 10], [20, 20], [0, 25], [10, 35], [20, 45]]);
    assert(P.coveredSeconds(l.intervals) === 20, String(P.coveredSeconds(l.intervals)));
  });
  await test('a network gap (> 60 s) earns nothing and resynchronises', async () => {
    const { l, kinds } = run([[0, 0], [10, 10], [100, 200], [110, 210]]);
    assert(P.coveredSeconds(l.intervals) === 20 && kinds.includes('GAP'), JSON.stringify([P.coveredSeconds(l.intervals), kinds]));
  });
  await test('duplicate reports change nothing', async () => {
    const a = run([[0, 0], [10, 10]]).l;
    const r = P.applyPositionReport(a, 10, t0 + 10_000);
    assert(!r.changed && P.coveredSeconds(r.ledger.intervals) === 10, 'dup');
  });
  await test('duration change: coverage is clipped to the current duration and re-evaluated', async () => {
    const l = { ...P.emptyLedger(), intervals: [[0, 1000]] };
    assert(P.evaluateCompletion(l, 1200, enforced).eligible === true, 'longer video completes'); // 960 required
    assert(P.evaluateCompletion(l, 3000, enforced).eligible === false, 'duration raised to 50 min re-evaluates');
    assert(P.evaluateCompletion({ ...P.emptyLedger(), intervals: [[0, 5000]] }, 600, enforced).watchedSeconds === 600, 'clipped');
  });

  console.log('\nD. Routes');
  const pw = await hashPassword('VideoCompletion-Test-2026x');
  const stamp = Date.now().toString(36);
  const mk = (n) => AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
  const U = { s: mk('viewer'), out: mk('outsider'), hist: mk('historical') };
  const tok = {};
  for (const [k, u] of Object.entries(U)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
  const db = await getCommerceDb();
  for (const u of [U.s, U.hist]) {
    await db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata) VALUES (NULL, $1, '1', 'UNVERIFIED_HISTORICAL', 'LEGACY_MIGRATION', 'ACTIVE', '{"sandboxFixture":true}'::jsonb)`, [u.id]);
  }
  const call = async (handler, url, { method = 'GET', body, token, params } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), params ? { params: Promise.resolve(params) } : undefined);
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const VIDEO = 4;
  const binding = checkContentInCourse('VIDEO', String(VIDEO), 1);
  const complete = (who) => call(R.progress.POST, '/api/student/progress/content', { method: 'POST', token: tok[who], body: { courseId: 1, contentType: 'VIDEO', contentIdentifier: String(VIDEO), status: 'COMPLETED' } });
  const report = (who, pos) => call(R.watch.POST, '/api/student/progress/video-watch', { method: 'POST', token: tok[who], body: { courseId: 1, videoId: String(VIDEO), positionSeconds: pos } });

  await test('position reports before the video is opened are refused (409 VIDEO_NOT_STARTED)', async () => {
    assert(binding.ok && binding.durationSeconds === 2400, 'fixture binding ' + JSON.stringify(binding).slice(0, 120));
    const r = await report('s', 5);
    assert(r.status === 409 && r.body.code === 'VIDEO_NOT_STARTED', `${r.status} ${r.text.slice(0, 160)}`);
  });
  await test('opening a video never completes it (completion right after opening -> 409 COMPLETION_TOO_EARLY)', async () => {
    const o = await call(R.play.GET, `/api/student/classroom/1/video/${VIDEO}`, { token: tok.s, params: { courseId: '1', videoId: String(VIDEO) } });
    assert(o.status === 200, `open ${o.status} ${o.text.slice(0, 160)}`);
    const c = await complete('s');
    assert(c.status === 409 && c.body.code === 'COMPLETION_TOO_EARLY' && c.body.requiredSeconds === 1920, `${c.status} ${c.text.slice(0, 200)}`);
  });
  await test('seeking to the end through the API earns nothing; completion still refused', async () => {
    await report('s', 0); await report('s', 2390);
    const c = await complete('s');
    assert(c.status === 409 && c.body.watchedSeconds < 30, `${c.status} ${c.text.slice(0, 200)}`);
  });
  await test('verified coverage (simulated 10-s reports over 1920 s of real time) -> completion 200; duplicate completion idempotent', async () => {
    const start = Date.now();
    for (let s = 0; s <= 1920; s += 10) await W.recordWatchReport({ userId: U.s.id, courseId: 1, video: binding.item, durationSeconds: binding.durationSeconds, positionSeconds: s, nowMs: start + 60_000 + s * 1000 });
    const ev = await W.evaluateVideoCompletion(U.s.id, binding.item, binding.durationSeconds);
    assert(ev.eligible && ev.watchedSeconds >= 1920, JSON.stringify(ev).slice(0, 160));
    const c1 = await complete('s'); const c2 = await complete('s');
    assert(c1.status === 200 && c2.status === 200 && c2.body.data?.record?.status === 'COMPLETED', `${c1.status} ${c2.status} ${c2.text.slice(0, 160)}`);
  });
  await test('a non-enrolled student cannot report or complete (403)', async () => {
    assert((await report('out', 10)).status === 403 && (await complete('out')).status === 403, 'outsider');
  });
  await test('watch-ledger rows are excluded from the student activity feed', async () => {
    const n = (await db.query(`SELECT COUNT(*)::int c FROM learning.student_learning_events WHERE user_id = $1 AND metadata->>'kind' = 'WATCH_LEDGER'`, [U.s.id])).rows[0].c;
    const { LearningProgressService } = await load('@/lib/learning/progress-service');
    const feed = await LearningProgressService.getLearningEvents ? await LearningProgressService.getLearningEvents(U.s.id) : [];
    assert(n === 1 && !(feed || []).some((e) => e.idempotencyKey && String(e.idempotencyKey).startsWith('vwatch:')), `ledger rows ${n}`);
  });

  console.log('\nE. Persistence and history');
  await test('historical COMPLETED progress is preserved (never re-evaluated by the new rule)', async () => {
    await db.query(`INSERT INTO learning.student_content_progress (user_id, course_id, content_type, content_identifier, status, completed_at) VALUES ($1, 1, 'VIDEO', $2, 'COMPLETED', NOW() - INTERVAL '30 days')`, [U.hist.id, String(VIDEO)]);
    const c = await complete('hist');
    const row = (await db.query(`SELECT status FROM learning.student_content_progress WHERE user_id = $1 AND content_identifier = $2`, [U.hist.id, String(VIDEO)])).rows[0];
    assert(c.status === 200 && row.status === 'COMPLETED', `${c.status} ${row && row.status}`);
  });
  await test('the watch ledger survives a database close and reopen (restart)', async () => {
    const before = await W.getWatchLedger(U.s.id, VIDEO);
    await closeCommerceDb();
    const after = await W.getWatchLedger(U.s.id, VIDEO);
    assert(before && after && JSON.stringify(before.intervals) === JSON.stringify(after.intervals), 'ledger lost');
  });

  console.log(`\nPhase 3.18 video completion: ${passed} passed, ${failed} failed`);
  try { await closeCommerceDb(); } catch {}
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
