#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE: one-time owner bootstrap on the owner's EXISTING account (offline, audited)
//
// Owner-approved 2026-12-12. The first Super Admin is the owner's existing student account,
// because e-mail delivery is not configured yet, so the mailbox-based bootstrap
// (create-owner-admin.js -> e-mailed reset link -> assign-admin-role.js) cannot run.
//
// What it does (with --confirm; without it, a dry run that writes nothing):
//   * Refuses unless: the login database has NO administrator at all, first-time bootstrap is still
//     open (no BOOTSTRAP_COMPLETED / restore / replacement record), the account id AND e-mail match,
//     the account is an ACTIVE STUDENT with no credential status, no SQLite -wal file exists (the
//     application is stopped), and --operator and --identity-reference are given.
//   * In ONE transaction: role STUDENT -> ADMIN with adminRole SUPER_ADMIN; the old password is
//     neutralised and credentialStatus = RESET_REQUIRED (no login, every session rejected);
//     open sessions and reset tokens are revoked; ONE single-use setup token is issued (only its
//     SHA-256 is stored, expiry --ttl-minutes, default 120, max 240); an audit row is written.
//   * Writes the bootstrap marker, closing first-time bootstrap for good.
//   * The setup link is printed ONLY as the "setupLink" field of the JSON result on stdout, which
//     the operator redirects to a root-only file. It is never logged or audited.
//   * The owner opens the link and sets a password that must pass the normal password policy
//     (/api/auth/password-reset/confirm). Because this link was not delivered by e-mail, using it
//     does NOT mark the e-mail address as verified (lib/auth/password-reset.ts checks the reason).
//
// --reissue: issues a fresh setup token (revoking older ones) for the account this tool already
// promoted, only while it still waits for its first password. Nothing else changes.
//
// Student data, orders, payments and enrolments are never touched (they live in PostgreSQL and
// keep referencing the same account id).
//
// Exit codes: 0 ok (dry run or applied), 2 refused.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const REASON = 'OWNER_BOOTSTRAP_OFFLINE';
const NEUTRALISED_PASSWORD_PREFIX = 'CREDENTIAL_REVOKED$';
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a === '--reissue') out.reissue = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
  }
  return out;
}

function bootstrapClosedReason(dbPath) {
  const dir = path.dirname(path.resolve(dbPath));
  if (fs.existsSync(path.join(dir, 'BOOTSTRAP_COMPLETED.json'))) return 'bootstrap marker present';
  const files = fs.readdirSync(dir);
  if (files.some((f) => /^RESTORED_FROM_BACKUP_[A-Za-z0-9_-]+\.json$/.test(f))) return 'data restored from a backup';
  if (files.some((f) => /^BOOTSTRAP_REPLACEMENT_[A-Za-z0-9_-]+\.json$/.test(f))) return 'owner replaced before launch';
  return null;
}

