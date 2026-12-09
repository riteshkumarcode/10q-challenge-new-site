// 10Q Challenge — One-Time Administrator Bootstrap Script
// Usage:
//   $env:SETUP_ADMIN_SECRET="your-secure-setup-secret-min-16-chars"
//   node scripts/bootstrap-admin.js admin@10qchallenge.in "Lead Administrator" "YourStrongPassword123"

const path = require('path');
const fs = require('fs');
const crypto = require('node:crypto');

// Verify Node.js version and sqlite
const { DatabaseSync } = require('node:sqlite');

const secret = process.env.SETUP_ADMIN_SECRET;
if (!secret || secret.length < 16) {
  console.error('\n[BOOTSTRAP ERROR] SETUP_ADMIN_SECRET environment variable must be set (minimum 16 characters).\n');
  process.exit(1);
}

const args = process.argv.slice(2);
const email = args[0];
const fullName = args[1] || 'Lead Administrator';
const password = args[2];

if (!email || !password) {
  console.log(`
Usage:
  node scripts/bootstrap-admin.js <email> <fullName> <password>

Example:
  node scripts/bootstrap-admin.js admin@10qchallenge.in "Lead Administrator" "<a-strong-unique-password>"
`);
  process.exit(1);
}

// Phase 4.4: this legacy CLI writes to <repo>/database (a development path) and takes the password
// on the command line. It is never the production procedure (production uses
// scripts/create-owner-admin.js + scripts/assign-admin-role.js, deploy/docs/SUPER_ADMIN_BOOTSTRAP.md).
if (process.env.NODE_ENV === 'production') {
  console.error('\n[BOOTSTRAP REJECTED] scripts/bootstrap-admin.js is a development-only tool. In production use scripts/create-owner-admin.js.\n');
  process.exit(1);
}

if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
  console.error('\n[BOOTSTRAP ERROR] Password must be at least 8 characters long and contain both letters and numbers.\n');
  process.exit(1);
}

// Phase 4.4 password reuse protection (same rule as frontend/lib/auth/password-policy.ts). The
// message never says whether the password is on the private blocklist.
const PASSWORD_NOT_ALLOWED = 'This password cannot be used. Choose a different password that you have not used before.';
if (process.env.PASSWORD_BLOCKLIST_FILE) {
  let hashes;
  try {
    const doc = JSON.parse(fs.readFileSync(process.env.PASSWORD_BLOCKLIST_FILE, 'utf8'));
    if (doc.format !== '10q-password-blocklist/1' || doc.algorithm !== 'sha256' || !Array.isArray(doc.hashes)) throw new Error('format');
    hashes = new Set(doc.hashes);
  } catch {
    console.error('\n[BOOTSTRAP ERROR] PASSWORD_BLOCKLIST_FILE is set but cannot be read as a valid blocklist; nothing created.\n');
    process.exit(1);
  }
  if (hashes.has(crypto.createHash('sha256').update(password).digest('hex'))) {
    console.error(`\n[BOOTSTRAP ERROR] ${PASSWORD_NOT_ALLOWED}\n`);
    process.exit(1);
  }
}

const dbDir = path.join(__dirname, '..', 'database');
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}
const dbPath = path.join(dbDir, '10q_auth_dev.db');

// Phase 4.4: first-time bootstrap is permanently closed once the bootstrap marker exists or the
// data was restored from a backup (RESTORED_FROM_BACKUP_*.json written by scripts/backup/tenq-backup.js).
const closedBy = fs.existsSync(path.join(dbDir, 'BOOTSTRAP_COMPLETED.json'))
  ? 'bootstrap marker present'
  : (fs.readdirSync(dbDir).some((f) => /^RESTORED_FROM_BACKUP_[A-Za-z0-9_-]+\.json$/.test(f)) ? 'data restored from a backup' : null);
if (closedBy) {
  console.error(`\n[BOOTSTRAP REJECTED] Bootstrap is permanently closed (${closedBy}). Use the documented recovery procedure.\n`);
  process.exit(1);
}
const db = new DatabaseSync(dbPath);

// Ensure tables exist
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
    updatedAt TEXT NOT NULL,
    publicId TEXT NULL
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
    createdAt TEXT NOT NULL,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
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
    timestamp TEXT NOT NULL,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// Check if an admin already exists
// G-2: any administrator row (active or deactivated) closes the first-admin bootstrap.
const countRow = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'ADMIN'").get();
if (Number(countRow.count) > 0) {
  console.error('\n[BOOTSTRAP REJECTED] An administrator already exists in the database. Bootstrap is permanently closed.\n');
  process.exit(1);
}

// Hash password with memory-hard scrypt
const salt = crypto.randomBytes(16).toString('hex');
const derivedKey = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
const passwordHash = `scrypt$N=16384,r=8,p=1$${salt}$${derivedKey.toString('hex')}`;

// The permission-role column is additive (same as the application's schema step). The first
// administrator receives SUPER_ADMIN explicitly: this script only runs when no active
// administrator exists and the setup secret is present. Existing rows are never touched.
const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userCols.includes('adminRole')) db.exec('ALTER TABLE users ADD COLUMN adminRole TEXT');
// Phase 4.4: the permanent identity (UUIDv7) is assigned in the same INSERT, never afterwards.
// An existing database without users.publicId is refused (the identity migration is operator-applied:
// scripts/migrate-auth-lms.js); a database created just now by this script already has the column.
if (!userCols.includes('publicId')) {
  console.error('\n[BOOTSTRAP REJECTED] users.publicId is missing: apply scripts/migrate-auth-lms.js first. Nothing created.\n');
  process.exit(1);
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_users_public_id ON users(publicId) WHERE publicId IS NOT NULL');
function uuidv7() {
  const b = crypto.randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const now = new Date().toISOString();
const insertStmt = db.prepare(`
  INSERT INTO users (fullName, email, mobileNumber, passwordHash, role, adminRole, targetExam, isActive, createdAt, updatedAt, publicId)
  VALUES (?, ?, NULL, ?, 'ADMIN', 'SUPER_ADMIN', NULL, 1, ?, ?, ?)
`);

const result = insertStmt.run(fullName.trim(), email.trim().toLowerCase(), passwordHash, now, now, uuidv7());
const newAdminId = Number(result.lastInsertRowid);

// Log activity
db.prepare(`
  INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
  VALUES (?, 'BOOTSTRAP_INITIAL_ADMIN', 'CLI', ?, '127.0.0.1', 'CLI-Script', ?, ?)
`).run(newAdminId, String(newAdminId), JSON.stringify({ email: email.trim().toLowerCase(), fullName: fullName.trim(), adminRole: 'SUPER_ADMIN' }), now);

console.log('\n======================================================');
console.log('✓ Initial Administrator Successfully Bootstrapped!');
console.log('------------------------------------------------------');
console.log(`Admin ID:   ${newAdminId}`);
console.log(`Email:      ${email.trim().toLowerCase()}`);
console.log(`Full Name:  ${fullName.trim()}`);
console.log(`Role:       ADMIN (permission role SUPER_ADMIN)`);
console.log(`Status:     Active`);
console.log('Bootstrap is now permanently closed.');
console.log('======================================================\n');
