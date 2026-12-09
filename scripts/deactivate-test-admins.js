#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — controlled deactivation of the 21 owner-approved TEST administrator accounts
// (Phase 3.1B). Roster: scripts/identity/approved-test-admin-roster.json.
//
//   Dry run (default, opens the database READ-ONLY, writes nothing):
//     node scripts/deactivate-test-admins.js --db <auth.db>
//   Apply (separate, explicit confirmation bound to the exact file that was reviewed):
//     node scripts/deactivate-test-admins.js --db <auth.db> --apply \
//          --confirm-db-sha256 <full sha256 printed by the dry run> --operator "<owner name>"
//
// What "apply" does, in ONE transaction, and nothing else:
//   * users.isActive = 0 (+ updatedAt) for exactly the 21 roster accounts. IDs, e-mails, names,
//     password hashes, roles and every historical record stay untouched. Accounts are never deleted.
//   * marks their still-unrevoked sessions isRevoked = 1 (login and existing sessions are already
//     refused for inactive accounts; this is defence in depth — session rows are not deleted).
//   * one append-only admin_activity_logs row per account: TEST_ADMIN_DEACTIVATED.
// Refuses (exit 2, nothing written) when: no --db; any roster account is missing or differs from
// the approved roster (ID, e-mail hash, creation time, role); a protected ID (26) is in the target
// set; a target holds a non-NULL adminRole; the file hash differs from --confirm-db-sha256;
// --operator is missing; DATABASE_URL is set; or NODE_ENV=production.
// Accounts that are already inactive are reported and left unchanged (idempotent).
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROSTER = require('./identity/approved-test-admin-roster.json');

const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const emailHash = (e) => crypto.createHash('sha256').update(String(e).trim().toLowerCase()).digest('hex');

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') o.apply = true;
    else if (a.startsWith('--')) { o[a.slice(2)] = argv[i + 1]; i++; }
  }
  return o;
}

/** Verifies the roster against the database. Returns { ok, refused?, reason?, fileSha256, plan[] }. Exported for tests. */
function planDeactivation(dbPath, roster = ROSTER) {
  const refuse = (reason, extra = {}) => ({ ok: false, refused: true, reason, ...extra });
  if ((process.env.DATABASE_URL || '').trim()) return refuse('DATABASE_URL is set; this tool only operates on a SQLite login database file.');
  if (process.env.NODE_ENV === 'production') return refuse('NODE_ENV=production.');
  if (!dbPath) return refuse('--db <path> is required (there is no default database).');
  if (!fs.existsSync(dbPath)) return refuse(`database file not found: ${dbPath}`);
  const ids = roster.accounts.map((a) => a.id);
  if (ids.length !== 21 || new Set(ids).size !== 21) return refuse(`approved roster must contain exactly 21 distinct accounts (has ${ids.length}).`);
  const protectedHit = ids.filter((id) => (roster.protectedIds || []).includes(id));
  if (protectedHit.length) return refuse(`protected account(s) ${protectedHit.join(', ')} appear in the target set.`);

  const fileSha256 = sha256File(dbPath);
  const db = new DatabaseSync(path.resolve(dbPath), { readOnly: true });
  try {
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    const hasRole = cols.includes('adminRole');
    const plan = [];
    const mismatches = [];
    for (const r of roster.accounts) {
      const u = db.prepare(`SELECT id, email, fullName, role, isActive, createdAt${hasRole ? ', adminRole' : ''} FROM users WHERE id = ?`).get(r.id);
      if (!u) { mismatches.push(`ID ${r.id}: account not found`); continue; }
      const problems = [];
      if (emailHash(u.email) !== r.emailSha256) problems.push('e-mail differs from approved roster');
      if (u.createdAt !== r.createdAt) problems.push('creation time differs');
      if (u.role !== r.role) problems.push(`role is ${u.role}`);
      if (hasRole && u.adminRole !== null && u.adminRole !== undefined) problems.push(`holds adminRole ${u.adminRole}`);
      if (problems.length) { mismatches.push(`ID ${r.id}: ${problems.join('; ')}`); continue; }
      const openSessions = Number(db.prepare('SELECT COUNT(*) c FROM user_sessions WHERE userId = ? AND isRevoked = 0').get(r.id).c);
      plan.push({ id: u.id, emailShape: r.emailShape, fullName: u.fullName, role: u.role, adminRole: hasRole ? u.adminRole : null,
        currentIsActive: Number(u.isActive) === 1, proposedIsActive: false, action: Number(u.isActive) === 1 ? 'DEACTIVATE' : 'ALREADY_INACTIVE (no change)', sessionsToRevoke: openSessions });
    }
    const protectedUnchanged = [];
    for (const pid of roster.protectedIds || []) {
      const p = db.prepare('SELECT id, role, isActive FROM users WHERE id = ?').get(pid);
      if (p) protectedUnchanged.push({ id: pid, role: p.role, isActive: Number(p.isActive) === 1 });
    }
    if (mismatches.length) return refuse('database does not match the approved roster; nothing will be changed.', { fileSha256, mismatches });
    return { ok: true, fileSha256, plan, protectedUnchanged };
  } finally { db.close(); }
}

