// ==============================================================================
// Child process for scripts/acceptance-recovery.js (Phase 3.1D). Runs with TEST_DATABASE_MODE=isolated
// and TEST_ENV_ROOT = the environment being built / a temp copy of it, so the application's own
// fail-closed guards confine every database it opens to that directory.
//   init   : create the auth schema via the application, seed the acceptance accounts, assign the
//            single SUPER_ADMIN, initialise an empty commerce DB.
//   verify : real route handlers — login, /api/auth/me, admin API access, learner isolation.
// Prints one line "RESULT <json>". Never prints passwords or tokens.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');

const mode = process.argv[2];
const repo = path.resolve(__dirname, '..', '..');
const frontendDir = path.join(repo, 'frontend');
if (process.env.TEST_DATABASE_MODE !== 'isolated' || !process.env.TEST_ENV_ROOT) {
  console.error('[acceptance-env-child] refusing: must run in TEST_DATABASE_MODE=isolated with TEST_ENV_ROOT');
  process.exit(2);
}
for (const k of ['TEST_SQLITE_PATH', 'TEST_PGLITE_DIR', 'DATA_STORE_DIR']) {
  const r = path.relative(path.resolve(process.env.TEST_ENV_ROOT), path.resolve(process.env[k] || '/'));
  if (r.startsWith('..') || path.isAbsolute(r)) { console.error(`[acceptance-env-child] refusing: ${k} outside TEST_ENV_ROOT`); process.exit(2); }
}

// One module instance per .ts file (same shim as the regression suites).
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
const load = (rel) => jiti.import(path.join(frontendDir, rel));

async function commerceTables(getCommerceDb) {
  const db = await getCommerceDb();
  // Every application table in every non-system schema (the commerce schema lives in "commerce").
  // schema_migrations rows are bookkeeping written by the schema initialiser, not learner data.
  const t = await db.query("SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2");
  let rows = 0;
  let learnerTables = 0;
  const nonEmpty = [];
  for (const { table_schema, table_name } of t.rows) {
    if (table_name === 'schema_migrations') continue;
    // Learner-keyed tables only (configuration such as default coupons is seeded by the schema).
    const keyed = await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND lower(column_name) IN ('userid', 'user_id', 'studentid', 'student_id') LIMIT 1", [table_schema, table_name]);
    if (!keyed.rows.length) continue;
    learnerTables++;
    const c = Number((await db.query(`SELECT COUNT(*)::int AS c FROM "${table_schema}"."${table_name}"`)).rows[0].c);
    rows += c;
    if (c) nonEmpty.push(`${table_schema}.${table_name}=${c}`);
  }
  return { tables: t.rows.length, learnerTables, rows, nonEmpty };
}

