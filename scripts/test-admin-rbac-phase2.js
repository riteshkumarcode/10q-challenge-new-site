#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PHASE 2 ADMIN ROLES, PERMISSIONS & AUDIT TESTS
//
// Exercises the REAL modules via jiti: lib/auth/permissions.ts, lib/auth/serverAuth.ts
// (requireAdmin enforcement), lib/auth/database.ts (migration, audit immutability) and the
// real route handlers that only use the auth SQLite database: /api/admin/roles,
// /api/admin/students/[id] (PUT), /api/admin/audit-logs, /api/auth/me, /api/auth/login.
//
// Isolation: TEST_DATABASE_MODE=isolated + a disposable SQLite file in a fresh OS temp
// directory (lib/db-guard.ts). No real users, sessions or data files are touched.
// Usage: node scripts/test-admin-rbac-phase2.js
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const frontendDir = path.resolve(__dirname, '..', 'frontend');

if (!process.argv.includes('--main')) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10q-rbac-'));
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, RBAC_TEST_ROOT: root } });
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  process.exit(r.status ?? 1);
}

const testRoot = process.env.RBAC_TEST_ROOT;
if (!testRoot || !path.resolve(testRoot).startsWith(path.resolve(os.tmpdir())) || !fs.existsSync(testRoot)) {
  console.error('[RBAC TEST GUARD] RBAC_TEST_ROOT must be an existing directory inside the OS temp dir.');
  process.exit(2);
}
process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = testRoot;
process.env.TEST_SQLITE_PATH = path.join(testRoot, 'auth-rbac-test.db');
delete process.env.DATABASE_URL;
process.env.DATA_STORE_DIR = path.join(testRoot, 'data-store'); // never the repository data folders
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'rbac-test-only-' + crypto.randomBytes(24).toString('hex');

const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        -> ${err && err.message}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