/** Applies a verified plan. Requires the reviewed file hash and an operator. Exported for tests. */
function applyDeactivation(dbPath, { confirmDbSha256, operator }, roster = ROSTER) {
  const verified = planDeactivation(dbPath, roster);
  if (!verified.ok) return verified;
  if (!confirmDbSha256 || confirmDbSha256 !== verified.fileSha256) {
    return { ok: false, refused: true, reason: 'apply requires --confirm-db-sha256 equal to the full sha256 of the reviewed file (run the dry run first).', fileSha256: verified.fileSha256 };
  }
  if (!operator || String(operator).trim().length < 2) return { ok: false, refused: true, reason: '--operator "<name of the person authorising this>" is required.' };

  const db = new DatabaseSync(path.resolve(dbPath));
  const now = new Date().toISOString();
  const targets = verified.plan.filter((p) => p.action === 'DEACTIVATE');
  let sessionsRevoked = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of targets) {
      const r = db.prepare("UPDATE users SET isActive = 0, updatedAt = ? WHERE id = ? AND role = 'ADMIN' AND isActive = 1").run(now, t.id);
      if (Number(r.changes) !== 1) throw new Error(`expected to deactivate exactly 1 row for ID ${t.id}, changed ${r.changes}`);
      sessionsRevoked += Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(t.id).changes);
      db.prepare(`INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp)
                  VALUES (?, 'TEST_ADMIN_DEACTIVATED', 'ROLES', ?, '127.0.0.1', 'CLI:deactivate-test-admins', ?, ?)`)
        .run(t.id, String(t.id), JSON.stringify({ operator: String(operator).trim(), roster: roster.approvedIn, classification: 'TEST', reviewedDbSha256: verified.fileSha256 }), now);
    }
    for (const pid of roster.protectedIds || []) {
      // Belt and braces: a protected account must be byte-for-byte untouched by this transaction.
      const changed = db.prepare('SELECT updatedAt FROM users WHERE id = ?').get(pid);
      if (changed && changed.updatedAt === now) throw new Error(`protected account ${pid} was modified`);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    db.close();
    return { ok: false, refused: true, reason: `transaction rolled back: ${e.message}` };
  }
  db.close();
  return { ok: true, applied: true, deactivated: targets.map((t) => t.id), alreadyInactive: verified.plan.filter((p) => p.action !== 'DEACTIVATE').map((p) => p.id), sessionsRevoked, reviewedDbSha256: verified.fileSha256 };
}

module.exports = { planDeactivation, applyDeactivation, ROSTER };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  if (!a.apply) {
    const res = planDeactivation(a.db);
    if (!res.ok) { console.error(`[REFUSED] ${res.reason}`); if (res.mismatches) console.error(res.mismatches.join('\n')); process.exit(2); }
    console.log('[DRY RUN — database opened read-only; nothing written]');
    console.log(`Reviewed file sha256: ${res.fileSha256}`);
    console.table(res.plan.map((p) => ({ id: p.id, email: p.emailShape, role: p.role, adminRole: p.adminRole, isActive: `${p.currentIsActive} -> ${p.proposedIsActive}`, action: p.action, sessionsToRevoke: p.sessionsToRevoke })));
    console.log(`Proposed: ${res.plan.filter((p) => p.action === 'DEACTIVATE').length} deactivation(s); protected and untouched: ${JSON.stringify(res.protectedUnchanged)}`);
    console.log('To apply (owner only, after backing up the file): add  --apply --confirm-db-sha256 <sha256 above> --operator "<name>"');
    process.exit(0);
  }
  const res = applyDeactivation(a.db, { confirmDbSha256: a['confirm-db-sha256'], operator: a.operator });
  if (!res.ok) { console.error(`[REFUSED] ${res.reason}`); if (res.mismatches) console.error(res.mismatches.join('\n')); process.exit(2); }
  console.log('[APPLIED]', JSON.stringify(res, null, 2));
}
