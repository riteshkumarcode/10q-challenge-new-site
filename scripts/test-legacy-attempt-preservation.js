/**
 * 10Q CHALLENGE LMS — STAGE 3.2.1 VERIFICATION SUITE (ISOLATED REBUILD)
 * Legacy Student Attempt Preservation Audit — Scenarios A–E
 *
 *   node scripts/test-legacy-attempt-preservation.js
 *
 * SAFETY (rebuilt 2026-12-04 after an incident in which the previous version wrote to the real
 * repository data and the development auth database):
 *   - Every read/write targets a DISPOSABLE sandbox under isolated_acceptance_env/suites/
 *     (gitignored), created by scripts/lib/isolated-suite-env.js:
 *       <sandbox>/data/      byte-exact COPIES of data/*.json (the fixtures)
 *       <sandbox>/auth.db    fresh SQLite seeded only with the three test accounts
 *       <sandbox>/pglite/    fresh commerce/learning PGlite
 *       <sandbox>/content/   content database root
 *       <sandbox>/cwd/       server working directory (so cwd-relative mirrors stay in the sandbox)
 *   - A MANDATORY guard (assertSandboxTargets) runs before the server starts and before any write.
 *     It refuses (exit 2) when isolated test mode is off, NODE_ENV is production, DATABASE_URL is
 *     set, or any target resolves outside the sandbox or into a real development location:
 *     data/, frontend/data/, frontend/src/data/, database/ (10q_auth_dev.db, pg_commerce_dev,
 *     pg_content_dev, recycle-bin), frontend/database/, or the repository root as server cwd.
 *   - Section 0 is a negative test: the guard rejects every real development path, and the suite
 *     run as a child process with a real path forced in exits 2 without writing anything.
 *   - Baseline counts are derived from the fixture (no hard-coded 12); the protected historical
 *     attempt (scripts/lib/invariants.js) must be present and byte-for-byte unchanged afterwards.
 *   - The parent process hashes the repository data folders and development databases before and
 *     after the run; any difference fails the suite.
 *
 * Test-only overrides (used by the negative test; any value outside the sandbox is refused):
 *   LEGACY_SUITE_OVERRIDE_DATA_DIR, LEGACY_SUITE_OVERRIDE_AUTH_DB,
 *   LEGACY_SUITE_OVERRIDE_PGLITE_DIR, LEGACY_SUITE_OVERRIDE_CONTENT_DIR, LEGACY_SUITE_OVERRIDE_SERVER_CWD
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const ISO = require('./lib/isolated-suite-env');
const { INVARIANTS } = require('./lib/invariants');

const PORT = 3010;
const BASE_URL = `http://localhost:${PORT}`;
const REPO = path.resolve(__dirname, '..');
const SUITES_DIR = path.join(REPO, 'isolated_acceptance_env', 'suites');
// Reuse a dist dir already referenced by frontend/tsconfig.json so Next does not add include lines.
const NEXT_DIST_DIR = '../isolated_acceptance_env/.next_suite_immutability';

// Real development locations the suite must never touch.
const FORBIDDEN = [
  path.join(REPO, 'data'),
  path.join(REPO, 'frontend', 'data'),
  path.join(REPO, 'frontend', 'src', 'data'),
  path.join(REPO, 'database'),
  path.join(REPO, 'frontend', 'database'),
];
const OVERRIDES = {
  dataDir: 'LEGACY_SUITE_OVERRIDE_DATA_DIR',
  authDb: 'LEGACY_SUITE_OVERRIDE_AUTH_DB',
  pgliteDir: 'LEGACY_SUITE_OVERRIDE_PGLITE_DIR',
  contentDir: 'LEGACY_SUITE_OVERRIDE_CONTENT_DIR',
  serverCwd: 'LEGACY_SUITE_OVERRIDE_SERVER_CWD',
};

class SandboxGuardError extends Error {}

const norm = (p) => path.resolve(p).toLowerCase();
const within = (child, parent) => { const c = norm(child), p = norm(parent); return c === p || c.startsWith(p + path.sep); };
// Resolve symlinks/junctions of the nearest existing ancestor so a link cannot smuggle a real path in.
function realResolve(p) {
  let cur = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(cur)) { tail.unshift(path.basename(cur)); const up = path.dirname(cur); if (up === cur) break; cur = up; }
  let real = cur;
  try { real = fs.realpathSync.native(cur); } catch {}
  return path.join(real, ...tail);
}

/**
 * Mandatory guard. Throws SandboxGuardError unless every target is inside `sandboxRoot`, which must
 * itself be a directory under isolated_acceptance_env/suites/, and the environment is isolated.
 */
