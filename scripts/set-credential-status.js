#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — offline credential-status tool for ONE account (Phase 4.3, gap G-5).
// OWNER-AUTHORISED, DRY-RUN BY DEFAULT. See deploy/docs/SUPER_ADMIN_BOOTSTRAP.md §5 (recovery) step 2.
//
//   node scripts/set-credential-status.js --db <auth.db> --user-id <id> --email <account e-mail> \
//        --status COMPROMISED|RESET_REQUIRED --reason "<why>" --operator "<name>"     (dry run)
//   ... --confirm                                         (server stopped, database backed up)
//
// Effect (one transaction):
//   * users.credentialStatus / credentialStatusReason / credentialStatusAt are set. From then on
//     login is refused and every existing session is rejected at validation
//     (lib/auth/session.ts validateSessionAndUser re-reads the user row on every request);
//   * the account's live sessions are additionally marked isRevoked = 1 (never deleted: evidence);
//   * one append-only admin_activity_logs row: CREDENTIAL_STATUS_SET_OFFLINE.
// The password hash is NOT changed and nothing is deleted. Only the e-mailed reset link clears the
// status (lib/auth/password-reset.ts). This tool never clears a status.
// Refuses: missing --db/--operator/--reason, -wal/-shm present, unknown schema, ID/e-mail mismatch,
// the same status already set. Exit codes: 0 ok, 2 refused.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const STATUSES = ['COMPROMISED', 'RESET_REQUIRED']; // must match frontend/lib/auth/credential-status.ts

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
  }
  return out;
}

function setCredentialStatus(opts) {
  const refuse = (reason) => ({ ok: false, refused: true, reason });
  const dbPath = opts.db ? path.resolve(opts.db) : null;
  if (!dbPath) return refuse('--db <path> is required (there is no default database).');
  if (!fs.existsSync(dbPath)) return refuse(`database file not found: ${dbPath}`);
  for (const sfx of ['-wal', '-shm']) if (fs.existsSync(dbPath + sfx) && fs.statSync(dbPath + sfx).size > 0) return refuse(`${path.basename(dbPath + sfx)} present: stop the server first.`);
  const id = Number(opts.userId);
  if (!Number.isInteger(id) || id <= 0) return refuse('--user-id must be a positive integer.');
  const email = String(opts.email || '').trim().toLowerCase();
  if (!email.includes('@')) return refuse('--email of the target account is required (the integer ID alone is never trusted).');
  if (!STATUSES.includes(opts.status)) return refuse(`--status must be one of: ${STATUSES.join(', ')}.`);
  const reason = String(opts.reason || '').trim();
  if (reason.length < 5) return refuse('--reason "<why>" is required.');
  const operator = String(opts.operator || '').trim();
  if (operator.length < 2) return refuse('--operator "<name>" is required.');

  const db = new DatabaseSync(dbPath, { readOnly: !opts.confirm });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    for (const t of ['users', 'user_sessions', 'admin_activity_logs']) if (!tables.includes(t)) return refuse(`not a 10Q login database (${t} missing).`);
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    for (const c of ['credentialStatus', 'credentialStatusReason', 'credentialStatusAt']) if (!cols.includes(c)) return refuse(`users.${c} is missing: this database predates the credential-status schema.`);
    const u = db.prepare('SELECT id, email, role, adminRole, isActive, credentialStatus FROM users WHERE id = ?').get(id);
    if (!u) return refuse(`no account with ID ${id}.`);
    if (String(u.email).trim().toLowerCase() !== email) return refuse(`e-mail does not match the account with ID ${id}; nothing changed.`);
    if (u.credentialStatus === opts.status) return refuse(`account ${id} already has credentialStatus ${opts.status}; nothing changed.`);
    const nowIso = (opts.now ? new Date(opts.now) : new Date()).toISOString();
    const liveSessions = Number(db.prepare('SELECT COUNT(*) AS c FROM user_sessions WHERE userId = ? AND isRevoked = 0').get(id).c);
    const plan = { userId: id, role: u.role, adminRole: u.adminRole ?? null, from: u.credentialStatus ?? null, to: opts.status, liveSessionsToRevoke: liveSessions, operator };
    if (!opts.confirm) return { ok: true, applied: false, plan };
    db.exec('BEGIN IMMEDIATE');
    try {
      const r = db.prepare('UPDATE users SET credentialStatus = ?, credentialStatusReason = ?, credentialStatusAt = ?, updatedAt = ? WHERE id = ?').run(opts.status, reason, nowIso, nowIso, id);
      if (Number(r.changes) !== 1) throw new Error(`expected to update exactly 1 row, updated ${r.changes}`);
      const revoked = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(id).changes);
      db.prepare(`INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
                  VALUES (?, 'CREDENTIAL_STATUS_SET_OFFLINE', 'ROLES', ?, '127.0.0.1', 'CLI:set-credential-status', ?, ?)`)
        .run(id, String(id), JSON.stringify({ email: u.email, before: u.credentialStatus ?? null, after: opts.status, reason, operator, revokedSessions: revoked }), nowIso);
      db.exec('COMMIT');
      return { ok: true, applied: true, plan: { ...plan, revokedSessions: revoked } };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      return refuse(`transaction rolled back: ${e.message}`);
    }
  } finally {
    db.close();
  }
}

module.exports = { setCredentialStatus, STATUSES };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  const r = setCredentialStatus({ db: a.db, userId: a['user-id'], email: a.email, status: a.status, reason: a.reason, operator: a.operator, confirm: !!a.confirm });
  if (!r.ok) { console.error(`[REFUSED] ${r.reason}`); process.exit(2); }
  console.log(r.applied ? '[APPLIED]' : '[DRY RUN — nothing written; re-run with --confirm to apply]');
  console.log(JSON.stringify(r.plan, null, 2));
}
