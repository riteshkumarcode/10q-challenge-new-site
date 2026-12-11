#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — S1 AUTHENTICATION REMEDIATION SECURITY TESTS
//
// Exercises the REAL TypeScript modules (lib/auth/jwt.ts, lib/auth/session.ts,
// lib/auth/serverAuth.ts, /api/auth/login, /api/auth/bootstrap-admin) via jiti.
//
// Isolation: TEST_DATABASE_MODE=isolated + a disposable SQLite file inside a fresh
// OS temp directory (enforced by lib/db-guard.ts). No real users or sessions are
// read or modified. The temp directory is removed at the end.
//
// Usage: node scripts/test-auth-s1-remediation.js
// ==============================================================================

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const frontendDir = path.resolve(__dirname, '..', 'frontend');

// ---- Process roles ----
// runner          : creates a fresh OS temp root, spawns "main", then deletes the root
//                   (SQLite handles are released once the child exits; required on Windows).
// --main          : runs the test suite against <root>/auth-s1-test.db
// --bootstrap-child: first-run bootstrap checks against <root>/boot/auth-s1-test.db
const MODE = process.argv.includes('--bootstrap-child') ? 'boot' : process.argv.includes('--main') ? 'main' : 'runner';

let testRoot;
if (MODE === 'runner') {
  testRoot = fs.mkdtempSync(path.join(os.tmpdir(), '10q-s1-auth-'));
} else {
  testRoot = process.env.S1_TEST_ROOT;
  const tmp = path.resolve(os.tmpdir());
  if (!testRoot || !path.resolve(testRoot).startsWith(tmp) || !fs.existsSync(testRoot)) {
    console.error('[S1 TEST GUARD] S1_TEST_ROOT must be an existing directory inside the OS temp dir.');
    process.exit(2);
  }
}

// ---- Isolated environment (must be set before any auth module is loaded) ----
process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = testRoot;
process.env.TEST_SQLITE_PATH = path.join(testRoot, 'auth-s1-test.db');
delete process.env.DATABASE_URL;
delete process.env.DATA_STORE_DIR;

const TEST_SECRET = 'S1-test-only-secret-' + crypto.randomBytes(24).toString('hex');
const DEV_FALLBACK = '10QChallenge_SecureKey_SuperSecret_2026_Minimum256BitsLongRequired!';
const SETUP_SECRET = 'S1-setup-secret-' + crypto.randomBytes(12).toString('hex');

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
function setEnv({ nodeEnv, jwt, session }) {
  if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv;
  if (jwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = jwt;
  if (session === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = session;
}
setEnv({ nodeEnv: 'test', jwt: TEST_SECRET });
process.env.SETUP_ADMIN_SECRET = SETUP_SECRET;

const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), {
  alias: { '@': frontendDir },
  interopDefault: true,
  moduleCache: true,
});
const load = (rel) => jiti.import(path.join(frontendDir, rel));

let passed = 0;
let failed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  FAIL  ${name}\n        -> ${err && err.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

// Phase 4.4 fixture helpers: the identity column that lms_01 (scripts/migrate-auth-lms.js) adds, and a
// generated password blocklist (digests only) inside the disposable test root.
function ensurePublicIdColumn(AuthDb) {
  const db = AuthDb.getDb();
  const cols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
  if (!cols.includes('publicId')) {
    db.exec('ALTER TABLE users ADD COLUMN publicId TEXT');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_users_public_id ON users(publicId) WHERE publicId IS NOT NULL');
  }
}
function writeFixtureBlocklist() {
  const file = path.join(testRoot, 'config', `password-blocklist-${process.pid}.json`);
  if (!fs.existsSync(file)) require('./password-blocklist').writeBlocklist(file, {});
  return file;
}

// Sign an HS256 token with an arbitrary key, independent of the code under test.
function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function forgeToken(payload, key) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({ iat: now, exp: now + 3600, ...payload }));
  const sig = b64url(crypto.createHmac('sha256', key).update(`${header}.${body}`).digest());
  return `${header}.${body}.${sig}`;
}

