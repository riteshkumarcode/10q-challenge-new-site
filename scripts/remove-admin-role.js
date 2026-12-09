#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — offline, audited removal of an administrator's role (Phase 4.3, gap G-6).
// OWNER-AUTHORISED, DRY-RUN BY DEFAULT. See deploy/docs/SUPER_ADMIN_BOOTSTRAP.md §5 (recovery) step 3.
//
//   node scripts/remove-admin-role.js --db <auth.db> --user-id <id> --email <account e-mail> \
//        --reason "<why>" --operator "<name>"                                      (dry run)
//   ... [--recovery --incident <ref>] --confirm         (server stopped, database backed up)
//
// Effect (one transaction): users.adminRole -> NULL (the account keeps role ADMIN but has no
// permission at all; fail-closed matrix in lib/auth/permissions.ts), the account's live sessions
// are marked isRevoked = 1, and one admin_activity_logs row ADMIN_ROLE_REMOVED_OFFLINE is written.
// No row is deleted; the account is not deactivated (use the admin UI or a separate decision).
//
// LAST SUPER ADMIN GUARD: removing SUPER_ADMIN is refused when no OTHER usable Super Admin
// (active, role ADMIN, adminRole SUPER_ADMIN, no credentialStatus) would remain. The only exception
// is the documented recovery: --recovery --incident <ref>, and only when the target account is
// already marked COMPROMISED (scripts/set-credential-status.js) or deactivated. The successor is
// then assigned with scripts/assign-admin-role.js, which refuses while any active Super Admin exists.
// Exit codes: 0 ok, 2 refused.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bootstrapMarker = require('./lib/bootstrap-marker');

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