async function init() {
  const dbMod = await load('lib/auth/database.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const { seedAuthAccounts } = require('./seed-auth-accounts');
  const accounts = JSON.parse(process.env.P31D_ACCOUNTS);
  const creds = JSON.parse(fs.readFileSync(process.env.P31D_CREDS, 'utf8')).accounts;
  const db = dbMod.AuthDb.getDb(); // application schema + migrations (incl. Phase 3.1D columns / triggers)
  const seedRows = [];
  for (const a of accounts) {
    seedRows.push({ fullName: a.fullName, email: a.email, mobileNumber: a.mobileNumber, role: a.role, targetExam: a.targetExam, passwordHash: await hashPassword(creds[a.key].password) });
  }
  const seeded = seedAuthAccounts(db, seedRows);
  const superEmail = process.env.P31D_SUPER_ADMIN;
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = db.prepare("UPDATE users SET adminRole = 'SUPER_ADMIN', passwordChangedAt = ?, updatedAt = ? WHERE email = ? AND role = 'ADMIN' AND isActive = 1 AND adminRole IS NULL").run(now, now, superEmail);
    if (Number(r.changes) !== 1) throw new Error('expected exactly one Super Admin assignment');
    const admin = db.prepare('SELECT id FROM users WHERE email = ?').get(superEmail);
    db.prepare(`INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
                VALUES (?, 'ADMIN_ROLE_ASSIGNED_OFFLINE', 'ROLES', ?, '127.0.0.1', 'CLI:acceptance-recovery', ?, ?)`)
      .run(admin.id, String(admin.id), JSON.stringify({ email: superEmail, before: null, after: 'SUPER_ADMIN', reason: 'clean acceptance environment (Phase 3.1D); freshly generated credential' }), now);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
  const { getCommerceDb, closeCommerceDb } = await load('lib/commerce/db.ts');
  const ct = await commerceTables(getCommerceDb);
  await closeCommerceDb();
  const list = db.prepare('SELECT id, email, role, adminRole FROM users ORDER BY id').all().map((u) => ({ id: Number(u.id), email: u.email, role: u.role, adminRole: u.adminRole ?? null }));
  dbMod.closeSqliteDb();
  return { accounts: list, created: seeded.created.length, commerceTables: ct };
}

async function verify() {
  const { NextRequest } = await load('node_modules/next/server.js');
  const loginRoute = await load('app/api/auth/login/route.ts');
  const meRoute = await load('app/api/auth/me/route.ts');
  const rolesRoute = await load('app/api/admin/roles/route.ts');
  const attemptsRoute = await load('app/api/student/tests/attempts/route.ts');
  const doubtsRoute = await load('app/api/student/doubts/route.ts');
  const ordersRoute = await load('app/api/student/orders/route.ts');
  const dbMod = await load('lib/auth/database.ts');
  const { getCommerceDb, closeCommerceDb } = await load('lib/commerce/db.ts');
  const creds = JSON.parse(fs.readFileSync(process.env.P31D_CREDS, 'utf8')).accounts;
  const BASE = 'http://localhost:3000';
  let ipN = 0;
  const req = (url, { method = 'GET', cookie, body } = {}) => {
    const h = new Headers({ origin: BASE, host: 'localhost:3000', 'x-forwarded-for': `10.77.0.${++ipN}` });
    if (cookie) h.set('cookie', cookie);
    if (body !== undefined) h.set('content-type', 'application/json');
    return new NextRequest(`${BASE}${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  };
  const json = async (res) => ({ status: res.status, body: await res.json().catch(() => ({})), cookies: res.headers.getSetCookie ? res.headers.getSetCookie() : [] });
  const login = async (email, password) => {
    const r = await json(await loginRoute.POST(req('/api/auth/login', { method: 'POST', body: { email, password } })));
    return { status: r.status, cookie: r.cookies.map((c) => c.split(';')[0]).join('; ') };
  };
  const len = (b) => { for (const k of ['data', 'attempts', 'orders', 'items']) if (Array.isArray(b?.[k])) return b[k].length; return Array.isArray(b) ? b.length : -1; };
  const checks = [];
  const ok = (name, pass, detail) => checks.push({ name, pass: !!pass, detail });

  const s = {};
  for (const [key, c] of Object.entries(creds)) {
    const r = await login(c.email, c.password);
    ok(`login succeeds: ${c.email}`, r.status === 200 && r.cookie, `status ${r.status}`);
    s[key] = r.cookie;
  }
  const wrong = await login(creds.admin.email, creds.admin.password + 'x');
  ok('wrong password is refused', wrong.status === 401, `status ${wrong.status}`);
  const realAdmin = await login('admin@10qchallenge.in', creds.admin.password);
  ok('admin@10qchallenge.in does not exist in this environment', realAdmin.status === 401, `status ${realAdmin.status}`);
  const me = await json(await meRoute.GET(req('/api/auth/me', { cookie: s.admin })));
  const meUser = me.body.user || me.body.data || me.body;
  ok('the admin session resolves to SUPER_ADMIN', me.status === 200 && meUser.adminRole === 'SUPER_ADMIN', `status ${me.status}`);
  const roles = await json(await rolesRoute.GET(req('/api/admin/roles', { cookie: s.admin })));
  ok('Super Admin can open the admin Roles API', roles.status === 200, `status ${roles.status}`);
  for (const k of ['faculty', 'student', 'studentB']) {
    const r = await rolesRoute.GET(req('/api/admin/roles', { cookie: s[k] }));
    ok(`${k} cannot open the admin Roles API`, r.status === 401 || r.status === 403, `status ${r.status}`);
  }
  for (const k of ['student', 'studentB']) {
    const a = await json(await attemptsRoute.GET(req('/api/student/tests/attempts', { cookie: s[k] })));
    ok(`${k}: no inherited test attempts`, a.status === 200 && len(a.body) === 0, `status ${a.status} count ${len(a.body)}`);
    const d = await json(await doubtsRoute.GET(req('/api/student/doubts', { cookie: s[k] })));
    ok(`${k}: no inherited doubts`, d.status === 200 && len(d.body) === 0, `status ${d.status} count ${len(d.body)}`);
    const o = await json(await ordersRoute.GET(req('/api/student/orders', { cookie: s[k] })));
    ok(`${k}: no inherited orders`, o.status === 200 && len(o.body) === 0, `status ${o.status} count ${len(o.body)}`);
  }
  const ct = await commerceTables(getCommerceDb);
  ok('commerce / learning DB: no learner-keyed rows (orders, payments, enrolments, progress, notes, doubts)', ct.learnerTables > 0 && ct.rows === 0, `${ct.tables} tables, ${ct.learnerTables} learner-keyed, ${ct.rows} rows ${ct.nonEmpty.join(', ')}`);
  await closeCommerceDb();
  dbMod.closeSqliteDb();
  return { checks };
}

(async () => {
  try {
    const r = mode === 'init' ? await init() : mode === 'verify' ? await verify() : null;
    if (!r) throw new Error(`unknown mode ${mode}`);
    console.log('RESULT ' + JSON.stringify(r));
    process.exit(0);
  } catch (e) {
    console.error(`[acceptance-env-child] ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
    process.exit(1);
  }
})();
