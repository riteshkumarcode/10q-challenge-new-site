#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.19: NEW isolated environment for the HTTP commerce / invoice suites
//
//   node scripts/prepare-http-suite-env.js --target <NEW dir outside the repository>
//
// Equivalent to isolated_acceptance_env/ (which is never touched or reset) but created fresh:
//   <target>/data       DATA_STORE_DIR: content stores via init-content-store.js; student stores start
//                       EMPTY (no real attempts, doubts or orders are ever copied)
//   <target>/database   fresh isolated SQLite auth DB (synthetic accounts) + empty PGlite directory
//                       (migrated by the application on first open)
//   <target>/ISOLATED_HTTP_SUITE_ENV.json   registration marker checked by
//                       scripts/lib/http-suite-target-guard.js and scripts/start-isolated-server.js
//   <target>/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json   generated credentials (0600, never printed)
// Accounts are synthetic; the synthetic test.admin@10qacceptance.local is the only Super Admin of this
// disposable environment (same rule as prepare-lms-acceptance-env.js). No real account exists here.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { generateTestPassword } = require('./lib/test-credentials');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const args = process.argv.slice(2);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const refuse = (m) => { console.error(`[GUARD] ${m}`); process.exit(2); };

const target = opt('--target') && path.resolve(opt('--target'));
if (!target) refuse('--target <new dir outside the repository> is required.');
if (fs.existsSync(target)) refuse(`${target} already exists; an existing environment is never overwritten.`);
const rel = path.relative(REPO, target);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) refuse('the target must be outside the repository.');

const DATA = path.join(target, 'data');
const DB = path.join(target, 'database');
fs.mkdirSync(DB, { recursive: true });
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(path.join(target, 'storage', 'doubt_attachments'), { recursive: true });

console.log('1. Content stores (init-content-store.js; student stores are never copied)');
const init = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'init-content-store.js'), '--source', path.join(REPO, 'data'), '--compare-source', path.join(FRONTEND, 'data'),
  '--documents-source', path.join(REPO, 'storage', 'documents'), '--target', DATA, '--operator', 'Phase 3.19 HTTP suite environment', '--confirm'], { encoding: 'utf8' });
if (init.status !== 0) { console.error(init.stdout.slice(-2000), init.stderr.slice(-2000)); process.exit(1); }

console.log('2. Isolated auth database and synthetic accounts');
const accounts = {
  admin: { email: 'test.admin@10qacceptance.local', fullName: 'HTTP Suite Super Admin', role: 'ADMIN', adminRole: 'SUPER_ADMIN', password: generateTestPassword('Adm') },
  faculty: { email: 'test.faculty@10qacceptance.local', fullName: 'HTTP Suite Faculty', role: 'FACULTY', password: generateTestPassword('Fac') },
  student: { email: 'test.student@10qacceptance.local', fullName: 'HTTP Suite Student', role: 'STUDENT', password: generateTestPassword('Stu') },
  standardStudent: { email: 'test.student@10qchallenge.in', fullName: 'Designated Test Student', role: 'STUDENT', password: generateTestPassword('StdStu') },
  secondStudent: { email: 'test.student2@10qchallenge.in', fullName: 'Second Test Student', role: 'STUDENT', password: generateTestPassword('Sec') },
};
const seedScript = `
const { createJiti } = require(${JSON.stringify(path.join(FRONTEND, 'node_modules', 'jiti'))});
const jiti = createJiti(${JSON.stringify(path.join(FRONTEND, 'package.json'))}, { alias: { '@': ${JSON.stringify(FRONTEND)} }, interopDefault: true });
(async () => {
  const { AuthDb } = await jiti.import('@/lib/auth/database');
  const { hashPassword } = await jiti.import('@/lib/auth/password');
  const accounts = JSON.parse(process.env.HS_ACCOUNTS);
  const out = {};
  for (const [k, a] of Object.entries(accounts)) out[k] = AuthDb.createUser({ fullName: a.fullName, email: a.email, passwordHash: await hashPassword(a.password), role: a.role, adminRole: a.adminRole || null, isActive: true, targetExam: 'BITSAT' }).id;
  const supers = AuthDb.getDb().prepare("SELECT COUNT(*) c FROM users WHERE role = 'ADMIN' AND adminRole = 'SUPER_ADMIN'").get().c;
  process.stdout.write(JSON.stringify({ ids: out, superAdmins: supers }));
})().catch((e) => { console.error(e); process.exit(1); });`;
const seed = spawnSync(process.execPath, ['-e', seedScript], { cwd: target, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'development', TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: target,
  TEST_SQLITE_PATH: path.join(DB, '10q_auth_isolated.db'), TEST_PGLITE_DIR: path.join(DB, 'pg_commerce_isolated'), DATA_STORE_DIR: DATA, HS_ACCOUNTS: JSON.stringify(accounts), DATABASE_URL: '' } });
if (seed.status !== 0) { console.error(seed.stderr.slice(-2000)); process.exit(1); }
const seeded = JSON.parse(seed.stdout.trim().split('\n').pop());
if (seeded.superAdmins !== 1) refuse(`expected exactly one Super Admin, found ${seeded.superAdmins}`);

console.log('3. Credentials (0600), session secret and registration marker');
fs.writeFileSync(path.join(target, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), JSON.stringify({ generatedAt: new Date().toISOString(), generatedBy: 'prepare-http-suite-env.js',
  accounts: Object.fromEntries(Object.entries(accounts).map(([k, a]) => [k, { email: a.email, password: a.password, role: a.role, adminRole: a.adminRole || null, id: seeded.ids[k] }])) }, null, 2), { mode: 0o600 });
fs.writeFileSync(path.join(target, 'session.secret'), crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
fs.writeFileSync(path.join(target, 'ISOLATED_HTTP_SUITE_ENV.json'), JSON.stringify({ purpose: 'isolated-http-suites', root: fs.realpathSync.native(target), createdAt: new Date().toISOString(), nonce: crypto.randomBytes(8).toString('hex'), createdBy: 'prepare-http-suite-env.js' }, null, 2));
console.log(`\nHTTP suite environment ready at ${target} (${Object.keys(seeded.ids).length} synthetic accounts).`);