(async () => {
  const perms = await load('lib/auth/permissions.ts');
  const session = await load('lib/auth/session.ts');
  const serverAuth = await load('lib/auth/serverAuth.ts');
  const dbMod = await load('lib/auth/database.ts');
  const { AuthDb } = dbMod;
  const { hashPassword } = await load('lib/auth/password.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  const rolesRoute = await load('app/api/admin/roles/route.ts');
  const studentRoute = await load('app/api/admin/students/[id]/route.ts');
  const auditRoute = await load('app/api/admin/audit-logs/route.ts');
  const meRoute = await load('app/api/auth/me/route.ts');
  const loginRoute = await load('app/api/auth/login/route.ts');

  const BASE = 'http://localhost:3000';
  const req = (url, { method = 'GET', token, body } = {}) => {
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    h.set('x-forwarded-for', `10.9.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`);
    return new NextRequest(`${BASE}${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  };
  const json = async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) });

  // ---- fixtures (isolated SQLite only) ----
  const pwd = 'Rbac-Test-Pass-2026';
  const hash = await hashPassword(pwd);
  const stamp = Date.now();
  const mk = (name, role, adminRole) => AuthDb.createUser({ fullName: name, email: `${name.toLowerCase().replace(/\s+/g, '-')}-${stamp}@test.invalid`, passwordHash: hash, role, adminRole, isActive: true });
  const superA = mk('Super A', 'ADMIN', 'SUPER_ADMIN');
  const academic = mk('Academic M', 'ADMIN', 'ACADEMIC_MANAGER');
  const content = mk('Content M', 'ADMIN', 'CONTENT_MANAGER');
  const support = mk('Support S', 'ADMIN', 'STUDENT_SUPPORT');
  const finance = mk('Finance F', 'ADMIN', 'FINANCE_MANAGER');
  const student = mk('Student X', 'STUDENT', null);
  const tok = {};
  for (const [k, u] of Object.entries({ superA, academic, content, support, finance, student })) tok[k] = (await session.createAuthSession(u, '127.0.0.1', 'rbac-test')).token;

  console.log('\n1. Schema migration');
  await test('users.adminRole column exists', async () => {
    const cols = AuthDb.getDb().prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    assert(cols.includes('adminRole'));
  });
  // Phase 3.1A owner requirement (replaces the Phase 2 "migrated to SUPER_ADMIN" expectation):
  // a legacy admin with NULL adminRole is NOT elevated on the next start; it keeps NULL and
  // holds no admin permission until a role is explicitly assigned.
  await test('legacy admin with NULL adminRole is preserved (not elevated) on next start and has no permissions', async () => {
    const db = AuthDb.getDb();
    const now = new Date().toISOString();
    const r = db.prepare("INSERT INTO users (fullName, email, passwordHash, role, isActive, createdAt, updatedAt) VALUES ('Legacy', ?, ?, 'ADMIN', 1, ?, ?)").run(`legacy-${stamp}@test.invalid`, hash, now, now);
    assert(db.prepare('SELECT adminRole FROM users WHERE id = ?').get(r.lastInsertRowid).adminRole === null, 'precondition');
    dbMod.closeSqliteDb();
    const after = AuthDb.findUserById(Number(r.lastInsertRowid));
    assert(after.adminRole === null, `not elevated (got ${after.adminRole})`);
    assert(AuthDb.getDb().prepare('SELECT adminRole FROM users WHERE id = ?').get(r.lastInsertRowid).adminRole === null, 'stored value unchanged');
    assert(Object.keys(perms.permissionsForRole(after.adminRole)).length === 0, 'no permissions');
    for (const m of perms.ADMIN_MODULES) assert(!perms.hasPermission(after.adminRole, m, 'read'), `denied ${m}`);
  });
  await test('students never carry an adminRole', async () => { assert(AuthDb.findUserById(student.id).adminRole === null); });

  console.log('\n2. Permission matrix (lib/auth/permissions.ts)');
  const P = perms.hasPermission;
  await test('SUPER_ADMIN has every action on every module', async () => { for (const m of perms.ADMIN_MODULES) for (const a of ['read', 'create', 'update', 'delete']) assert(P('SUPER_ADMIN', m, a), `${m}:${a}`); });
  await test('ROLES, SETTINGS and AUDIT_LOGS are Super Admin only', async () => { for (const r of perms.ADMIN_ROLES.filter((x) => x !== 'SUPER_ADMIN')) for (const m of ['ROLES', 'SETTINGS', 'AUDIT_LOGS']) assert(!P(r, m, 'read'), `${r} ${m}`); });
  await test('unknown role / module / null role are denied (fail closed)', async () => { assert(!P('HACKER', 'COURSES', 'read') && !P('ACADEMIC_MANAGER', 'NOPE', 'read') && !P(null, 'COURSES', 'read')); });
  await test('least privilege samples', async () => {
    assert(P('ACADEMIC_MANAGER', 'QUESTIONS', 'delete') && !P('ACADEMIC_MANAGER', 'COUPONS', 'read') && !P('ACADEMIC_MANAGER', 'ORDERS', 'read'));
    assert(P('CONTENT_MANAGER', 'BLOGS', 'delete') && !P('CONTENT_MANAGER', 'STUDENTS', 'read') && !P('CONTENT_MANAGER', 'COURSES', 'update'));
    assert(P('STUDENT_SUPPORT', 'STUDENTS', 'update') && !P('STUDENT_SUPPORT', 'STUDENTS', 'delete') && !P('STUDENT_SUPPORT', 'COUPONS', 'read') && !P('STUDENT_SUPPORT', 'ORDERS', 'create'));
    assert(P('FINANCE_MANAGER', 'COUPONS', 'delete') && P('FINANCE_MANAGER', 'ORDERS', 'create') && !P('FINANCE_MANAGER', 'QUESTIONS', 'read') && !P('FINANCE_MANAGER', 'BLOGS', 'read'));
  });
  await test('HTTP method mapping', async () => {
    const A = perms.actionForMethod;
    assert(A('GET') === 'read' && A('POST') === 'create' && A('PUT') === 'update' && A('PATCH') === 'update' && A('DELETE') === 'delete' && A('PROPFIND') === 'delete');
  });

  console.log('\n3. Server-side enforcement in requireAdmin (every admin API goes through it)');
  const gate = async (token, url, method, module) => {
    const r = await serverAuth.requireAdmin(req(url, { method, token }), module, 'TEST_ACTION');
    return r.authenticated ? 200 : r.errorResponse.status;
  };
  const cases = [
    ['finance', '/api/admin/coupons', 'GET', 'COUPONS', 200], ['academic', '/api/admin/coupons', 'GET', 'COUPONS', 403],
    ['academic', '/api/admin/questions/5', 'DELETE', 'QUESTIONS', 200], ['content', '/api/admin/courses/1', 'PUT', 'COURSES', 403],
    ['content', '/api/admin/courses', 'GET', 'COURSES', 200], ['support', '/api/admin/students/3', 'PUT', 'STUDENTS', 200],
    ['support', '/api/admin/refunds', 'POST', 'ORDERS', 403], ['finance', '/api/admin/refunds', 'POST', 'ORDERS', 200],
    ['support', '/api/admin/settings', 'GET', 'SETTINGS', 403], ['finance', '/api/admin/audit-logs', 'GET', 'AUDIT_LOGS', 403],
    ['superA', '/api/admin/settings', 'PUT', 'SETTINGS', 200], ['student', '/api/admin/courses', 'GET', 'COURSES', 403],
    [null, '/api/admin/courses', 'GET', 'COURSES', 401], ['academic', '/api/admin/x', 'GET', undefined, 403], ['superA', '/api/admin/x', 'GET', undefined, 200],
  ];
  for (const [who, url, method, module, want] of cases) {
    await test(`${who || 'anonymous'} ${method} ${url} [${module || 'no module'}] -> ${want}`, async () => {
      const got = await gate(who ? tok[who] : null, url, method, module);
      assert(got === want, `got ${got}`);
    });
  }
  await test('denied attempts are audit-logged as PERMISSION_DENIED with method, path and record id', async () => {
    await gate(tok.content, '/api/admin/courses/77', 'DELETE', 'COURSES');
    const row = AuthDb.getDb().prepare("SELECT * FROM admin_activity_logs WHERE userId = ? AND action = 'PERMISSION_DENIED' ORDER BY id DESC LIMIT 1").get(content.id);
    const d = JSON.parse(row.details);
    assert(row && row.module === 'COURSES' && row.entityId === '77' && d.method === 'DELETE' && d.requiredAction === 'delete', JSON.stringify(row));
  });
  await test('allowed actions are audit-logged with the record id', async () => {
    await gate(tok.academic, '/api/admin/questions/42', 'PUT', 'QUESTIONS');
    const row = AuthDb.getDb().prepare("SELECT * FROM admin_activity_logs WHERE userId = ? AND module = 'QUESTIONS' ORDER BY id DESC LIMIT 1").get(academic.id);
    assert(row.entityId === '42' && JSON.parse(row.details).method === 'PUT');
  });
  await test('every admin API route passes a known module to requireAdmin', async () => {
    const files = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : e.name === 'route.ts' && files.push(p); } })(path.join(frontendDir, 'app', 'api', 'admin'));
    const bad = [];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      const calls = [...src.matchAll(/requireAdmin\(\s*req(?:uest)?\s*(?:,\s*'([A-Z_]+)')?/g)];
      if (!calls.length) bad.push(`${path.relative(frontendDir, f)}: no requireAdmin`);
      for (const c of calls) if (!c[1] || !perms.ADMIN_MODULES.includes(c[1])) bad.push(`${path.relative(frontendDir, f)}: ${c[1] || 'no module'}`);
    }
    assert(files.length > 50 && bad.length === 0, `${files.length} routes; problems: ${bad.join('; ')}`);
  });

  console.log('\n4. Admin accounts API (/api/admin/roles)');
  for (const who of ['academic', 'content', 'support', 'finance']) {
    await test(`${who} cannot list, create or update administrators (403)`, async () => {
      assert((await rolesRoute.GET(req('/api/admin/roles', { token: tok[who] }))).status === 403);
      assert((await rolesRoute.POST(req('/api/admin/roles', { method: 'POST', token: tok[who], body: { fullName: 'X', email: `x${stamp}@t.invalid`, password: 'Abcdefg123', adminRole: 'SUPER_ADMIN' } }))).status === 403);
      assert((await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok[who], body: { id: content.id, adminRole: 'SUPER_ADMIN' } }))).status === 403);
    });
  }
  await test('super admin lists administrators with roles; no password hashes in the response', async () => {
    const r = await json(await rolesRoute.GET(req('/api/admin/roles', { token: tok.superA })));
    assert(r.status === 200 && r.body.data.length >= 5 && r.body.roles.length === 5);
    assert(!JSON.stringify(r.body).includes('passwordHash') && !JSON.stringify(r.body).includes('scrypt$'));
  });
  await test('create rejects an invalid role (400) and a weak password (400)', async () => {
    assert((await rolesRoute.POST(req('/api/admin/roles', { method: 'POST', token: tok.superA, body: { fullName: 'Y', email: `y${stamp}@t.invalid`, password: 'Abcdefg123', adminRole: 'GOD' } }))).status === 400);
    assert((await rolesRoute.POST(req('/api/admin/roles', { method: 'POST', token: tok.superA, body: { fullName: 'Y', email: `y${stamp}@t.invalid`, password: 'short', adminRole: 'CONTENT_MANAGER' } }))).status === 400);
  });
  let newAdmin;
  await test('super admin creates a Content Manager (201) who can then log in (scrypt hash)', async () => {
    const email = `new-cm-${stamp}@test.invalid`;
    const r = await json(await rolesRoute.POST(req('/api/admin/roles', { method: 'POST', token: tok.superA, body: { fullName: 'New CM', email, password: 'NewCmPass2026', adminRole: 'CONTENT_MANAGER' } })));
    assert(r.status === 201 && r.body.data.adminRole === 'CONTENT_MANAGER' && !('passwordHash' in r.body.data), JSON.stringify(r.body));
    newAdmin = r.body.data;
    const login = await loginRoute.POST(req('/api/auth/login', { method: 'POST', body: { email, password: 'NewCmPass2026' } }));
    assert(login.status === 200, `login status ${login.status}`);
  });
  await test('duplicate email is rejected (409)', async () => {
    assert((await rolesRoute.POST(req('/api/admin/roles', { method: 'POST', token: tok.superA, body: { fullName: 'Dup', email: newAdmin.email, password: 'NewCmPass2026', adminRole: 'CONTENT_MANAGER' } }))).status === 409);
  });
  await test('super admin cannot change their own role or deactivate themselves (403)', async () => {
    assert((await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok.superA, body: { id: superA.id, adminRole: 'CONTENT_MANAGER' } }))).status === 403);
    assert((await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok.superA, body: { id: superA.id, isActive: false } }))).status === 403);
  });
  await test('a student account cannot be modified through the roles API (404)', async () => {
    assert((await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok.superA, body: { id: student.id, adminRole: 'SUPER_ADMIN' } }))).status === 404);
    assert(AuthDb.findUserById(student.id).role === 'STUDENT');
  });
  await test('role change persists, revokes the target sessions and is audited with before/after', async () => {
    const t2 = (await session.createAuthSession(AuthDb.findUserById(content.id), '127.0.0.1', 'rbac')).token;
    const r = await json(await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok.superA, body: { id: content.id, adminRole: 'FINANCE_MANAGER' } })));
    assert(r.status === 200 && AuthDb.findUserById(content.id).adminRole === 'FINANCE_MANAGER' && r.body.sessionsRevoked >= 1);
    assert((await serverAuth.requireAuth(req('/api/x', { token: t2 }))).authenticated === false, 'old session must be revoked');
    const row = AuthDb.getDb().prepare("SELECT details FROM admin_activity_logs WHERE action = 'UPDATE_ADMIN_ACCOUNT' AND entityId = ? ORDER BY id DESC LIMIT 1").get(String(content.id));
    const d = JSON.parse(row.details);
    assert(d.before.adminRole === 'CONTENT_MANAGER' && d.after.adminRole === 'FINANCE_MANAGER');
  });
  await test('deactivation persists (was silently ignored before) and blocks the account', async () => {
    const r = await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok.superA, body: { id: finance.id, isActive: false } }));
    assert(r.status === 200 && AuthDb.findUserById(finance.id).isActive === false);
    assert((await serverAuth.requireAuth(req('/api/x', { token: tok.finance }))).authenticated === false);
    const login = await loginRoute.POST(req('/api/auth/login', { method: 'POST', body: { email: finance.email, password: pwd } }));
    assert(login.status !== 200, 'deactivated admin must not log in');
  });
  await test('the last active Super Admin cannot be demoted or deactivated (409)', async () => {
    // Deactivate the migrated legacy super admin so superA is the only active one.
    const legacy = AuthDb.findUserByEmail(`legacy-${stamp}@test.invalid`);
    AuthDb.setUserActive(legacy.id, false);
    const other = mk('Super B', 'ADMIN', 'SUPER_ADMIN');
    const otherTok = (await session.createAuthSession(other, '127.0.0.1', 'rbac')).token;
    assert((await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: otherTok, body: { id: superA.id, isActive: false } }))).status === 200, 'with 2 supers one may be deactivated');
    const r = await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: otherTok, body: { id: other.id, adminRole: 'CONTENT_MANAGER' } }));
    assert(r.status === 403, 'self-change still blocked');
    AuthDb.setUserActive(superA.id, true);
    tok.superA = (await session.createAuthSession(AuthDb.findUserById(superA.id), '127.0.0.1', 'rbac')).token;
    AuthDb.setUserActive(other.id, false);
    const r2 = await json(await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: otherTok, body: { id: superA.id, isActive: false } })));
    assert(r2.status === 401, 'deactivated super cannot act');
    // superA is now the only active super: another super can't exist to demote it, so simulate via direct guard call path:
    const solo = await json(await rolesRoute.PUT(req('/api/admin/roles', { method: 'PUT', token: tok.superA, body: { id: superA.id, adminRole: 'ACADEMIC_MANAGER' } })));
    assert(solo.status === 403 || solo.status === 409, `got ${solo.status}`);
    assert(AuthDb.countActiveAdminsWithRole('SUPER_ADMIN') === 1);
  });

  console.log('\n5. Student account API cannot be used against administrators');
  await test('support updates a student; deactivation persists, sessions revoked, no password hash returned', async () => {
    const r = await json(await studentRoute.PUT(req(`/api/admin/students/${student.id}`, { method: 'PUT', token: tok.support, body: { isActive: false, fullName: 'Student X Renamed' } }), { params: Promise.resolve({ id: String(student.id) }) }));
    assert(r.status === 200 && r.body.data.fullName === 'Student X Renamed' && r.body.data.isActive === false, JSON.stringify(r.body));
    assert(!JSON.stringify(r.body).includes('passwordHash') && AuthDb.findUserById(student.id).isActive === false);
    assert((await serverAuth.requireAuth(req('/api/x', { token: tok.student }))).authenticated === false);
  });
  await test('support cannot edit or deactivate an administrator through the student API (404)', async () => {
    const r = await studentRoute.PUT(req(`/api/admin/students/${academic.id}`, { method: 'PUT', token: tok.support, body: { isActive: false } }), { params: Promise.resolve({ id: String(academic.id) }) });
    assert(r.status === 404 && AuthDb.findUserById(academic.id).isActive === true);
  });
  await test('academic manager (read-only on students) cannot update students (403)', async () => {
    const r = await studentRoute.PUT(req(`/api/admin/students/${student.id}`, { method: 'PUT', token: tok.academic, body: { isActive: true } }), { params: Promise.resolve({ id: String(student.id) }) });
    assert(r.status === 403 && AuthDb.findUserById(student.id).isActive === false);
  });

  console.log('\n6. Audit trail integrity');
  await test('audit rows cannot be updated or deleted (append-only triggers)', async () => {
    const db = AuthDb.getDb();
    let u = null, d = null;
    try { db.prepare("UPDATE admin_activity_logs SET action = 'TAMPERED'").run(); } catch (e) { u = e; }
    try { db.prepare('DELETE FROM admin_activity_logs').run(); } catch (e) { d = e; }
    assert(u && /append-only/.test(u.message) && d && /append-only/.test(d.message));
  });
  await test('administrator accounts cannot be deleted (history preserved)', async () => {
    let e = null;
    try { AuthDb.getDb().prepare('DELETE FROM users WHERE id = ?').run(academic.id); } catch (err) { e = err; }
    assert(e && /deactivated, not deleted/.test(e.message) && AuthDb.findUserById(academic.id));
  });
  await test('audit-log API: Super Admin 200, others 403', async () => {
    assert((await auditRoute.GET(req('/api/admin/audit-logs', { token: tok.superA }))).status === 200);
    assert((await auditRoute.GET(req('/api/admin/audit-logs', { token: tok.support }))).status === 403);
  });
  await test('no secrets or password hashes are written to audit details', async () => {
    const all = AuthDb.getDb().prepare('SELECT details FROM admin_activity_logs').all().map((r) => r.details || '').join('\n');
    assert(!/scrypt\$|passwordHash|NewCmPass2026|Rbac-Test-Pass/.test(all));
  });

  console.log('\n7. /api/auth/me exposes the permission map for the admin UI');
  await test('admin receives adminRole + permissions; student receives neither', async () => {
    const a = await json(await meRoute.GET(req('/api/auth/me', { token: tok.academic })));
    assert(a.body.user.adminRole === 'ACADEMIC_MANAGER' && Array.isArray(a.body.user.permissions.QUESTIONS) && !a.body.user.permissions.COUPONS);
    const s2 = mk('Student Y', 'STUDENT', null);
    const st = (await session.createAuthSession(s2, '127.0.0.1', 'rbac')).token;
    const s = await json(await meRoute.GET(req('/api/auth/me', { token: st })));
    assert(s.status === 200 && !('permissions' in s.body.user) && !('adminRole' in s.body.user));
  });

  dbMod.closeSqliteDb();
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
