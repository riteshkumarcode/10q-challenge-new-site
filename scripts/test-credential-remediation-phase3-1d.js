#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.1D test suite: credential remediation, password reset, sessions, rate
// limiting, RBAC, identity isolation, acceptance recovery, runtime storage isolation.
//
// Every database used here is a disposable file under a fresh OS-temp directory. The real login
// databases, the repository data/ stores and the real isolated acceptance environment are only
// READ (hashed before and after; the suite fails if any of them changes). No account is registered
// into a real development or acceptance database.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const repo = path.resolve(__dirname, '..');
const frontendDir = path.join(repo, 'frontend');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// ---- protected real stores (read-only fingerprints) -------------------------------------------
const PROTECTED_FILES = [path.join(repo, 'database', '10q_auth_dev.db'), path.join(repo, 'frontend', 'database', '10q_auth_dev.db')].filter((p) => fs.existsSync(p));
function dirDigest(dir) {
  if (!fs.existsSync(dir)) return null;
  const parts = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.next')) walk(p); } else if (e.isFile()) parts.push(`${path.relative(dir, p)}:${sha(p)}`);
    }
  })(dir);
  return sha256(parts.join('\n'));
}
const PROTECTED_DIRS = [path.join(repo, 'data'), path.join(repo, 'frontend', 'data'),
  path.join(repo, 'isolated_acceptance_env', 'data'), path.join(repo, 'isolated_acceptance_env', 'database'), path.join(repo, 'isolated_acceptance_env', 'storage')];
const before = { files: PROTECTED_FILES.map(sha), dirs: PROTECTED_DIRS.map(dirDigest) };

// ---- isolated environment ----------------------------------------------------------------------
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'p31d-suite-'));
const STORE = path.join(T, 'store');
fs.mkdirSync(path.join(STORE, 'data'), { recursive: true });
const OUTBOX = path.join(T, 'outbox.jsonl');
for (const k of Object.keys(process.env)) if (/^(DATABASE_URL|EMAIL_|SMTP_|RESEND|SENDGRID|CONTENT_DATA_STORE_DIR)/.test(k)) delete process.env[k];
Object.assign(process.env, {
  // R6 fixture: simulate one trusted reverse proxy (as in production) so per-client X-Forwarded-For
  // addresses identify distinct clients; without it forwarding headers are ignored by design.
  TRUST_PROXY_HOPS: '1',
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: T, TEST_SQLITE_PATH: path.join(T, 'auth.db'), TEST_PGLITE_DIR: path.join(T, 'pg'),
  DATA_STORE_DIR: STORE, NODE_ENV: 'test', JWT_SECRET: 'p31d-' + crypto.randomBytes(24).toString('hex'),
  EMAIL_PROVIDER: 'test-outbox', EMAIL_FROM: 'no-reply@10qacceptance.local', EMAIL_TEST_OUTBOX: OUTBOX, APP_URL: 'http://localhost:3000',
});

{ // one module instance per .ts file (same shim as the other suites)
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
const load = (rel) => jiti.import(path.join(frontendDir, rel));

// ---- log capture: no secret may ever reach a log ------------------------------------------------
const logged = [];
for (const m of ['log', 'info', 'warn', 'error', 'debug']) {
  const orig = console[m].bind(console);
  console[m] = (...a) => { logged.push(a.map((x) => (typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(' ')); if (m === 'log' && /^\s*(PASS|FAIL)|^\n?\d+\./.test(String(a[0]))) orig(...a); };
}
const out = (s) => process.stdout.write(s + '\n');
const secrets = [];

let passed = 0, failed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; out(`  PASS  ${name}`); }
  catch (e) { failed++; failures.push(name); out(`  FAIL  ${name}\n        ${e && e.message ? e.message.split('\n')[0] : e}`); }
}
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }

(async () => {
  const { NextRequest } = await load('node_modules/next/server.js');
  const dbMod = await load('lib/auth/database.ts');
  const { AuthDb } = dbMod;
  const session = await load('lib/auth/session.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const CS = await load('lib/auth/credential-status.ts');
  const PR = await load('lib/auth/password-reset.ts');
  const loginRoute = await load('app/api/auth/login/route.ts');
  const meRoute = await load('app/api/auth/me/route.ts');
  const resetReqRoute = await load('app/api/auth/password-reset/request/route.ts');
  const resetConfirmRoute = await load('app/api/auth/password-reset/confirm/route.ts');
  const rolesRoute = await load('app/api/admin/roles/route.ts');
  const attemptsRoute = await load('app/api/student/tests/attempts/route.ts');
  const RS = await load('lib/storage/runtime-store.ts');
  const TA = await load('lib/db/test-attempts.ts');
  const LD = await load('lib/db/doubts.ts');
  const DOCS = await load('lib/documents/storage.ts');
  const ATT = await load('lib/doubts/attachments.ts');

  const BASE = 'http://localhost:3000';
  let ipN = 0;
  const freshIp = () => `10.31.${Math.floor(++ipN / 250)}.${ipN % 250}`;
  const req = (url, { method = 'GET', token, body, ip = freshIp(), headers = {} } = {}) => {
    const h = new Headers({ origin: BASE, host: 'localhost:3000', 'x-forwarded-for': ip, ...headers });
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    return new NextRequest(`${BASE}${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  };
  const json = async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) });
  const login = async (email, password, ip) => json(await loginRoute.POST(req('/api/auth/login', { method: 'POST', body: { email, password }, ip })));
  const pw = () => { const p = `P31d-${crypto.randomBytes(9).toString('base64url')}-Aa9!`; secrets.push(p); return p; };
  const db = () => AuthDb.getDb();
  const mkUser = async (email, role, password, extra = {}) => {
    const now = new Date().toISOString();
    const r = db().prepare('INSERT INTO users (fullName, email, mobileNumber, passwordHash, role, targetExam, isActive, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
      .run(extra.fullName || 'P31D User', email, null, await hashPassword(password), role, null, now, now);
    const id = Number(r.lastInsertRowid);
    if (extra.adminRole) db().prepare('UPDATE users SET adminRole = ? WHERE id = ?').run(extra.adminRole, id);
    return id;
  };
  const outbox = () => (fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const tokenFrom = (msg) => { const m = /reset-password\?token=([A-Za-z0-9_%-]+)/.exec(msg.text); return m ? decodeURIComponent(m[1]) : null; };

  // =============================================================================================
  out('\n1. Compromised credentials: authentication blocked, sessions invalidated (kept as evidence)');
  const pA = pw(), pAdmin = pw();
  const A = await mkUser('p31d.student.a@test.invalid', 'STUDENT', pA);
  const ADM = await mkUser('p31d.admin@test.invalid', 'ADMIN', pAdmin, { adminRole: 'SUPER_ADMIN' });
  let tokA;
  await test('baseline: the account logs in and its session works', async () => {
    const r = await login('p31d.student.a@test.invalid', pA);
    assert(r.status === 200, `login ${r.status}`);
    tokA = (await session.createAuthSession(AuthDb.findUserById(A), '127.0.0.1', 'p31d')).token;
    assert((await meRoute.GET(req('/api/auth/me', { token: tokA }))).status === 200, 'me');
  });
  const sessionsBefore = Number(db().prepare('SELECT COUNT(*) c FROM user_sessions WHERE userId = ?').get(A).c);
  await test('marking the credential exposed revokes sessions, neutralises the hash, audits without secrets', async () => {
    const r = CS.markCredentialExposed(A, 'RESET_REQUIRED', 'shared test password exposed', { id: ADM, ip: '127.0.0.1' });
    assert(r.ok && r.revokedSessions >= 1, JSON.stringify(r));
    const u = db().prepare('SELECT passwordHash, credentialStatus, isActive FROM users WHERE id = ?').get(A);
    assert(u.credentialStatus === 'RESET_REQUIRED' && String(u.passwordHash).startsWith(CS.NEUTRALISED_PASSWORD_PREFIX) && Number(u.isActive) === 1);
    const n = Number(db().prepare('SELECT COUNT(*) c FROM user_sessions WHERE userId = ?').get(A).c);
    assert(n === sessionsBefore, `session rows deleted (${sessionsBefore} -> ${n})`);
    assert(Number(db().prepare('SELECT COUNT(*) c FROM user_sessions WHERE userId = ? AND isRevoked = 0').get(A).c) === 0, 'open sessions remain');
    const log = db().prepare("SELECT details FROM admin_activity_logs WHERE action = 'CREDENTIAL_MARKED_EXPOSED' AND entityId = ?").get(String(A));
    assert(log && !log.details.includes(pA) && !/scrypt\$/.test(log.details), 'audit row missing or contains a secret');
  });
  await test('an existing session of the flagged account is rejected', async () => {
    assert((await meRoute.GET(req('/api/auth/me', { token: tokA }))).status === 401);
  });
  await test('even a session created after flagging is rejected while the status is set', async () => {
    const t = (await session.createAuthSession(AuthDb.findUserById(A), '127.0.0.1', 'p31d')).token;
    assert((await meRoute.GET(req('/api/auth/me', { token: t }))).status === 401);
  });
  await test('the exposed password no longer authenticates; response identical to wrong password / unknown account', async () => {
    const a = await login('p31d.student.a@test.invalid', pA);
    const b = await login('p31d.student.a@test.invalid', pA + 'x');
    const c = await login('p31d.nobody@test.invalid', pA);
    assert(a.status === 401 && b.status === 401 && c.status === 401, `${a.status}/${b.status}/${c.status}`);
    assert(JSON.stringify(a.body) === JSON.stringify(b.body) && JSON.stringify(b.body) === JSON.stringify(c.body), 'responses differ');
  });
  await test('revoked sessions of a flagged account cannot be deleted (evidence trigger)', async () => {
    let e = null; try { db().prepare('DELETE FROM user_sessions WHERE userId = ?').run(A); } catch (x) { e = x; }
    assert(e, 'delete succeeded');
  });

  // =============================================================================================
  out('\n2. Forced reset: e-mailed single-use, hashed, time-limited token; no enumeration');
  let tokenA;
  await test('reset request for the account e-mails a link; the response never contains the token', async () => {
    const r = await json(await resetReqRoute.POST(req('/api/auth/password-reset/request', { method: 'POST', body: { email: 'p31d.student.a@test.invalid' } })));
    assert(r.status === 200 && r.body.message === PR.GENERIC_RESET_REQUEST_MESSAGE, JSON.stringify(r));
    const msgs = outbox().filter((m) => m.to === 'p31d.student.a@test.invalid');
    assert(msgs.length === 1, `messages ${msgs.length}`);
    tokenA = tokenFrom(msgs[0]);
    secrets.push(tokenA);
    assert(tokenA && !JSON.stringify(r.body).includes(tokenA));
  });
  await test('only the SHA-256 of the token is stored', async () => {
    const rows = db().prepare('SELECT tokenHash FROM password_reset_tokens WHERE userId = ?').all(A);
    assert(rows.length >= 1 && rows.every((r) => r.tokenHash !== tokenA) && rows.some((r) => r.tokenHash === sha256(tokenA)));
  });
  await test('unknown and deactivated accounts get the identical response and no e-mail (no enumeration)', async () => {
    const dId = await mkUser('p31d.inactive@test.invalid', 'STUDENT', pw());
    db().prepare('UPDATE users SET isActive = 0 WHERE id = ?').run(dId);
    const n0 = outbox().length;
    const known = await json(await resetReqRoute.POST(req('/api/auth/password-reset/request', { method: 'POST', body: { email: 'p31d.admin@test.invalid' } })));
    const unknown = await json(await resetReqRoute.POST(req('/api/auth/password-reset/request', { method: 'POST', body: { email: 'p31d.ghost@test.invalid' } })));
    const inactive = await json(await resetReqRoute.POST(req('/api/auth/password-reset/request', { method: 'POST', body: { email: 'p31d.inactive@test.invalid' } })));
    assert(known.status === unknown.status && unknown.status === inactive.status, 'status differs');
    assert(JSON.stringify(known.body) === JSON.stringify(unknown.body) && JSON.stringify(unknown.body) === JSON.stringify(inactive.body), 'body differs');
    const sent = outbox().slice(n0).map((m) => m.to);
    assert(sent.length === 1 && sent[0] === 'p31d.admin@test.invalid', JSON.stringify(sent));
    for (const m of outbox().slice(n0)) secrets.push(tokenFrom(m));
  });
  await test('a weak new password is refused and does not consume the token', async () => {
    const r = await resetConfirmRoute.POST(req('/api/auth/password-reset/confirm', { method: 'POST', body: { token: tokenA, password: 'short' } }));
    assert(r.status === 400, `status ${r.status}`);
    assert(db().prepare('SELECT usedAt FROM password_reset_tokens WHERE tokenHash = ?').get(sha256(tokenA)).usedAt === null);
  });
  const newA = pw();
  await test('a valid token resets the password, clears the status and revokes every session', async () => {
    await session.createAuthSession(AuthDb.findUserById(A), '127.0.0.1', 'p31d');
    const r = await json(await resetConfirmRoute.POST(req('/api/auth/password-reset/confirm', { method: 'POST', body: { token: tokenA, password: newA } })));
    assert(r.status === 200, JSON.stringify(r));
    const u = db().prepare('SELECT credentialStatus, passwordChangedAt FROM users WHERE id = ?').get(A);
    assert(u.credentialStatus === null && u.passwordChangedAt, JSON.stringify(u));
    assert(Number(db().prepare('SELECT COUNT(*) c FROM user_sessions WHERE userId = ? AND isRevoked = 0').get(A).c) === 0);
  });
  await test('after the reset: new password works, exposed password does not', async () => {
    assert((await login('p31d.student.a@test.invalid', newA)).status === 200);
    assert((await login('p31d.student.a@test.invalid', pA)).status === 401);
  });
  await test('token reuse is refused with the generic message', async () => {
    const r = await json(await resetConfirmRoute.POST(req('/api/auth/password-reset/confirm', { method: 'POST', body: { token: tokenA, password: pw() } })));
    assert(r.status === 400 && r.body.error === PR.GENERIC_RESET_INVALID_MESSAGE, JSON.stringify(r));
  });
  await test('an expired token is refused', async () => {
    const t = PR.issuePasswordResetToken(A, Date.now() - PR.RESET_TOKEN_TTL_MS - 1000); secrets.push(t);
    const r = PR.resetPasswordWithToken(t, await hashPassword(pw()));
    assert(!r.ok && r.error === PR.GENERIC_RESET_INVALID_MESSAGE);
  });
  await test('issuing a new token revokes the previous one', async () => {
    const t1 = PR.issuePasswordResetToken(A); const t2 = PR.issuePasswordResetToken(A); secrets.push(t1, t2);
    assert(!PR.resetPasswordWithToken(t1, await hashPassword(pw())).ok, 'old token still valid');
    const r = PR.resetPasswordWithToken(t2, await hashPassword(newA));
    assert(r.ok, 'new token invalid');
  });
  await test('a token cannot reset an account deactivated after it was issued', async () => {
    const id = await mkUser('p31d.later.inactive@test.invalid', 'STUDENT', pw());
    const t = PR.issuePasswordResetToken(id); secrets.push(t);
    db().prepare('UPDATE users SET isActive = 0 WHERE id = ?').run(id);
    assert(!PR.resetPasswordWithToken(t, await hashPassword(pw())).ok);
  });
  await test('a random / malformed token is refused', async () => {
    for (const t of ['', 'x', crypto.randomBytes(32).toString('base64url'), 'a'.repeat(500)]) {
      const r = await json(await resetConfirmRoute.POST(req('/api/auth/password-reset/confirm', { method: 'POST', body: { token: t, password: pw() } })));
      assert(r.status === 400, `status ${r.status}`);
    }
  });

  // =============================================================================================
  out('\n3. Rate limiting');
  await test('login: 5 failures from one IP lock that account+IP (429), even for the correct password', async () => {
    const p = pw(); await mkUser('p31d.rl@test.invalid', 'STUDENT', p);
    for (let i = 0; i < 5; i++) await login('p31d.rl@test.invalid', 'wrong-' + i, '10.98.0.1');
    const r = await login('p31d.rl@test.invalid', p, '10.98.0.1');
    assert(r.status === 429, `status ${r.status}`);
  });
  await test('login: 20 failures for one account from rotating IPs lock the account everywhere (429)', async () => {
    const p = pw(); await mkUser('p31d.rl2@test.invalid', 'STUDENT', p);
    for (let i = 0; i < 20; i++) await login('p31d.rl2@test.invalid', 'wrong-' + i);
    const r = await login('p31d.rl2@test.invalid', p);
    assert(r.status === 429, `status ${r.status}`);
  });
  await test('login: 30 failures from one IP across many accounts are limited (429)', async () => {
    const ip = '10.99.1.1';
    let last;
    for (let i = 0; i < 31; i++) last = await login(`p31d.spray.${i}@test.invalid`, 'wrong', ip);
    assert(last.status === 429, `status ${last.status}`);
  });
  await test('reset request: 4th request for one e-mail is limited, identically for unknown e-mails', async () => {
    const go = async (email) => { let r; for (let i = 0; i < 4; i++) r = await resetReqRoute.POST(req('/api/auth/password-reset/request', { method: 'POST', body: { email } })); return r.status; };
    const a = await go('p31d.admin@test.invalid');
    const b = await go('p31d.ghost2@test.invalid');
    assert(a === 429 && b === 429, `${a}/${b}`);
    for (const m of outbox()) secrets.push(tokenFrom(m));
  });
  await test('reset confirm: 11th attempt from one IP is limited (429)', async () => {
    let r; for (let i = 0; i < 11; i++) r = await resetConfirmRoute.POST(req('/api/auth/password-reset/confirm', { method: 'POST', ip: '10.99.2.2', body: { token: crypto.randomBytes(32).toString('base64url'), password: pw() } }));
    assert(r.status === 429, `status ${r.status}`);
  });

  // =============================================================================================
  out('\n4. RBAC and Super Admin readiness');
  await test('a role-less administrator cannot use admin APIs (403)', async () => {
    const id = await mkUser('p31d.roleless@test.invalid', 'ADMIN', pw());
    const t = (await session.createAuthSession(AuthDb.findUserById(id), '127.0.0.1', 'p31d')).token;
    assert((await rolesRoute.GET(req('/api/admin/roles', { token: t }))).status === 403);
  });
  await test('a Super Admin works until its credential is flagged, then is refused', async () => {
    const t = (await session.createAuthSession(AuthDb.findUserById(ADM), '127.0.0.1', 'p31d')).token;
    assert((await rolesRoute.GET(req('/api/admin/roles', { token: t }))).status === 200, 'before');
    const id = await mkUser('p31d.super2@test.invalid', 'ADMIN', pw(), { adminRole: 'SUPER_ADMIN' });
    const t2 = (await session.createAuthSession(AuthDb.findUserById(id), '127.0.0.1', 'p31d')).token;
    CS.markCredentialExposed(id, 'RESET_REQUIRED', 'test', { id: ADM });
    const r = (await rolesRoute.GET(req('/api/admin/roles', { token: t2 }))).status;
    assert(r === 401 || r === 403, `status ${r}`);
  });
  await test('a student cannot use admin APIs', async () => {
    const t = (await session.createAuthSession(AuthDb.findUserById(A), '127.0.0.1', 'p31d')).token;
    const s = (await rolesRoute.GET(req('/api/admin/roles', { token: t }))).status;
    assert(s === 401 || s === 403, `status ${s}`);
  });

  const { assignAdminRole, credentialGate, scriptsContainRetiredPasswords } = require('./assign-admin-role');
  // A raw (non-WAL) copy of the current test DB for the offline tool.
  const gateDb = path.join(T, 'gate.db');
  db().exec(`VACUUM INTO '${gateDb.replace(/'/g, "''")}'`);
  const g = new DatabaseSync(gateDb);
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const nowIso = iso(now);
  const insUser = (email, extra) => Number(g.prepare(`INSERT INTO users (fullName, email, passwordHash, role, isActive, createdAt, updatedAt, adminRole, credentialStatus, passwordChangedAt) VALUES ('G', ?, 'scrypt$x', 'ADMIN', 1, ?, ?, NULL, ?, ?)`).run(email, nowIso, nowIso, extra.status || null, extra.changed || null).lastInsertRowid);
  const insSess = (uid, createdMs, revoked = 0) => g.prepare('INSERT INTO user_sessions (sessionId, userId, csrfToken, expiresAt, isRevoked, ipAddress, userAgent, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), uid, 'c', iso(now + 3600e3), revoked, '127.0.0.1', 'p31d', iso(createdMs));
  g.exec("UPDATE users SET adminRole = NULL WHERE adminRole = 'SUPER_ADMIN'");
  const gFlag = insUser('gate.flag@test.invalid', { status: 'RESET_REQUIRED' });
  const gNoRot = insUser('gate.norot@test.invalid', {});
  const gStale = insUser('gate.stale@test.invalid', { changed: iso(now - 60e3) }); insSess(gStale, now - 3600e3); insSess(gStale, now - 1000);
  const gNoFresh = insUser('gate.nofresh@test.invalid', { changed: iso(now - 60e3) }); insSess(gNoFresh, now - 3600e3, 1);
  const gReady = insUser('gate.ready@test.invalid', { changed: iso(now - 60e3) }); insSess(gReady, now - 3600e3, 1); insSess(gReady, now - 1000);
  g.close();
  const G = (id, email, o = {}) => assignAdminRole({ db: gateDb, userId: id, email, role: 'SUPER_ADMIN', operator: 'P31D Test', scanScripts: () => [], ...o });
  await test('assign-admin-role refuses a flagged account (any role)', async () => {
    assert(/credentialStatus/.test(G(gFlag, 'gate.flag@test.invalid', { ownerConfirmedMailbox: true }).reason || ''));
    assert(assignAdminRole({ db: gateDb, userId: gFlag, email: 'gate.flag@test.invalid', role: 'CONTENT_MANAGER', operator: 'P31D Test' }).refused);
  });
  await test('SUPER_ADMIN requires --owner-confirmed-mailbox', async () => {
    assert(/owner-confirmed-mailbox/.test(G(gReady, 'gate.ready@test.invalid').reason || ''));
  });
  await test('SUPER_ADMIN requires a password rotated after the exposure', async () => {
    assert(/not rotated/.test(G(gNoRot, 'gate.norot@test.invalid', { ownerConfirmedMailbox: true }).reason || ''));
  });
  await test('SUPER_ADMIN requires every pre-reset session to be revoked', async () => {
    assert(/pre-date/.test(G(gStale, 'gate.stale@test.invalid', { ownerConfirmedMailbox: true }).reason || ''));
  });
  await test('SUPER_ADMIN requires a fresh login after the reset', async () => {
    assert(/no login since/.test(G(gNoFresh, 'gate.nofresh@test.invalid', { ownerConfirmedMailbox: true }).reason || ''));
  });
  await test('SUPER_ADMIN refused while retired shared passwords remain in scripts', async () => {
    assert(/retired shared test passwords/.test(G(gReady, 'gate.ready@test.invalid', { ownerConfirmedMailbox: true, scanScripts: () => ['scripts/x.js'] }).reason || ''));
  });
  await test('all conditions met: dry run accepted, nothing written', async () => {
    const h = sha(gateDb);
    const r = G(gReady, 'gate.ready@test.invalid', { ownerConfirmedMailbox: true });
    assert(r.ok && !r.applied, r.reason);
    assert(sha(gateDb) === h);
  });
  await test('the repository scripts contain no retired shared password (scanner, hash-based)', async () => {
    assert(scriptsContainRetiredPasswords().length === 0);
    assert(!fs.readFileSync(path.join(__dirname, 'assign-admin-role.js'), 'utf8').match(/Pass[A-Za-z0-9!@#$%^&*._-]{6,}['"`]/), 'literal in gate source');
  });
  await test('alternative owner-admin procedure: no usable password -> e-mail reset -> fresh login -> gated SUPER_ADMIN', async () => {
    const { createOwnerAdmin } = require('./create-owner-admin');
    const ownerDb = path.join(T, 'owner.db');
    db().exec(`VACUUM INTO '${ownerDb.replace(/'/g, "''")}'`);
    { // Phase 4.3: the offline bootstrap now only creates the FIRST administrator (G-2) and needs
      // users.publicId (G-1). On this synthetic copy, demote the suite's admins and add the column.
      const d = new DatabaseSync(ownerDb);
      d.exec("UPDATE users SET adminRole = NULL WHERE adminRole = 'SUPER_ADMIN'");
      d.exec("UPDATE users SET role = 'STUDENT', adminRole = NULL WHERE role = 'ADMIN'");
      if (!d.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'publicId')) d.exec('ALTER TABLE users ADD COLUMN publicId TEXT');
      d.close();
    }
    const email = 'owner.new.admin@test.invalid';
    assert(createOwnerAdmin({ db: ownerDb, email, fullName: 'Owner', operator: 'P31D Test' }).refused, 'test domain accepted');
    const h = sha(ownerDb);
    const dry = createOwnerAdmin({ db: ownerDb, email, fullName: 'Owner', operator: 'P31D Test', allowTestDomain: true });
    assert(dry.ok && !dry.applied && sha(ownerDb) === h, 'dry run wrote');
    const c = createOwnerAdmin({ db: ownerDb, email, fullName: 'Owner', operator: 'P31D Test', allowTestDomain: true, confirm: true });
    assert(c.ok && c.applied, c.reason);
    assert(createOwnerAdmin({ db: ownerDb, email, fullName: 'Owner', operator: 'P31D Test', allowTestDomain: true, confirm: true }).refused, 'duplicate');
    const newPw = pw();
    dbMod.closeSqliteDb(); const prev = process.env.TEST_SQLITE_PATH; process.env.TEST_SQLITE_PATH = ownerDb;
    try {
      assert((await login(email, 'anything-at-all-1A!')).status === 401, 'login before reset');
      const t = PR.issuePasswordResetToken(c.plan.id); secrets.push(t);
      assert(PR.resetPasswordWithToken(t, await hashPassword(newPw)).ok, 'reset');
      assert((await login(email, newPw)).status === 200, 'fresh login');
    } finally { dbMod.closeSqliteDb(); process.env.TEST_SQLITE_PATH = prev; }
    const G2 = (o) => assignAdminRole({ db: ownerDb, userId: c.plan.id, email, role: 'SUPER_ADMIN', operator: 'P31D Test', scanScripts: () => [], ...o });
    assert(/owner-confirmed-mailbox/.test(G2({}).reason || ''), 'gate without mailbox flag');
    const ok = G2({ ownerConfirmedMailbox: true, confirm: true });
    assert(ok.ok && ok.applied, ok.reason);
    const d = new DatabaseSync(ownerDb, { readOnly: true });
    try { assert(d.prepare("SELECT COUNT(*) c FROM users WHERE adminRole = 'SUPER_ADMIN'").get().c === 1); } finally { d.close(); }
  });

  // =============================================================================================
  out('\n5. Student identity isolation');
  await test('attempts are visible only to their owner', async () => {
    const pB = pw();
    const B = await mkUser('p31d.student.b@test.invalid', 'STUDENT', pB);
    const file = path.join(STORE, 'data', 'test-attempts.json');
    fs.writeFileSync(file, JSON.stringify([{ id: 'att-p31d-1', studentId: A, paperId: 1, status: 'COMPLETED', startedAt: nowIso, submittedAt: nowIso, score: 1, answers: {} }]));
    const ta = (await session.createAuthSession(AuthDb.findUserById(A), '127.0.0.1', 'p31d')).token;
    const tb = (await session.createAuthSession(AuthDb.findUserById(B), '127.0.0.1', 'p31d')).token;
    const ra = await json(await attemptsRoute.GET(req('/api/student/tests/attempts', { token: ta })));
    const rb = await json(await attemptsRoute.GET(req('/api/student/tests/attempts', { token: tb })));
    const n = (b) => (Array.isArray(b.data) ? b.data.length : Array.isArray(b.attempts) ? b.attempts.length : -1);
    assert(ra.status === 200 && rb.status === 200 && n(ra.body) === 1 && n(rb.body) === 0, `${n(ra.body)}/${n(rb.body)}`);
  });

  // =============================================================================================
  out('\n6. Remediation script (temporary databases only)');
  const R = require('./remediate-exposed-credentials');
  const remDb = path.join(T, 'rem.db');
  // Build a self-contained, non-WAL database: two exposed test accounts + one that must not be touched.
  const r1p = pw(), r2p = pw(), r3p = pw();
  const R1 = await mkUser('rem.student@test.invalid', 'STUDENT', r1p);
  const R2 = await mkUser('rem.admin@test.invalid', 'ADMIN', r2p);
  const R3 = await mkUser('rem.untouched@test.invalid', 'STUDENT', r3p);
  for (const id of [R1, R2, R2]) await session.createAuthSession(AuthDb.findUserById(id), '127.0.0.1', 'p31d');
  db().exec(`VACUUM INTO '${remDb.replace(/'/g, "''")}'`);
  const allow = path.join(T, 'allow.json');
  fs.writeFileSync(allow, JSON.stringify({ accounts: [
    { id: R1, emailSha256: sha256('rem.student@test.invalid'), role: 'STUDENT', category: 'TEST_STUDENT', action: 'DEACTIVATE_TEST_ACCOUNT' },
    { id: R2, emailSha256: sha256('rem.admin@test.invalid'), role: 'ADMIN', category: 'TEST', action: 'REQUIRE_RESET' },
  ] }));
  const planFile = path.join(T, 'rem-plan.json');
  const quiet = (fn) => { try { return fn(); } catch (e) { return e; } };
  await test('dry run is the default and writes nothing to the database', async () => {
    const h = sha(remDb);
    const r = R.main(['--db', remDb, '--allowlist', allow, '--plan-out', planFile]);
    assert(r.mode === 'dry-run' && r.plan.problems.length === 0 && sha(remDb) === h);
  });
  const backup = path.join(T, 'rem-backup.db');
  fs.copyFileSync(remDb, backup);
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  const applyArgs = (o = {}) => { const a = { '--db': remDb, '--allowlist': allow, '--plan': planFile, '--confirm-db-sha256': plan.dbSha256, '--backup': backup, '--operator': 'P31D Test', ...o }; return ['--apply', ...Object.entries(a).filter(([, v]) => v !== null).flat()]; };
  await test('apply refuses without plan / confirmation / backup / operator', async () => {
    for (const k of ['--plan', '--confirm-db-sha256', '--backup', '--operator']) assert(quiet(() => R.main(applyArgs({ [k]: null }))) instanceof R.RefusedError, k);
  });
  await test('apply refuses a wrong --confirm-db-sha256', async () => {
    assert(quiet(() => R.main(applyArgs({ '--confirm-db-sha256': 'f'.repeat(64) }))) instanceof R.RefusedError);
  });
  await test('apply refuses a backup that is not byte-identical', async () => {
    const bad = path.join(T, 'bad-backup.db'); fs.writeFileSync(bad, 'x');
    assert(quiet(() => R.main(applyArgs({ '--backup': bad }))) instanceof R.RefusedError);
    assert(quiet(() => R.main(applyArgs({ '--backup': remDb }))) instanceof R.RefusedError, 'backup == db');
  });
  await test('apply refuses when the allowlist changed since the preview', async () => {
    const orig = fs.readFileSync(allow);
    fs.writeFileSync(allow, orig.toString().replace('"TEST"', '"TEST2"'));
    try { assert(quiet(() => R.main(applyArgs())) instanceof R.RefusedError); } finally { fs.writeFileSync(allow, orig); }
  });
  await test('apply refuses when a -wal file is present', async () => {
    fs.writeFileSync(remDb + '-wal', 'x');
    try { assert(quiet(() => R.main(applyArgs())) instanceof R.RefusedError); } finally { fs.unlinkSync(remDb + '-wal'); }
  });
  await test('apply refuses when the database changed since the preview', async () => {
    const copy = path.join(T, 'rem-copy.db'); fs.copyFileSync(remDb, copy);
    const d = new DatabaseSync(remDb); d.prepare("UPDATE users SET fullName = 'changed' WHERE id = ?").run(R3); d.close();
    try { assert(quiet(() => R.main(applyArgs())) instanceof R.RefusedError); } finally { fs.copyFileSync(copy, remDb); }
    assert(sha(remDb) === plan.dbSha256, 'restore failed');
  });
  await test('a preview with an e-mail mismatch can never be applied', async () => {
    const badAllow = path.join(T, 'allow-bad.json');
    fs.writeFileSync(badAllow, JSON.stringify({ accounts: [{ id: R3, emailSha256: sha256('someone.else@test.invalid'), action: 'REQUIRE_RESET' }] }));
    const p2 = path.join(T, 'plan-bad.json');
    const r = R.main(['--db', remDb, '--allowlist', badAllow, '--plan-out', p2]);
    assert(r.plan.problems.length === 1);
    assert(quiet(() => R.main(['--apply', '--db', remDb, '--allowlist', badAllow, '--plan', p2, '--confirm-db-sha256', r.plan.dbSha256, '--backup', backup, '--operator', 'x'])) instanceof R.RefusedError);
  });
  await test('apply on the temporary DB: statuses set, sessions revoked but kept, nothing deleted, audited', async () => {
    const d0 = new DatabaseSync(remDb, { readOnly: true });
    const pre = { users: d0.prepare('SELECT COUNT(*) c FROM users').get().c, sessions: d0.prepare('SELECT COUNT(*) c FROM user_sessions').get().c, logs: d0.prepare('SELECT COUNT(*) c FROM admin_activity_logs').get().c,
      r3: JSON.stringify(d0.prepare('SELECT * FROM users WHERE id = ?').get(R3)) };
    d0.close();
    const r = R.main(applyArgs());
    assert(r.mode === 'apply' && r.result.results.length === 2);
    const d = new DatabaseSync(remDb, { readOnly: true });
    try {
      assert(d.prepare('SELECT COUNT(*) c FROM users').get().c === pre.users, 'users deleted');
      assert(d.prepare('SELECT COUNT(*) c FROM user_sessions').get().c === pre.sessions, 'sessions deleted');
      assert(d.prepare('SELECT COUNT(*) c FROM admin_activity_logs').get().c === pre.logs + 2, 'audit rows');
      const u1 = d.prepare('SELECT * FROM users WHERE id = ?').get(R1), u2 = d.prepare('SELECT * FROM users WHERE id = ?').get(R2);
      assert(u1.credentialStatus === 'COMPROMISED' && Number(u1.isActive) === 0 && u1.passwordHash.startsWith(R.NEUTRALISED_PASSWORD_PREFIX));
      assert(u2.credentialStatus === 'RESET_REQUIRED' && Number(u2.isActive) === 1 && u2.passwordHash.startsWith(R.NEUTRALISED_PASSWORD_PREFIX));
      assert(d.prepare('SELECT COUNT(*) c FROM user_sessions WHERE userId IN (?, ?) AND isRevoked = 0').get(R1, R2).c === 0, 'open sessions');
      assert(JSON.stringify(d.prepare('SELECT * FROM users WHERE id = ?').get(R3)) === pre.r3, 'non-allowlisted account changed');
      const logs = d.prepare("SELECT details FROM admin_activity_logs WHERE action = 'CREDENTIAL_REMEDIATION'").all().map((x) => x.details).join('\n');
      assert(![r1p, r2p].some((p) => logs.includes(p)) && !/scrypt\$N=/.test(logs), 'secret in audit');
    } finally { d.close(); }
  });
  await test('after remediation the app refuses both accounts; the REQUIRE_RESET account can reset, the deactivated one cannot', async () => {
    dbMod.closeSqliteDb(); const prevDb = process.env.TEST_SQLITE_PATH; process.env.TEST_SQLITE_PATH = remDb;
    try {
      assert((await login('rem.student@test.invalid', r1p)).status === 401 && (await login('rem.admin@test.invalid', r2p)).status === 401);
      const tActive = PR.issuePasswordResetToken(R2); secrets.push(tActive);
      assert(PR.resetPasswordWithToken(tActive, await hashPassword(pw())).ok, 'reset of REQUIRE_RESET account');
      assert(PR.issuePasswordResetToken(R1) === null, 'token for deactivated account');
    } finally { dbMod.closeSqliteDb(); process.env.TEST_SQLITE_PATH = prevDb; }
  });
  await test('the proposed 94-account allowlist is well-formed and never targets account 9 or roles', async () => {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'identity', 'exposed-credentials-remediation.PROPOSED.json'), 'utf8'));
    assert(p.accounts.length === 94 && !p.accounts.some((a) => a.id === 9));
    assert(p.accounts.every((a) => /^[0-9a-f]{64}$/.test(a.emailSha256) && ['REQUIRE_RESET', 'DEACTIVATE_TEST_ACCOUNT'].includes(a.action) && a.adminRole === undefined));
    assert(p.accounts.find((a) => a.id === 26).action === 'REQUIRE_RESET', 'ID 26 must be reset, never deactivated automatically');
    assert(!JSON.stringify(p).includes('@'), 'plain e-mail in allowlist');
  });

  // =============================================================================================
  out('\n7. Runtime storage isolation');
  const withEnv = (o, fn) => { const prev = {}; for (const k of Object.keys(o)) { prev[k] = process.env[k]; if (o[k] === undefined) delete process.env[k]; else process.env[k] = o[k]; } try { return fn(); } finally { for (const k of Object.keys(prev)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } } };
  const throwsRS = (fn) => { try { fn(); return false; } catch (e) { return e instanceof RS.RuntimeStoreUnavailableError || /FAIL-SAFE RUNTIME STORAGE/.test(e.message); } };
  await test('production without DATA_STORE_DIR: every mutable store fails safe', async () => {
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: undefined }, () => {
      assert(throwsRS(() => RS.mutableStoreRoot('x')), 'helper');
      assert(throwsRS(() => TA.writeTestAttemptsToDb([])), 'attempts');
      assert(throwsRS(() => LD.writeDoubtsToDb([])), 'doubts');
      assert(throwsRS(() => DOCS.getPrivateDocumentStorageDir()), 'documents');
      assert(throwsRS(() => ATT.getDoubtAttachmentStorageDir()), 'attachments');
    });
  });
  await test('production with a missing DATA_STORE_DIR directory fails safe (nothing created)', async () => {
    const missing = path.join(T, 'no-such-store');
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: missing }, () => assert(throwsRS(() => TA.writeTestAttemptsToDb([]))));
    assert(!fs.existsSync(missing), 'directory was created');
  });
  await test('DATA_STORE_DIR inside build output is refused', async () => {
    withEnv({ DATA_STORE_DIR: path.join(T, 'standalone', 'x') }, () => assert(throwsRS(() => RS.mutableStoreRoot('x'))));
    withEnv({ DATA_STORE_DIR: path.join(T, '.next', 'x') }, () => assert(throwsRS(() => RS.mutableStoreRoot('x'))));
  });
  await test('with DATA_STORE_DIR configured, writes go ONLY to it (never to the repository data folders)', async () => {
    const repoData = [path.join(repo, 'data'), path.join(repo, 'frontend', 'data')].map(dirDigest);
    TA.writeTestAttemptsToDb([{ id: 'iso-1', userId: 1 }]);
    LD.writeDoubtsToDb([{ id: 1, studentId: 1 }]);
    assert(fs.existsSync(path.join(STORE, 'data', 'test-attempts.json')) && fs.existsSync(path.join(STORE, 'data', 'doubts.json')));
    assert(DOCS.getPrivateDocumentStorageDir().startsWith(STORE) && ATT.getDoubtAttachmentStorageDir().startsWith(STORE));
    assert(JSON.stringify([path.join(repo, 'data'), path.join(repo, 'frontend', 'data')].map(dirDigest)) === JSON.stringify(repoData), 'repository data changed');
  });
  await test('production never seeds demo doubts into an empty store', async () => {
    const st = fs.mkdtempSync(path.join(T, 'prod-store-'));
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: st }, () => {
      assert(LD.readDoubtsFromDb().length === 0);
    });
    assert(!fs.existsSync(path.join(st, 'doubts.json')) && !fs.existsSync(path.join(st, 'data', 'doubts.json')), 'demo doubts written');
  });
  await test('build configuration excludes student runtime data; both sync-build copies identical', async () => {
    const cfg = fs.readFileSync(path.join(frontendDir, 'next.config.ts'), 'utf8');
    for (const g of ['**/data/test-attempts.json', '**/data/doubts.json', '**/doubt_attachments/**/*']) assert(cfg.includes(g), g);
    assert(sha(path.join(repo, 'scripts', 'sync-build.js')) === sha(path.join(frontendDir, 'sync-build.js')), 'sync-build copies differ');
    const sb = fs.readFileSync(path.join(repo, 'scripts', 'sync-build.js'), 'utf8');
    for (const n of RS.MUTABLE_STUDENT_JSON_STORES) assert(sb.includes(`'${n}'`), `sync-build does not strip ${n}`);
  });
  await test('current standalone output (if built) contains no student runtime data and no databases', async () => {
    const found = [];
    for (const st of [path.join(frontendDir, '.next', 'standalone'), path.join(repo, '.next', 'standalone'), path.join(repo, 'standalone')]) {
      if (!fs.existsSync(st)) continue;
      (function walk(d) {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (e.name === 'node_modules') continue;
          const p = path.join(d, e.name);
          if ((RS.MUTABLE_STUDENT_JSON_STORES.includes(e.name) && path.basename(d) === 'data') || e.name === 'doubt_attachments' || /\.(db|db-wal|db-shm|sqlite3?)$/i.test(e.name) || /^pg_(commerce|content)_/.test(e.name)) found.push(path.relative(repo, p));
          else if (e.isDirectory()) walk(p);
        }
      })(st);
    }
    assert(found.length === 0, found.slice(0, 5).join(', '));
  });

  // =============================================================================================
  out('\n8. Acceptance recovery (temporary copy of the acceptance environment only)');
  const AR = require('./acceptance-recovery');
  const realAcc = path.join(repo, 'isolated_acceptance_env');
  const A0 = path.join(T, 'acc');
  const src = path.join(A0, 'src');
  if (fs.existsSync(path.join(realAcc, 'database', '10q_auth_isolated.db'))) {
    for (const d of ['data', 'database', 'storage']) if (fs.existsSync(path.join(realAcc, d))) fs.cpSync(path.join(realAcc, d), path.join(src, d), { recursive: true });
  }
  const runAR = (args) => { const r = spawnSync(process.execPath, [path.join(__dirname, 'acceptance-recovery.js'), ...args], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' }, timeout: 600000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
  const accPlan = path.join(A0, 'plan.json');
  await test('plan is read-only and reports the acceptance risks (second Super Admin, inherited history)', async () => {
    assert(fs.existsSync(src), 'no acceptance environment to copy');
    const h = AR.manifest(src).digest;
    const r = runAR(['plan', '--source', src, '--out', path.join(A0, 'new'), '--plan-file', accPlan]);
    assert(r.code === 0, r.out.slice(-300));
    assert(AR.manifest(src).digest === h, 'plan modified the source');
    const p = JSON.parse(fs.readFileSync(accPlan, 'utf8'));
    assert(p.inventory.superAdmins.length >= 1 && p.inventory.risks.length >= 1);
  });
  await test('build refusals: confirmation mismatch, non-empty / nested output, development store, source changed', async () => {
    const p = JSON.parse(fs.readFileSync(accPlan, 'utf8'));
    const base = ['build', '--source', src, '--out', path.join(A0, 'new'), '--backup-dir', path.join(A0, 'bk'), '--plan-file', accPlan, '--operator', 'P31D Test'];
    assert(runAR([...base, '--confirm-source-sha256', 'f'.repeat(64)]).code === 2, 'sha mismatch');
    const nonEmpty = path.join(A0, 'busy'); fs.mkdirSync(nonEmpty, { recursive: true }); fs.writeFileSync(path.join(nonEmpty, 'x'), 'x');
    assert(runAR(['build', '--source', src, '--out', nonEmpty, '--backup-dir', path.join(A0, 'bk'), '--plan-file', accPlan, '--operator', 'x', '--confirm-source-sha256', p.authDbSha256]).code === 2, 'non-empty out');
    assert(runAR(['plan', '--source', src, '--out', path.join(src, 'inner')]).code === 2, 'out inside source');
    assert(runAR(['plan', '--source', path.join(repo, 'database')]).code === 2, 'dev store as source');
    fs.writeFileSync(path.join(src, 'data', 'zz-change.json'), '[]');
    try { assert(runAR([...base, '--confirm-source-sha256', p.authDbSha256]).code === 2, 'source changed'); } finally { fs.unlinkSync(path.join(src, 'data', 'zz-change.json')); }
    assert(!fs.existsSync(path.join(A0, 'new')) || fs.readdirSync(path.join(A0, 'new')).length === 0, 'output written on refusal');
  });
  await test('build: verified backup, original preserved, clean env with exactly one Super Admin, all checks pass', async () => {
    const p = JSON.parse(fs.readFileSync(accPlan, 'utf8'));
    const h = AR.manifest(src).digest;
    const r = runAR(['build', '--source', src, '--out', path.join(A0, 'new'), '--backup-dir', path.join(A0, 'bk'), '--plan-file', accPlan, '--operator', 'P31D Test', '--confirm-source-sha256', p.authDbSha256]);
    assert(r.code === 0, r.out.slice(-400));
    assert(AR.manifest(src).digest === h, 'source modified');
    const rep = JSON.parse(fs.readFileSync(path.join(A0, 'new', 'RECOVERY_REPORT.json'), 'utf8'));
    assert(rep.source.unchangedAfterRun && rep.backup.manifestDigest === h && rep.verification.ok);
    const supers = rep.built.accounts.filter((a) => a.adminRole === 'SUPER_ADMIN');
    assert(supers.length === 1 && supers[0].email === AR.SUPER_ADMIN_EMAIL);
    const creds = JSON.parse(fs.readFileSync(path.join(A0, 'new', 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), 'utf8'));
    for (const a of Object.values(creds.accounts)) { secrets.push(a.password); assert(!r.out.includes(a.password) && !JSON.stringify(rep).includes(a.password), 'password printed'); }
  });
  await test('verify detects the problems of the old environment (fails on the unrecovered copy)', async () => {
    const r = runAR(['verify', '--env', src]);
    assert(r.code === 1 && /FAIL\s+exactly one SUPER_ADMIN|FAIL\s+only the intended/.test(r.out), r.out.slice(-300));
  });

  // =============================================================================================
  out('\n9. Secrets never logged');
  await test('no password, reset token or reset link appears in any captured log line', async () => {
    const all = logged.join('\n');
    const leaked = secrets.filter(Boolean).filter((s) => all.includes(s));
    assert(leaked.length === 0, `${leaked.length} secret(s) found in logs`);
    assert(!/reset-password\?token=/.test(all), 'reset link logged');
  });

  // ---- protected stores unchanged -------------------------------------------------------------
  dbMod.closeSqliteDb();
  await test('real login databases, repository data and the real acceptance environment are unchanged', async () => {
    const now2 = { files: PROTECTED_FILES.map(sha), dirs: PROTECTED_DIRS.map(dirDigest) };
    assert(JSON.stringify(now2) === JSON.stringify(before), 'a protected store changed');
  });

  out(`\nResult: ${passed} passed, ${failed} failed`);
  if (failed) out('Failed: ' + failures.join(' | '));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {} // T comes from mkdtemp under os.tmpdir()
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stdout.write(`FATAL ${e && e.stack}\n`); process.exit(1); });
