#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Student LMS completion: account & content security (isolated)
//
//   R6   trusted client IP (X-Forwarded-For spoofing), counting throttles, registration cap
//   1.4  change password (current required, other sessions revoked), own-session management
//   1.4  e-mail verification: MIGRATION_PENDING before the owner migration; migration dry run /
//        apply (backup) / idempotency / rollback guard; publicId for NEW accounts only; token
//        single use + e-mail binding; delivery reported honestly (NOT_CONFIGURED vs SENT)
//   R3   doubt creation never writes doubts.json; doubts need course entitlement
//   R10  document -> chapter binding by Chapter Master id; ambiguous names refused
//   R18  download-disabled documents: no top-level navigation, no non-browser fetch, no download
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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-lmssec-'));
  const watched = [path.join(frontendDir, 'data'), path.join(repoRoot, 'data'), path.join(frontendDir, 'src', 'data'), path.join(frontendDir, 'storage', 'documents')];
  const before = watched.map(hashDir);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, LMSSEC_PARENT: parent } });
  const untouched = watched.map(hashDir).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data / document folders are byte-identical after the run`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && untouched ? 0 : 1);
}

const parent = process.env.LMSSEC_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }
const work = path.join(parent, 'work');
const store = path.join(parent, 'store');
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(path.join(store, 'storage', 'documents'), { recursive: true });
for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
process.chdir(work);
const AUTH_DB = path.join(parent, 'auth.db');
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: AUTH_DB, DATA_STORE_DIR: store,
  TEST_PGLITE_DIR: path.join(parent, 'pglite'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
  JWT_SECRET: 'lmssec-' + crypto.randomBytes(24).toString('hex'), NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
});
delete process.env.DATABASE_URL;
delete process.env.EMAIL_PROVIDER;
delete process.env.TRUST_PROXY_HOPS;

// Fixtures: all courses active; two chapters with the SAME name in courses 1 and 2; documents.
const C1 = 1, C2 = 2;
{
  const cf = path.join(store, 'courses.json');
  fs.writeFileSync(cf, JSON.stringify(JSON.parse(fs.readFileSync(cf, 'utf8')).map((c) => ({ ...c, isActive: true, status: 'active' })), null, 2));
  const chf = path.join(store, 'chapters.json');
  const ch = JSON.parse(fs.readFileSync(chf, 'utf8'));
  const base = ch.find((c) => Number(c.courseId) === C1) || ch[0];
  ch.push({ ...base, id: 9101, courseId: C1, chapterName: 'Shared Name Chapter', slug: 'shared-1', chapterCode: 'SH-1' });
  ch.push({ ...base, id: 9102, courseId: C2, chapterName: 'Shared Name Chapter', slug: 'shared-2', chapterCode: 'SH-2' });
  fs.writeFileSync(chf, JSON.stringify(ch, null, 2));
  const df = path.join(store, 'documents.json');
  const docs = JSON.parse(fs.readFileSync(df, 'utf8'));
  const tpl = { subject: 'Physics', category: 'Notes', fileType: 'PDF', status: 'Published', description: 'fixture', displayOrder: 99, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', createdBy: 'test' };
  docs.push({ ...tpl, id: 9901, title: 'C2 doc bound by id', chapter: 'Shared Name Chapter', chapterId: 9102, fileUrl: '/documents/lmssec-a.pdf', allowDownload: false });
  docs.push({ ...tpl, id: 9902, title: 'Ambiguous name doc', chapter: 'Shared Name Chapter', fileUrl: '/documents/lmssec-a.pdf', allowDownload: true });
  docs.push({ ...tpl, id: 9903, title: 'C1 download allowed', chapter: 'Shared Name Chapter', chapterId: 9101, fileUrl: '/documents/lmssec-a.pdf', allowDownload: true });
  docs.push({ ...tpl, id: 9904, title: 'C1 download disabled', chapter: 'Shared Name Chapter', chapterId: 9101, fileUrl: '/documents/lmssec-a.pdf', allowDownload: false });
  fs.writeFileSync(df, JSON.stringify(docs, null, 2));
  const vf = path.join(store, 'videos.json');
  const vids = JSON.parse(fs.readFileSync(vf, 'utf8'));
  const vt = { subject: 'Physics', description: 'fixture', isFreePreview: false, status: 'Published', displayOrder: 99, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', createdBy: 'test' };
  vids.push({ ...vt, id: 9801, title: 'C1 video 10 min', chapter: 'Shared Name Chapter', chapterId: 9101, vimeoVideoId: '987650001', durationMinutes: 10 });
  vids.push({ ...vt, id: 9802, title: 'C2 video', chapter: 'Shared Name Chapter', chapterId: 9102, vimeoVideoId: '987650002', durationMinutes: 10 });
  fs.writeFileSync(vf, JSON.stringify(vids, null, 2));
  fs.writeFileSync(path.join(store, 'storage', 'documents', 'lmssec-a.pdf'), '%PDF-1.4\n% lmssec fixture\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  fs.writeFileSync(path.join(store, 'doubts.json'), JSON.stringify([{ id: 34, studentId: 8, studentEmail: 'historical@test.invalid', courseId: 1, queryText: 'historical json-only doubt' }], null, 2));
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
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const migrate = (...a) => spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'migrate-auth-lms.js'), ...a], { encoding: 'utf8' });

(async () => {
  const session = await load('@/lib/auth/session');
  const { AuthDb } = await load('@/lib/auth/database');
  const { hashPassword } = await load('@/lib/auth/password');
  const { NextRequest } = await load('node_modules/next/server.js');
  const { getCommerceDb } = await load('@/lib/commerce/db');
  const { getClientIp } = await load('@/lib/auth/client-ip');
  const { consumeRateLimit } = await load('@/lib/auth/rateLimiter');
  const R = {
    register: await load('@/app/api/auth/register/route'),
    login: await load('@/app/api/auth/login/route'),
    me: await load('@/app/api/auth/me/route'),
    changePw: await load('@/app/api/auth/change-password/route'),
    sessions: await load('@/app/api/auth/sessions/route'),
    vReq: await load('@/app/api/auth/verify-email/request/route'),
    vConfirm: await load('@/app/api/auth/verify-email/confirm/route'),
    doubts: await load('@/app/api/student/doubts/route'),
    doc: await load('@/app/api/student/classroom/[courseId]/document/[docId]/route'),
    video: await load('@/app/api/student/classroom/[courseId]/video/[videoId]/route'),
    progress: await load('@/app/api/student/progress/content/route'),
  };
  const PW = 'LmsSec-Test-2026x!';
  const pwHash = await hashPassword(PW);
  const stamp = Date.now().toString(36);
  const mkStudent = (n) => AuthDb.createUser({ fullName: `Student ${n}`, email: `${n}-${stamp}@test.invalid`, passwordHash: pwHash, role: 'STUDENT', isActive: true });
  const U = { pw: mkStudent('pw'), other: mkStudent('other'), verify: mkStudent('verify'), doubter: mkStudent('doubter'), stranger: mkStudent('stranger'), c1: mkStudent('c1only') };
  const login = async (u, ua = 'ua') => (await session.createAuthSession(u, '127.0.0.1', ua)).token;
  const tok = {};
  for (const [k, u] of Object.entries(U)) tok[k] = await login(u);

  const call = async (handler, url, { method = 'GET', body, token, params, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    const res = await handler(new NextRequest(`http://localhost:3000${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), params ? { params: Promise.resolve(params) } : undefined);
    const buf = Buffer.from(await res.arrayBuffer()); const text = buf.toString('utf8'); let json = {}; try { json = JSON.parse(text); } catch {}
    return { status: res.status, body: json, text, headers: res.headers };
  };
  const db = await getCommerceDb();
  const grant = (userId, courseId) => db.query(`INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state) VALUES (NULL,$1,$2,'NOT_APPLICABLE','COMPLIMENTARY_GRANT','ACTIVE')`, [userId, String(courseId)]);

  console.log('\nR6. Client IP and throttles');
  const fakeReq = (xff, real) => ({ headers: { get: (n) => (n === 'x-forwarded-for' ? xff ?? null : n === 'x-real-ip' ? real ?? null : null) } });
  await test('no trusted proxy (development default): forwarding headers ignored entirely', async () => {
    delete process.env.TRUST_PROXY_HOPS;
    assert(getClientIp(fakeReq('6.6.6.6', '7.7.7.7')) === 'direct', getClientIp(fakeReq('6.6.6.6')));
  });
  await test('one trusted proxy: the proxy-appended (rightmost) address is used; a spoofed leftmost entry is ignored', async () => {
    process.env.TRUST_PROXY_HOPS = '1';
    assert(getClientIp(fakeReq('6.6.6.6, 203.0.113.9')) === '203.0.113.9', getClientIp(fakeReq('6.6.6.6, 203.0.113.9')));
    assert(getClientIp(fakeReq('not-an-ip')) === 'unknown', 'garbage accepted');
    process.env.TRUST_PROXY_HOPS = '2';
    assert(getClientIp(fakeReq('6.6.6.6, 198.51.100.4, 10.0.0.2')) === '198.51.100.4', 'two hops');
    process.env.TRUST_PROXY_HOPS = '1';
  });
  await test('production default is one proxy hop; invalid TRUST_PROXY_HOPS falls back safely', async () => {
    const { trustedProxyHops } = await load('@/lib/auth/client-ip');
    const old = process.env.NODE_ENV; process.env.NODE_ENV = 'production'; delete process.env.TRUST_PROXY_HOPS;
    const prod = trustedProxyHops(); process.env.TRUST_PROXY_HOPS = '99'; const bad = trustedProxyHops();
    process.env.NODE_ENV = old; process.env.TRUST_PROXY_HOPS = '1';
    assert(prod === 1 && bad === 1, `${prod} ${bad}`);
  });
  await test('consumeRateLimit counts every call and blocks after the limit (check-only throttles fixed)', async () => {
    const key = `t-${stamp}`; const r = [];
    for (let i = 0; i < 4; i++) r.push(consumeRateLimit(key, 3, 60000).allowed);
    assert(JSON.stringify(r) === '[true,true,true,false]', JSON.stringify(r));
  });
  await test('registration: at most 5 successful accounts per client IP per hour (6th -> 429); other IPs unaffected', async () => {
    const reg = (i, ip) => call(R.register.POST, '/api/auth/register', { method: 'POST', headers: { 'x-forwarded-for': `9.9.9.9, ${ip}`, origin: 'http://localhost:3000' }, body: { fullName: `Reg ${i}`, email: `reg${i}-${stamp}@test.invalid`, password: PW, confirmPassword: PW, targetExam: 'BITSAT' } });
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await reg(i, '203.0.113.50')).status);
    const otherIp = (await reg(99, '203.0.113.51')).status;
    assert(codes.slice(0, 5).every((c) => c === 200 || c === 201) && codes[5] === 429 && (otherIp === 200 || otherIp === 201), JSON.stringify({ codes, otherIp }));
  });

  console.log('\n1.4 Change password and sessions');
  await test('change password: wrong current -> 400; weak new -> 400; nothing changed', async () => {
    const a = await call(R.changePw.POST, '/api/auth/change-password', { method: 'POST', token: tok.pw, body: { currentPassword: 'wrong-password-1A!', newPassword: 'Another-Strong-2026!' } });
    const b = await call(R.changePw.POST, '/api/auth/change-password', { method: 'POST', token: tok.pw, body: { currentPassword: PW, newPassword: 'short' } });
    assert(a.status === 400 && a.body.code === 'CURRENT_PASSWORD_INCORRECT' && b.status === 400 && b.body.code === 'WEAK_PASSWORD', `${a.status} ${b.status}`);
    assert(AuthDb.findUserById(U.pw.id).passwordHash === pwHash, 'hash changed');
  });
  await test('change password: success revokes OTHER sessions, keeps the current one, records passwordChangedAt', async () => {
    const second = await login(U.pw, 'second-device');
    const r = await call(R.changePw.POST, '/api/auth/change-password', { method: 'POST', token: tok.pw, body: { currentPassword: PW, newPassword: 'Brand-New-Pass-2026!' } });
    assert(r.status === 200 && r.body.revokedSessions >= 1, `${r.status} ${r.text.slice(0, 200)}`);
    assert((await session.validateSessionAndUser(tok.pw)).valid, 'current session lost');
    assert(!(await session.validateSessionAndUser(second)).valid, 'other session still valid');
    assert(AuthDb.findUserById(U.pw.id).passwordChangedAt, 'passwordChangedAt');
  });
  await test('sessions: list shows only own sessions with opaque handles (never raw session ids)', async () => {
    await login(U.other, 'other-2');
    const r = await call(R.sessions.GET, '/api/auth/sessions', { token: tok.other });
    const rawIds = AuthDb.getDb().prepare('SELECT sessionId FROM user_sessions WHERE userId = ?').all(U.other.id).map((x) => x.sessionId);
    assert(r.status === 200 && r.body.data.length === 2 && r.body.data.filter((s) => s.current).length === 1, r.text.slice(0, 300));
    assert(!rawIds.some((id) => r.text.includes(id)), 'raw session id leaked');
  });
  await test('sessions: another user\'s handle -> 404 (not revoked); "others" revokes all but current', async () => {
    const mine = (await call(R.sessions.GET, '/api/auth/sessions', { token: tok.other })).body.data.find((s) => !s.current);
    const x = await call(R.sessions.DELETE, '/api/auth/sessions', { method: 'DELETE', token: tok.stranger, body: { handle: mine.handle } });
    assert(x.status === 404, `cross-user ${x.status}`);
    const y = await call(R.sessions.DELETE, '/api/auth/sessions', { method: 'DELETE', token: tok.other, body: { handle: 'others' } });
    const after = (await call(R.sessions.GET, '/api/auth/sessions', { token: tok.other })).body.data;
    assert(y.status === 200 && y.body.revoked === 1 && after.length === 1 && after[0].current, JSON.stringify(after));
  });
  await test('sessions API requires authentication (401)', async () => {
    assert((await call(R.sessions.GET, '/api/auth/sessions')).status === 401);
  });

  console.log('\n1.4 E-mail verification and the owner-run auth migration');
  await test('before the owner migration: verification answers 503 MIGRATION_PENDING; new accounts have no publicId', async () => {
    const r = await call(R.vReq.POST, '/api/auth/verify-email/request', { method: 'POST', token: tok.verify });
    assert(r.status === 503 && r.body.code === 'MIGRATION_PENDING', `${r.status} ${r.text.slice(0, 200)}`);
    assert(!AuthDb.findUserById(U.verify.id).publicId, 'publicId present');
  });
  await test('migration dry run makes NO change (database byte-identical, nothing applied)', async () => {
    const copy = path.join(parent, 'dry.db'); AuthDb.getDb().exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    const before = sha(copy);
    const r = migrate('--db', copy);
    const out = JSON.parse(r.stdout);
    assert(r.status === 0 && out.mode === 'DRY_RUN' && out.wouldExecute.length >= 5 && sha(copy) === before, r.stdout.slice(0, 300) + r.stderr);
  });
  await test('apply refuses without a backup directory; with one: verified backup, applied, user count unchanged, no backfill', async () => {
    const no = migrate('--db', AUTH_DB, '--apply');
    assert(no.status === 2, 'applied without backup');
    const r = migrate('--db', AUTH_DB, '--apply', '--backup-dir', path.join(parent, 'bak'));
    const out = JSON.parse(r.stdout);
    assert(r.status === 0 && out.result === 'APPLIED' && out.backup.length >= 1 && out.after.counts.publicIdSet === 0 && out.after.counts.users === out.before.counts.users, r.stdout.slice(0, 400) + r.stderr);
  });
  await test('apply is idempotent (second run: ALREADY_APPLIED, no new backup needed)', async () => {
    const out = JSON.parse(migrate('--db', AUTH_DB, '--apply', '--backup-dir', path.join(parent, 'bak')).stdout);
    assert(out.result === 'ALREADY_APPLIED', out.result);
  });
  await test('after the migration: NEW accounts get a UUIDv7 publicId; existing accounts stay NULL', async () => {
    const n = mkStudent('newpub');
    const pid = AuthDb.findUserById(n.id).publicId;
    assert(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(pid || ''), String(pid));
    assert(!AuthDb.findUserById(U.verify.id).publicId, 'existing account backfilled');
  });
  await test('no e-mail provider: request -> 202 emailStatus NOT_CONFIGURED (never claimed as sent)', async () => {
    const r = await call(R.vReq.POST, '/api/auth/verify-email/request', { method: 'POST', token: tok.verify });
    assert(r.status === 202 && r.body.emailStatus === 'NOT_CONFIGURED' && !/has been sent/.test(r.body.message), r.text.slice(0, 300));
  });
  const OUTBOX = path.join(parent, 'outbox.jsonl');
  const lastToken = () => { const l = fs.readFileSync(OUTBOX, 'utf8').trim().split('\n').pop(); const m = /verifymail\/([A-Za-z0-9_\-%]+)/.exec(JSON.parse(l).text); return decodeURIComponent(m[1]); };
  await test('test outbox provider: request -> SENT; the link verifies once; reuse is refused', async () => {
    Object.assign(process.env, { EMAIL_PROVIDER: 'test-outbox', EMAIL_TEST_OUTBOX: OUTBOX, EMAIL_FROM: 'noreply@test.invalid' });
    const r = await call(R.vReq.POST, '/api/auth/verify-email/request', { method: 'POST', token: tok.verify });
    assert(r.status === 202 && r.body.emailStatus === 'SENT', r.text.slice(0, 200));
    const t = lastToken();
    const ok = await call(R.vConfirm.POST, '/api/auth/verify-email/confirm', { method: 'POST', body: { token: t } });
    const again = await call(R.vConfirm.POST, '/api/auth/verify-email/confirm', { method: 'POST', body: { token: t } });
    const st = await call(R.vReq.GET, '/api/auth/verify-email/request', { token: tok.verify });
    assert(ok.status === 200 && again.status === 400 && st.body.data.verified === true, `${ok.status} ${again.status} ${st.text}`);
  });
  await test('a token is bound to the e-mail it was sent to: after an address change it is refused', async () => {
    const u = mkStudent('emailchange'); const t0 = await login(u);
    await call(R.vReq.POST, '/api/auth/verify-email/request', { method: 'POST', token: t0 });
    const t = lastToken();
    AuthDb.getDb().prepare('UPDATE users SET email = ? WHERE id = ?').run(`changed-${stamp}@test.invalid`, u.id);
    const r = await call(R.vConfirm.POST, '/api/auth/verify-email/confirm', { method: 'POST', body: { token: t } });
    assert(r.status === 400, String(r.status));
    assert(!AuthDb.getDb().prepare('SELECT emailVerifiedAt FROM users WHERE id = ?').get(u.id).emailVerifiedAt, 'verified anyway');
  });
  await test('garbage / unknown tokens -> 400 with one generic message', async () => {
    const a = await call(R.vConfirm.POST, '/api/auth/verify-email/confirm', { method: 'POST', body: { token: 'x'.repeat(43) } });
    const b = await call(R.vConfirm.POST, '/api/auth/verify-email/confirm', { method: 'POST', body: {} });
    assert(a.status === 400 && b.status === 400 && a.body.error === b.body.error, `${a.status} ${b.status}`);
  });
  await test('rollback refuses while verification / publicId data exists; restore-from-backup remains the safe path', async () => {
    const copy = path.join(parent, 'rb.db'); AuthDb.getDb().exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    const r = migrate('--db', copy, '--rollback', '--backup-dir', path.join(parent, 'bak-rb'));
    assert(r.status === 3 && JSON.parse(r.stdout).result === 'REFUSED_DATA_PRESENT', r.stdout.slice(0, 200));
    const f = migrate('--db', copy, '--rollback', '--backup-dir', path.join(parent, 'bak-rb'), '--discard-data');
    const out = JSON.parse(f.stdout);
    assert(f.status === 0 && out.result === 'ROLLED_BACK' && !out.after.hasPublicId && !out.after.hasTokenTable && out.after.counts.users === out.before.counts.users, f.stdout.slice(0, 300) + f.stderr);
  });
  delete process.env.EMAIL_PROVIDER;

  console.log('\nR3. Doubts');
  const doubtsFile = path.join(store, 'doubts.json');
  await test('a student without access to the course cannot raise a doubt (403)', async () => {
    const r = await call(R.doubts.POST, '/api/student/doubts', { method: 'POST', token: tok.stranger, body: { courseId: C2, title: 'Question', description: 'How does this work?' } });
    assert(r.status === 403, `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('entitled student creates a doubt (201) and doubts.json (historical JSON-only doubts) is byte-identical', async () => {
    await grant(U.doubter.id, C2);
    const before = sha(doubtsFile);
    const r = await call(R.doubts.POST, '/api/student/doubts', { method: 'POST', token: tok.doubter, body: { courseId: C2, title: 'Question', description: 'How does this work?' } });
    assert(r.status === 201, `${r.status} ${r.text.slice(0, 200)}`);
    assert(sha(doubtsFile) === before, 'doubts.json rewritten');
  });

  console.log('\nR10 / R18. Documents');
  await grant(U.c1.id, C1);
  const doc = (who, courseId, docId, headers = {}, q = '') => call(R.doc.GET, `/api/student/classroom/${courseId}/document/${docId}${q}`, { token: tok[who], params: { courseId: String(courseId), docId: String(docId) }, headers });
  const VIEW = { 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' };
  await test('R10: a Course-2 document (chapterId) is NOT served through Course 1 even though its chapter NAME matches a Course-1 chapter', async () => {
    const r = await doc('c1', C1, 9901, VIEW);
    assert(r.status === 403 && /Hierarchy mismatch/.test(r.body.error || ''), `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('R10: a document without chapterId whose chapter name is ambiguous is refused', async () => {
    const r = await doc('c1', C1, 9902, VIEW);
    assert(r.status === 403, `${r.status}`);
  });
  await test('R10: a correctly bound Course-1 document is served to an entitled Course-1 student', async () => {
    const r = await doc('c1', C1, 9903, VIEW);
    assert(r.status === 200 && r.text.startsWith('%PDF-'), `${r.status} ${r.text.slice(0, 100)}`);
  });
  await test('R18: download-disabled + direct download request (?download=true) -> 403', async () => {
    const r = await doc('c1', C1, 9904, VIEW, '?download=true');
    assert(r.status === 403, String(r.status));
  });
  await test('R18: download-disabled + top-level navigation (Sec-Fetch-Dest: document) -> 403', async () => {
    const r = await doc('c1', C1, 9904, { 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' });
    assert(r.status === 403, String(r.status));
  });
  await test('R18: download-disabled + non-browser client (no Fetch Metadata) -> 403', async () => {
    const r = await doc('c1', C1, 9904);
    assert(r.status === 403, String(r.status));
  });
  await test('R18: download-disabled + cross-site embed -> 403', async () => {
    const r = await doc('c1', C1, 9904, { 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'cross-site' });
    assert(r.status === 403, String(r.status));
  });
  await test('R18: download-disabled + classroom viewer embed -> 200 inline, no filename, same-origin protections', async () => {
    const r = await doc('c1', C1, 9904, VIEW);
    assert(r.status === 200 && r.headers.get('content-disposition') === 'inline' && r.headers.get('cross-origin-resource-policy') === 'same-origin' && /frame-ancestors 'self'/.test(r.headers.get('content-security-policy') || ''), `${r.status} ${r.headers.get('content-disposition')}`);
  });
  await test('download-allowed documents still download as an attachment', async () => {
    const r = await doc('c1', C1, 9903, {}, '?download=true');
    assert(r.status === 200 && /^attachment; filename=/.test(r.headers.get('content-disposition') || ''), `${r.status} ${r.headers.get('content-disposition')}`);
  });
  await test('a student without access to the course is refused (403)', async () => {
    const r = await doc('stranger', C1, 9903, VIEW);
    assert(r.status === 403, String(r.status));
  });

  console.log('\nR8. Server-decided video completion');
  const complete = (who, courseId, id, contentType = 'VIDEO') => call(R.progress.POST, '/api/student/progress/content', { method: 'POST', token: tok[who], body: { courseId, contentType, contentIdentifier: String(id), status: 'COMPLETED' } });
  await test('completion before the video was ever played -> 409 VIDEO_NOT_STARTED', async () => {
    const r = await complete('c1', C1, 9801);
    assert(r.status === 409 && r.body.code === 'VIDEO_NOT_STARTED', `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('opening the player records a server-observed start (IN_PROGRESS)', async () => {
    const r = await call(R.video.GET, `/api/student/classroom/${C1}/video/9801`, { token: tok.c1, params: { courseId: String(C1), videoId: '9801' } });
    assert(r.status === 200 && r.body.data.status === 'IN_PROGRESS', `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('immediate completion (seek to the end) -> 409 COMPLETION_TOO_EARLY with seconds remaining', async () => {
    const r = await complete('c1', C1, 9801);
    assert(r.status === 409 && r.body.code === 'COMPLETION_TOO_EARLY' && r.body.secondsRemaining > 400, `${r.status} ${r.text.slice(0, 200)}`);
  });
  // Changed expectation (Phase 3.18, documented): elapsed wall-clock time since opening no longer
  // completes a video, because pausing / leaving the tab open must not count. Completion now needs
  // server-verified unique playback coverage >= the policy threshold.
  await test('elapsed time alone (opened 9 minutes ago, nothing watched) -> still 409 COMPLETION_TOO_EARLY (Phase 3.18)', async () => {
    await db.query(`UPDATE learning.student_content_progress SET created_at = NOW() - INTERVAL '9 minutes' WHERE user_id = $1 AND content_type = 'VIDEO'`, [U.c1.id]);
    const r = await complete('c1', C1, 9801);
    assert(r.status === 409 && r.body.code === 'COMPLETION_TOO_EARLY', `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('after verified playback coverage of 80% of the duration -> completed (200)', async () => {
    const W = await load('@/lib/learning/video-watch');
    const { checkContentInCourse } = await load('@/lib/learning/content-binding');
    const b = checkContentInCourse('VIDEO', '9801', C1);
    const t = Date.now() - 2 * 3600 * 1000;
    for (let s = 0; s <= b.durationSeconds; s += 10) await W.recordWatchReport({ userId: U.c1.id, courseId: C1, video: b.item, durationSeconds: b.durationSeconds, positionSeconds: s, nowMs: t + s * 1000 });
    const r = await complete('c1', C1, 9801);
    assert(r.status === 200 && r.body.success, `${r.status} ${r.text.slice(0, 200)}`);
  });
  await test('content of another course cannot be recorded through this course (403 CONTENT_NOT_IN_COURSE); unknown -> 404', async () => {
    const a = await complete('c1', C1, 9802);
    const b = await complete('c1', C1, 999999);
    const c = await complete('c1', C1, 9902, 'PDF');
    assert(a.status === 403 && a.body.code === 'CONTENT_NOT_IN_COURSE' && b.status === 404 && c.status === 403, `${a.status} ${b.status} ${c.status}`);
  });
  await test("the player of another course's video through this course -> 403 (id binding)", async () => {
    const r = await call(R.video.GET, `/api/student/classroom/${C1}/video/9802`, { token: tok.c1, params: { courseId: String(C1), videoId: '9802' } });
    assert(r.status === 403, String(r.status));
  });

  console.log(`\nLMS security suite: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
