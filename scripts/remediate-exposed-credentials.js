#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — exposed-credential remediation (Phase 3.1D). OWNER-OPERATED. DRY-RUN BY DEFAULT.
//
// Marks an explicit allowlist of accounts whose password is known to be exposed:
//   REQUIRE_RESET            credentialStatus = RESET_REQUIRED. Password login refused and every
//                            session invalid until the mailbox owner resets the password
//                            (/forget-password -> e-mailed single-use link). Account stays active.
//   DEACTIVATE_TEST_ACCOUNT  credentialStatus = COMPROMISED and isActive = 0 (test / automation
//                            accounts). Cannot log in or reset.
// For both: the password hash is replaced by an unusable marker, open sessions are REVOKED (rows
// kept as evidence), open reset tokens are revoked, and one append-only audit row is written per
// account. Nothing is deleted. Only the users, user_sessions and password_reset_tokens tables are
// written; learning, payment and other records are never touched. Roles are never changed.
//
// Safety:
//   * --db and --allowlist are required; only allowlisted IDs whose e-mail SHA-256 matches are touched.
//   * Default is a DRY RUN that prints an account-by-account preview and writes a plan file
//     containing the database SHA-256, the allowlist SHA-256 and every account's current state.
//   * --apply requires --plan, --confirm-db-sha256 (must equal the current file AND the plan),
//     --backup (an existing byte-identical copy of the database, verified by SHA-256) and
//     --operator. It refuses if the database, the allowlist or any account changed since the
//     preview, if a -wal/-shm file is present (a server may be running), or if the database is a
//     quarantined login database (identity-policy.json).
//
// Usage:
//   node scripts/remediate-exposed-credentials.js --db <auth.db> --allowlist <file.json> [--plan-out <plan.json>]
//   node scripts/remediate-exposed-credentials.js --db <auth.db> --allowlist <file.json> --apply \
//        --plan <plan.json> --confirm-db-sha256 <sha256> --backup <copy.db> --operator "<name>"
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ACTIONS = { REQUIRE_RESET: 'RESET_REQUIRED', DEACTIVATE_TEST_ACCOUNT: 'COMPROMISED' };
const NEUTRALISED_PASSWORD_PREFIX = 'CREDENTIAL_REVOKED$'; // must match frontend/lib/auth/credential-status.ts
const REPO = path.resolve(__dirname, '..');

const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function parseArgs(argv) {
  const a = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--apply') a.apply = true;
    else if (k.startsWith('--')) a[k.slice(2)] = argv[++i];
  }
  return a;
}

class RefusedError extends Error { constructor(m) { super(`[REFUSED] ${m}`); this.name = 'RefusedError'; } }

function loadAllowlist(file) {
  const raw = fs.readFileSync(file);
  const j = JSON.parse(raw.toString('utf8'));
  if (!j || !Array.isArray(j.accounts) || j.accounts.length === 0) throw new RefusedError('allowlist has no accounts');
  const seen = new Set();
  for (const e of j.accounts) {
    if (!Number.isInteger(e.id) || e.id <= 0) throw new RefusedError(`invalid id in allowlist: ${JSON.stringify(e.id)}`);
    if (seen.has(e.id)) throw new RefusedError(`duplicate id ${e.id} in allowlist`);
    seen.add(e.id);
    if (!/^[0-9a-f]{64}$/.test(String(e.emailSha256 || ''))) throw new RefusedError(`id ${e.id}: emailSha256 required`);
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, e.action)) throw new RefusedError(`id ${e.id}: unknown action ${e.action}`);
  }
  return { allowlist: j, allowlistSha256: crypto.createHash('sha256').update(raw).digest('hex') };
}

function refuseQuarantined(dbSha) {
  try {
    const policy = JSON.parse(fs.readFileSync(path.join(REPO, 'frontend', 'lib', 'identity', 'identity-policy.json'), 'utf8'));
    for (const q of policy.quarantinedLoginDatabases || []) if (q.sha256 && q.sha256 === dbSha) throw new RefusedError(`database is the quarantined login database "${q.id}"`);
  } catch (e) { if (e instanceof RefusedError) throw e; }
}

function hasColumn(db, table, col) { return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col); }
function hasTable(db, t) { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t); }

