#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — explicit, audited, owner-run administrator role assignment (offline).
//
// Purpose: since Phase 3.1A the application never promotes administrators automatically. A login
// database whose administrators all have adminRole = NULL (e.g. the recovered database, which
// pre-dates roles) therefore has NO Super Admin, and nobody can use the Roles screen. This tool
// is the explicit, safe initialisation path for that situation only.
//
//   Dry run (default, read-only):
//     node scripts/assign-admin-role.js --db <auth.db> --user-id <id> --email <email> --role SUPER_ADMIN --operator "<owner name>"
//   Apply (after reviewing the dry run, on a database the owner has backed up):
//     ... same arguments ... --confirm
//
// Guards (all must pass, otherwise nothing is written):
//   * --db is explicit (no default path); the file must exist and contain a users table
//   * the database has ZERO active administrators holding SUPER_ADMIN — once one exists, roles are
//     managed only through the audited Roles screen (PUT /api/admin/roles)
//   * the target is an existing, ACTIVE account with role = 'ADMIN'
//   * --email must equal the target's e-mail (case-insensitive) — the integer ID alone is never trusted
//   * the target's current adminRole is NULL — an existing role value is never overwritten
//   * --role is one of the defined permission roles
//   * --operator names the person authorising the change
//   * Phase 3.1D credential gate (see credentialGate below): no credentialStatus; for SUPER_ADMIN
//     also --owner-confirmed-mailbox, a password reset after the exposure, no pre-reset live
//     sessions, a fresh login after the reset, and no retired shared password left in scripts/
// Writes, in one transaction: users.adminRole for that single row + one append-only
// admin_activity_logs row (ADMIN_ROLE_ASSIGNED_OFFLINE). No other row is touched.
// Exit codes: 0 ok (dry run or applied), 2 refused.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bootstrapMarker = require('./lib/bootstrap-marker');

const ADMIN_ROLES = ['SUPER_ADMIN', 'ACADEMIC_MANAGER', 'CONTENT_MANAGER', 'STUDENT_SUPPORT', 'FINANCE_MANAGER'];

// ---- Phase 3.1D credential-safety gate -----------------------------------------------------------
// Shared test passwords were found exposed (Phase 3.1C, 2026-12-04). No account may receive any role
// while it has a credentialStatus, and SUPER_ADMIN additionally requires ALL of:
//   1. --owner-confirmed-mailbox (the owner confirms they control the account's mailbox);
//   2. passwordChangedAt at/after the exposure cut-off (reset through the e-mailed single-use link);
//   3. no unrevoked, unexpired session created BEFORE that reset;
//   4. a fresh login after the reset (a session created at/after passwordChangedAt);
//   5. no script under scripts/ still contains a retired shared password as a string literal.
// The retired passwords are identified only by SHA-256 — this file never contains them.
const CREDENTIAL_EXPOSURE_CUTOFF = '2026-12-04T00:00:00.000Z';
const RETIRED_PASSWORD_SHA256 = new Set([
  '8d3b635f5aec06739525e71d4469f0d4acca1a0753721b99f7a03205351475b1',
  'aa163422e098f8a463b38e5dedbe08d133d48fac0a8693582a48d3db59cd2a06',
  '99cfe52f73df0585be9d5016c50b43bcd3d7c2218c8bc1aacafe85ce8b121c6d',
]);

/** Lists files under <root>/scripts whose string literals hash to a retired password. */
function scriptsContainRetiredPasswords(repoRoot = path.resolve(__dirname, '..')) {
  const crypto = require('crypto');
  const hits = [];
  const lit = /(['"`])((?:\\.|(?!\1)[^\\\r\n]){6,64})\1/g;
  (function walk(d) {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(c|m)?(js|ts)$/.test(e.name)) continue;
      const src = fs.readFileSync(p, 'utf8');
      let m;
      lit.lastIndex = 0;
      while ((m = lit.exec(src))) {
        if (RETIRED_PASSWORD_SHA256.has(crypto.createHash('sha256').update(m[2]).digest('hex'))) { hits.push(path.relative(repoRoot, p)); break; }
      }
    }
  })(path.join(repoRoot, 'scripts'));
  return hits;
}

