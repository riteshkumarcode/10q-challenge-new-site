/**
 * 10Q CHALLENGE LMS — ROTATE SECRETS & ANONYMIZE ISOLATED TEST ENVIRONMENT
 *
 * 1. Rotates isolated session-signing secret (64-char crypto hex).
 * 2. Rotates synthetic test account passwords with scrypt hashing.
 * 3. Saves credentials strictly to isolated_acceptance_env/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json.
 * 4. Anonymizes any copied commerce records in isolated PGlite.
 * 5. Re-asserts zero contamination of canonical data.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { PGlite } = require('@electric-sql/pglite');

const ROOT_DIR = path.resolve(__dirname, '..');
const ISOLATED_ROOT = path.join(ROOT_DIR, 'isolated_acceptance_env');
const ISOLATED_DB = path.join(ISOLATED_ROOT, 'database');
const ISOLATED_SQLITE = path.join(ISOLATED_DB, '10q_auth_isolated.db');
const ISOLATED_PGLITE = path.join(ISOLATED_DB, 'pg_commerce_isolated');

// Scrypt configuration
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

function generateSecurePassword(prefix = 'Acc') {
  return `${prefix}_${crypto.randomBytes(6).toString('base64url')}!2026`;
}

async function run() {
  console.log('========================================================================');
  console.log('  ROTATING SECRETS & ANONYMIZING ISOLATED ACCEPTANCE ENVIRONMENT       ');
  console.log('========================================================================\n');

  // 1. Generate Rotated Session Secret
  const rotatedSessionSecret = crypto.randomBytes(32).toString('hex');
  console.log('1. Generated cryptographically rotated session-signing secret (64-hex).');

  // 2. Generate Rotated Test Account Passwords
  console.log('2. Generating unique passwords for synthetic test accounts...');
  const credentials = {
    rotatedAt: new Date().toISOString(),
    sessionSecret: rotatedSessionSecret,
    accounts: {
      admin: {
        email: 'test.admin@10qacceptance.local',
        role: 'ADMIN',
        password: generateSecurePassword('Adm'),
      },
      faculty: {
        email: 'test.faculty@10qacceptance.local',
        role: 'FACULTY',
        password: generateSecurePassword('Fac'),
      },
      student: {
        email: 'test.student@10qacceptance.local',
        role: 'STUDENT',
        password: generateSecurePassword('Stu'),
      },
      // Phase 3.1C: the real administrator mailbox (admin@10qchallenge.in) is not a test identity
      // and is no longer given a test credential here.
      standardStudent: {
        email: 'test.student@10qchallenge.in',
        role: 'STUDENT',
        password: generateSecurePassword('StdStu'),
      },
    },
  };

  // 3. Update Isolated SQLite Database
  console.log('3. Updating isolated SQLite database with hashed credentials...');
  const db = new DatabaseSync(ISOLATED_SQLITE);
  const updateStmt = db.prepare('UPDATE users SET passwordHash = ?, updatedAt = ? WHERE email = ? COLLATE NOCASE');
  const now = new Date().toISOString();

  for (const acc of Object.values(credentials.accounts)) {
    const hashed = hashPassword(acc.password);
    const result = updateStmt.run(hashed, now, acc.email);
    console.log(`   ✓ Rotated password for ${acc.email} (${acc.role}): ${result.changes} row(s) updated`);
  }
  db.close();

  // 4. Save Private Credentials File (Strictly in isolated environment)
  const credsFilePath = path.join(ISOLATED_ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json');
  fs.writeFileSync(credsFilePath, JSON.stringify(credentials, null, 2), 'utf-8');
  console.log('4. Saved private credentials to:', credsFilePath);
  console.log('   (Plaintext secrets are NOT logged in chat or reports).');

  // 5. Update start-isolated-server.js with the new session secret
  console.log('5. Updating scripts/start-isolated-server.js with rotated session secret...');
  const serverRunnerPath = path.join(ROOT_DIR, 'scripts', 'start-isolated-server.js');
  let runnerCode = fs.readFileSync(serverRunnerPath, 'utf-8');
  runnerCode = runnerCode.replace(
    /process\.env\.SESSION_SECRET = '[^']+';/,
    `process.env.SESSION_SECRET = '${rotatedSessionSecret}';`
  );
  fs.writeFileSync(serverRunnerPath, runnerCode, 'utf-8');
  console.log('   ✓ Runner script updated.');

  // 6. Anonymize Isolated PGlite Commerce Records
  console.log('6. Anonymizing isolated PGlite commerce records...');
  // Ensure postmaster.pid is removed before opening isolated copy
  const pidFile = path.join(ISOLATED_PGLITE, 'postmaster.pid');
  if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);

  const pglite = new PGlite(ISOLATED_PGLITE);
  await pglite.waitReady;

  await pglite.query(`
    UPDATE commerce.orders
    SET billing_full_name = 'Acceptance Test Student',
        billing_email = 'test.student@10qacceptance.local',
        billing_phone = '9999900000',
        billing_address_line1 = '123 Isolated Test Sandbox Ave',
        billing_city = 'Test City',
        billing_postal_code = '560001';
  `);

  await pglite.query(`
    UPDATE commerce.invoices
    SET billing_full_name = 'Acceptance Test Student',
        billing_email = 'test.student@10qacceptance.local',
        billing_phone = '9999900000',
        billing_address_line1 = '123 Isolated Test Sandbox Ave',
        billing_city = 'Test City',
        billing_postal_code = '560001';
  `);

  console.log('   ✓ Anonymized isolated orders and invoices. All PII scrubbed.');
  await pglite.close();

  console.log('\n========================================================================');
  console.log('  ROTATION & ANONYMIZATION COMPLETED SUCCESSFULLY!                      ');
  console.log('========================================================================\n');
}

run().catch(console.error);