function snapshot(db, allowlist) {
  const withStatus = hasColumn(db, 'users', 'credentialStatus');
  const withAdminRole = hasColumn(db, 'users', 'adminRole'); // absent in databases that pre-date Phase 2
  return allowlist.accounts.map((e) => {
    const u = db.prepare(`SELECT id, email, role, isActive${withAdminRole ? ', adminRole' : ''}${withStatus ? ', credentialStatus' : ''} FROM users WHERE id = ?`).get(e.id);
    if (!u) return { id: e.id, missing: true };
    const open = Number(db.prepare('SELECT COUNT(*) c FROM user_sessions WHERE userId = ? AND isRevoked = 0').get(e.id).c);
    return {
      id: u.id,
      emailSha256: sha256(String(u.email).trim().toLowerCase()),
      emailMatches: sha256(String(u.email).trim().toLowerCase()) === e.emailSha256,
      role: u.role,
      adminRole: u.adminRole ?? null,
      isActive: Number(u.isActive),
      credentialStatus: withStatus ? (u.credentialStatus ?? null) : null,
      openSessions: open,
      action: e.action,
      category: e.category || null,
    };
  });
}

function preview(args) {
  if (!args.db || !args.allowlist) throw new RefusedError('--db and --allowlist are required');
  const dbPath = path.resolve(args.db);
  if (!fs.existsSync(dbPath)) throw new RefusedError(`database not found: ${dbPath}`);
  const { allowlist, allowlistSha256 } = loadAllowlist(path.resolve(args.allowlist));
  const dbSha256 = sha256File(dbPath);
  refuseQuarantined(dbSha256);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let accounts;
  try { accounts = snapshot(db, allowlist); } finally { db.close(); }
  const problems = accounts.filter((a) => a.missing || !a.emailMatches).map((a) => (a.missing ? `id ${a.id}: not in database` : `id ${a.id}: e-mail does not match the allowlist`));
  return { generatedAt: new Date().toISOString(), dbPath, dbSha256, allowlistPath: path.resolve(args.allowlist), allowlistSha256, accounts, problems };
}

function printPreview(plan, mode) {
  console.log(`\n${mode}: ${plan.accounts.length} allowlisted account(s) in ${plan.dbPath}`);
  console.log(`  database sha256 ${plan.dbSha256}`);
  console.log(`  allowlist sha256 ${plan.allowlistSha256}`);
  for (const a of plan.accounts) {
    if (a.missing) { console.log(`  id ${a.id}: NOT FOUND -> refused`); continue; }
    const to = ACTIONS[a.action];
    console.log(`  id ${String(a.id).padStart(5)} ${String(a.role).padEnd(7)} ${String(a.category || '').padEnd(26)} ${a.action.padEnd(24)} credentialStatus ${a.credentialStatus ?? 'null'} -> ${to}; isActive ${a.isActive} -> ${a.action === 'DEACTIVATE_TEST_ACCOUNT' ? 0 : a.isActive}; open sessions to revoke ${a.openSessions}; adminRole ${a.adminRole ?? 'null'} (unchanged)${a.emailMatches ? '' : '  E-MAIL MISMATCH -> refused'}`);
  }
  if (plan.problems.length) console.log(`  PROBLEMS: ${plan.problems.join('; ')}`);
}

function ensureSchema(db) {
  for (const [col, ddl] of [
    ['credentialStatus', 'ALTER TABLE users ADD COLUMN credentialStatus TEXT'],
    ['credentialStatusReason', 'ALTER TABLE users ADD COLUMN credentialStatusReason TEXT'],
    ['credentialStatusAt', 'ALTER TABLE users ADD COLUMN credentialStatusAt TEXT'],
    ['passwordChangedAt', 'ALTER TABLE users ADD COLUMN passwordChangedAt TEXT'],
  ]) if (!hasColumn(db, 'users', col)) db.exec(ddl);
  if (!hasTable(db, 'password_reset_tokens')) {
    db.exec(`CREATE TABLE password_reset_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL, tokenHash TEXT NOT NULL UNIQUE,
      expiresAt TEXT NOT NULL, usedAt TEXT, revokedAt TEXT, createdAt TEXT NOT NULL, FOREIGN KEY (userId) REFERENCES users(id) ON DELETE RESTRICT)`);
  }
}