async function main() {
  const jwt = await load('lib/auth/jwt.ts');
  const session = await load('lib/auth/session.ts');
  const serverAuth = await load('lib/auth/serverAuth.ts');
  const { AuthDb } = await load('lib/auth/database.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  const loginRoute = await load('app/api/auth/login/route.ts');
  const bootstrapRoute = await load('app/api/auth/bootstrap-admin/route.ts');

  const AUTH_COOKIE = session.AUTH_COOKIE_NAME;
  const CSRF_COOKIE = session.CSRF_COOKIE_NAME;
  const BASE = 'http://localhost:3000';

  function makeReq(url, { method = 'GET', headers = {}, cookies = {}, body } = {}) {
    const h = new Headers(headers);
    const cookieStr = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookieStr) h.set('cookie', cookieStr);
    if (body !== undefined) h.set('content-type', 'application/json');
    return new NextRequest(`${BASE}${url}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  // Disposable fixtures (isolated DB only)
  // Phase 4.4: sections of this suite run with NODE_ENV=production, where account creation requires
  // users.publicId (lms_01, applied by tenq-prod-init) and password setting requires the blocklist.
  ensurePublicIdColumn(AuthDb);
  process.env.PASSWORD_BLOCKLIST_FILE = writeFixtureBlocklist();
  const pwd = 'S1-Disposable-Pass#2026';
  const pwdHash = await hashPassword(pwd);
  const stamp = Date.now();
  const userA = AuthDb.createUser({ fullName: 'S1 Student A', email: `s1-a-${stamp}@test.invalid`, passwordHash: pwdHash, role: 'STUDENT', isActive: true });
  const userB = AuthDb.createUser({ fullName: 'S1 Student B', email: `s1-b-${stamp}@test.invalid`, passwordHash: pwdHash, role: 'STUDENT', isActive: true });
  assert(userA.id !== userB.id, 'fixture users must differ');

  // ---------------------------------------------------------------------------
  console.log('\nA. Missing / invalid JWT secret in production fails closed');
  const devSignedToken = await jwt.signJwt({ userId: userA.id, email: userA.email, role: 'STUDENT', sessionId: 'x', fullName: 'x' });

  await test('A1 production + no JWT_SECRET/SESSION_SECRET: signJwt throws JwtConfigurationError', async () => {
    setEnv({ nodeEnv: 'production' });
    let threw = null;
    try { await jwt.signJwt({ userId: 1, email: 'a@b.c', role: 'ADMIN', sessionId: 's', fullName: 'f' }); } catch (e) { threw = e; }
    assert(threw && threw.name === 'JwtConfigurationError', `expected JwtConfigurationError, got ${threw && threw.name}`);
    assert(!String(threw.message).includes(DEV_FALLBACK), 'error message must not contain a secret');
  });

  await test('A2 production + no secret: verifyJwt rejects a token forged with the old hardcoded fallback', async () => {
    setEnv({ nodeEnv: 'production' });
    const forged = forgeToken({ userId: userA.id, email: userA.email, role: 'ADMIN', sessionId: 'x', fullName: 'x' }, DEV_FALLBACK);
    assert((await jwt.verifyJwt(forged)) === null, 'forged fallback token must be rejected');
    assert((await jwt.verifyJwt(devSignedToken)) === null, 'any token must be rejected when secret is missing');
  });

  await test('A3 production + JWT_SECRET equal to public fallback: rejected', async () => {
    setEnv({ nodeEnv: 'production', jwt: DEV_FALLBACK });
    let threw = null;
    try { await jwt.signJwt({ userId: 1, email: 'a@b.c', role: 'ADMIN', sessionId: 's', fullName: 'f' }); } catch (e) { threw = e; }
    assert(threw && threw.name === 'JwtConfigurationError', 'fallback secret must be refused in production');
    const forged = forgeToken({ userId: userA.id, email: userA.email, role: 'ADMIN', sessionId: 'x', fullName: 'x' }, DEV_FALLBACK);
    assert((await jwt.verifyJwt(forged)) === null, 'fallback-signed token must not verify in production');
  });

  await test('A4 production + short secret (< 32 chars) / whitespace secret: rejected', async () => {
    for (const bad of ['short-secret', '                                        ']) {
      setEnv({ nodeEnv: 'production', jwt: bad });
      let threw = null;
      try { await jwt.signJwt({ userId: 1, email: 'a@b.c', role: 'ADMIN', sessionId: 's', fullName: 'f' }); } catch (e) { threw = e; }
      assert(threw && threw.name === 'JwtConfigurationError', `secret "${bad.trim() || '<whitespace>'}" must be refused`);
    }
  });

  await test('A5 production + no secret: validateSessionAndUser and requireAuth deny access', async () => {
    setEnv({ nodeEnv: 'test', jwt: TEST_SECRET });
    const s = await session.createAuthSession(userA, '127.0.0.1', 's1-test');
    setEnv({ nodeEnv: 'production' });
    const r = await session.validateSessionAndUser(s.token);
    assert(r.valid === false, 'must be invalid without a secret');
    const auth = await serverAuth.requireAuth(makeReq('/api/student/profile', { cookies: { [AUTH_COOKIE]: s.token } }));
    assert(auth.authenticated === false && auth.errorResponse.status === 401, 'requireAuth must return 401');
  });

  await test('A6 production + no secret: login endpoint fails closed (no auth cookie issued)', async () => {
    setEnv({ nodeEnv: 'production' });
    const res = await loginRoute.POST(makeReq('/api/auth/login', { method: 'POST', body: { email: userA.email, password: pwd }, headers: { 'x-forwarded-for': '10.0.0.61' } }));
    assert(res.status >= 500, `expected 5xx, got ${res.status}`);
    assert(!res.cookies.get(AUTH_COOKIE)?.value, 'no auth cookie may be issued');
  });

  await test('A7 production + valid strong secret: sign/verify works; SESSION_SECRET precedence preserved', async () => {
    setEnv({ nodeEnv: 'production', jwt: TEST_SECRET });
    const t = await jwt.signJwt({ userId: 7, email: 'p@q.r', role: 'STUDENT', sessionId: 's', fullName: 'f' });
    assert((await jwt.verifyJwt(t))?.userId === 7, 'strong secret must work in production');
    setEnv({ nodeEnv: 'production', session: TEST_SECRET });
    assert((await jwt.verifyJwt(t))?.userId === 7, 'SESSION_SECRET fallback must yield the identical key');
  });

  await test('A8 development without secret keeps the existing dev fallback (unchanged behaviour)', async () => {
    setEnv({ nodeEnv: 'development' });
    const t = await jwt.signJwt({ userId: 9, email: 'd@e.f', role: 'STUDENT', sessionId: 's', fullName: 'f' });
    const forged = forgeToken({ userId: 9, email: 'd@e.f', role: 'STUDENT', sessionId: 's', fullName: 'f' }, DEV_FALLBACK);
    assert((await jwt.verifyJwt(t))?.userId === 9, 'dev token must verify');
    assert((await jwt.verifyJwt(forged))?.userId === 9, 'dev fallback key must be byte-identical to the previous default');
  });

  // Remaining tests run in production mode with a strong secret.
  setEnv({ nodeEnv: 'production', jwt: TEST_SECRET });

  // ---------------------------------------------------------------------------
  console.log('\nB. Valid JWT with matching session');
  const sessA = await session.createAuthSession(userA, '127.0.0.1', 's1-test');
  const sessB = await session.createAuthSession(userB, '127.0.0.1', 's1-test');

  await test('B1 correct user+session is accepted', async () => {
    const r = await session.validateSessionAndUser(sessA.token);
    assert(r.valid === true, `expected valid, got ${r.reason}`);
    assert(r.user.id === userA.id && r.session.sessionId === sessA.sessionId, 'wrong identity resolved');
  });

  await test('B2 requireAuth (GET, cookie) authenticates user A', async () => {
    const auth = await serverAuth.requireAuth(makeReq('/api/student/profile', { cookies: { [AUTH_COOKIE]: sessA.token } }));
    assert(auth.authenticated === true && auth.user.id === userA.id, 'requireAuth must authenticate A');
  });

  // ---------------------------------------------------------------------------
  console.log('\nC. Session / user mismatch');
  await test('C1 token userId=A with sessionId belonging to B is rejected', async () => {
    const t = await jwt.signJwt({ userId: userA.id, email: userA.email, role: 'STUDENT', sessionId: sessB.sessionId, fullName: userA.fullName });
    const r = await session.validateSessionAndUser(t);
    assert(r.valid === false, 'mismatch must be rejected');
    assert(/does not belong/i.test(r.reason || ''), `unexpected reason: ${r.reason}`);
  });

  await test('C2 escalation attempt: token claims admin userId with attacker-owned session -> 401', async () => {
    const admin = AuthDb.createUser({ fullName: 'S1 Disposable Admin', email: `s1-admin-${stamp}@test.invalid`, passwordHash: pwdHash, role: 'ADMIN', isActive: true });
    const t = await jwt.signJwt({ userId: admin.id, email: admin.email, role: 'ADMIN', sessionId: sessB.sessionId, fullName: admin.fullName });
    const auth = await serverAuth.requireAdmin(makeReq('/api/admin/overview', { cookies: { [AUTH_COOKIE]: t } }));
    assert(auth.authenticated === false && auth.errorResponse.status === 401, 'must be 401');
  });

  // ---------------------------------------------------------------------------
  console.log('\nD. Invalid tokens');
  await test('D1 garbage / empty / malformed tokens are rejected', async () => {
    for (const t of ['', 'abc', 'a.b', 'a.b.c', 'x.y.z.w']) {
      assert((await jwt.verifyJwt(t)) === null, `token "${t}" must be rejected`);
      assert((await session.validateSessionAndUser(t)).valid === false, `token "${t}" must be invalid`);
    }
  });

  await test('D2 tampered payload (userId swapped without re-signing) is rejected', async () => {
    const [h, , s] = sessA.token.split('.');
    const now = Math.floor(Date.now() / 1000);
    const body = b64url(JSON.stringify({ userId: userB.id, email: userB.email, role: 'ADMIN', sessionId: sessA.sessionId, fullName: 'x', iat: now, exp: now + 3600 }));
    assert((await jwt.verifyJwt(`${h}.${body}.${s}`)) === null, 'tampered token must be rejected');
  });

  await test('D3 token signed with a different secret is rejected', async () => {
    const t = forgeToken({ userId: userA.id, email: userA.email, role: 'STUDENT', sessionId: sessA.sessionId, fullName: 'x' }, 'some-other-secret-value-with-enough-length');
    assert((await jwt.verifyJwt(t)) === null, 'foreign-key token must be rejected');
  });

  await test('D4 revoked session is rejected', async () => {
    const s = await session.createAuthSession(userA, '127.0.0.1', 's1-test');
    AuthDb.revokeSession(s.sessionId);
    const r = await session.validateSessionAndUser(s.token);
    assert(r.valid === false && /revoked/i.test(r.reason), `expected revoked, got ${r.reason}`);
  });

  await test('D5 deactivated user is rejected (account status check preserved)', async () => {
    const u = AuthDb.createUser({ fullName: 'S1 Inactive', email: `s1-inactive-${stamp}@test.invalid`, passwordHash: pwdHash, role: 'STUDENT', isActive: false });
    const s = await session.createAuthSession(u, '127.0.0.1', 's1-test');
    const r = await session.validateSessionAndUser(s.token);
    assert(r.valid === false && /deactivated/i.test(r.reason), `expected deactivated, got ${r.reason}`);
  });

  await test('D6 student token is refused by requireAdmin (role check preserved) -> 403', async () => {
    const auth = await serverAuth.requireAdmin(makeReq('/api/admin/overview', { cookies: { [AUTH_COOKIE]: sessA.token } }));
    assert(auth.authenticated === false && auth.errorResponse.status === 403, `expected 403, got ${auth.errorResponse && auth.errorResponse.status}`);
  });

  // ---------------------------------------------------------------------------
  console.log('\nE. Expired tokens / sessions');
  await test('E1 JWT with exp in the past is rejected', async () => {
    const t = await jwt.signJwt({ userId: userA.id, email: userA.email, role: 'STUDENT', sessionId: sessA.sessionId, fullName: 'x' }, -60);
    assert((await jwt.verifyJwt(t)) === null, 'expired JWT must be rejected');
    assert((await session.validateSessionAndUser(t)).valid === false, 'expired JWT must be invalid');
  });

  await test('E2 valid JWT whose DB session has expired is rejected', async () => {
    const sid = crypto.randomUUID();
    AuthDb.createSession({ sessionId: sid, userId: userA.id, csrfToken: 'c', expiresAt: new Date(Date.now() - 60000).toISOString(), ipAddress: null, userAgent: null });
    const t = await jwt.signJwt({ userId: userA.id, email: userA.email, role: 'STUDENT', sessionId: sid, fullName: 'x' });
    const r = await session.validateSessionAndUser(t);
    assert(r.valid === false && /expired/i.test(r.reason), `expected expired, got ${r.reason}`);
  });

  // ---------------------------------------------------------------------------
  console.log('\nF. Existing login flow');
  let loginToken = null;
  let loginCsrf = null;
  await test('F1 valid credentials -> 200, auth + CSRF cookies issued, token validates', async () => {
    const res = await loginRoute.POST(makeReq('/api/auth/login', { method: 'POST', body: { email: userA.email, password: pwd }, headers: { 'x-forwarded-for': '10.0.0.62' } }));
    const json = await res.json();
    assert(res.status === 200 && json.success === true, `expected 200, got ${res.status} ${json.error || ''}`);
    loginToken = res.cookies.get(AUTH_COOKIE)?.value;
    loginCsrf = res.cookies.get(CSRF_COOKIE)?.value;
    assert(loginToken && loginCsrf, 'both cookies must be set');
    assert(json.csrfToken === loginCsrf, 'response csrfToken must equal CSRF cookie');
    const r = await session.validateSessionAndUser(loginToken);
    assert(r.valid && r.user.id === userA.id && r.session.csrfToken === loginCsrf, 'issued session must validate');
  });

  await test('F2 wrong password -> 401, no auth cookie', async () => {
    const res = await loginRoute.POST(makeReq('/api/auth/login', { method: 'POST', body: { email: userA.email, password: 'wrong-pass' }, headers: { 'x-forwarded-for': '10.0.0.63' } }));
    assert(res.status === 401, `expected 401, got ${res.status}`);
    assert(!res.cookies.get(AUTH_COOKIE)?.value, 'no auth cookie on failure');
  });

  // ---------------------------------------------------------------------------
  console.log('\nG. Existing one-time admin bootstrap');
  const bootEmail = `s1-boot-${stamp}@test.invalid`;
  const bootPwd = 'S1-Bootstrap-Pass#2026';
  const bootBody = (secret) => ({ setupSecret: secret, fullName: 'S1 Bootstrap Admin', email: bootEmail, password: bootPwd });

  await test('G1 bootstrap is closed when an admin already exists (C2 fixture) -> 403', async () => {
    assert(AuthDb.countAdmins() >= 1, 'fixture admin expected');
    const res = await bootstrapRoute.POST(makeReq('/api/auth/bootstrap-admin', { method: 'POST', body: bootBody(SETUP_SECRET) }));
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });

  // Genuine first-run bootstrap: a child process creates its OWN fresh temp root + empty DB
  // (top-level isolation setup runs again in the child) and cleans it up on exit.
  await test('G2 first-run bootstrap: wrong secret 401, correct secret 200, second attempt 403, admin can log in', async () => {
    const { spawnSync } = require('child_process');
    const bootRoot = path.join(testRoot, 'boot');
    fs.mkdirSync(bootRoot, { recursive: true });
    const child = spawnSync(process.execPath, [__filename, '--bootstrap-child'], {
      env: { ...process.env, S1_TEST_ROOT: bootRoot },
      encoding: 'utf8',
      timeout: 120000,
    });
    const out = (child.stdout || '') + (child.stderr || '');
    assert(child.status === 0, `bootstrap child failed (exit ${child.status}):\n${out}`);
    assert(out.includes('BOOTSTRAP_CHILD_OK'), `bootstrap child did not confirm:\n${out}`);
  });

  // ---------------------------------------------------------------------------
  console.log('\nH. Existing CSRF contract (unchanged)');
  const csrfUrl = '/api/student/profile';
  await test('H1 GET without CSRF header is allowed', async () => {
    const auth = await serverAuth.requireAuth(makeReq(csrfUrl, { cookies: { [AUTH_COOKIE]: loginToken } }));
    assert(auth.authenticated === true, 'GET must not require CSRF');
  });

  await test('H2 cookie-auth POST without X-CSRF-Token -> 403', async () => {
    const auth = await serverAuth.requireAuth(makeReq(csrfUrl, { method: 'POST', cookies: { [AUTH_COOKIE]: loginToken, [CSRF_COOKIE]: loginCsrf }, body: {} }));
    assert(auth.authenticated === false && auth.errorResponse.status === 403, 'must be 403');
  });

  await test('H3 POST with X-CSRF-Token matching the session token -> allowed', async () => {
    // These checks run with NODE_ENV=production, where only the real site origin is trusted
    // (localhost origins are accepted in development/test only).
    const auth = await serverAuth.requireAuth(makeReq(csrfUrl, { method: 'POST', cookies: { [AUTH_COOKIE]: loginToken }, headers: { 'X-CSRF-Token': loginCsrf, origin: 'https://10qchallenge.tech' }, body: {} }));
    assert(auth.authenticated === true, 'session-bound CSRF must pass');
  });

  await test('H4 double-submit: header equals CSRF cookie (not session token) -> allowed', async () => {
    const ds = 'double-submit-' + crypto.randomBytes(8).toString('hex');
    const auth = await serverAuth.requireAuth(makeReq(csrfUrl, { method: 'POST', cookies: { [AUTH_COOKIE]: loginToken, [CSRF_COOKIE]: ds }, headers: { 'x-csrf-token': ds }, body: {} }));
    assert(auth.authenticated === true, 'double-submit must pass');
  });

  await test('H5 mismatched CSRF header -> 403', async () => {
    const auth = await serverAuth.requireAuth(makeReq(csrfUrl, { method: 'POST', cookies: { [AUTH_COOKIE]: loginToken, [CSRF_COOKIE]: loginCsrf }, headers: { 'X-CSRF-Token': 'wrong-token' }, body: {} }));
    assert(auth.authenticated === false && auth.errorResponse.status === 403, 'must be 403');
  });

  await test('H6 valid CSRF but untrusted Origin -> 403', async () => {
    const auth = await serverAuth.requireAuth(makeReq(csrfUrl, { method: 'POST', cookies: { [AUTH_COOKIE]: loginToken }, headers: { 'X-CSRF-Token': loginCsrf, origin: 'https://evil.example' }, body: {} }));
    assert(auth.authenticated === false && auth.errorResponse.status === 403, 'must be 403');
  });

  await test('H7 Bearer-authenticated POST still bypasses CSRF (existing contract)', async () => {
    const auth = await serverAuth.requireAuth(makeReq(csrfUrl, { method: 'POST', headers: { authorization: `Bearer ${loginToken}` }, body: {} }));
    assert(auth.authenticated === true, 'Bearer contract must be unchanged');
  });

  // ---------------------------------------------------------------------------
  // Phase H: login / registration refuse browser requests from untrusted origins (login CSRF),
  // with the same rule as password reset. Requests without Origin/Referer (non-browser) are unchanged.
  console.log('\nI. Login / registration origin validation (production rules)');
  const registerRoute = await load('app/api/auth/register/route.ts');
  const savedNodeEnv = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  let ipN = 100; const ipH = () => ({ 'x-forwarded-for': `10.0.1.${ipN++}` });
  const loginWith = (origin, extra = {}) => loginRoute.POST(makeReq('/api/auth/login', { method: 'POST', body: { email: userA.email, password: pwd }, headers: { ...ipH(), ...(origin ? { origin } : {}), ...extra } }));
  const BAD = [['old site', 'https://10qchallenge.in'], ['old www', 'https://www.10qchallenge.in'], ['.com', 'https://10qchallenge.com'], ['look-alike', 'https://10qchallenge.tech.evil.example'], ['plain http', 'http://10qchallenge.tech'], ['opaque', 'null'], ['foreign', 'https://evil.example']];
  for (const [label, origin] of BAD) {
    await test(`I1 login with Origin ${label} -> 403, no session cookie`, async () => {
      const res = await loginWith(origin);
      assert(res.status === 403, `expected 403, got ${res.status}`);
      assert(!res.headers.getSetCookie().some((c) => c.startsWith(`${AUTH_COOKIE}=`)), 'auth cookie set');
    });
  }
  await test('I2 login with a foreign Referer and no Origin -> 403', async () => {
    const res = await loginWith(null, { referer: 'https://10qchallenge.in/login' });
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });
  for (const origin of ['https://10qchallenge.tech', 'https://www.10qchallenge.tech']) {
    await test(`I3 login with Origin ${origin} -> 200 with session cookie`, async () => {
      const res = await loginWith(origin);
      assert(res.status === 200, `expected 200, got ${res.status}`);
      assert(res.headers.getSetCookie().some((c) => c.startsWith(`${AUTH_COOKIE}=`)), 'no auth cookie');
    });
  }
  await test('I4 login without Origin/Referer (non-browser client) -> 200 (contract unchanged)', async () => {
    const res = await loginWith(null);
    assert(res.status === 200, `expected 200, got ${res.status}`);
  });
  await test('I5 an untrusted-origin login does not count towards the account lockout', async () => {
    for (let i = 0; i < 5; i++) await loginRoute.POST(makeReq('/api/auth/login', { method: 'POST', body: { email: userA.email, password: 'wrong' }, headers: { ...ipH(), origin: 'https://evil.example' } }));
    const res = await loginWith('https://10qchallenge.tech');
    assert(res.status === 200, `expected 200, got ${res.status}`);
  });
  const regBody = (tag) => ({ fullName: 'S1 Origin Student', email: `s1-reg-${tag}-${stamp}@test.invalid`, password: 'S1-Register-Pass#2026x', targetExam: 'JEE' });
  for (const [label, origin] of BAD) {
    await test(`I6 register with Origin ${label} -> 403, no account created`, async () => {
      const b = regBody(`bad${ipN}`);
      const res = await registerRoute.POST(makeReq('/api/auth/register', { method: 'POST', body: b, headers: { ...ipH(), origin } }));
      assert(res.status === 403, `expected 403, got ${res.status}`);
      assert(!AuthDb.findUserByEmail(b.email), 'account was created');
    });
  }
  for (const [tag, origin] of [['tech', 'https://10qchallenge.tech'], ['www', 'https://www.10qchallenge.tech'], ['none', null]]) {
    await test(`I7 register with ${origin ? `Origin ${origin}` : 'no Origin (non-browser)'} -> 201, account created`, async () => {
      const b = regBody(tag);
      const res = await registerRoute.POST(makeReq('/api/auth/register', { method: 'POST', body: b, headers: { ...ipH(), ...(origin ? { origin } : {}) } }));
      assert([200, 201].includes(res.status), `expected 201, got ${res.status} ${await res.text()}`);
      assert(AuthDb.findUserByEmail(b.email), 'account not created');
    });
  }
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = savedNodeEnv;

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  return failed;
}

// Child process: genuine first-run bootstrap in its own fresh disposable DB.
async function bootstrapChild() {
  setEnv({ nodeEnv: 'production', jwt: TEST_SECRET });
  const { NextRequest } = await load('node_modules/next/server.js');
  const { AuthDb } = await load('lib/auth/database.ts');
  const bootstrapRoute = await load('app/api/auth/bootstrap-admin/route.ts');
  const loginRoute = await load('app/api/auth/login/route.ts');
  const serverAuth = await load('lib/auth/serverAuth.ts');
  const { AUTH_COOKIE_NAME } = await load('lib/auth/session.ts');
  const email = `s1-boot-${Date.now()}@test.invalid`;
  const password = 'S1-Bootstrap-Pass#2026';
  const req = (url, body, headers = {}) =>
    new NextRequest(`http://localhost:3000${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  if (AuthDb.countAdmins() !== 0) throw new Error('child DB must start empty');
  // Phase 4.4: in production a password can only be set with the reuse blocklist configured and
  // accounts are only created with users.publicId (lms_01). Same fixture preparation as main().
  ensurePublicIdColumn(AuthDb);
  process.env.PASSWORD_BLOCKLIST_FILE = writeFixtureBlocklist();
  const body = (s) => ({ setupSecret: s, fullName: 'S1 Bootstrap Admin', email, password });

  const wrong = await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', body('incorrect-secret-value')));
  if (wrong.status !== 401) throw new Error(`wrong secret expected 401, got ${wrong.status}`);

  const ok = await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', body(process.env.SETUP_ADMIN_SECRET)));
  const okJson = await ok.json();
  if (ok.status !== 200 || !okJson.success) throw new Error(`bootstrap expected 200, got ${ok.status} ${okJson.error}`);

  const again = await bootstrapRoute.POST(req('/api/auth/bootstrap-admin', body(process.env.SETUP_ADMIN_SECRET)));
  if (again.status !== 403) throw new Error(`second bootstrap expected 403, got ${again.status}`);

  const login = await loginRoute.POST(req('/api/auth/login', { email, password }, { 'x-forwarded-for': '10.0.0.64' }));
  if (login.status !== 200) throw new Error(`admin login expected 200, got ${login.status}`);
  const token = login.cookies.get(AUTH_COOKIE_NAME)?.value;
  const adminReq = new NextRequest('http://localhost:3000/api/admin/overview', { headers: { cookie: `${AUTH_COOKIE_NAME}=${token}` } });
  const auth = await serverAuth.requireAdmin(adminReq);
  if (!auth.authenticated || auth.user.role !== 'ADMIN') throw new Error('bootstrapped admin must pass requireAdmin');
  console.log('BOOTSTRAP_CHILD_OK');
}

function restoreEnv() {
  if (ORIGINAL_NODE_ENV === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = ORIGINAL_NODE_ENV;
}

if (MODE === 'boot') {
  bootstrapChild()
    .then(() => process.exit(0))
    .catch((e) => { console.error(e); process.exit(1); });
} else if (MODE === 'main') {
  main()
    .then((failedCount) => process.exit(failedCount === 0 ? 0 : 1))
    .catch((err) => { console.error('FATAL', err); process.exit(1); });
} else {
  restoreEnv();
  console.log('10Q S1 Authentication Remediation Tests');
  console.log(`Isolated DB root: ${testRoot}`);
  const { spawnSync } = require('child_process');
  const child = spawnSync(process.execPath, [__filename, '--main'], {
    env: { ...process.env, S1_TEST_ROOT: testRoot },
    stdio: 'inherit',
    timeout: 300000,
  });
  let removed = false;
  try { fs.rmSync(testRoot, { recursive: true, force: true }); removed = !fs.existsSync(testRoot); } catch (e) {
    console.error(`[cleanup] could not remove ${testRoot}: ${e.message}`);
  }
  console.log(`Disposable test root removed: ${removed}`);
  process.exit(child.status === 0 && removed ? 0 : 1);
}
