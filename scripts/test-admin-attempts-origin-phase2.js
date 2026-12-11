#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 2 final defect resolution
//   A. Admin test-attempt readers use the authoritative persistent store (DATA_STORE_DIR):
//      a real attempt created through the Student LMS routes is visible, consistent and private;
//      unavailable / malformed / missing stores are reported, never shown as empty and never
//      replaced by an app-folder decoy file.
//   B. Request-origin validation (10qchallenge.tech; the old .in/.com rejected, APP_URL / NEXT_PUBLIC_APP_URL, untrusted origins,
//      local + isolated environments, production-like configuration — no network calls).
// Real route handlers via jiti; isolated SQLite / PGlite / JSON store under the gitignored
// isolated_acceptance_env/suites/. Repository data folders must be byte-identical afterwards.
// ==============================================================================
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');
const suitesDir = path.join(repoRoot, 'isolated_acceptance_env', 'suites');

function hashDir(dir) {
  if (!fs.existsSync(dir)) return 'missing';
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p)); }
  return h.digest('hex');
}
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

if (!process.argv.includes('--main')) {
  fs.mkdirSync(suitesDir, { recursive: true });
  const parent = fs.mkdtempSync(path.join(suitesDir, 'attempts-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, ATTEMPT_TEST_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.ATTEMPT_TEST_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(suitesDir) + path.sep)) { console.error('[GUARD] sandbox parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(path.join(repoRoot, 'data'))) {
  const src = path.join(repoRoot, 'data', f);
  if (f.endsWith('.json') && fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(store, f));
}
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
// Fixture (Student LMS completion, documented): paid-test enforcement now requires a purchase
// entitlement to START a paid paper. This suite tests the admin attempt readers, not commerce, so the
// sandbox copy of paper #2 is made free. Commerce enforcement is covered by
// scripts/test-test-series-purchase-phase3.js. The repository's test-series.json is not touched.
{
  const tf = path.join(store, 'test-series.json');
  if (fs.existsSync(tf)) { const ts = JSON.parse(fs.readFileSync(tf, 'utf8')); for (const p of ts) if (Number(p.id) === 2) p.price = 0; fs.writeFileSync(tf, JSON.stringify(ts, null, 2)); }
}
process.chdir(work);
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'attempt-test-' + crypto.randomBytes(24).toString('hex'),
});
delete process.env.DATABASE_URL;
delete process.env.NEXT_PUBLIC_APP_URL;
delete process.env.APP_URL;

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
const PAPER = 2;

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { validateOrigin } = await load('@/lib/auth/serverAuth');
  const R = {
    adminList: await load('@/app/api/admin/attempted-tests/route'),
    adminDetail: await load('@/app/api/admin/attempted-tests/[id]/route'),
    students: await load('@/app/api/admin/students/route'),
    student: await load('@/app/api/admin/students/[id]/route'),
    start: await load('@/app/api/student/tests/[paperId]/start/route'),
    questions: await load('@/app/api/student/tests/attempts/[attemptId]/questions/route'),
    answers: await load('@/app/api/student/tests/attempts/[attemptId]/answers/route'),
    submit: await load('@/app/api/student/tests/attempts/[attemptId]/submit/route'),
    result: await load('@/app/api/student/tests/attempts/[attemptId]/result/route'),
    attempt: await load('@/app/api/student/tests/attempts/[attemptId]/route'),
  };
  const pw = await hashPassword('Attempt-Test-2026x');
  const stamp = Date.now().toString(36);
  const mk = (n, role, adminRole) => AuthDb.createUser({ fullName: n, email: `${n.toLowerCase().replace(/\s+/g, '-')}-${stamp}@test.invalid`, passwordHash: pw, role, adminRole, isActive: true });
  const users = { super: mk('Super', 'ADMIN', 'SUPER_ADMIN'), academic: mk('Academic', 'ADMIN', 'ACADEMIC_MANAGER'), support: mk('Support', 'ADMIN', 'STUDENT_SUPPORT'), content: mk('Content', 'ADMIN', 'CONTENT_MANAGER'), a: mk('Student A', 'STUDENT'), b: mk('Student B', 'STUDENT') };
  const tok = {};
  for (const [k, u] of Object.entries(users)) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 't')).token;
  const call = async (handler, url, { method = 'GET', body, token, params, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const res = params ? await handler(req, { params: Promise.resolve(params) }) : await handler(req);
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text };
  };
  const attemptsFile = () => [path.join(store, 'data', 'test-attempts.json'), path.join(store, 'test-attempts.json')].find((p) => fs.existsSync(p));
  const baselineCount = JSON.parse(fs.readFileSync(attemptsFile(), 'utf8')).length;
  let attemptId = null;

  console.log('\nA1. Create and submit an attempt through the Student LMS (isolated)');
  await test('student A starts, answers and submits paper #2', async () => {
    const s = await call(R.start.POST, `/api/student/tests/${PAPER}/start`, { method: 'POST', token: tok.a, params: { paperId: String(PAPER) }, body: {} });
    assert(s.status === 200 || s.status === 201, JSON.stringify(s.body).slice(0, 200));
    attemptId = s.body.attemptId || (s.body.data && s.body.data.attemptId);
    assert(attemptId, 'attempt id');
    const q = await call(R.questions.GET, `/api/student/tests/attempts/${attemptId}/questions`, { token: tok.a, params: { attemptId } });
    const questions = (q.body.data && q.body.data.questions) || q.body.questions || [];
    assert(q.status === 200 && questions.length > 0, JSON.stringify(q.body).slice(0, 200));
    const first = questions[0];
    const ans = await call(R.answers.POST, `/api/student/tests/attempts/${attemptId}/answers`, { method: 'POST', token: tok.a, params: { attemptId }, body: first.questionType === 'numerical' ? { questionId: first.id ?? first.questionId, numericalValue: 1 } : { questionId: first.id ?? first.questionId, selectedOption: 'A' } });
    assert(ans.status === 200, JSON.stringify(ans.body).slice(0, 200));
    const sub = await call(R.submit.POST, `/api/student/tests/attempts/${attemptId}/submit`, { method: 'POST', token: tok.a, params: { attemptId }, body: {} });
    assert(sub.status === 200, JSON.stringify(sub.body).slice(0, 200));
    const stored = JSON.parse(fs.readFileSync(attemptsFile(), 'utf8')).find((a) => a.id === attemptId);
    assert(stored && stored.status === 'COMPLETED' && Number(stored.studentId) === users.a.id, 'written to the persistent store');
  });

  console.log('\nA2. Admin readers use the persistent store');
  let snapshot = null;
  await test('admin list shows the attempt with the correct student, paper, status and score', async () => {
    snapshot = sha(attemptsFile());
    const r = await call(R.adminList.GET, '/api/admin/attempted-tests', { token: tok.academic });
    assert(r.status === 200, JSON.stringify(r.body).slice(0, 200));
    const row = r.body.data.find((x) => x.id === attemptId);
    assert(row && row.studentId === users.a.id && row.studentEmail === users.a.email && Number(row.paperId) === PAPER && row.status === 'COMPLETED' && row.score !== null, JSON.stringify(row));
    // Phase 3.1B owner policy: attempts of designated test identities (frontend/lib/identity/identity-policy.json,
    // matched by e-mail snapshot) are excluded from statistics but still listed. Expected counts are derived from
    // the store itself, so the assertion stays exact.
    const testEmails = new Set(require('../frontend/lib/identity/identity-policy.json').designatedTestIdentities.map((t) => t.email.toLowerCase()));
    const baselineTest = JSON.parse(fs.readFileSync(attemptsFile(), 'utf8')).filter((a) => testEmails.has(String(a.studentEmail || '').trim().toLowerCase())).length;
    assert(r.body.metrics.total === baselineCount - baselineTest + 1, `total ${r.body.metrics.total} vs ${baselineCount - baselineTest + 1}`);
    assert(r.body.metrics.testDataAttemptsExcluded === baselineTest, `test-data excluded ${r.body.metrics.testDataAttemptsExcluded} vs ${baselineTest}`);
    assert(r.body.data.length >= baselineCount + 1, 'excluded attempts must still be listed');
  });
  await test('admin detail returns the same attempt with its result (ownership and IDs preserved)', async () => {
    const r = await call(R.adminDetail.GET, `/api/admin/attempted-tests/${attemptId}`, { token: tok.support, params: { id: attemptId } });
    assert(r.status === 200 && r.body.data.id === attemptId && Number(r.body.data.studentId) === users.a.id && Number(r.body.data.paperId) === PAPER && r.body.data.status === 'COMPLETED' && r.body.data.result, JSON.stringify(r.body).slice(0, 200));
    const own = await call(R.result.GET, `/api/student/tests/attempts/${attemptId}/result`, { token: tok.a, params: { attemptId } });
    assert(own.status === 200 && Number(own.body.data.finalScore ?? own.body.data.result?.finalScore) === Number(r.body.data.result.finalScore), 'admin and student see the same score');
  });
  await test('students API: list count and student detail agree with the store', async () => {
    const list = await call(R.students.GET, `/api/admin/students?search=${encodeURIComponent(users.a.email)}`, { token: tok.super });
    const row = list.body.data.find((x) => x.id === users.a.id);
    assert(row && row.testsAttemptedCount === 1 && list.body.summary.attemptStoreStatus === 'OK', JSON.stringify(list.body).slice(0, 300));
    const all = JSON.parse(fs.readFileSync(attemptsFile(), 'utf8'));
    const studentIds = new Set(AuthDb.getDb().prepare("SELECT id FROM users WHERE role = 'STUDENT'").all().map((u) => u.id));
    assert(list.body.summary.totalTestAttempts === all.filter((a) => studentIds.has(Number(a.studentId))).length, 'summary total matches store');
    const d = await call(R.student.GET, `/api/admin/students/${users.a.id}`, { token: tok.support, params: { id: String(users.a.id) } });
    assert(d.status === 200 && d.body.data.attempts.length === 1 && d.body.data.attempts[0].id === attemptId && d.body.data.attemptStoreStatus === 'OK', JSON.stringify(d.body).slice(0, 300));
  });
  await test('authorization: students and unauthorised admin roles are refused', async () => {
    for (const t of ['a', 'b']) {
      assert((await call(R.adminList.GET, '/api/admin/attempted-tests', { token: tok[t] })).status === 403, `student ${t} list`);
      assert((await call(R.adminDetail.GET, `/api/admin/attempted-tests/${attemptId}`, { token: tok[t], params: { id: attemptId } })).status === 403, `student ${t} detail`);
    }
    assert((await call(R.adminList.GET, '/api/admin/attempted-tests', { token: tok.content })).status === 403, 'content manager');
    assert((await call(R.adminList.GET, '/api/admin/attempted-tests', {})).status === 401, 'anonymous');
  });
  await test('IDOR: student B cannot read student A\'s attempt, questions or result', async () => {
    for (const [h, u] of [[R.attempt.GET, `/api/student/tests/attempts/${attemptId}`], [R.result.GET, `/api/student/tests/attempts/${attemptId}/result`], [R.questions.GET, `/api/student/tests/attempts/${attemptId}/questions`]]) {
      const r = await call(h, u, { token: tok.b, params: { attemptId } });
      assert(r.status === 403 || r.status === 404, `${u} -> ${r.status}`);
      assert(!r.text.includes(users.a.email), 'no leakage of student A data');
    }
  });
  await test('admin reads leave the persistent store byte-identical', async () => {
    await call(R.adminList.GET, '/api/admin/attempted-tests', { token: tok.super });
    await call(R.adminDetail.GET, `/api/admin/attempted-tests/${attemptId}`, { token: tok.super, params: { id: attemptId } });
    await call(R.students.GET, '/api/admin/students', { token: tok.super });
    await call(R.student.GET, `/api/admin/students/${users.a.id}`, { token: tok.super, params: { id: String(users.a.id) } });
    assert(sha(attemptsFile()) === snapshot, 'store changed by a read');
  });

  console.log('\nA3. Unavailable, malformed and missing stores (never empty, never the app folder)');
  // Decoy: an app-folder file with a fake attempt that must NEVER be shown.
  fs.mkdirSync(path.join(work, 'data'), { recursive: true });
  fs.writeFileSync(path.join(work, 'data', 'test-attempts.json'), JSON.stringify([{ id: 'att_DECOY_APP_FOLDER', studentId: users.a.id, paperId: PAPER, status: 'COMPLETED' }]));
  const realStore = process.env.DATA_STORE_DIR;
  await test('persistent store unreachable -> 503 STORE_UNAVAILABLE (no decoy, no empty list); students API marks counts unavailable', async () => {
    process.env.DATA_STORE_DIR = path.join(parent, 'store-does-not-exist');
    const l = await call(R.adminList.GET, '/api/admin/attempted-tests', { token: tok.super });
    const d = await call(R.adminDetail.GET, '/api/admin/attempted-tests/att_DECOY_APP_FOLDER', { token: tok.super, params: { id: 'att_DECOY_APP_FOLDER' } });
    assert(l.status === 503 && l.body.storeStatus === 'STORE_UNAVAILABLE' && !l.text.includes('DECOY'), JSON.stringify(l.body));
    assert(d.status === 503 && !d.text.includes('DECOY'), JSON.stringify(d.body));
    process.env.DATA_STORE_DIR = realStore;
  });
  await test('students API with an unreachable store reports null counts, not zero', async () => {
    process.env.DATA_STORE_DIR = path.join(parent, 'store-does-not-exist');
    try {
      const s = await call(R.student.GET, `/api/admin/students/${users.a.id}`, { token: tok.super, params: { id: String(users.a.id) } });
      assert(s.body.data.attempts === null && s.body.data.attemptStoreStatus === 'STORE_UNAVAILABLE', JSON.stringify(s.body.data).slice(0, 200));
    } finally {
      process.env.DATA_STORE_DIR = realStore;
    }
    const l = await call(R.students.GET, `/api/admin/students?search=${encodeURIComponent(users.a.email)}`, { token: tok.super });
    assert(l.body.summary.attemptStoreStatus === 'OK', 'restored');
  });
  await test('malformed store -> 503 MALFORMED; the file is left untouched', async () => {
    const f = attemptsFile();
    const original = fs.readFileSync(f);
    const malformedDir = path.join(parent, 'store-malformed');
    fs.mkdirSync(malformedDir, { recursive: true });
    fs.writeFileSync(path.join(malformedDir, 'test-attempts.json'), '{"not": "a list", ');
    const before = sha(path.join(malformedDir, 'test-attempts.json'));
    process.env.DATA_STORE_DIR = malformedDir;
    try {
      const l = await call(R.adminList.GET, '/api/admin/attempted-tests', { token: tok.super });
      assert(l.status === 503 && l.body.storeStatus === 'MALFORMED', JSON.stringify(l.body));
      assert(sha(path.join(malformedDir, 'test-attempts.json')) === before, 'malformed file not modified');
    } finally {
      process.env.DATA_STORE_DIR = realStore;
    }
    assert(fs.readFileSync(f).equals(original), 'real store untouched');
  });
  await test('persistent store without an attempts file yet -> empty list (genuine), no file created', async () => {
    const emptyDir = path.join(parent, 'store-empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    process.env.DATA_STORE_DIR = emptyDir;
    try {
      const l = await call(R.adminList.GET, '/api/admin/attempted-tests', { token: tok.super });
      assert(l.status === 200 && l.body.data.length === 0 && !l.text.includes('DECOY'), JSON.stringify(l.body).slice(0, 200));
      assert(fs.readdirSync(emptyDir).length === 0, 'reader must not create files');
    } finally {
      process.env.DATA_STORE_DIR = realStore;
    }
  });
  await test('production without DATA_STORE_DIR -> 503 (never the app-folder decoy)', async () => {
    delete process.env.DATA_STORE_DIR;
    process.env.NODE_ENV = 'production';
    try {
      const { readTestAttemptsStrict } = await load('@/lib/db/test-attempts');
      const r = readTestAttemptsStrict();
      assert(r.ok === false && r.reason === 'STORE_UNAVAILABLE', JSON.stringify(r));
    } finally {
      process.env.NODE_ENV = 'test';
      process.env.DATA_STORE_DIR = realStore;
    }
  });

  console.log('\nB. Request-origin validation (no network)');
  const origin = (o, { method = 'POST', referer } = {}) => {
    const h = new Headers();
    if (o !== undefined) h.set('origin', o);
    if (referer) h.set('referer', referer);
    return validateOrigin(new NextRequest('http://localhost:3000/api/contact', { method, headers: h }));
  };
  const withEnv = (env, fn) => {
    const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
    try { return fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };
  await test('production: the two exact HTTPS project origins (10qchallenge.tech apex and www) accepted without URL configuration', async () => {
    withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: undefined, APP_URL: undefined }, () => {
      for (const o of ['https://10qchallenge.tech', 'https://www.10qchallenge.tech']) assert(origin(o), `rejected ${o}`);
      for (const o of ['http://10qchallenge.tech', 'http://www.10qchallenge.tech', 'https://10qchallenge.tech:8443', 'https://staging.10qchallenge.tech', 'https://api.10qchallenge.tech', 'https://evil10qchallenge.tech', 'https://10qchallenge.tech.evil.example', 'https://www.10qchallenge.tech.evil.example']) {
        assert(!origin(o), `accepted ${o} (no http, other port, subdomain wildcard or look-alike)`);
      }
    });
  });
  await test('production: the OLD domains (10qchallenge.in / .com, apex and www) are no longer trusted (fresh platform on .tech)', async () => {
    withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://10qchallenge.tech', APP_URL: 'https://10qchallenge.tech' }, () => {
      for (const o of ['https://10qchallenge.in', 'https://www.10qchallenge.in', 'https://10qchallenge.com', 'https://www.10qchallenge.com']) assert(!origin(o), `accepted old domain ${o}`);
      assert(!origin(undefined, { referer: 'https://10qchallenge.in/checkout' }), 'old-domain referer');
    });
  });
  await test('production: untrusted, look-alike, http, other-port, localhost and opaque origins rejected', async () => {
    withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://10qchallenge.tech', APP_URL: undefined }, () => {
      for (const o of ['https://evil.example', 'https://10qchallenge.tech.evil.example', 'https://evil10qchallenge.tech', 'http://10qchallenge.tech', 'https://10qchallenge.tech:8443', 'http://localhost:3000', 'http://127.0.0.1:3005', 'null', 'https://10qchallenge.in.evil.example', 'not a url']) {
        assert(!origin(o), `accepted ${o}`);
      }
      assert(!origin(undefined, { referer: 'https://evil.example/page' }), 'untrusted referer');
      assert(origin(undefined, { referer: 'https://10qchallenge.tech/checkout' }), 'trusted referer');
    });
  });
  await test('configuring https://10qchallenge.tech as the app URL adds nothing broader (no http, no subdomains)', async () => {
    withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://10qchallenge.tech', APP_URL: undefined }, () => {
      assert(origin('https://10qchallenge.tech') && origin('https://www.10qchallenge.tech'), 'built-in exact hosts');
      assert(!origin('http://10qchallenge.tech') && !origin('https://staging.10qchallenge.tech'), 'nothing broader');
    });
  });
  await test('APP_URL / NEXT_PUBLIC_APP_URL add exactly their host (staging), nothing broader', async () => {
    withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://staging.10qchallenge.tech', APP_URL: 'https://admin.10qchallenge.tech' }, () => {
      assert(origin('https://staging.10qchallenge.tech') && origin('https://admin.10qchallenge.tech'), 'configured hosts');
      assert(!origin('https://other.10qchallenge.tech') && !origin('http://staging.10qchallenge.tech'), 'no wildcard, no downgrade');
    });
  });
  await test('development and isolated tests: localhost / 127.0.0.1 on any port and the configured isolated URL', async () => {
    withEnv({ NODE_ENV: 'development', NEXT_PUBLIC_APP_URL: 'http://localhost:3005', APP_URL: undefined }, () => {
      assert(origin('http://localhost:3000') && origin('http://localhost:3005') && origin('http://127.0.0.1:3011'), 'local origins');
      assert(!origin('https://evil.example'), 'untrusted still rejected in development');
    });
  });
  await test('safe methods and requests without Origin/Referer pass to the CSRF-token check', async () => {
    withEnv({ NODE_ENV: 'production' }, () => {
      assert(origin('https://evil.example', { method: 'GET' }), 'GET is not origin-checked');
      assert(origin(undefined), 'no headers -> CSRF token decides');
    });
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
