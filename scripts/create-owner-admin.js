#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — owner-controlled administrator creation (Phase 3.1D). OWNER-RUN, DRY-RUN BY DEFAULT.
//
// Alternative to restoring Super Admin on an account whose mailbox or credential cannot be verified
// (e.g. ID 26 admin@10qchallenge.in). Creates ONE new administrator for a mailbox the owner controls:
//   * role ADMIN, adminRole NULL (no permission at all);
//   * NO usable password: the hash is an unusable marker and credentialStatus = RESET_REQUIRED,
//     so the ONLY way in is the e-mailed single-use reset link (/forget-password) — which proves
//     control of the mailbox. Nobody (including the operator) ever handles a password;
//   * one append-only audit row (OWNER_ADMIN_CREATED_OFFLINE).
// Afterwards: the owner resets the password from the mailbox, logs in once, and the first Super Admin
// is assigned with the gated tool:
//   node scripts/assign-admin-role.js --db <db> --user-id <id> --email <email> --role SUPER_ADMIN \
//        --operator "<owner>" --owner-confirmed-mailbox            (dry run, then --confirm)
//
//   node scripts/create-owner-admin.js --db <auth.db> --email <owner mailbox> --full-name "<name>" --operator "<owner>"
//   ... --confirm      (after reviewing the dry run, with the server stopped and the DB backed up)
// Refuses: no --db, unknown schema, -wal/-shm present, e-mail already registered, test / example
// domains, missing operator. Exit codes: 0 ok, 2 refused.
//
// Phase 4.3 hardening (design: deploy/docs/SUPER_ADMIN_BOOTSTRAP.md):
//   G-1  the new account gets its permanent identity at insert (users.publicId = UUIDv7); the tool
//        refuses when the publicId column is missing (apply scripts/migrate-auth-lms.js first).
//   G-2  first-admin guard: refuses when ANY administrator row already exists (active or not).
//        The only bypass is an explicit recovery: --recovery --incident <reference>, which also
//        requires the bootstrap marker (a bootstrap must have happened before) and writes a
//        BOOTSTRAP_RECOVERY audit row and recovery record.
//   G-4  refuses when the bootstrap marker (BOOTSTRAP_COMPLETED.json, next to the database) exists,
//        unless this is such a recovery run.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { uuidv7 } = require('./lib/uuidv7');
const marker = require('./lib/bootstrap-marker');

const NEUTRALISED_PASSWORD_PREFIX = 'CREDENTIAL_REVOKED$'; // must match frontend/lib/auth/credential-status.ts
const TEST_DOMAINS = /@(example\.(com|org|net|test)|test\.invalid|[^@]*\.local|10qacceptance\.local)$/i;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a === '--recovery') out.recovery = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
  }
  return out;
}