/** Returns a refusal reason, or null when the account may receive the role. Exported for tests. */
function credentialGate(db, u, role, opts = {}) {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const status = cols.includes('credentialStatus') ? u.credentialStatus : null;
  if (status) return `account ${u.id} has credentialStatus ${status}; its password must be reset by the mailbox owner first.`;
  if (role !== 'SUPER_ADMIN') return null;
  if (!opts.ownerConfirmedMailbox) return '--owner-confirmed-mailbox is required: the owner must confirm control of this account\'s mailbox.';
  const changed = cols.includes('passwordChangedAt') ? u.passwordChangedAt : null;
  if (!changed || !(new Date(changed).getTime() >= new Date(CREDENTIAL_EXPOSURE_CUTOFF).getTime())) {
    return `account ${u.id}: password not rotated since the credential exposure (${CREDENTIAL_EXPOSURE_CUTOFF}); reset it through the e-mailed reset link first.`;
  }
  const nowIso = (opts.now ? new Date(opts.now) : new Date()).toISOString();
  const stale = Number(db.prepare('SELECT COUNT(*) AS c FROM user_sessions WHERE userId = ? AND isRevoked = 0 AND expiresAt > ? AND createdAt < ?').get(u.id, nowIso, changed).c);
  if (stale > 0) return `account ${u.id}: ${stale} live session(s) pre-date the password reset; they must be revoked.`;
  const fresh = Number(db.prepare('SELECT COUNT(*) AS c FROM user_sessions WHERE userId = ? AND createdAt >= ?').get(u.id, changed).c);
  if (fresh === 0) return `account ${u.id}: no login since the password reset; verify a fresh login first.`;
  const hits = (opts.scanScripts || scriptsContainRetiredPasswords)();
  if (hits.length) return `retired shared test passwords are still present in ${hits.length} script(s): ${hits.slice(0, 5).join(', ')}`;
  return null;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a === '--owner-confirmed-mailbox') out.ownerConfirmedMailbox = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
  }
  return out;
}

