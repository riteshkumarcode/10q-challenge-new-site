#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — auth schema extension "lms_01_account_identity" (OWNER-RUN; never automatic)
//
// Adds, without touching any existing row:
//   * users.publicId          TEXT NULL, unique when set   (UUIDv7 for NEW accounts; no backfill)
//   * users.emailVerifiedAt   TEXT NULL                    (e-mail verification)
//   * email_verification_tokens                            (hashed, single-use tokens; never deleted)
//   * auth_schema_migrations                               (records this version)
//
// The application NEVER applies this itself. Until it is applied, new accounts get no publicId and
// e-mail verification answers MIGRATION_PENDING; everything else works unchanged.
//
// Usage (always against an explicit path; run on a byte copy first):
//   node scripts/migrate-auth-lms.js --db <auth.db>                                  dry run (default)
//   node scripts/migrate-auth-lms.js --db <auth.db> --apply --backup-dir <dir>       apply (backup first)
//   node scripts/migrate-auth-lms.js --db <auth.db> --rollback --backup-dir <dir> [--discard-data]
//
// Rollback: the preferred rollback is restoring the verified backup taken by --apply. --rollback
// removes the additions in place and REFUSES while any publicId / verification data exists unless
// --discard-data is given. Stop the application before --apply or --rollback.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const VERSION = 'lms_01_account_identity';
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const dbPath = opt('--db');
if (!dbPath) { console.error('[GUARD] --db <path> is required (no default database is ever assumed).'); process.exit(2); }
if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) { console.error(`[GUARD] ${dbPath} does not exist.`); process.exit(2); }
const mode = has('--apply') ? 'APPLY' : has('--rollback') ? 'ROLLBACK' : 'DRY_RUN';

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function backup() {
  const dir = opt('--backup-dir');
  if (!dir) { console.error('[GUARD] --backup-dir <dir> is required for --apply / --rollback.'); process.exit(2); }
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = [];
  for (const suffix of ['', '-wal', '-shm']) {
    const src = dbPath + suffix;
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dir, `${path.basename(dbPath)}${suffix}.${stamp}.bak`);
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
    if (sha(src) !== sha(dst)) { console.error(`[ABORT] backup verification failed for ${src}`); process.exit(1); }
    out.push({ file: dst, sha256: sha(dst) });
  }
  return out;
}

function state(db) {
  const cols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  const applied = tables.includes('auth_schema_migrations') && !!db.prepare('SELECT 1 FROM auth_schema_migrations WHERE version = ?').get(VERSION);
  const counts = {
    users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
    publicIdSet: cols.includes('publicId') ? db.prepare('SELECT COUNT(*) c FROM users WHERE publicId IS NOT NULL').get().c : 0,
    emailVerified: cols.includes('emailVerifiedAt') ? db.prepare('SELECT COUNT(*) c FROM users WHERE emailVerifiedAt IS NOT NULL').get().c : 0,
    verificationTokens: tables.includes('email_verification_tokens') ? db.prepare('SELECT COUNT(*) c FROM email_verification_tokens').get().c : 0,
  };
  return { applied, hasPublicId: cols.includes('publicId'), hasEmailVerifiedAt: cols.includes('emailVerifiedAt'), hasTokenTable: tables.includes('email_verification_tokens'), counts };
}

const DDL = [
  ['users.publicId', (s) => !s.hasPublicId, 'ALTER TABLE users ADD COLUMN publicId TEXT'],
  ['users.publicId unique index', () => true, 'CREATE UNIQUE INDEX IF NOT EXISTS uq_users_public_id ON users(publicId) WHERE publicId IS NOT NULL'],
  ['users.emailVerifiedAt', (s) => !s.hasEmailVerifiedAt, 'ALTER TABLE users ADD COLUMN emailVerifiedAt TEXT'],
  ['email_verification_tokens', () => true, `CREATE TABLE IF NOT EXISTS email_verification_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      email TEXT NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE,
      expiresAt TEXT NOT NULL,
      usedAt TEXT,
      revokedAt TEXT,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE RESTRICT)`],
  ['email_verification_tokens index', () => true, 'CREATE INDEX IF NOT EXISTS idx_verify_tokens_user ON email_verification_tokens(userId)'],
  ['email_verification_tokens no-delete', () => true, `CREATE TRIGGER IF NOT EXISTS trg_verify_tokens_no_delete BEFORE DELETE ON email_verification_tokens
      BEGIN SELECT RAISE(ABORT, 'email_verification_tokens is retained as audit evidence'); END`],
  ['auth_schema_migrations', () => true, 'CREATE TABLE IF NOT EXISTS auth_schema_migrations (version TEXT PRIMARY KEY, appliedAt TEXT NOT NULL, details TEXT)'],
];

const db = new DatabaseSync(dbPath, { readOnly: mode === 'DRY_RUN' });
db.exec('PRAGMA busy_timeout = 5000');
const before = state(db);
const report = { mode, version: VERSION, database: path.resolve(dbPath), before };

if (mode === 'DRY_RUN') {
  report.wouldExecute = before.applied ? [] : DDL.filter(([, need]) => need(before)).map(([name, , sql]) => ({ name, sql: sql.replace(/\s+/g, ' ') }));
  report.note = before.applied ? 'Already applied; nothing to do.' : 'No changes made. Re-run with --apply --backup-dir <dir> after stopping the application.';
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

if (mode === 'APPLY') {
  if (before.applied) { report.result = 'ALREADY_APPLIED'; console.log(JSON.stringify(report, null, 2)); process.exit(0); }
  report.backup = backup();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [, need, sql] of DDL) if (need(state(db))) db.exec(sql);
    db.prepare('INSERT INTO auth_schema_migrations (version, appliedAt, details) VALUES (?, ?, ?)').run(VERSION, new Date().toISOString(), JSON.stringify({ backfill: false }));
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('[ABORT] migration failed and was rolled back:', e.message);
    process.exit(1);
  }
  report.after = state(db);
  if (report.after.counts.users !== before.counts.users) { console.error('[ABORT] user count changed'); process.exit(1); }
  report.result = 'APPLIED';
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

// ROLLBACK
const dataPresent = before.counts.publicIdSet + before.counts.emailVerified + before.counts.verificationTokens > 0;
if (dataPresent && !has('--discard-data')) {
  report.result = 'REFUSED_DATA_PRESENT';
  report.note = 'publicId / verification data exists. Prefer restoring the --apply backup; or pass --discard-data to remove it.';
  console.log(JSON.stringify(report, null, 2));
  process.exit(3);
}
report.backup = backup();
db.exec('BEGIN IMMEDIATE');
try {
  db.exec('DROP TRIGGER IF EXISTS trg_verify_tokens_no_delete');
  db.exec('DROP TABLE IF EXISTS email_verification_tokens');
  db.exec('DROP INDEX IF EXISTS uq_users_public_id');
  if (state(db).hasPublicId) db.exec('ALTER TABLE users DROP COLUMN publicId');
  if (state(db).hasEmailVerifiedAt) db.exec('ALTER TABLE users DROP COLUMN emailVerifiedAt');
  const t = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'auth_schema_migrations'").get();
  if (t) db.prepare('DELETE FROM auth_schema_migrations WHERE version = ?').run(VERSION);
  db.exec('COMMIT');
} catch (e) {
  try { db.exec('ROLLBACK'); } catch {}
  console.error('[ABORT] rollback failed and was rolled back:', e.message);
  process.exit(1);
}
report.after = state(db);
report.result = 'ROLLED_BACK';
console.log(JSON.stringify(report, null, 2));