function createOwnerAdmin(opts) {
  const refuse = (reason) => ({ ok: false, refused: true, reason });
  const dbPath = opts.db ? path.resolve(opts.db) : null;
  if (!dbPath) return refuse('--db <path> is required (there is no default database).');
  if (!fs.existsSync(dbPath)) return refuse(`database file not found: ${dbPath}`);
  for (const sfx of ['-wal', '-shm']) if (fs.existsSync(dbPath + sfx) && fs.statSync(dbPath + sfx).size > 0) return refuse(`${path.basename(dbPath + sfx)} present: stop the server first.`);
  const email = String(opts.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return refuse('--email <owner-controlled mailbox> is required.');
  if (!opts.allowTestDomain && TEST_DOMAINS.test(email)) return refuse('test / example / .local domains cannot receive the reset e-mail; use a real mailbox the owner controls.');
  const fullName = String(opts.fullName || '').trim();
  if (fullName.length < 2) return refuse('--full-name is required.');
  if (!opts.operator || String(opts.operator).trim().length < 2) return refuse('--operator "<name>" is required.');
  const recovery = !!opts.recovery;
  const incident = String(opts.incident || '').trim();
  if (recovery && incident.length < 3) return refuse('--recovery requires --incident <reference> (the owner-authorised incident record).');
  if (!recovery && opts.incident) return refuse('--incident is only valid together with --recovery.');
  // Phase 4.4: a restore record (RESTORED_FROM_BACKUP_*.json) closes first-time bootstrap exactly like
  // the marker, so a restored pre-bootstrap backup can never reopen it; recovery stays possible.
  const closedBy = marker.bootstrapClosedReason(dbPath);
  if (!recovery && closedBy) return refuse(`bootstrap already completed (${closedBy}); a further administrator is invited by the Super Admin, or use the documented --recovery procedure.`);
  if (recovery && !closedBy) return refuse('--recovery is only valid after a completed bootstrap (bootstrap marker missing and no restore record); use the normal first-admin procedure.');

  const db = new DatabaseSync(dbPath, { readOnly: !opts.confirm });
  try {
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    for (const c of ['email', 'passwordHash', 'role', 'isActive']) if (!cols.includes(c)) return refuse('not a 10Q login database.');
    if (!cols.includes('publicId')) return refuse('users.publicId is missing: apply the lms_01_account_identity migration (scripts/migrate-auth-lms.js) before creating the first account (D-13).');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    if (!tables.includes('admin_activity_logs')) return refuse('not a 10Q login database (admin_activity_logs missing).');
    if (db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE').get(email)) return refuse('an account with this e-mail already exists; nothing changed.');
    const admins = Number(db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'ADMIN'").get().c);
    if (admins > 0 && !recovery) return refuse(`${admins} administrator account(s) already exist; the offline bootstrap only creates the FIRST administrator. Further administrators are invited by the Super Admin.`);
    const plan = { email, fullName, role: 'ADMIN', adminRole: null, credentialStatus: 'RESET_REQUIRED', usablePassword: false, operator: String(opts.operator).trim(), publicId: '(UUIDv7 assigned at insert)', mode: recovery ? 'RECOVERY' : 'FIRST_ADMIN', ...(recovery ? { incident, existingAdmins: admins } : {}) };
    if (!opts.confirm) return { ok: true, applied: false, plan };
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [c, ddl] of [['adminRole', 'ALTER TABLE users ADD COLUMN adminRole TEXT'], ['credentialStatus', 'ALTER TABLE users ADD COLUMN credentialStatus TEXT'],
        ['credentialStatusReason', 'ALTER TABLE users ADD COLUMN credentialStatusReason TEXT'], ['credentialStatusAt', 'ALTER TABLE users ADD COLUMN credentialStatusAt TEXT'],
        ['passwordChangedAt', 'ALTER TABLE users ADD COLUMN passwordChangedAt TEXT']]) if (!cols.includes(c)) db.exec(ddl);
      // Re-check inside the write lock (another writer cannot slip an admin in between).
      const adminsNow = Number(db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'ADMIN'").get().c);
      if (adminsNow > 0 && !recovery) throw new Error('an administrator was created concurrently');
      const publicId = uuidv7();
      const r = db.prepare(`INSERT INTO users (fullName, email, mobileNumber, passwordHash, role, targetExam, isActive, createdAt, updatedAt, adminRole, credentialStatus, credentialStatusReason, credentialStatusAt, publicId)
                            VALUES (?, ?, NULL, ?, 'ADMIN', NULL, 1, ?, ?, NULL, 'RESET_REQUIRED', ?, ?, ?)`)
        .run(fullName, email, NEUTRALISED_PASSWORD_PREFIX + crypto.randomBytes(24).toString('hex'), now, now, 'Owner-controlled administrator: password must be set from the mailbox', now, publicId);
      const id = Number(r.lastInsertRowid);
      const action = recovery ? 'BOOTSTRAP_RECOVERY' : 'OWNER_ADMIN_CREATED_OFFLINE';
      const audit = db.prepare(`INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
                  VALUES (?, ?, 'ROLES', ?, '127.0.0.1', 'CLI:create-owner-admin', ?, ?)`)
        .run(id, action, String(id), JSON.stringify({ email, publicId, operator: plan.operator, adminRole: null, credentialStatus: 'RESET_REQUIRED', ...(recovery ? { incident, existingAdmins: adminsNow } : {}) }), now);
      db.exec('COMMIT');
      if (recovery) marker.writeRecoveryRecord(dbPath, { at: now, step: 'SUCCESSOR_ADMIN_CREATED', userId: id, publicId, operator: plan.operator, incident, auditLogId: Number(audit.lastInsertRowid) });
      return { ok: true, applied: true, plan: { ...plan, id, publicId } };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      return refuse(`transaction rolled back: ${e.message}`);
    }
  } finally {
    db.close();
  }
}

module.exports = { createOwnerAdmin };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  const r = createOwnerAdmin({ db: a.db, email: a.email, fullName: a['full-name'], operator: a.operator, confirm: !!a.confirm, recovery: !!a.recovery, incident: a.incident });
  if (!r.ok) { console.error(`[REFUSED] ${r.reason}`); process.exit(2); }
  console.log(r.applied ? '[APPLIED]' : '[DRY RUN — nothing written; re-run with --confirm to apply]');
  console.log(JSON.stringify(r.plan, null, 2));
  if (r.applied) console.log('Next: the owner requests a reset at /forget-password for this mailbox, sets the password from the e-mail, logs in once, then runs scripts/assign-admin-role.js with --owner-confirmed-mailbox.');
}
