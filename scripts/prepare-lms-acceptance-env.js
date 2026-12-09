#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — WS12: NEW isolated Student LMS acceptance environment (production-like)
//
//   node scripts/prepare-lms-acceptance-env.js --target <NEW dir outside the repo> \
//        --pg-url postgresql://<u>:<pw>@127.0.0.1:<port>/lmsacc_<name>
//
// Creates a brand-new environment; it NEVER touches isolated_acceptance_env/ or any other existing
// environment (the target must not exist yet) and never reads or writes a protected database.
//   <target>/store                         DATA_STORE_DIR (content initialised with init-content-store.js;
//                                          student stores start empty; auth DB under store/database/)
//   <target>/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json   generated credentials (0600; never printed)
//   <target>/env.json                      non-secret runtime settings (port, paths, database name)
// Accounts: EXACTLY ONE Super Admin (test.admin@10qacceptance.local), created explicitly here for this
// environment only; synthetic students; the owner-designated test identity. No real account.
// The commerce database must be an EMPTY local disposable PostgreSQL database named lmsacc_*.
// The owner-run auth migration (scripts/migrate-auth-lms.js) is applied to THIS environment's auth
// database only, with a verified backup, so the acceptance run covers e-mail verification / publicId.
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
const pgUrl = opt('--pg-url');
if (!target || !pgUrl) refuse('--target <new dir> and --pg-url <local lmsacc_* database> are required.');
if (fs.existsSync(target)) refuse(`${target} already exists; an existing environment is never overwritten.`);
const rel = path.relative(REPO, target);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) refuse('the target must be outside the repository.');
let u; try { u = new URL(pgUrl); } catch { refuse('--pg-url is not a valid URL'); }
if (!['127.0.0.1', 'localhost'].includes(u.hostname) || !/^\/lmsacc_[a-z0-9_]+$/.test(u.pathname)) refuse('--pg-url must be a local disposable database named lmsacc_*');

const STORE = path.join(target, 'store');
fs.mkdirSync(STORE, { recursive: true });
const step = (n, m) => console.log(`${n}. ${m}`);

// 1. Content stores (3.1E explicit initialisation; student stores are never copied).
step(1, 'Initialising content stores with init-content-store.js');
const init = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'init-content-store.js'), '--source', path.join(REPO, 'data'), '--compare-source', path.join(FRONTEND, 'data'), '--documents-source', path.join(REPO, 'storage', 'documents'), '--target', STORE, '--operator', 'WS12 acceptance preparation', '--confirm'], { encoding: 'utf8' });
if (init.status !== 0) { console.error(init.stdout.slice(-2000), init.stderr.slice(-2000)); process.exit(1); }
console.log('   content stores initialised (manifest written in the store).');

