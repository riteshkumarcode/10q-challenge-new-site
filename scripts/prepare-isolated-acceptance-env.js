/**
 * 10Q CHALLENGE LMS — ISOLATED BROWSER ACCEPTANCE ENVIRONMENT PREPARATION
 *
 * Sets up a 100% physically isolated testing environment at:
 *   D:\10q challenge website new and final by ritesh\isolated_acceptance_env
 *
 * Guarantees:
 * 1. Zero writes to canonical databases or JSON stores.
 * 2. Fail-closed db-guard enforcement (TEST_DATABASE_MODE=isolated).
 * 3. Synthetic dedicated test accounts.
 * 4. Isolated file storage and PGlite commerce instances.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { seedAuthAccounts, FIRST_SUPER_ADMIN_NOTICE } = require('./lib/seed-auth-accounts');
const { generateTestPassword } = require('./lib/test-credentials');

const ROOT_DIR = path.resolve(__dirname, '..');
const ISOLATED_ROOT = path.join(ROOT_DIR, 'isolated_acceptance_env');
const ISOLATED_DATA = path.join(ISOLATED_ROOT, 'data');
const ISOLATED_DB = path.join(ISOLATED_ROOT, 'database');
const ISOLATED_STORAGE = path.join(ISOLATED_ROOT, 'storage');
const ISOLATED_DOCS = path.join(ISOLATED_STORAGE, 'documents');
const ISOLATED_DOUBTS = path.join(ISOLATED_STORAGE, 'doubt_attachments');

// Password hashing implementation matching frontend/lib/auth/password.ts
const SCRYPT_CONFIG = {
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 32 * 1024 * 1024,
};
const KEY_LENGTH = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, KEY_LENGTH, SCRYPT_CONFIG);
  return `scrypt$N=${SCRYPT_CONFIG.N},r=${SCRYPT_CONFIG.r},p=${SCRYPT_CONFIG.p}$${salt}$${derivedKey.toString('hex')}`;
}

async function prepareIsolatedEnvironment() {
  console.log('========================================================================');
  console.log('  10Q CHALLENGE — PREPARING ISOLATED ACCEPTANCE TEST ENVIRONMENT         ');
  console.log('========================================================================\n');

  // Step 1: Ensure directories exist
  console.log('1. Creating isolated directory tree at:', ISOLATED_ROOT);
  fs.mkdirSync(ISOLATED_DATA, { recursive: true });
  fs.mkdirSync(ISOLATED_DB, { recursive: true });
  fs.mkdirSync(ISOLATED_DOCS, { recursive: true });
  fs.mkdirSync(ISOLATED_DOUBTS, { recursive: true });

  // Step 2: Copy JSON stores to isolated_acceptance_env/data/
  console.log('2. Copying working JSON stores into isolated data directory...');
  const jsonFiles = fs.readdirSync(path.join(ROOT_DIR, 'data')).filter(f => f.endsWith('.json'));
  for (const f of jsonFiles) {
    const src = path.join(ROOT_DIR, 'data', f);
    const dest = path.join(ISOLATED_DATA, f);
    fs.copyFileSync(src, dest);
  }
  console.log(`   ✓ Copied ${jsonFiles.length} JSON data files into isolated data store.`);

  // Step 3: Copy physical document fixtures
  console.log('3. Copying document fixtures into isolated storage...');
  const canonicalDocsDir = path.join(ROOT_DIR, 'storage', 'documents');
  if (fs.existsSync(canonicalDocsDir)) {
    const docFiles = fs.readdirSync(canonicalDocsDir);
    for (const f of docFiles) {
      fs.copyFileSync(path.join(canonicalDocsDir, f), path.join(ISOLATED_DOCS, f));
    }
    console.log(`   ✓ Copied ${docFiles.length} document fixtures.`);
  }

  // Step 4: Initialize Isolated SQLite Auth Database
  console.log('4. Initializing isolated SQLite database (10q_auth_isolated.db)...');
  const isolatedSqlitePath = path.join(ISOLATED_DB, '10q_auth_isolated.db');
  if (fs.existsSync(isolatedSqlitePath)) {
    fs.unlinkSync(isolatedSqlitePath);
  }
  const db = new DatabaseSync(isolatedSqlitePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fullName TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      mobileNumber TEXT,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'STUDENT',
      targetExam TEXT,
      isActive INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId TEXT UNIQUE NOT NULL,
      userId INTEGER NOT NULL,
      csrfToken TEXT NOT NULL,
      expiresAt TEXT NOT NULL,
      isRevoked INTEGER NOT NULL DEFAULT 0,
      ipAddress TEXT,
      userAgent TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      action TEXT NOT NULL,
      module TEXT NOT NULL,
      entityId TEXT,
      ipAddress TEXT,
      userAgent TEXT,
      details TEXT,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      points INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
    CREATE INDEX IF NOT EXISTS idx_sessions_sid ON user_sessions(sessionId);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(userId);
    CREATE INDEX IF NOT EXISTS idx_logs_user ON admin_activity_logs(userId);
  `);

  // Seed dedicated test users — never privileged (Phase 3.1B): administrators are created with
  // NO role and NO admin permission; the first Super Admin is assigned explicitly afterwards.
  // Phase 3.1C: passwords are generated for this environment (never a shared literal) and written
  // only to the git-ignored isolated_acceptance_env/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json, the
  // file scripts/lib/test-credentials.js reads. Plaintext is never logged.
  const generated = {
    admin: { email: 'test.admin@10qacceptance.local', role: 'ADMIN', password: generateTestPassword('Adm') },
    faculty: { email: 'test.faculty@10qacceptance.local', role: 'FACULTY', password: generateTestPassword('Fac') },
    student: { email: 'test.student@10qacceptance.local', role: 'STUDENT', password: generateTestPassword('Stu') },
    standardStudent: { email: 'test.student@10qchallenge.in', role: 'STUDENT', password: generateTestPassword('StdStu') },
  };
  const adminPass = hashPassword(generated.admin.password);
  const facultyPass = hashPassword(generated.faculty.password);
  const studentPass = hashPassword(generated.student.password);
  const standardStudentPass = hashPassword(generated.standardStudent.password);

  const seeded = seedAuthAccounts(db, [
    { fullName: 'Acceptance Admin Operator', email: 'test.admin@10qacceptance.local', mobileNumber: '9999900001', passwordHash: adminPass, role: 'ADMIN' },
    { fullName: 'Acceptance Faculty Mentor', email: 'test.faculty@10qacceptance.local', mobileNumber: '9999900002', passwordHash: facultyPass, role: 'FACULTY', targetExam: 'BITSAT' },
    { fullName: 'Acceptance Student Candidate', email: 'test.student@10qacceptance.local', mobileNumber: '9999900003', passwordHash: studentPass, role: 'STUDENT', targetExam: 'BITSAT' },
    // Owner-designated test identity (identity-policy.json). The real administrator mailbox
    // (admin@10qchallenge.in) is no longer seeded here (Phase 3.1C).
    { fullName: 'Advik Sharma', email: 'test.student@10qchallenge.in', mobileNumber: '9999922222', passwordHash: standardStudentPass, role: 'STUDENT', targetExam: 'BITSAT' },
  ]);

  db.close();
  const credsFilePath = path.join(ISOLATED_ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json');
  fs.writeFileSync(credsFilePath, JSON.stringify({ generatedAt: new Date().toISOString(), generatedBy: 'prepare-isolated-acceptance-env.js', accounts: generated }, null, 2), { encoding: 'utf-8', mode: 0o600 });
  console.log('   ✓ Generated test credentials written (git-ignored, not logged): ' + credsFilePath);
  console.log(`   ✓ Seeded ${seeded.created.length + seeded.updated.length} synthetic users in isolated SQLite database (no admin roles).`);
  console.log(`   ! ${FIRST_SUPER_ADMIN_NOTICE}`);

  // Step 5: Copy disposable PGlite commerce database
  console.log('5. Copying isolated PGlite commerce database...');
  const isolatedPgliteDir = path.join(ISOLATED_DB, 'pg_commerce_isolated');
  const srcPglite = path.join(ROOT_DIR, 'incident_evidence', 'disposable_migration_validation', 'pg_commerce_dev');

  function copyDirRecursive(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);
      if (entry.name === 'postmaster.pid') continue;
      if (entry.isDirectory()) {
        copyDirRecursive(srcPath, destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }

  if (fs.existsSync(isolatedPgliteDir)) {
    fs.rmSync(isolatedPgliteDir, { recursive: true, force: true });
  }
  copyDirRecursive(srcPglite, isolatedPgliteDir);
  console.log('   ✓ Isolated PGlite commerce database established.');

  console.log('\n========================================================================');
  console.log('  ISOLATED ENVIRONMENT SETUP COMPLETE!                                  ');
  console.log('========================================================================\n');
}

prepareIsolatedEnvironment().catch(console.error);