function run(opts, now = Date.now()) {
  const refuse = (reason) => ({ ok: false, refused: true, reason });
  const dbPath = opts.db;
  if (!dbPath) return refuse('--db <path> is required.');
  if (!fs.existsSync(dbPath)) return refuse(`database file not found: ${dbPath}`);
  if (fs.existsSync(dbPath + '-wal')) return refuse('a SQLite -wal file exists: stop the application first.');
  const id = Number(opts['user-id']);
  const email = String(opts.email || '').trim().toLowerCase();
  const operator = String(opts.operator || '').trim();
  const identityRef = String(opts['identity-reference'] || '').trim();
  const base = String(opts['link-base'] || '').trim().replace(/\/+$/, '');
  const ttl = opts['ttl-minutes'] === undefined ? 120 : Number(opts['ttl-minutes']);
  if (!Number.isInteger(id) || id <= 0) return refuse('--user-id must be a positive integer.');
  if (!email.includes('@')) return refuse('--email of the account is required (the id alone is never trusted).');
  if (operator.length < 2) return refuse('--operator "<who authorised this>" is required.');
  if (!opts.reissue && identityRef.length < 5) return refuse('--identity-reference "<how the owner was identified>" is required.');
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(base)) return refuse('--link-base must be the public https origin, e.g. https://10qchallenge.tech');
  if (!Number.isInteger(ttl) || ttl < 10 || ttl > 240) return refuse('--ttl-minutes must be between 10 and 240.');

  const db = new DatabaseSync(dbPath);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    for (const t of ['users', 'admin_activity_logs', 'password_reset_tokens', 'user_sessions']) if (!tables.includes(t)) return refuse(`not a 10Q login database (${t} missing).`);
    const cols = db.prepare("PRAGMA table_info('users')").all().map((c) => c.name);
    for (const c of ['adminRole', 'credentialStatus', 'credentialStatusReason']) if (!cols.includes(c)) return refuse(`users.${c} missing: run the auth migrations first.`);
    const u = db.prepare('SELECT id, email, role, adminRole, isActive, credentialStatus, credentialStatusReason, publicId FROM users WHERE id = ?').get(id);
    if (!u) return refuse(`no account with id ${id}.`);
    if (String(u.email).trim().toLowerCase() !== email) return refuse(`e-mail does not match account ${id}; nothing changed.`);
    if (Number(u.isActive) !== 1) return refuse(`account ${id} is deactivated.`);

    if (opts.reissue) {
      if (!(u.role === 'ADMIN' && u.adminRole === 'SUPER_ADMIN' && u.credentialStatus === 'RESET_REQUIRED' && String(u.credentialStatusReason || '').startsWith(REASON))) {
        return refuse(`account ${id} is not waiting for its owner-bootstrap password (nothing to reissue).`);
      }
    } else {
      const admins = Number(db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'ADMIN'").get().c);
      if (admins > 0) return refuse(`this database already has ${admins} administrator account(s); use the Roles screen or the documented tools.`);
      const closed = bootstrapClosedReason(dbPath);
      if (closed) return refuse(`first-time bootstrap is closed (${closed}).`);
      if (u.role !== 'STUDENT') return refuse(`account ${id} has role ${u.role}, expected STUDENT.`);
      if (u.credentialStatus) return refuse(`account ${id} has credential status ${u.credentialStatus}.`);
    }

    const iso = new Date(now).toISOString();
    const expiresAt = new Date(now + ttl * 60 * 1000).toISOString();
    const plan = { mode: opts.reissue ? 'REISSUE_SETUP_LINK' : 'PROMOTE_EXISTING_ACCOUNT', userId: id, publicId: u.publicId ?? null, from: { role: u.role, adminRole: u.adminRole }, to: { role: 'ADMIN', adminRole: 'SUPER_ADMIN', credentialStatus: 'RESET_REQUIRED' }, setupLinkExpiresAt: expiresAt, operator };
    if (!opts.confirm) return { ok: true, applied: false, plan };

    const token = crypto.randomBytes(32).toString('base64url');
    let auditLogId = null;
    let revokedSessions = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!opts.reissue) {
        const r = db.prepare("UPDATE users SET role = 'ADMIN', adminRole = 'SUPER_ADMIN', credentialStatus = 'RESET_REQUIRED', credentialStatusReason = ?, credentialStatusAt = ?, passwordHash = ?, updatedAt = ? WHERE id = ? AND role = 'STUDENT' AND isActive = 1 AND credentialStatus IS NULL")
          .run(`${REASON}: one-time setup link issued by the operator`, iso, NEUTRALISED_PASSWORD_PREFIX + crypto.randomBytes(24).toString('hex'), iso, id);
        if (Number(r.changes) !== 1) throw new Error(`expected to update exactly 1 row, updated ${r.changes}`);
        revokedSessions = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(id).changes);
      }
      db.prepare('UPDATE password_reset_tokens SET revokedAt = ? WHERE userId = ? AND usedAt IS NULL AND revokedAt IS NULL').run(iso, id);
      db.prepare('INSERT INTO password_reset_tokens (userId, tokenHash, expiresAt, createdAt) VALUES (?, ?, ?, ?)').run(id, sha256(token), expiresAt, iso);
      const audit = db.prepare('INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, opts.reissue ? 'OWNER_BOOTSTRAP_LINK_REISSUED' : 'OWNER_BOOTSTRAP_EXISTING_ACCOUNT', 'ROLES', String(id), null, 'offline-operator',
          JSON.stringify({ kind: 'CHANGE', entityType: 'user', operation: 'update', result: 'SUCCESS', tool: 'owner-bootstrap-existing-account.js', operator, identityReference: identityRef || null, before: plan.from, after: plan.to, revokedSessions, setupLinkExpiresAt: expiresAt, emailVerified: false }), iso);
      auditLogId = Number(audit.lastInsertRowid);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      return refuse(`transaction rolled back: ${e.message}`);
    }

    let markerFile = null;
    if (!opts.reissue) {
      markerFile = path.join(path.dirname(path.resolve(dbPath)), 'BOOTSTRAP_COMPLETED.json');
      fs.writeFileSync(markerFile, JSON.stringify({ kind: 'BOOTSTRAP_COMPLETED', at: iso, userId: id, publicId: u.publicId ?? null, operator, auditLogId, step: 'OWNER_EXISTING_ACCOUNT_PROMOTED' }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
    return { ok: true, applied: true, plan, auditLogId, markerFile, setupLink: `${base}/reset-password?token=${encodeURIComponent(token)}` };
  } finally {
    db.close();
  }
}

module.exports = { run, REASON };

if (require.main === module || process.argv[1] === '-') {
  const res = run(parseArgs(process.argv.slice(2)));
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  if (!res.ok) { process.stderr.write(`[REFUSED] ${res.reason}\n`); process.exit(2); }
}
