'use strict';
// ==============================================================================
// 10Q CHALLENGE — TEST-ONLY: verified synthetic students for payment / checkout suites
// Location: scripts/lib/verified-test-students.js
//
// Checkout requires a verified e-mail address (order-service.ts). Suites that exercise payments
// create their own synthetic students in a throw-away auth database; this helper gives that
// database the same e-mail verification schema that scripts/migrate-auth-lms.js applies in real
// environments, and marks a suite's own synthetic student verified, as the verification link would.
//
// It never weakens the rule: the application code is unchanged and still refuses unverified
// students. It refuses to run unless the process is in isolated test mode on a temporary database.
// ==============================================================================

const path = require('path');

// The open SQLite file must be the suite's own throw-away database: inside TEST_ENV_ROOT or equal to
// TEST_SQLITE_PATH, in isolated test mode, never with NODE_ENV=production.
function assertThrowaway(db) {
  if (process.env.NODE_ENV === 'production') throw new Error('[VERIFIED TEST STUDENTS] refusing to run with NODE_ENV=production');
  if (process.env.TEST_DATABASE_MODE !== 'isolated') throw new Error('[VERIFIED TEST STUDENTS] refusing to run outside TEST_DATABASE_MODE=isolated');
  if (!db) return;
  // An in-memory database (no file name) cannot outlive the suite.
  if (!db.name || db.name === ':memory:') return;
  const file = path.resolve(String(db.name)).toLowerCase();
  const root = process.env.TEST_ENV_ROOT ? path.resolve(process.env.TEST_ENV_ROOT).toLowerCase() + path.sep : null;
  const exact = process.env.TEST_SQLITE_PATH ? path.resolve(process.env.TEST_SQLITE_PATH).toLowerCase() : null;
  if (!((root && file.startsWith(root)) || (exact && file === exact))) {
    throw new Error(`[VERIFIED TEST STUDENTS] refusing: the open auth database (${file}) is not the suite's throw-away database`);
  }
}

/** Same schema as scripts/migrate-auth-lms.js (users.emailVerifiedAt + email_verification_tokens). */
function ensureVerificationSchema(db) {
  assertThrowaway(db);
  const cols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
  if (!cols.includes('emailVerifiedAt')) db.exec('ALTER TABLE users ADD COLUMN emailVerifiedAt TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS email_verification_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      email TEXT NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE,
      expiresAt TEXT NOT NULL,
      usedAt TEXT,
      revokedAt TEXT,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE RESTRICT)`);
}

/** Mark one synthetic student of this suite verified. Returns the user id. */
function markVerified(AuthDb, userOrId) {
  const db = AuthDb.getDb();
  ensureVerificationSchema(db);
  const id = Number(typeof userOrId === 'object' && userOrId ? userOrId.id : userOrId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('[VERIFIED TEST STUDENTS] invalid user id');
  const iso = new Date().toISOString();
  db.prepare('UPDATE users SET emailVerifiedAt = COALESCE(emailVerifiedAt, ?) WHERE id = ?').run(iso, id);
  return id;
}

/** Create a synthetic, verified student in the throw-away database and return it. */
function createVerifiedStudent(AuthDb, { fullName, email, passwordHash }) {
  assertThrowaway(AuthDb.getDb());
  const user = AuthDb.createUser({ fullName, email, passwordHash, role: 'STUDENT', isActive: true });
  markVerified(AuthDb, user);
  return user;
}


/**
 * HTTP suites: a student a suite just registered through the isolated server is marked verified in that
 * environment's own auth database (as clicking the e-mailed link would; the isolated server sends no
 * e-mail). Only for a registered disposable environment (ISOLATED_ENV_ROOT + ISOLATED_HTTP_SUITE_ENV.json
 * marker) whose database already has the verification schema (scripts/migrate-auth-lms.js --apply).
 */
function verifyIsolatedHttpStudent(email) {
  const fs = require('fs');
  if (process.env.NODE_ENV === 'production' || process.env.DATABASE_URL) throw new Error('[VERIFIED TEST STUDENTS] refusing: production or DATABASE_URL set');
  if (process.env.TEST_DATABASE_MODE !== 'isolated') throw new Error('[VERIFIED TEST STUDENTS] refusing: TEST_DATABASE_MODE is not isolated');
  const repo = path.resolve(__dirname, '..', '..');
  let root;
  if (process.env.ISOLATED_ENV_ROOT) {
    root = path.resolve(process.env.ISOLATED_ENV_ROOT);
    if (!fs.existsSync(path.join(root, 'ISOLATED_HTTP_SUITE_ENV.json'))) throw new Error('[VERIFIED TEST STUDENTS] refusing: ISOLATED_ENV_ROOT is not a registered disposable environment');
    if (root.toLowerCase().startsWith(repo.toLowerCase())) throw new Error('[VERIFIED TEST STUDENTS] refusing: registered environment inside the repository');
  } else {
    root = path.join(repo, 'isolated_acceptance_env');
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, 'database', '10q_auth_isolated.db'));
  try {
    const cols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
    if (!cols.includes('emailVerifiedAt')) throw new Error('[VERIFIED TEST STUDENTS] the isolated auth DB has no verification schema: run scripts/migrate-auth-lms.js --apply on it');
    const r = db.prepare("UPDATE users SET emailVerifiedAt = COALESCE(emailVerifiedAt, ?) WHERE lower(email) = lower(?) AND role = 'STUDENT'").run(new Date().toISOString(), String(email));
    if (Number(r.changes) !== 1) throw new Error('[VERIFIED TEST STUDENTS] no such synthetic student in the isolated DB');
  } finally { db.close(); }
}

module.exports = { ensureVerificationSchema, markVerified, createVerifiedStudent, verifyIsolatedHttpStudent };