function apply(args) {
  for (const k of ['plan', 'confirm-db-sha256', 'backup', 'operator']) if (!args[k]) throw new RefusedError(`--apply requires --${k}`);
  const plan = JSON.parse(fs.readFileSync(path.resolve(args.plan), 'utf8'));
  const dbPath = path.resolve(args.db || '');
  if (dbPath !== plan.dbPath) throw new RefusedError('--db differs from the database in the plan');
  for (const sfx of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(dbPath + sfx) && fs.statSync(dbPath + sfx).size > 0) throw new RefusedError(`${path.basename(dbPath + sfx)} present: stop the server / checkpoint the database first`);
  }
  const current = sha256File(dbPath);
  if (current !== plan.dbSha256) throw new RefusedError('the database changed since the preview (SHA-256 differs); run a new preview');
  if (args['confirm-db-sha256'] !== current) throw new RefusedError('--confirm-db-sha256 does not match the database');
  refuseQuarantined(current);
  const backup = path.resolve(args.backup);
  if (backup === dbPath) throw new RefusedError('--backup must be a separate copy');
  if (!fs.existsSync(backup)) throw new RefusedError('backup file not found');
  if (sha256File(backup) !== current) throw new RefusedError('backup is not a byte-identical copy of the database');
  const { allowlist, allowlistSha256 } = loadAllowlist(path.resolve(args.allowlist || plan.allowlistPath));
  if (allowlistSha256 !== plan.allowlistSha256) throw new RefusedError('the allowlist changed since the preview');
  if (plan.problems && plan.problems.length) throw new RefusedError(`the preview reported problems: ${plan.problems.join('; ')}`);

  const db = new DatabaseSync(dbPath);
  try {
    const now = snapshot(db, allowlist);
    const keyOf = (a) => JSON.stringify([a.id, a.emailSha256, a.role, a.adminRole, a.isActive, a.credentialStatus, a.openSessions, a.action]);
    const planned = new Map(plan.accounts.map((a) => [a.id, keyOf(a)]));
    for (const a of now) {
      if (a.missing || !a.emailMatches) throw new RefusedError(`id ${a.id}: missing or e-mail mismatch`);
      if (planned.get(a.id) !== keyOf(a)) throw new RefusedError(`id ${a.id}: account state changed since the preview`);
    }
    const ts = new Date().toISOString();
    const results = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      ensureSchema(db);
      for (const e of allowlist.accounts) {
        const status = ACTIONS[e.action];
        const u = db.prepare('SELECT passwordHash, isActive FROM users WHERE id = ?').get(e.id);
        const replacedHashFingerprint = sha256(u.passwordHash).slice(0, 16);
        const deactivate = e.action === 'DEACTIVATE_TEST_ACCOUNT';
        db.prepare('UPDATE users SET credentialStatus = ?, credentialStatusReason = ?, credentialStatusAt = ?, passwordHash = ?, isActive = ?, updatedAt = ? WHERE id = ?')
          .run(status, 'Shared test password exposed (Phase 3.1C/3.1D)', ts, NEUTRALISED_PASSWORD_PREFIX + crypto.randomBytes(24).toString('hex'), deactivate ? 0 : Number(u.isActive), ts, e.id);
        const revoked = Number(db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(e.id).changes);
        db.prepare('UPDATE password_reset_tokens SET revokedAt = ? WHERE userId = ? AND usedAt IS NULL AND revokedAt IS NULL').run(ts, e.id);
        db.prepare('INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(e.id, 'CREDENTIAL_REMEDIATION', 'STUDENTS', String(e.id), null, 'scripts/remediate-exposed-credentials.js',
            JSON.stringify({ kind: 'CHANGE', entityType: 'user', operation: 'update', result: 'SUCCESS', operator: String(args.operator).slice(0, 80), action: e.action, after: { credentialStatus: status, isActive: deactivate ? 0 : Number(u.isActive) }, revokedSessions: revoked, replacedHashFingerprint, dbSha256Before: current }), ts);
        results.push({ id: e.id, action: e.action, credentialStatus: status, revokedSessions: revoked });
      }
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return { appliedAt: ts, operator: args.operator, dbSha256Before: current, results };
  } finally {
    db.close();
  }
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args.apply) {
    const plan = preview(args);
    printPreview(plan, 'DRY RUN (nothing written to the database)');
    const out = path.resolve(args['plan-out'] || `${args.allowlist}.plan.json`);
    fs.writeFileSync(out, JSON.stringify(plan, null, 2));
    console.log(`\nPlan written to ${out}`);
    console.log(plan.problems.length ? 'The plan has problems and cannot be applied.' : `To apply (OWNER ONLY), back up the database, then re-run with:\n  --apply --plan ${out} --confirm-db-sha256 ${plan.dbSha256} --backup <copy> --operator "<name>"`);
    return { mode: 'dry-run', plan };
  }
  const result = apply(args);
  console.log(`APPLIED to ${result.results.length} account(s) by ${result.operator}: ${result.results.map((r) => `${r.id}:${r.credentialStatus}/${r.revokedSessions}`).join(' ')}`);
  return { mode: 'apply', result };
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exit(e instanceof RefusedError ? 2 : 1); }
}

module.exports = { main, preview, apply, ACTIONS, NEUTRALISED_PASSWORD_PREFIX, RefusedError };