function assertSandboxTargets(sandboxRoot, targets, env) {
  if (!sandboxRoot || !within(realResolve(sandboxRoot), SUITES_DIR) || norm(sandboxRoot) === norm(SUITES_DIR)) {
    throw new SandboxGuardError(`sandbox root must be a directory under ${SUITES_DIR} (got ${sandboxRoot})`);
  }
  if (env.TEST_DATABASE_MODE !== 'isolated') throw new SandboxGuardError('TEST_DATABASE_MODE must be "isolated"');
  if (env.NODE_ENV === 'production') throw new SandboxGuardError('refusing to run with NODE_ENV=production');
  if (env.DATABASE_URL) throw new SandboxGuardError('DATABASE_URL must not be set (no external database)');
  if (norm(env.TEST_ENV_ROOT || '') !== norm(sandboxRoot)) throw new SandboxGuardError('TEST_ENV_ROOT must equal the sandbox root');
  const envTargets = { TEST_SQLITE_PATH: env.TEST_SQLITE_PATH, TEST_PGLITE_DIR: env.TEST_PGLITE_DIR, DATA_STORE_DIR: env.DATA_STORE_DIR, CONTENT_DATA_STORE_DIR: env.CONTENT_DATA_STORE_DIR };
  for (const [name, p] of Object.entries({ ...targets, ...envTargets })) {
    if (!p) throw new SandboxGuardError(`${name} is not set`);
    const real = realResolve(p);
    if (norm(real) === norm(REPO)) throw new SandboxGuardError(`${name} resolves to the repository root (${real})`);
    const hit = FORBIDDEN.find((f) => within(real, f));
    if (hit) throw new SandboxGuardError(`${name} resolves into a real development location (${real})`);
    if (/10q_auth_dev\.db|pg_commerce_dev|pg_content_dev/i.test(real)) throw new SandboxGuardError(`${name} names a development database (${real})`);
    if (!within(real, sandboxRoot)) throw new SandboxGuardError(`${name} is outside the sandbox (${real})`);
  }
}

// ------------------------------------------------------------------ helpers
function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function computeFileHash(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}
function hashTree(dir) {
  if (!fs.existsSync(dir)) return 'missing';
  const h = crypto.createHash('sha256');
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'backups') walk(p); continue; }
      if (e.isFile()) h.update(path.relative(dir, p)).update(fs.readFileSync(p));
    }
  })(dir);
  return h.digest('hex');
}
// Repository data and development databases the suite must leave byte-identical.
function protectedSnapshot() {
  return {
    'data/': hashTree(path.join(REPO, 'data')),
    'frontend/data/': hashTree(path.join(REPO, 'frontend', 'data')),
    'frontend/src/data/': hashTree(path.join(REPO, 'frontend', 'src', 'data')),
    'database/10q_auth_dev.db': computeFileHash(path.join(REPO, 'database', '10q_auth_dev.db')),
    'database/pg_commerce_dev/': hashTree(path.join(REPO, 'database', 'pg_commerce_dev')),
    'database/pg_content_dev/': hashTree(path.join(REPO, 'database', 'pg_content_dev')),
    'database/recycle-bin/': hashTree(path.join(REPO, 'database', 'recycle-bin')),
    'frontend/database/': hashTree(path.join(REPO, 'frontend', 'database')),
    'frontend/tsconfig.json': computeFileHash(path.join(REPO, 'frontend', 'tsconfig.json')),
  };
}

function httpProbe(urlStr, options = {}) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(urlStr);
      const req = http.request({ hostname: parsed.hostname, port: parsed.port, path: parsed.pathname + parsed.search, method: options.method || 'GET', headers: options.headers || {} }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => { let json = null; try { json = JSON.parse(body); } catch {} resolve({ status: res.statusCode, headers: res.headers, body, json }); });
      });
      req.on('error', (err) => resolve({ status: 0, error: err.message, body: '', json: null }));
      if (options.body) req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
      req.end();
    } catch (e) {
      resolve({ status: 0, error: e.message, body: '', json: null });
    }
  });
}
function extractCookie(probeRes, cookieName) {
  const raw = probeRes.headers['set-cookie'] || [];
  for (const c of Array.isArray(raw) ? raw : [raw]) { const m = c.match(new RegExp(`${cookieName}=([^;]+)`)); if (m) return `${cookieName}=${m[1]}`; }
  return '';
}
function extractCsrf(probeRes) {
  const raw = probeRes.headers['set-cookie'] || [];
  for (const c of Array.isArray(raw) ? raw : [raw]) { const m = c.match(/10q_csrf_token=([^;]+)/); if (m) return decodeURIComponent(m[1]); }
  return '';
}
function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

// Accounts seeded ONLY into the disposable sandbox SQLite, with a password generated for this run
// (Phase 3.1C: no shared test password; the administrator is a synthetic identity).
const { TEST_CREDS } = require('./lib/test-credentials');
const ACCOUNTS = [
  { email: 'test.admin@10qacceptance.local', password: TEST_CREDS.runPassword, role: 'ADMIN', adminRole: 'SUPER_ADMIN', fullName: 'Test Admin' },
  { email: 'test.student@10qchallenge.in', password: TEST_CREDS.runPassword, role: 'STUDENT', fullName: 'Test Student' },
  { email: 'student.isolation.test@example.com', password: TEST_CREDS.runPassword, role: 'STUDENT', fullName: 'Isolation Student B' },
];

