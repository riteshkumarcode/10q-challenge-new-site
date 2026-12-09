#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.14: exam heartbeat, exact resume and concurrent-session control
//
//   A  resume after refresh / browser close: answers, review flags, visited, position, server time
//   B  heartbeat validation: session id, sequence (duplicate / replay), clientSentAt window,
//      no unnecessary writes
//   C  multiple tabs / devices: conflict, explicit takeover, superseded tab refused for heartbeat,
//      answers and submit; silent (closed) session replaced after the stale window
//   D  network interruption: sequence gaps accepted, queued old events refused, retries idempotent
//   E  deadline: never extended by refresh, heartbeat, takeover or reconnection
//   F  expired attempt: auto-finalised (TIMEOUT); heartbeat / answers refused
//   G  duplicate answers and duplicate / concurrent final submissions; concurrent starts
//   H  IDOR: another student (integer id) and a UUID mismatch are refused
// Real route handlers (jiti); isolated SQLite / PGlite / JSON store in a temp directory.
// The repository's data folders are hashed before and after and must be byte-identical.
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-examsession-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, EXS_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.EXS_TEST_PARENT;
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
  JWT_SECRET: 'exs-test-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;

// Sandbox fixture (temp copy only): paper 1 made free in the sandbox so no purchase is needed
// (5 questions, 180 minutes). Purchase enforcement itself is covered by the purchase suite.
const FREE = 1;
{
  const tf = path.join(store, 'test-series.json');
  const ts = JSON.parse(fs.readFileSync(tf, 'utf8'));
  const p = ts.find((x) => x.id === FREE); p.price = 0; p.status = 'Published'; delete p.endDate; delete p.startDate; delete p.maxAttempts;
  fs.writeFileSync(tf, JSON.stringify(ts, null, 2));
}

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
const attemptsFile = path.join(store, 'test-attempts.json');
const fileHash = () => crypto.createHash('sha256').update(fs.readFileSync(attemptsFile)).digest('hex');

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const exam = await load('@/lib/exam/session');
  const store_ = await load('@/lib/db/test-attempts');
  const R = {
    start: await load('@/app/api/student/tests/[paperId]/start/route'),
    questions: await load('@/app/api/student/tests/attempts/[attemptId]/questions/route'),
    answers: await load('@/app/api/student/tests/attempts/[attemptId]/answers/route'),
    submit: await load('@/app/api/student/tests/attempts/[attemptId]/submit/route'),
    heartbeat: await load('@/app/api/student/tests/attempts/[attemptId]/heartbeat/route'),
    resume: await load('@/app/api/student/tests/attempts/[attemptId]/resume/route'),
  };
  const pw = await hashPassword('ExamSession-Test-2026x');
  const stamp = Date.now().toString(36);
  const mk = (n) => AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pw, role: 'STUDENT', isActive: true });
  const U = { a: mk('a'), other: mk('other'), exp: mk('exp'), dup: mk('dup') };
  const tok = {};
  for (const [k, u] of Object.entries(U)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;

  const call = async (handler, url, { method = 'GET', body, token, params, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), params ? { params: Promise.resolve(params) } : undefined);
    const text = await res.text(); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const start = (who) => call(R.start.POST, `/api/student/tests/${FREE}/start`, { method: 'POST', token: tok[who], params: { paperId: String(FREE) } });
  const hb = (who, id, b) => call(R.heartbeat.POST, `/api/student/tests/attempts/${id}/heartbeat`, { method: 'POST', token: tok[who], params: { attemptId: id }, body: b });
  const resume = (who, id) => call(R.resume.GET, `/api/student/tests/attempts/${id}/resume`, { token: tok[who], params: { attemptId: id } });
  const save = (who, id, b, sid) => call(R.answers.POST, `/api/student/tests/attempts/${id}/answers`, { method: 'POST', token: tok[who], params: { attemptId: id }, body: b, headers: sid ? { 'x-exam-session': sid } : {} });
  const submit = (who, id, sid) => call(R.submit.POST, `/api/student/tests/attempts/${id}/submit`, { method: 'POST', token: tok[who], params: { attemptId: id }, body: {}, headers: sid ? { 'x-exam-session': sid } : {} });
  const nowIso = () => new Date().toISOString();
  const S1 = crypto.randomUUID(), S2 = crypto.randomUUID(), S3 = crypto.randomUUID();

  const st = await start('a');
  const attemptId = st.body.data?.attempt?.id || st.body.attempt?.id || st.body.data?.id;
  const rec0 = store_.getAttemptById(attemptId);
  const deadline = rec0 && rec0.expiresAt;
  const qids = Object.values(rec0.questionSnapshots || {}).sort((x, y) => x.questionNumber - y.questionNumber);
  console.log(`\nAttempt ${attemptId} on paper ${FREE}: ${qids.length} questions, deadline ${deadline}`);

  console.log('\nA. Resume after refresh / browser close');
  await test('fresh resume: no position, server time, remainingSeconds from the fixed deadline', async () => {
    assert([200, 201].includes(st.status) && attemptId && qids.length >= 2, `start ${st.status} ${st.text.slice(0, 200)}`);
    const r = await resume('a', attemptId);
    const exp = Math.floor((Date.parse(deadline) - Date.parse(r.body.data.serverNow)) / 1000);
    assert(r.status === 200 && r.body.data.position === null && r.body.data.expiresAt === deadline && Math.abs(r.body.data.remainingSeconds - exp) <= 1, r.text.slice(0, 300));
  });
  await test('answers + mark-for-review + position are restored exactly after a refresh', async () => {
    assert((await hb('a', attemptId, { sessionId: S1, seq: 1, clientSentAt: nowIso() })).body.data.event === 'CLAIMED', 'claim');
    const q1 = qids[0], q2 = qids[1];
    const a1 = await save('a', attemptId, { questionId: q1.id, questionType: q1.questionType, selectedOption: q1.questionType === 'objective' ? 'B' : null, numericalValue: q1.questionType === 'numerical' ? '4' : null, isMarkedForReview: true }, S1);
    assert(a1.status === 200, `save ${a1.status} ${a1.text.slice(0, 200)}`);
    const p = await hb('a', attemptId, { sessionId: S1, seq: 2, clientSentAt: nowIso(), position: { questionId: q2.id } });
    assert(p.status === 200 && p.body.data.persisted === true, 'position persisted');
    // "refresh": a brand-new client reads resume
    const r = (await resume('a', attemptId)).body.data;
    const resp = r.responses.find((x) => x.questionId === q1.id);
    assert(r.position.questionId === q2.id && r.position.sectionId === Number(q2.subjectId) && r.position.questionIndex === q2.questionNumber - 1, 'position ' + JSON.stringify(r.position));
    assert(resp && resp.isMarkedForReview === true && (resp.selectedOption === 'B' || resp.numericalValue === '4') && r.markedForReview.includes(q1.id), 'answer ' + JSON.stringify(resp));
    assert(r.visitedQuestionIds.includes(q2.id) && r.lastSavedAt === resp.updatedAt, 'visited / lastSavedAt');
  });
  await test('resume of a closed browser (no heartbeat for a while) still restores everything', async () => {
    const r = (await resume('a', attemptId)).body.data;
    assert(r.status === 'IN_PROGRESS' && r.responses.length === 1 && r.position && r.session && r.session.lastHeartbeatAt, JSON.stringify(r).slice(0, 300));
  });

  console.log('\nB. Heartbeat validation');
  await test('invalid session id / sequence / timestamp refused (400)', async () => {
    for (const b of [{ sessionId: 'tab-1', seq: 3 }, { sessionId: S1, seq: 0 }, { sessionId: S1, seq: 1.5 }, { sessionId: S1, seq: 3, clientSentAt: 'yesterday' }]) {
      const r = await hb('a', attemptId, b);
      assert(r.status === 400, `${JSON.stringify(b)} -> ${r.status}`);
    }
    const fut = await hb('a', attemptId, { sessionId: S1, seq: 3, clientSentAt: new Date(Date.now() + 10 * 60_000).toISOString() });
    assert(fut.status === 400 && fut.body.code === 'CLOCK_SKEW', `future ${fut.status}`);
  });
  await test('stale event (sent > 2 min ago, e.g. queued while offline) refused 409 STALE_EVENT', async () => {
    const r = await hb('a', attemptId, { sessionId: S1, seq: 3, clientSentAt: new Date(Date.now() - 3 * 60_000).toISOString() });
    assert(r.status === 409 && r.body.code === 'STALE_EVENT', `${r.status} ${r.text}`);
  });
  await test('repeated seq is an idempotent no-op; lower seq (replay) refused', async () => {
    const h0 = fileHash();
    const d = await hb('a', attemptId, { sessionId: S1, seq: 2, clientSentAt: nowIso(), position: { questionId: qids[0].id } });
    assert(d.status === 200 && d.body.data.event === 'DUPLICATE' && d.body.data.persisted === false && fileHash() === h0, 'duplicate wrote or moved position');
    const r = await hb('a', attemptId, { sessionId: S1, seq: 1, clientSentAt: nowIso() });
    assert(r.status === 409 && r.body.code === 'STALE_EVENT', `replay ${r.status}`);
  });
  await test('routine heartbeat with an unchanged position does not write the store', async () => {
    const h0 = fileHash();
    const r = await hb('a', attemptId, { sessionId: S1, seq: 3, clientSentAt: nowIso(), position: { questionId: qids[1].id } });
    assert(r.status === 200 && r.body.data.persisted === false && fileHash() === h0, 'unexpected write');
  });
  await test('position must belong to the attempt and match its section', async () => {
    assert((await hb('a', attemptId, { sessionId: S1, seq: 4, position: { questionId: 999999 } })).status === 400, 'foreign question');
    assert((await hb('a', attemptId, { sessionId: S1, seq: 5, position: { questionId: qids[0].id, sectionId: Number(qids[0].subjectId) + 1000 } })).status === 400, 'wrong section');
  });

  console.log('\nC. Multiple tabs / devices');
  await test('second tab while the first is live -> 409 SESSION_CONFLICT; its answers are refused too', async () => {
    const r = await hb('a', attemptId, { sessionId: S2, seq: 1, clientSentAt: nowIso() });
    assert(r.status === 409 && r.body.code === 'SESSION_CONFLICT', `${r.status}`);
    const s = await save('a', attemptId, { questionId: qids[1].id, questionType: qids[1].questionType, selectedOption: 'A', numericalValue: '1' }, S2);
    assert(s.status === 409 && s.body.code === 'SESSION_CONFLICT', `save ${s.status}`);
  });
  await test('explicit takeover moves the exam to the new tab; the old tab is superseded (heartbeat, answers, submit)', async () => {
    const t = await hb('a', attemptId, { sessionId: S2, seq: 2, clientSentAt: nowIso(), takeover: true });
    assert(t.status === 200 && t.body.data.event === 'TAKEN_OVER', `takeover ${t.status}`);
    const h = await hb('a', attemptId, { sessionId: S1, seq: 10, clientSentAt: nowIso() });
    assert(h.status === 409 && h.body.code === 'SESSION_SUPERSEDED', `old hb ${h.status}`);
    const s = await save('a', attemptId, { questionId: qids[1].id, questionType: qids[1].questionType, selectedOption: 'A', numericalValue: '1' }, S1);
    assert(s.status === 409 && s.body.code === 'SESSION_SUPERSEDED', `old save ${s.status}`);
    const sub = await submit('a', attemptId, S1);
    assert(sub.status === 409, `old submit ${sub.status}`);
    assert(store_.getAttemptById(attemptId).status === 'IN_PROGRESS', 'superseded tab submitted the exam');
  });
  await test('a silent (closed) session is replaced after the stale window without takeover', async () => {
    const later = Date.now() + exam.SESSION_STALE_MS + 1000;
    const r = await exam.recordHeartbeat({ userId: U.a.id }, { attemptId, sessionId: S3, seq: 1 }, later);
    assert(r.ok && r.data.event === 'REPLACED_STALE', JSON.stringify(r).slice(0, 200));
  });

  console.log('\nD. Network interruption');
  await test('after reconnecting, a sequence gap is accepted; the deadline is unchanged', async () => {
    const r = await exam.recordHeartbeat({ userId: U.a.id }, { attemptId, sessionId: S3, seq: 57 }, Date.now() + exam.SESSION_STALE_MS + 2000);
    assert(r.ok && r.data.expiresAt === deadline, JSON.stringify(r).slice(0, 200));
  });
  await test('retried answer save (same payload, stale clientVersion) keeps the newer response', async () => {
    const q = qids[1];
    const v1 = await save('a', attemptId, { questionId: q.id, questionType: q.questionType, selectedOption: q.questionType === 'objective' ? 'C' : null, numericalValue: q.questionType === 'numerical' ? '7' : null }, S3);
    const v2 = await save('a', attemptId, { questionId: q.id, questionType: q.questionType, selectedOption: q.questionType === 'objective' ? 'D' : null, numericalValue: q.questionType === 'numerical' ? '8' : null }, S3);
    const stale = await save('a', attemptId, { questionId: q.id, questionType: q.questionType, selectedOption: q.questionType === 'objective' ? 'C' : null, numericalValue: q.questionType === 'numerical' ? '7' : null, clientVersion: 1 }, S3);
    assert(v1.status === 200 && v2.status === 200 && stale.status === 200 && stale.body.response.version === 2 && ['D', '8'].includes(stale.body.response.selectedOption || stale.body.response.numericalValue), JSON.stringify(stale.body).slice(0, 200));
  });

  console.log('\nE. Deadline never extended');
  await test('after refreshes, heartbeats, takeover and reconnection expiresAt equals the original', async () => {
    assert(store_.getAttemptById(attemptId).expiresAt === deadline && (await resume('a', attemptId)).body.data.expiresAt === deadline, 'deadline moved');
  });

  console.log('\nG. Duplicate / concurrent submissions and starts');
  await test('3 concurrent final submissions -> one evaluation, identical results', async () => {
    const rs = await Promise.all([submit('a', attemptId, S3), submit('a', attemptId, S3), submit('a', attemptId, S3)]);
    const scores = new Set(rs.map((r) => JSON.stringify([r.body.result?.finalScore, r.body.result?.submittedAt])));
    assert(rs.every((r) => r.status === 200) && scores.size === 1, rs.map((r) => r.status).join(','));
  });
  await test('after submission: heartbeat 410 ATTEMPT_SUBMITTED, answers refused, resume shows COMPLETED', async () => {
    const h = await hb('a', attemptId, { sessionId: S3, seq: 60, clientSentAt: nowIso() });
    const s = await save('a', attemptId, { questionId: qids[0].id, questionType: qids[0].questionType, selectedOption: 'A', numericalValue: '1' }, S3);
    const r = await resume('a', attemptId);
    assert(h.status === 410 && h.body.code === 'ATTEMPT_SUBMITTED' && s.status === 403 && r.body.data.status === 'COMPLETED', `${h.status} ${s.status} ${r.body.data && r.body.data.status}`);
  });
  await test('5 concurrent starts by one student -> exactly one active attempt', async () => {
    const rs = await Promise.all(Array.from({ length: 5 }, () => start('dup')));
    const ids = new Set(rs.map((r) => r.body.data?.attempt?.id || r.body.attempt?.id || r.body.data?.id));
    const active = store_.readTestAttemptsFromDb().filter((x) => x.studentId === U.dup.id && x.status === 'IN_PROGRESS');
    assert(ids.size === 1 && active.length === 1, `${ids.size} ids, ${active.length} active`);
  });

  console.log('\nF. Expired attempt');
  await test('expired attempt is auto-finalised (TIMEOUT); heartbeat 410; answers refused', async () => {
    const e = await start('exp');
    const id = e.body.data?.attempt?.id || e.body.attempt?.id || e.body.data?.id;
    const all = store_.readTestAttemptsFromDb();
    const rec = all.find((x) => x.id === id);
    rec.expiresAt = new Date(Date.now() - 1000).toISOString();
    store_.writeTestAttemptsToDb(all);
    const h = await hb('exp', id, { sessionId: crypto.randomUUID(), seq: 1, clientSentAt: nowIso() });
    const after = store_.getAttemptById(id);
    const s = await save('exp', id, { questionId: qids[0].id, questionType: qids[0].questionType, selectedOption: 'A', numericalValue: '1' });
    assert(h.status === 410 && after.status === 'COMPLETED' && after.submissionReason === 'TIMEOUT' && s.status === 403, `${h.status} ${after.status} ${after.submissionReason} ${s.status}`);
  });

  console.log('\nH. IDOR');
  await test("another student cannot heartbeat, resume, answer or submit someone else's attempt (403)", async () => {
    const e = await start('exp'); // a fresh live attempt of student "exp"
    const id = e.body.data?.attempt?.id || e.body.attempt?.id || e.body.data?.id;
    const codes = [
      (await hb('other', id, { sessionId: crypto.randomUUID(), seq: 1 })).status,
      (await resume('other', id)).status,
      (await save('other', id, { questionId: qids[0].id, questionType: qids[0].questionType, selectedOption: 'A' })).status,
      (await submit('other', id)).status,
    ];
    assert(codes.every((c) => c === 403), codes.join(','));
    assert(store_.getAttemptById(id).status === 'IN_PROGRESS' && !store_.getAttemptById(id).examSession, 'state changed by intruder');
  });
  await test('permanent UUID mismatch is refused even when the integer id matches', async () => {
    const all = store_.readTestAttemptsFromDb();
    const rec = all.find((x) => x.studentId === U.exp.id && x.status === 'IN_PROGRESS');
    rec.studentUuid = '01900000-0000-7000-8000-000000000001';
    store_.writeTestAttemptsToDb(all);
    const r = await exam.recordHeartbeat({ userId: U.exp.id, publicId: '01900000-0000-7000-8000-000000000002' }, { attemptId: rec.id, sessionId: crypto.randomUUID(), seq: 1 });
    const ok = await exam.recordHeartbeat({ userId: U.exp.id, publicId: '01900000-0000-7000-8000-000000000001' }, { attemptId: rec.id, sessionId: crypto.randomUUID(), seq: 1 });
    assert(!r.ok && r.status === 403 && ok.ok, `${r.status} / ${ok.ok}`);
  });

  console.log(`\nPhase 3.14 exam session: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