// 2. Auth database + accounts (through the application's own AuthDb, production storage layout).
step(2, 'Creating the auth database and accounts (exactly one Super Admin)');
const accounts = {
  admin: { email: 'test.admin@10qacceptance.local', fullName: 'Acceptance Super Admin', role: 'ADMIN', adminRole: 'SUPER_ADMIN', password: generateTestPassword('Adm') },
  faculty: { email: 'test.faculty@10qacceptance.local', fullName: 'Acceptance Faculty', role: 'FACULTY', password: generateTestPassword('Fac') },
  student: { email: 'test.student@10qacceptance.local', fullName: 'Acceptance Student', role: 'STUDENT', password: generateTestPassword('Stu') },
  standardStudent: { email: 'test.student@10qchallenge.in', fullName: 'Designated Test Student', role: 'STUDENT', password: generateTestPassword('StdStu') },
  secondStudent: { email: 'test.student2@10qchallenge.in', fullName: 'Second Test Student', role: 'STUDENT', password: generateTestPassword('Sec') },
  isolationStudent: { email: 'student.isolation.test@example.com', fullName: 'Isolation Test Student', role: 'STUDENT', password: generateTestPassword('Iso') },
  zeroEnrollmentStudent: { email: 'student.zero.enrollment@example.com', fullName: 'Zero Enrollment Student', role: 'STUDENT', password: generateTestPassword('Zero') },
  staffAcademic: { email: 'academic.manager@10qacceptance.local', fullName: 'Acceptance Academic Manager', role: 'ADMIN', adminRole: 'ACADEMIC_MANAGER', password: generateTestPassword('Aca') },
  staffFinance: { email: 'finance.manager@10qacceptance.local', fullName: 'Acceptance Finance Manager', role: 'ADMIN', adminRole: 'FINANCE_MANAGER', password: generateTestPassword('Fin') },
};
const seedScript = `
const path = require('path');
const { createJiti } = require(${JSON.stringify(path.join(FRONTEND, 'node_modules', 'jiti'))});
const jiti = createJiti(${JSON.stringify(path.join(FRONTEND, 'package.json'))}, { alias: { '@': ${JSON.stringify(FRONTEND)} }, interopDefault: true });
(async () => {
  const { AuthDb } = await jiti.import('@/lib/auth/database');
  const { hashPassword } = await jiti.import('@/lib/auth/password');
  const accounts = JSON.parse(process.env.WS12_ACCOUNTS);
  const out = {};
  for (const [k, a] of Object.entries(accounts)) {
    const u = AuthDb.createUser({ fullName: a.fullName, email: a.email, passwordHash: await hashPassword(a.password), role: a.role, adminRole: a.adminRole || null, isActive: true, targetExam: 'BITSAT' });
    out[k] = u.id;
  }
  const supers = AuthDb.getDb().prepare("SELECT COUNT(*) c FROM users WHERE role = 'ADMIN' AND adminRole = 'SUPER_ADMIN'").get().c;
  process.stdout.write(JSON.stringify({ ids: out, superAdmins: supers }));
})().catch((e) => { console.error(e); process.exit(1); });`;
const seed = spawnSync(process.execPath, ['-e', seedScript], { cwd: target, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production', DATA_STORE_DIR: STORE, WS12_ACCOUNTS: JSON.stringify(accounts), TEST_DATABASE_MODE: '', DATABASE_URL: '' } });
if (seed.status !== 0) { console.error(seed.stderr.slice(-2000)); process.exit(1); }
const seeded = JSON.parse(seed.stdout.trim().split('\n').pop());
if (seeded.superAdmins !== 1) refuse(`expected exactly one Super Admin, found ${seeded.superAdmins}`);
console.log(`   ${Object.keys(seeded.ids).length} accounts created; Super Admins: ${seeded.superAdmins}.`);

// 3. Owner-run auth migration, applied to THIS environment only (verified backup first).
step(3, 'Applying the auth migration lms_01_account_identity to the acceptance auth DB (backup first)');
const authDb = path.join(STORE, 'database', '10q_auth_dev.db');
const mig = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'migrate-auth-lms.js'), '--db', authDb, '--apply', '--backup-dir', path.join(target, 'backups')], { encoding: 'utf8' });
if (mig.status !== 0) { console.error(mig.stdout, mig.stderr); process.exit(1); }
console.log(`   ${JSON.parse(mig.stdout).result}.`);

// 4. Credentials (git-ignored location outside the repo; never printed) and runtime settings.
step(4, 'Writing credentials (0600) and runtime settings');
const creds = { generatedAt: new Date().toISOString(), generatedBy: 'prepare-lms-acceptance-env.js', accounts: Object.fromEntries(Object.entries(accounts).map(([k, a]) => [k, { email: a.email, password: a.password, role: a.role, adminRole: a.adminRole || null, id: seeded.ids[k] }])) };
fs.writeFileSync(path.join(target, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json'), JSON.stringify(creds, null, 2), { mode: 0o600 });
fs.writeFileSync(path.join(target, 'env.json'), JSON.stringify({ createdAt: new Date().toISOString(), store: STORE, database: u.pathname.slice(1), port: 3105, nodeEnv: 'production', trustProxyHops: 0, superAdmin: accounts.admin.email }, null, 2));
fs.writeFileSync(path.join(target, 'jwt.secret'), crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
console.log(`\nWS12 acceptance environment ready at ${target}`);