/** Validates and (optionally) applies. Returns { ok, refused?, reason?, plan?, applied? }. Exported for tests. */
function assignAdminRole(opts) {
  const refuse = (reason) => ({ ok: false, refused: true, reason });
  const { db: dbPath, userId, email, role, operator, confirm } = opts;
  if (!dbPath) return refuse('--db <path> is required (there is no default database).');
  if (!fs.existsSync(dbPath)) return refuse(`database file not found: ${dbPath}`);
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return refuse('--user-id must be a positive integer.');
  if (!email || !String(email).includes('@')) return refuse('--email of the target account is required (the integer ID alone is never trusted).');
  if (!ADMIN_ROLES.includes(role)) return refuse(`--role must be one of: ${ADMIN_ROLES.join(', ')}.`);
  if (!operator || String(operator).trim().length < 2) return refuse('--operator "<name of the person authorising this>" is required.');

  const db = new DatabaseSync(path.resolve(dbPath), { readOnly: !confirm });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    if (!tables.includes('users') || !tables.includes('admin_activity_logs')) return refuse('not a 10Q login database (users / admin_activity_logs missing).');
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    const hasRoleCol = cols.includes('adminRole');
    const supers = hasRoleCol ? Number(db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='ADMIN' AND isActive=1 AND adminRole='SUPER_ADMIN'").get().c) : 0;
    if (supers > 0) return refuse(`this database already has ${supers} active Super Admin(s); assign roles through the audited Roles screen instead.`);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) return refuse(`no account with ID ${id}.`);
    if (String(u.email).trim().toLowerCase() !== String(email).trim().toLowerCase()) return refuse(`e-mail does not match the account with ID ${id}; nothing changed.`);
    if (u.role !== 'ADMIN') return refuse(`account ${id} is not an administrator (role ${u.role}).`);
    if (Number(u.isActive) !== 1) return refuse(`account ${id} is deactivated.`);
    if (hasRoleCol && u.adminRole !== null && u.adminRole !== undefined) return refuse(`account ${id} already has role ${u.adminRole}; existing role values are never overwritten by this tool.`);
    const gate = credentialGate(db, u, role, { ownerConfirmedMailbox: !!opts.ownerConfirmedMailbox, scanScripts: opts.scanScripts, now: opts.now });
    if (gate) return refuse(gate);

    const plan = { userId: id, email: u.email, from: null, to: role, operator: String(operator).trim(), addsAdminRoleColumn: !hasRoleCol };
    if (!confirm) return { ok: true, applied: false, plan };

    const now = new Date().toISOString();
    let auditLogId = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!hasRoleCol) db.exec('ALTER TABLE users ADD COLUMN adminRole TEXT');
      const r = db.prepare("UPDATE users SET adminRole = ?, updatedAt = ? WHERE id = ? AND role = 'ADMIN' AND isActive = 1 AND adminRole IS NULL").run(role, now, id);
      if (Number(r.changes) !== 1) throw new Error(`expected to update exactly 1 row, updated ${r.changes}`);
      const audit = db.prepare(`INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
                  VALUES (?, 'ADMIN_ROLE_ASSIGNED_OFFLINE', 'ROLES', ?, '127.0.0.1', 'CLI:assign-admin-role', ?, ?)`)
        .run(id, String(id), JSON.stringify({ email: u.email, before: null, after: role, operator: plan.operator, reason: 'no active Super Admin existed' }), now);
      auditLogId = Number(audit.lastInsertRowid);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      return { ok: false, refused: true, reason: `transaction rolled back: ${e.message}` };
    }
    // Phase 4.3 G-4: the first offline SUPER_ADMIN assignment completes the bootstrap. The marker
    // (next to the database) makes create-owner-admin.js refuse a second bootstrap. A later
    // recovery assignment never rewrites it; it gets its own BOOTSTRAP_RECOVERY_* record.
    let markerFile = null;
    let markerError = null;
    if (role === 'SUPER_ADMIN') {
      const record = { at: now, userId: id, publicId: u.publicId ?? null, operator: plan.operator, auditLogId };
      try {
        markerFile = bootstrapMarker.readMarker(dbPath)
          ? bootstrapMarker.writeRecoveryRecord(dbPath, { ...record, step: 'SUPER_ADMIN_ASSIGNED' })
          : bootstrapMarker.writeMarker(dbPath, record);
      } catch (e) {
        markerError = e.message; // the role is committed; the operator must write the marker by hand
      }
    }
    return { ok: true, applied: true, plan, markerFile, markerError };
  } finally {
    db.close();
  }
}

module.exports = { assignAdminRole, ADMIN_ROLES, credentialGate, scriptsContainRetiredPasswords, CREDENTIAL_EXPOSURE_CUTOFF, RETIRED_PASSWORD_SHA256 };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  const res = assignAdminRole({ db: a.db, userId: a['user-id'], email: a.email, role: a.role, operator: a.operator, confirm: !!a.confirm, ownerConfirmedMailbox: !!a.ownerConfirmedMailbox });
  if (!res.ok) { console.error(`[REFUSED] ${res.reason}`); process.exit(2); }
  console.log(res.applied ? '[APPLIED]' : '[DRY RUN — nothing written; re-run with --confirm to apply]');
  console.log(JSON.stringify(res.plan, null, 2));
  if (res.markerFile) console.log(`Bootstrap record written: ${res.markerFile}`);
  if (res.markerError) { console.error(`[WARNING] role assigned, but the bootstrap marker could not be written: ${res.markerError}`); process.exit(3); }
}