function removeAdminRole(opts) {
  const refuse = (reason) => ({ ok: false, refused: true, reason });
  const dbPath = opts.db ? path.resolve(opts.db) : null;
  if (!dbPath) return refuse('--db <path> is required (there is no default database).');
  if (!fs.existsSync(dbPath)) return refuse(`database file not found: ${dbPath}`);
  for (const sfx of ['-wal', '-shm']) if (fs.existsSync(dbPath + sfx) && fs.statSync(dbPath + sfx).size > 0) return refuse(`${path.basename(dbPath + sfx)} present: stop the server first.`);
  const id = Number(opts.userId);
  if (!Number.isInteger(id) || id <= 0) return refuse('--user-id must be a positive integer.');
  const email = String(opts.email || '').trim().toLowerCase();
  if (!email.includes('@')) return refuse('--email of the target account is required (the integer ID alone is never trusted).');
  const reason = String(opts.reason || '').trim();
  if (reason.length < 5) return refuse('--reason "<why>" is required.');
  const operator = String(opts.operator || '').trim();
  if (operator.length < 2) return refuse('--operator "<name>" is required.');
  const recovery = !!opts.recovery;
  const incident = String(opts.incident || '').trim();
  if (recovery && incident.length < 3) return refuse('--recovery requires --incident <reference>.');
  if (!recovery && opts.incident) return refuse('--incident is only valid together with --recovery.');

  const db = new DatabaseSync(dbPath, { readOnly: !opts.confirm });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    for (const t of ['users', 'user_sessions', 'admin_activity_logs']) if (!tables.includes(t)) return refuse(`not a 10Q login database (${t} missing).`);
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    if (!cols.includes('adminRole')) return refuse('users.adminRole is missing: no role to remove.');
    const hasStatus = cols.includes('credentialStatus');
    const u = db.prepare(`SELECT id, email, role, adminRole, isActive${hasStatus ? ', credentialStatus' : ''} FROM users WHERE id = ?`).get(id);
    if (!u) return refuse(`no account with ID ${id}.`);
    if (String(u.email).trim().toLowerCase() !== email) return refuse(`e-mail does not match the account with ID ${id}; nothing changed.`);
    if (u.role !== 'ADMIN') return refuse(`account ${id} is not an administrator (role ${u.role}).`);
    if (u.adminRole === null || u.adminRole === undefined) return refuse(`account ${id} has no admin role; nothing to remove.`);

    const usableOtherSupers = (exceptId) => Number(db.prepare(
      `SELECT COUNT(*) AS c FROM users WHERE role = 'ADMIN' AND isActive = 1 AND adminRole = 'SUPER_ADMIN' AND id <> ?${hasStatus ? ' AND credentialStatus IS NULL' : ''}`,
    ).get(exceptId).c);
    let lastSuperOverride = false;
    if (u.adminRole === 'SUPER_ADMIN' && usableOtherSupers(id) === 0) {
      const targetUnusable = Number(u.isActive) !== 1 || (hasStatus && u.credentialStatus === 'COMPROMISED');
      if (!recovery) return refuse(`account ${id} is the last usable Super Admin; removing its role would leave nobody able to administer the system. Use the documented recovery procedure (--recovery --incident <ref>) only if this account is compromised.`);
      if (!targetUnusable) return refuse(`recovery removal of the last Super Admin requires the account to be marked COMPROMISED first (scripts/set-credential-status.js) or deactivated.`);
      lastSuperOverride = true;
    }
    const liveSessions = Number(db.prepare('SELECT COUNT(*) AS c FROM user_sessions WHERE userId = ? AND isRevoked = 0').get(id).c);
    const plan = { userId: id, from: u.adminRole, to: null, operator, reason, liveSessionsToRevoke: liveSessions, lastSuperAdminRecoveryOverride: lastSuperOverride, ...(recovery ? { incident } : {}) };
    if (!opts.confirm) return { ok: true, applied: false, plan };

    const nowIso = (opts.now ? new Date(opts.now) : new Date()).toISOString();
    db.exec('BEGIN IMMEDIATE');
    let auditLogId = null;
    try {
      // Re-evaluate the guard inside the write lock.
      if (u.adminRole === 'SUPER_ADMIN' && usableOtherSupers(id) === 0 && !lastSuperOverride) throw new Error('the last usable Super Admin changed concurrently');
      const r = db.prepare("UPDATE users SET adminRole = NULL, updatedAt = ? WHERE id = ? AND role = 'ADMIN' AND adminRole = ?").run(nowIso, id, u.adminRole);
      if (Number(r.changes) !== 1) throw new Error(`expected to update exactly 1 row, updated ${r.changes}`);
      const revoked = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(id).changes);
      const audit = db.prepare(`INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
                  VALUES (?, 'ADMIN_ROLE_REMOVED_OFFLINE', 'ROLES', ?, '127.0.0.1', 'CLI:remove-admin-role', ?, ?)`)
        .run(id, String(id), JSON.stringify({ email: u.email, before: u.adminRole, after: null, reason, operator, revokedSessions: revoked, lastSuperAdminRecoveryOverride: lastSuperOverride, ...(recovery ? { incident } : {}) }), nowIso);
      auditLogId = Number(audit.lastInsertRowid);
      db.exec('COMMIT');
      plan.revokedSessions = revoked;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      return refuse(`transaction rolled back: ${e.message}`);
    }
    let recoveryRecord = null;
    if (recovery && bootstrapMarker.readMarker(dbPath)) {
      try { recoveryRecord = bootstrapMarker.writeRecoveryRecord(dbPath, { at: nowIso, step: 'ADMIN_ROLE_REMOVED', userId: id, from: u.adminRole, operator, incident, auditLogId }); } catch { /* audit row is authoritative */ }
    }
    return { ok: true, applied: true, plan, recoveryRecord };
  } finally {
    db.close();
  }
}

module.exports = { removeAdminRole };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  const r = removeAdminRole({ db: a.db, userId: a['user-id'], email: a.email, reason: a.reason, operator: a.operator, recovery: !!a.recovery, incident: a.incident, confirm: !!a.confirm });
  if (!r.ok) { console.error(`[REFUSED] ${r.reason}`); process.exit(2); }
  console.log(r.applied ? '[APPLIED]' : '[DRY RUN — nothing written; re-run with --confirm to apply]');
  console.log(JSON.stringify(r.plan, null, 2));
}