// ------------------------------------------------------------------ parent: hashes + child run
if (!process.argv.includes('--child')) {
  const before = protectedSnapshot();
  const r = spawnSync(process.execPath, [__filename, '--child', ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });
  const after = protectedSnapshot();
  const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
  console.log(`  ${changed.length === 0 ? '✓ PASS' : '✗ FAIL'}: repository data and development databases byte-identical after the run${changed.length ? ' — CHANGED: ' + changed.join(', ') : ` (${Object.keys(before).length} locations)`}`);
  process.exit(r.status === 0 && changed.length === 0 ? 0 : r.status === 2 ? 2 : 1);
}

// ------------------------------------------------------------------ child
async function runLegacyPreservationTests() {
  console.log('================================================================');
  console.log('10Q CHALLENGE LMS — STAGE 3.2.1 VERIFICATION SUITE (ISOLATED)');
  console.log('Legacy Student Attempt Preservation Audit (Scenarios A - E)');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;
  function assert(condition, message, details = '') {
    if (condition) { console.log(`  ✓ PASS: ${message}`); passed++; }
    else { console.error(`  ✗ FAIL: ${message} ${details ? '(' + details + ')' : ''}`); failed++; }
  }

  const isGuardProbe = process.argv.includes('--guard-probe');

  // ---------------------------------------------------------------- 0. Negative guard test
  if (!isGuardProbe) {
    console.log('--- 0. Guard refuses real development paths (negative test) ---');
    const fakeRoot = path.join(SUITES_DIR, 'legacy-guard-unit');
    const okEnv = (o = {}) => ({ TEST_DATABASE_MODE: 'isolated', NODE_ENV: 'development', TEST_ENV_ROOT: fakeRoot, TEST_SQLITE_PATH: path.join(fakeRoot, 'auth.db'), TEST_PGLITE_DIR: path.join(fakeRoot, 'pglite'), DATA_STORE_DIR: path.join(fakeRoot, 'data'), CONTENT_DATA_STORE_DIR: path.join(fakeRoot, 'content'), ...o });
    const okTargets = (o = {}) => ({ dataDir: path.join(fakeRoot, 'data'), authDb: path.join(fakeRoot, 'auth.db'), pgliteDir: path.join(fakeRoot, 'pglite'), contentDir: path.join(fakeRoot, 'content'), serverCwd: path.join(fakeRoot, 'cwd'), ...o });
    const refused = (fn) => { try { fn(); return false; } catch (e) { return e instanceof SandboxGuardError; } };
    assert(!refused(() => assertSandboxTargets(fakeRoot, okTargets(), okEnv())), 'guard accepts a well-formed sandbox (control)');
    const realCases = [
      ['data dir = data/', { dataDir: path.join(REPO, 'data') }, {}],
      ['data dir = frontend/data/', { dataDir: path.join(REPO, 'frontend', 'data') }, {}],
      ['auth DB = database/10q_auth_dev.db', { authDb: path.join(REPO, 'database', '10q_auth_dev.db') }, {}],
      ['PGlite = database/pg_commerce_dev', { pgliteDir: path.join(REPO, 'database', 'pg_commerce_dev') }, {}],
      ['content = database/ (pg_content_dev)', { contentDir: path.join(REPO, 'database') }, {}],
      ['recycle bin under database/', { dataDir: path.join(REPO, 'database', 'recycle-bin') }, {}],
      ['server cwd = repository root', { serverCwd: REPO }, {}],
      ['DATA_STORE_DIR env = data/', {}, { DATA_STORE_DIR: path.join(REPO, 'data') }],
      ['TEST_SQLITE_PATH env = dev auth DB', {}, { TEST_SQLITE_PATH: path.join(REPO, 'database', '10q_auth_dev.db') }],
      ['isolated mode off', {}, { TEST_DATABASE_MODE: '' }],
      ['NODE_ENV=production', {}, { NODE_ENV: 'production' }],
      ['DATABASE_URL set', {}, { DATABASE_URL: 'postgresql://x@127.0.0.1/db' }],
    ];
    for (const [label, t, e] of realCases) assert(refused(() => assertSandboxTargets(fakeRoot, okTargets(t), okEnv(e))), `guard refuses: ${label}`);
    assert(refused(() => assertSandboxTargets(REPO, okTargets(), okEnv({ TEST_ENV_ROOT: REPO }))), 'guard refuses: repository root as sandbox root');

    // Process-level: the suite itself, with a real development path forced in, must exit 2.
    const forced = [
      [OVERRIDES.dataDir, path.join(REPO, 'data')],
      [OVERRIDES.authDb, path.join(REPO, 'database', '10q_auth_dev.db')],
      [OVERRIDES.pgliteDir, path.join(REPO, 'database', 'pg_commerce_dev')],
      [OVERRIDES.serverCwd, REPO],
    ];
    for (const [key, value] of forced) {
      const before = protectedSnapshot();
      const r = spawnSync(process.execPath, [__filename, '--child', '--guard-probe'], { env: { ...process.env, [key]: value }, encoding: 'utf8' });
      const unchanged = JSON.stringify(before) === JSON.stringify(protectedSnapshot());
      assert(r.status === 2 && /\[GUARD\]/.test(r.stdout + r.stderr) && unchanged, `suite run with ${key}=<real path> exits 2 before any write (exit ${r.status}; protected data unchanged: ${unchanged})`);
    }
  }

  // ---------------------------------------------------------------- sandbox + mandatory guard
  const sandbox = await ISO.createIsolatedSuiteEnv({ name: 'legacy-preservation', accounts: ACCOUNTS });
  const targets = {
    dataDir: process.env[OVERRIDES.dataDir] || sandbox.dataDir,
    authDb: process.env[OVERRIDES.authDb] || sandbox.authDbPath,
    pgliteDir: process.env[OVERRIDES.pgliteDir] || sandbox.env.TEST_PGLITE_DIR,
    contentDir: process.env[OVERRIDES.contentDir] || sandbox.env.CONTENT_DATA_STORE_DIR,
    serverCwd: process.env[OVERRIDES.serverCwd] || sandbox.runtimeCwd,
  };
  const serverEnv = {
    ...sandbox.env,
    TEST_SQLITE_PATH: targets.authDb,
    TEST_PGLITE_DIR: targets.pgliteDir,
    DATA_STORE_DIR: targets.dataDir,
    CONTENT_DATA_STORE_DIR: targets.contentDir,
    NEXT_DIST_DIR,
    PORT: String(PORT),
    NODE_ENV: 'development',
  };
  try {
    assertSandboxTargets(sandbox.root, targets, serverEnv);
  } catch (e) {
    console.error(`[GUARD] Refusing to run: ${e.message}`);
    sandbox.cleanup();
    process.exit(2);
  }
  if (isGuardProbe) { // the probe only verifies that the guard passes for a clean sandbox
    console.log('[GUARD] sandbox accepted (probe)');
    sandbox.cleanup();
    process.exit(0);
  }

  // Explicit fixture paths — all inside the sandbox (checked by the guard above).
  const FIXTURE = {
    attempts: path.join(targets.dataDir, 'test-attempts.json'),
    attemptsMirror: path.join(targets.serverCwd, 'data', 'test-attempts.json'),
  };
  for (const [k, p] of Object.entries(FIXTURE)) {
    if (!within(realResolve(p), sandbox.root)) { console.error(`[GUARD] fixture path ${k} outside sandbox: ${p}`); sandbox.cleanup(); process.exit(2); }
  }
  console.log(`\nSandbox: ${path.relative(REPO, sandbox.root)}`);

  // Seeded account IDs (sandbox SQLite, read-only).
  const { DatabaseSync } = require('node:sqlite');
  const authRo = new DatabaseSync(targets.authDb, { readOnly: true });
  const idOf = (email) => Number(authRo.prepare('SELECT id FROM users WHERE email = ?').get(email)?.id);
  const studentA = { id: idOf(ACCOUNTS[1].email), name: ACCOUNTS[1].fullName, email: ACCOUNTS[1].email };
  authRo.close();

  // ---------------------------------------------------------------- 1. Baseline (derived from fixture)
  console.log('\n--- 1. Baseline Integrity Pre-Audit (fixture copy) ---');
  const initialHash = computeFileHash(FIXTURE.attempts);
  const initialAttempts = JSON.parse(fs.readFileSync(FIXTURE.attempts, 'utf-8'));
  const baselineCount = initialAttempts.length;
  const baselineIds = initialAttempts.map((a) => a.id);
  const baselineInProgress = initialAttempts.filter((a) => a.status === 'IN_PROGRESS').length;
  const baselinePaperIds = [...new Set(initialAttempts.map((a) => Number(a.paperId)))];
  const protectedBefore = initialAttempts.find((a) => a.id === INVARIANTS.ATTEMPT_13_ID);
  assert(baselineCount > 0 && Number.isFinite(studentA.id), `fixture holds ${baselineCount} attempts (${baselineInProgress} IN_PROGRESS); sandbox student A id ${studentA.id}`);
  assert(initialHash === INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH && baselineCount === INVARIANTS.AUTHORITATIVE_ATTEMPTS_COUNT,
    `fixture equals the certified attempt store (${INVARIANTS.AUTHORITATIVE_ATTEMPTS_COUNT} attempts, SHA-256 ${String(initialHash).slice(0, 12)}…)`);
  assert(Boolean(protectedBefore) && protectedBefore.status === INVARIANTS.ATTEMPT_13_STATUS, `protected historical attempt ${INVARIANTS.ATTEMPT_13_ID} present (${protectedBefore && protectedBefore.status})`);
  const completedBaseline = initialAttempts.find((a) => a.id === 'att_test_concurrent_1795026581477');
  assert(completedBaseline && completedBaseline.status === 'COMPLETED' && completedBaseline.result && completedBaseline.result.finalScore === 6, 'completed baseline attempt att_test_concurrent_1795026581477 has score 6/15');

  // ---------------------------------------------------------------- server (sandbox only)
  console.log(`\nStarting isolated test server on port ${PORT} (cwd = sandbox)...`);
  const serverProcess = spawn(process.execPath, [sandbox.serverEntry], { cwd: targets.serverCwd, env: serverEnv, stdio: 'ignore' });
  let serverReady = false;
  for (let i = 0; i < 450 && !serverReady; i++) {
    await wait(400);
    const probe = await httpProbe(`${BASE_URL}/api/admin/overview`);
    serverReady = probe.status === 401 || probe.status === 200 || probe.status === 403;
  }
  if (!serverReady) {
    console.error('Failed to start the sandbox server on port ' + PORT);
    serverProcess.kill();
    sandbox.cleanup();
    process.exit(1);
  }
  console.log('Server online. Initiating Scenario Tests...\n');

  const temporaryTestPaperIds = [];
  const temporaryAttemptIds = [];
  const appendAttempt = (att) => {
    const cur = JSON.parse(fs.readFileSync(FIXTURE.attempts, 'utf-8'));
    cur.push(att);
    writeJsonAtomic(FIXTURE.attempts, cur);
    if (fs.existsSync(FIXTURE.attemptsMirror)) writeJsonAtomic(FIXTURE.attemptsMirror, cur);
  };

  try {
    const login = async (acct) => {
      const r = await httpProbe(`${BASE_URL}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: acct.email, password: acct.password }) });
      return { cookie: extractCookie(r, '10q_auth_token'), csrf: extractCsrf(r) };
    };
    const admin = await login(ACCOUNTS[0]);
    const stuA = await login(ACCOUNTS[1]);
    const stuB = await login(ACCOUNTS[2]);
    const adminCookie = admin.cookie, adminCsrf = admin.csrf;
    const studentCookie = stuA.cookie, studentCsrf = stuA.csrf;
    const studentBCookie = stuB.cookie, studentBCsrf = stuB.csrf;
    assert(Boolean(adminCookie && adminCsrf), 'Admin authenticated successfully');
    assert(Boolean(studentCookie && studentCsrf), 'Student A authenticated successfully');
    assert(Boolean(studentBCookie && studentBCsrf), 'Student B authenticated successfully');

    // ============================== SCENARIO A
    console.log('\n--- Scenario A: Legacy Attempt Question Resolution After Version Upgrade ---');
    const createPaperARes = await httpProbe(`${BASE_URL}/api/admin/test-series`, {
      method: 'POST', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Temporary Test Paper A (Scenario A)', examTag: 'BITSAT', durationMinutes: 180, status: 'Published', questionIds: [1, 2, 3], markingScheme: { positiveMarks: 3, negativeMarks: 1 } }),
    });
    assert(createPaperARes.status === 201, 'Created temporary Paper A at version 1 (201 Created)');
    const paperA = createPaperARes.json?.data;
    const paperAId = paperA.id;
    temporaryTestPaperIds.push(paperAId);
    assert(paperA.version === 1, 'Paper A initializes at version 1');

    const legacyAttAId = `att_legacy_test_A_${Date.now()}`;
    temporaryAttemptIds.push(legacyAttAId);
    appendAttempt({
      id: legacyAttAId, studentId: studentA.id, studentName: studentA.name, studentEmail: studentA.email,
      paperId: paperAId, paperTitle: paperA.title, examTag: paperA.examTag, targetYear: 2026, durationMinutes: 180,
      totalQuestions: 3, totalMarks: 9, markingScheme: { positiveMarks: 3, negativeMarks: 1 },
      startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 180 * 60 * 1000).toISOString(),
      status: 'IN_PROGRESS', responses: {}, visitedQuestionIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      // Legacy schema: no paperVersion, no questionSnapshots.
    });

    const updatePaperARes = await httpProbe(`${BASE_URL}/api/admin/test-series/${paperAId}`, {
      method: 'PUT', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ questionIds: [4, 5] }),
    });
    assert(updatePaperARes.status === 200, 'Updated Paper A to Version 2 with questions [4, 5]');
    const updatedPaperA = updatePaperARes.json?.data;
    assert(updatedPaperA.version === 2, 'Paper A version incremented to 2');
    assert(updatedPaperA.versions.length === 1 && updatedPaperA.versions[0].version === 1, 'Previous version 1 archived');
    assert(JSON.stringify(updatedPaperA.versions[0].questionIds) === JSON.stringify([1, 2, 3]), 'Archived version 1 preserves questionIds [1, 2, 3]');

    const fetchQuesARes = await httpProbe(`${BASE_URL}/api/student/tests/attempts/${legacyAttAId}/questions`, { headers: { Cookie: studentCookie } });
    assert(fetchQuesARes.status === 200, 'Legacy attempt queries CBT questions -> 200 OK');
    const deliveredQuesIdsA = (fetchQuesARes.json?.questions || []).map((q) => q.id);
    assert(JSON.stringify(deliveredQuesIdsA) === JSON.stringify([1, 2, 3]), `CRITICAL: Legacy attempt authoritatively resolves original questions [1, 2, 3] (delivered: ${JSON.stringify(deliveredQuesIdsA)})`);
    assert(!deliveredQuesIdsA.includes(4) && !deliveredQuesIdsA.includes(5), 'New version questions [4, 5] strictly excluded from legacy attempt');
    assert(fetchQuesARes.json?.paperVersion === 1, 'Delivery payload identifies paperVersion as 1');

    // ============================== SCENARIO B
    console.log('\n--- Scenario B: Completed Legacy Scorecard Preservation Under Master Edits ---');
    const createPaperBRes = await httpProbe(`${BASE_URL}/api/admin/test-series`, {
      method: 'POST', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Temporary Test Paper B (Scenario B)', examTag: 'BITSAT', durationMinutes: 180, status: 'Published', questionIds: [1, 2], markingScheme: { positiveMarks: 3, negativeMarks: 1 } }),
    });
    const paperBId = createPaperBRes.json?.data?.id;
    temporaryTestPaperIds.push(paperBId);

    const legacyAttBId = `att_legacy_test_B_${Date.now()}`;
    temporaryAttemptIds.push(legacyAttBId);
    appendAttempt({
      id: legacyAttBId, studentId: studentA.id, studentName: studentA.name, studentEmail: studentA.email,
      paperId: paperBId, paperTitle: 'Temporary Test Paper B (Scenario B)', examTag: 'BITSAT', targetYear: 2026, durationMinutes: 180,
      totalQuestions: 2, totalMarks: 6, markingScheme: { positiveMarks: 3, negativeMarks: 1 },
      startedAt: '2026-11-18T10:00:00.000Z', submittedAt: '2026-11-18T11:00:00.000Z', expiresAt: '2026-11-18T13:00:00.000Z',
      status: 'COMPLETED',
      responses: {
        '1': { questionId: 1, questionType: 'objective', selectedOption: 'B', version: 1 },
        '2': { questionId: 2, questionType: 'objective', selectedOption: 'C', version: 1 },
      },
      visitedQuestionIds: [1, 2],
      result: {
        attemptId: legacyAttBId, studentId: studentA.id, paperId: paperBId, paperTitle: 'Temporary Test Paper B (Scenario B)', examTag: 'BITSAT',
        submittedAt: '2026-11-18T11:00:00.000Z', submissionReason: 'MANUAL', evaluationStatus: 'COMPLETED',
        totalQuestions: 2, attemptedQuestions: 2, correctQuestions: 2, incorrectQuestions: 0, unattemptedQuestions: 0,
        positiveMarks: 6, negativeMarks: 0, finalScore: 6, maximumMarks: 6, accuracy: 100, evaluatedAt: '2026-11-18T11:00:00.000Z', evaluatorVersion: '1.0.0',
        questionDetails: [
          { questionId: 1, questionType: 'objective', studentResponse: { selectedOption: 'B', numericalValue: null, isMarkedForReview: false }, evaluationStatus: 'CORRECT', marksAwarded: 3 },
          { questionId: 2, questionType: 'objective', studentResponse: { selectedOption: 'C', numericalValue: null, isMarkedForReview: false }, evaluationStatus: 'CORRECT', marksAwarded: 3 },
        ],
      },
      createdAt: '2026-11-18T10:00:00.000Z', updatedAt: '2026-11-18T11:00:00.000Z',
    });

    await httpProbe(`${BASE_URL}/api/admin/test-series/${paperBId}`, {
      method: 'PUT', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ questionIds: [3, 4] }),
    });

    // Admin alters Question 1 (sandbox copy of the Question Master only).
    const q1Before = JSON.parse(fs.readFileSync(path.join(targets.dataDir, 'questions.json'), 'utf-8')).find((q) => Number(q.id) === 1);
    const editQ1Res = await httpProbe(`${BASE_URL}/api/admin/questions/1`, {
      method: 'PUT', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ correctOption: 'A', questionContent: 'MUTATED TEXT TO TEST SCORECARD RESILIENCE' }),
    });
    assert(editQ1Res.status === 200, 'Altered Question #1 in Question Master (correctOption B -> A)');

    const fetchScorecardBRes = await httpProbe(`${BASE_URL}/api/student/tests/attempts/${legacyAttBId}/result`, { headers: { Cookie: studentCookie } });
    assert(fetchScorecardBRes.status === 200, 'Legacy completed scorecard retrieved -> 200 OK');
    const scorecardB = fetchScorecardBRes.json?.data || {};
    assert(scorecardB.finalScore === 6, `CRITICAL: Legacy final score strictly preserved at 6 (found: ${scorecardB.finalScore})`);
    assert(scorecardB.correctQuestions === 2, 'Legacy correct question count strictly preserved at 2');
    assert(scorecardB.questionsReview && scorecardB.questionsReview.length === 2, 'Scorecard displays exactly the 2 questions from original attempt');
    const q1Review = (scorecardB.questionsReview || []).find((q) => q.questionId === 1);
    assert(q1Review !== undefined, 'Question #1 present in scorecard review');
    assert(q1Review && q1Review.evaluationStatus === 'CORRECT', 'Question #1 remains marked as CORRECT (+3 marks)');
    assert(q1Review && q1Review.marksAwarded === 3, 'Question #1 marksAwarded strictly preserved at 3');

    // Restore Question 1 in the sandbox to its fixture content.
    await httpProbe(`${BASE_URL}/api/admin/questions/1`, {
      method: 'PUT', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ correctOption: q1Before ? q1Before.correctOption : 'B', questionContent: q1Before ? q1Before.questionContent : undefined }),
    });

    // ============================== SCENARIO C
    console.log('\n--- Scenario C: In-Progress Legacy Answer Saving & Submission After Version Update ---');
    const createPaperCRes = await httpProbe(`${BASE_URL}/api/admin/test-series`, {
      method: 'POST', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Temporary Test Paper C (Scenario C)', examTag: 'BITSAT', durationMinutes: 180, status: 'Published', questionIds: [1, 2, 3], markingScheme: { positiveMarks: 3, negativeMarks: 1 } }),
    });
    const paperCId = createPaperCRes.json?.data?.id;
    temporaryTestPaperIds.push(paperCId);

    const legacyAttCId = `att_legacy_test_C_${Date.now()}`;
    temporaryAttemptIds.push(legacyAttCId);
    appendAttempt({
      id: legacyAttCId, studentId: studentA.id, studentName: studentA.name, studentEmail: studentA.email,
      paperId: paperCId, paperTitle: 'Temporary Test Paper C (Scenario C)', examTag: 'BITSAT', targetYear: 2026, durationMinutes: 180,
      totalQuestions: 3, totalMarks: 9, markingScheme: { positiveMarks: 3, negativeMarks: 1 },
      startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 180 * 60 * 1000).toISOString(),
      status: 'IN_PROGRESS', responses: {}, visitedQuestionIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });

    await httpProbe(`${BASE_URL}/api/admin/test-series/${paperCId}`, {
      method: 'PUT', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ questionIds: [4, 5] }),
    });

    const saveAnsCRes = await httpProbe(`${BASE_URL}/api/student/tests/attempts/${legacyAttCId}/answers`, {
      method: 'POST', headers: { Cookie: studentCookie, 'x-csrf-token': studentCsrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: 1, questionType: 'objective', selectedOption: 'B' }),
    });
    assert(saveAnsCRes.status === 200, 'CRITICAL: Student successfully saves answer for Question #1 on legacy attempt (HTTP 200)');
    assert(saveAnsCRes.json?.response?.selectedOption === 'B', 'Saved response records Option B');

    const submitCRes = await httpProbe(`${BASE_URL}/api/student/tests/attempts/${legacyAttCId}/submit`, {
      method: 'POST', headers: { Cookie: studentCookie, 'x-csrf-token': studentCsrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ submissionReason: 'MANUAL' }),
    });
    assert(submitCRes.status === 200, 'Legacy attempt submitted -> 200 OK');
    const resultC = submitCRes.json?.result || {};
    assert(resultC.totalQuestions === 3, `Evaluation evaluated against original 3 questions (found: ${resultC.totalQuestions})`);
    assert(resultC.correctQuestions === 1, 'Question #1 evaluated as CORRECT (+3 marks)');
    assert(resultC.finalScore === 3, 'Final score accurately calculated as 3');

    // ============================== SCENARIO D
    console.log('\n--- Scenario D: New Attempts Use Latest Published Version & Frozen Snapshots ---');
    const newAttStartRes = await httpProbe(`${BASE_URL}/api/student/tests/${paperCId}/start`, { method: 'POST', headers: { Cookie: studentCookie, 'x-csrf-token': studentCsrf } });
    assert(newAttStartRes.status === 200 || newAttStartRes.status === 201, 'Started new attempt on Paper C -> HTTP 200/201');
    const newAttId = newAttStartRes.json?.attemptId;
    temporaryAttemptIds.push(newAttId);
    const freshRecord = JSON.parse(fs.readFileSync(FIXTURE.attempts, 'utf-8')).find((a) => a.id === newAttId) || {};
    assert(freshRecord.paperVersion === 2, 'New attempt explicitly records paperVersion: 2');
    assert(Boolean(freshRecord.questionSnapshots), 'New attempt creates immutable questionSnapshots');
    const snapshotKeys = Object.keys(freshRecord.questionSnapshots || {});
    assert(snapshotKeys.length === 2 && snapshotKeys.includes('4') && snapshotKeys.includes('5'), `Snapshots contain exactly the 2 questions from Version 2 ([4, 5], found: ${JSON.stringify(snapshotKeys)})`);

    // ============================== SCENARIO E
    console.log('\n--- Scenario E: Strict Segregation Between Legacy (v1) & Modern (v2) Attempts ---');
    const newAttAStartRes = await httpProbe(`${BASE_URL}/api/student/tests/${paperAId}/start`, { method: 'POST', headers: { Cookie: studentBCookie, 'x-csrf-token': studentBCsrf } });
    assert(newAttAStartRes.status === 200 || newAttAStartRes.status === 201, 'Started modern attempt on Paper A (Version 2) for Student B');
    const newAttAId = newAttAStartRes.json?.attemptId;
    temporaryAttemptIds.push(newAttAId);
    const legacyQues = ((await httpProbe(`${BASE_URL}/api/student/tests/attempts/${legacyAttAId}/questions`, { headers: { Cookie: studentCookie } })).json?.questions || []).map((q) => q.id);
    const newQues = ((await httpProbe(`${BASE_URL}/api/student/tests/attempts/${newAttAId}/questions`, { headers: { Cookie: studentBCookie } })).json?.questions || []).map((q) => q.id);
    assert(JSON.stringify(legacyQues) === JSON.stringify([1, 2, 3]), `Legacy attempt on Paper A delivers Version 1 questions [1, 2, 3] (delivered: ${JSON.stringify(legacyQues)})`);
    assert(JSON.stringify(newQues) === JSON.stringify([4, 5]), `Modern attempt on Paper A delivers Version 2 questions [4, 5] (delivered: ${JSON.stringify(newQues)})`);
    assert(!legacyQues.some((id) => newQues.includes(id)), 'CRITICAL: Zero question collision or confusion between Version 1 and Version 2 attempts on same test paper');

    // ============================== CLEANUP (sandbox) + FINAL BASELINE
    console.log('\n--- 2. Cleanup of Temporary Fixtures (sandbox) ---');
    const cleanedAtts = JSON.parse(fs.readFileSync(FIXTURE.attempts, 'utf-8')).filter((a) => !temporaryAttemptIds.includes(a.id));
    writeJsonAtomic(FIXTURE.attempts, cleanedAtts);
    if (fs.existsSync(FIXTURE.attemptsMirror)) writeJsonAtomic(FIXTURE.attemptsMirror, cleanedAtts);
    console.log(`  ✓ Removed ${temporaryAttemptIds.length} temporary test attempts.`);
    for (const tid of temporaryTestPaperIds) {
      const delRes = await httpProbe(`${BASE_URL}/api/admin/test-series/${tid}`, { method: 'DELETE', headers: { Cookie: adminCookie, 'x-csrf-token': adminCsrf } });
      assert(delRes.status === 200, `Deleted temporary test paper #${tid}`);
    }

    console.log(`\n--- 3. Post-Audit Baseline Verification (${baselineCount} fixture attempts) ---`);
    const finalAttempts = JSON.parse(fs.readFileSync(FIXTURE.attempts, 'utf-8'));
    assert(finalAttempts.length === baselineCount, `Exactly ${baselineCount} baseline attempts preserved (count: ${finalAttempts.length})`);
    assert(JSON.stringify(finalAttempts.map((a) => a.id)) === JSON.stringify(baselineIds), 'Baseline attempt IDs and order unchanged');
    assert(JSON.stringify([...new Set(finalAttempts.map((a) => Number(a.paperId)))]) === JSON.stringify(baselinePaperIds), `Baseline attempts still reference paper(s) ${JSON.stringify(baselinePaperIds)}`);
    assert(finalAttempts.filter((a) => a.status === 'IN_PROGRESS').length === baselineInProgress, `Exactly ${baselineInProgress} baseline attempts remain IN_PROGRESS`);
    const finalCompleted = finalAttempts.find((a) => a.id === 'att_test_concurrent_1795026581477');
    assert(finalCompleted && finalCompleted.status === 'COMPLETED' && finalCompleted.result && finalCompleted.result.finalScore === 6, 'Baseline completed attempt intact with score 6/15');
    const protectedAfter = finalAttempts.find((a) => a.id === INVARIANTS.ATTEMPT_13_ID);
    assert(JSON.stringify(protectedAfter) === JSON.stringify(protectedBefore), `Protected historical attempt ${INVARIANTS.ATTEMPT_13_ID} byte-for-byte unchanged`);
    const finalHash = computeFileHash(FIXTURE.attempts);
    assert(initialHash === finalHash, `Fixture attempt store SHA-256 matches its pre-audit value (${String(finalHash).slice(0, 12)}…)`);
  } catch (err) {
    console.error('Fatal error in legacy preservation suite:', err);
    failed++;
  } finally {
    console.log('\n--- Test Cleanup & Server Teardown ---');
    serverProcess.kill('SIGTERM');
    await wait(1500);
    sandbox.cleanup();
    console.log('================================================================');
    console.log(`STAGE 3.2.1 TEST RESULTS: ${passed} PASSED | ${failed} FAILED`);
    console.log('================================================================\n');
    process.exit(failed > 0 ? 1 : 0);
  }
}

runLegacyPreservationTests().catch((err) => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
