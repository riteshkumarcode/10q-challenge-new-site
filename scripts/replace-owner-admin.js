#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PRE-LAUNCH replacement of an incorrectly created owner account (Phase 4.6).
// OWNER-AUTHORISED, DRY-RUN BY DEFAULT. Run in the operator container with the application STOPPED.
//
// Use only when the first owner account (create-owner-admin.js, possibly already assigned SUPER_ADMIN)
// was created for the wrong person or mailbox, BEFORE any real student or financial activity exists.
// After launch this tool refuses; use the separately audited recovery procedure instead
// (deploy/docs/SUPER_ADMIN_BOOTSTRAP.md §5: set-credential-status -> remove-admin-role ->
// create-owner-admin --recovery --incident <ref>).
//
//   node scripts/replace-owner-admin.js --db /data/database/10q_auth_dev.db \
//        --old-user-id <id> --old-email <wrong account e-mail> \
//        --new-email <verified owner mailbox> --new-full-name "<name>" \
//        --reason "<why>" --identity-verification "<out-of-band verification record ref>" \
//        --owner-approval "<signed approval ref>" --operator "<name>"                 (dry run)
//   ... --confirm   with TENQ_REPLACE_CONFIRM=REPLACE-OWNER-<old id>-<YYYYMMDD UTC> typed by the operator
//
// Refuses (nothing written) when:
//   * the server is running (-wal/-shm present), the schema is unknown, publicId is missing;
//   * the old account is not an active administrator, or its e-mail does not match the id;
//   * ANY other active administrator exists (this replaces the sole owner only);
//   * ANY non-administrator account exists, ANY row exists in commerce.* (except the coupon catalogue
//     and schema_migrations) or learning.*, or the student JSON stores / notification outbox hold
//     records  => real activity may have begun;
//   * the new mailbox is invalid, a test domain, or already registered.
// Effect (one SQLite transaction; nothing is ever deleted):
//   * old account: isActive = 0, adminRole = NULL, credentialStatus = COMPROMISED (reason recorded),
//     every session revoked (rows kept); its row, password hash and audit history are preserved;
//   * new account: role ADMIN, adminRole NULL (no permission), unusable password, RESET_REQUIRED,
//     UUIDv7 publicId — exactly as create-owner-admin.js. Mailbox control is proven by the e-mailed
//     reset link; SUPER_ADMIN is then assigned with assign-admin-role.js (one active Super Admin);
//   * audit rows OWNER_ADMIN_REPLACED_BEFORE_LAUNCH + OWNER_ADMIN_CREATED_OFFLINE;
//   * BOOTSTRAP_REPLACEMENT_<ts>.json next to the database (closes first-time bootstrap; an existing
//     BOOTSTRAP_COMPLETED.json is left untouched as history).
// Output never contains an e-mail address, password, token or hash. Exit: 0 ok, 2 refused, 1 error.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { uuidv7 } = require('./lib/uuidv7');
const marker = require('./lib/bootstrap-marker');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const NEUTRALISED_PASSWORD_PREFIX = 'CREDENTIAL_REVOKED$'; // must match frontend/lib/auth/credential-status.ts
const TEST_DOMAINS = /@(example\.(com|org|net|test)|test\.invalid|[^@]*\.local|10qacceptance\.local)$/i;
const ACTIVITY_EXEMPT = new Set(['commerce.coupons', 'commerce.schema_migrations']);
const STUDENT_JSON_STORES = ['test-attempts.json', 'doubts.json', 'notification-outbox.json'];
const utcStamp = (d = new Date()) => d.toISOString().slice(0, 10).replace(/-/g, '');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
  }
  return out;
}

function jsonRecordCount(file) {
  if (!fs.existsSync(file)) return 0;
  let v; try { v = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return -1; } // unreadable: treat as activity
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === 'object') return Object.values(v).reduce((n, x) => n + (Array.isArray(x) ? x.length : 0), 0);
  return 0;
}

/** Rows in every commerce / learning table (except the coupon catalogue and the migration ledger). */
async function postgresActivity(opts) {
  if (opts.postgresActivity) return opts.postgresActivity(); // test seam (synthetic)
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set (the activity check needs PostgreSQL).');
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true });
  const { postgresPoolTarget } = await jiti.import(path.join(FRONTEND, 'lib', 'db-tls.ts'));
  const { Client } = require(path.join(FRONTEND, 'node_modules', 'pg'));
  const c = new Client(postgresPoolTarget(process.env.DATABASE_URL));
  await c.connect();
  try {
    const tables = (await c.query(`SELECT table_schema || '.' || table_name AS t FROM information_schema.tables
                                     WHERE table_schema IN ('commerce', 'learning') AND table_type = 'BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t);
    const counts = {};
    for (const t of tables) {
      if (ACTIVITY_EXEMPT.has(t)) continue;
      const [s, n] = t.split('.');
      counts[t] = Number((await c.query(`SELECT count(*)::int AS n FROM "${s}"."${n}"`)).rows[0].n);
    }
    return { tables: tables.length, nonEmpty: Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)) };
  } finally { await c.end().catch(() => {}); }
}

async function replaceOwnerAdmin(opts) {
  const refuse = (reason) => ({ ok: false, refused: true, reason });
  const dbPath = opts.db ? path.resolve(opts.db) : null;
  if (!dbPath) return refuse('--db <path> is required (there is no default database).');
  if (!fs.existsSync(dbPath)) return refuse(`database file not found: ${dbPath}`);
  for (const sfx of ['-wal', '-shm']) if (fs.existsSync(dbPath + sfx) && fs.statSync(dbPath + sfx).size > 0) return refuse(`${path.basename(dbPath + sfx)} present: stop the server first.`);
  const oldId = Number(opts.oldUserId);
  if (!Number.isInteger(oldId) || oldId <= 0) return refuse('--old-user-id must be a positive integer.');
  const oldEmail = String(opts.oldEmail || '').trim().toLowerCase();
  if (!oldEmail.includes('@')) return refuse('--old-email of the account being replaced is required (the integer id alone is never trusted).');
  const newEmail = String(opts.newEmail || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) return refuse('--new-email <verified owner mailbox> is required.');
  if (!opts.allowTestDomain && TEST_DOMAINS.test(newEmail)) return refuse('test / example / .local domains cannot receive the reset e-mail; use the verified owner mailbox.');
  if (newEmail === oldEmail) return refuse('--new-email equals the replaced account; nothing to replace.');
  const fullName = String(opts.newFullName || '').trim();
  if (fullName.length < 2) return refuse('--new-full-name is required.');
  const reason = String(opts.reason || '').trim();
  if (reason.length < 5) return refuse('--reason "<why the account is wrong>" is required.');
  const identity = String(opts.identityVerification || '').trim();
  if (identity.length < 3) return refuse('--identity-verification "<reference of the out-of-band identity check of the new owner>" is required.');
  const approval = String(opts.ownerApproval || '').trim();
  if (approval.length < 3) return refuse('--owner-approval "<signed approval reference>" is required.');
  const operator = String(opts.operator || '').trim();
  if (operator.length < 2) return refuse('--operator "<name>" is required.');
  if (opts.confirm) {
    const expected = `REPLACE-OWNER-${oldId}-${utcStamp()}`;
    if ((opts.confirmToken ?? process.env.TENQ_REPLACE_CONFIRM) !== expected) return refuse(`--confirm requires TENQ_REPLACE_CONFIRM=REPLACE-OWNER-<old id>-<YYYYMMDD UTC> typed by the operator (expected today: ${expected}).`);
  }

  // Student JSON stores (same data directory as the login database: <data>/database/<db>).
  const dataDir = path.dirname(path.dirname(dbPath));
  const jsonActivity = Object.fromEntries(STUDENT_JSON_STORES.map((f) => [f, jsonRecordCount(path.join(dataDir, f))]).filter(([, n]) => n !== 0));

  const db = new DatabaseSync(dbPath, { readOnly: !opts.confirm });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    for (const t of ['users', 'user_sessions', 'admin_activity_logs']) if (!tables.includes(t)) return refuse(`not a 10Q login database (${t} missing).`);
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    for (const c of ['publicId', 'adminRole', 'credentialStatus', 'credentialStatusReason', 'credentialStatusAt', 'isActive']) if (!cols.includes(c)) return refuse(`users.${c} is missing: not an initialized production login database.`);
    const old = db.prepare('SELECT id, email, role, adminRole, isActive, credentialStatus, publicId FROM users WHERE id = ?').get(oldId);
    if (!old) return refuse(`account ${oldId} does not exist.`);
    if (String(old.email).toLowerCase() !== oldEmail) return refuse(`--old-email does not match account ${oldId}; nothing changed.`);
    if (old.role !== 'ADMIN') return refuse(`account ${oldId} is not an administrator.`);
    if (Number(old.isActive) !== 1) return refuse(`account ${oldId} is already inactive (replaced before?).`);
    const otherActiveAdmins = Number(db.prepare("SELECT count(*) AS n FROM users WHERE role = 'ADMIN' AND isActive = 1 AND id <> ?").get(oldId).n);
    if (otherActiveAdmins > 0) return refuse(`${otherActiveAdmins} other active administrator(s) exist: pre-launch replacement applies only to the sole owner account. Use the audited recovery procedure.`);
    const nonAdmins = Number(db.prepare("SELECT count(*) AS n FROM users WHERE role <> 'ADMIN'").get().n);
    if (db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE').get(newEmail)) return refuse('an account with the new e-mail already exists; nothing changed.');

    // ---- real-activity gate ----------------------------------------------------------------------
    let pg;
    try { pg = await postgresActivity(opts); } catch (e) { return refuse(`activity check failed (${String(e.message).replace(/postgres(ql)?:\/\/[^\s]*/gi, '<url>').slice(0, 160)}); replacement refused.`); }
    const activity = { nonAdministratorAccounts: nonAdmins, postgres: pg.nonEmpty, studentJsonStores: jsonActivity };
    if (nonAdmins > 0 || Object.keys(pg.nonEmpty).length || Object.keys(jsonActivity).length) {
      return refuse(`real activity exists (${JSON.stringify(activity)}): pre-launch replacement is no longer safe. Use the separately audited recovery procedure (deploy/docs/SUPER_ADMIN_BOOTSTRAP.md §5).`);
    }
    const oldAdminActions = Number(db.prepare(`SELECT count(*) AS n FROM admin_activity_logs WHERE userId = ? AND action NOT IN ('OWNER_ADMIN_CREATED_OFFLINE','ADMIN_ROLE_ASSIGNED_OFFLINE','BOOTSTRAP_RECOVERY','CREDENTIAL_STATUS_SET_OFFLINE')`).get(oldId).n);
    const plan = {
      mode: 'PRE_LAUNCH_OWNER_REPLACEMENT',
      replace: { userId: oldId, publicId: old.publicId, previousAdminRole: old.adminRole, effect: 'isActive=0, adminRole=NULL, credentialStatus=COMPROMISED, sessions revoked; row and audit history kept' },
      create: { role: 'ADMIN', adminRole: null, credentialStatus: 'RESET_REQUIRED', usablePassword: false, publicId: '(UUIDv7 assigned at insert)' },
      activityCheck: { postgresTablesChecked: pg.tables, result: 'no student, financial or learning activity' },
      oldAccountAdminActionsAudited: oldAdminActions,
      bootstrapMarker: marker.readMarker(dbPath) ? 'present (kept unchanged as history)' : 'absent',
      operator, ownerApproval: approval, identityVerification: identity,
    };
    if (!opts.confirm) return { ok: true, applied: false, plan };

    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    let newId; let newPublicId; let auditIds;
    try {
      // Re-check inside the write lock.
      if (Number(db.prepare("SELECT count(*) AS n FROM users WHERE role = 'ADMIN' AND isActive = 1 AND id <> ?").get(oldId).n) > 0) throw new Error('another administrator appeared concurrently');
      if (Number(db.prepare("SELECT count(*) AS n FROM users WHERE role <> 'ADMIN'").get().n) > 0) throw new Error('a non-administrator account appeared concurrently');
      db.prepare(`UPDATE users SET isActive = 0, adminRole = NULL, credentialStatus = 'COMPROMISED', credentialStatusReason = ?, credentialStatusAt = ?, updatedAt = ? WHERE id = ?`)
        .run(`REPLACED_BEFORE_LAUNCH: ${reason}`.slice(0, 500), now, now, oldId);
      const revoked = db.prepare('UPDATE user_sessions SET isRevoked = 1 WHERE userId = ? AND isRevoked = 0').run(oldId).changes;
      newPublicId = uuidv7();
      const r = db.prepare(`INSERT INTO users (fullName, email, mobileNumber, passwordHash, role, targetExam, isActive, createdAt, updatedAt, adminRole, credentialStatus, credentialStatusReason, credentialStatusAt, publicId)
                            VALUES (?, ?, NULL, ?, 'ADMIN', NULL, 1, ?, ?, NULL, 'RESET_REQUIRED', ?, ?, ?)`)
        .run(fullName, newEmail, NEUTRALISED_PASSWORD_PREFIX + crypto.randomBytes(24).toString('hex'), now, now, 'Owner-controlled administrator (pre-launch replacement): password must be set from the mailbox', now, newPublicId);
      newId = Number(r.lastInsertRowid);
      const ins = db.prepare(`INSERT INTO admin_activity_logs (userId, action, module, entityId, ipAddress, userAgent, details, timestamp) VALUES (?, ?, 'ROLES', ?, '127.0.0.1', 'CLI:replace-owner-admin', ?, ?)`);
      const a1 = ins.run(oldId, 'OWNER_ADMIN_REPLACED_BEFORE_LAUNCH', String(oldId), JSON.stringify({ replacedUserId: oldId, replacedPublicId: old.publicId, previousAdminRole: old.adminRole, successorUserId: newId, successorPublicId: newPublicId, reason, identityVerification: identity, ownerApproval: approval, operator, sessionsRevoked: revoked, activity }), now);
      const a2 = ins.run(newId, 'OWNER_ADMIN_CREATED_OFFLINE', String(newId), JSON.stringify({ publicId: newPublicId, operator, adminRole: null, credentialStatus: 'RESET_REQUIRED', replacesUserId: oldId, identityVerification: identity, ownerApproval: approval }), now);
      auditIds = [Number(a1.lastInsertRowid), Number(a2.lastInsertRowid)];
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      return refuse(`transaction rolled back: ${e.message}`);
    }
    const record = marker.writeReplacementRecord(dbPath, { at: now, replacedUserId: oldId, replacedPublicId: old.publicId, successorUserId: newId, successorPublicId: newPublicId, operator, ownerApproval: approval, identityVerification: identity, auditLogIds: auditIds });
    return { ok: true, applied: true, plan: { ...plan, successor: { userId: newId, publicId: newPublicId }, record: path.basename(record) } };
  } finally {
    db.close();
  }
}

module.exports = { replaceOwnerAdmin, postgresActivity };

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  replaceOwnerAdmin({ db: a.db, oldUserId: a['old-user-id'], oldEmail: a['old-email'], newEmail: a['new-email'], newFullName: a['new-full-name'], reason: a.reason,
    identityVerification: a['identity-verification'], ownerApproval: a['owner-approval'], operator: a.operator, confirm: !!a.confirm })
    .then((r) => {
      if (!r.ok) { console.error(`[REFUSED] ${r.reason}`); process.exit(2); }
      console.log(r.applied ? '[APPLIED]' : '[DRY RUN — nothing written; re-run with --confirm and TENQ_REPLACE_CONFIRM to apply]');
      console.log(JSON.stringify(r.plan, null, 2));
      if (r.applied) console.log('Next: the new owner requests a reset at /forget-password, sets the password from the e-mail, completes /verifymail, logs in once; then assign-admin-role.js --role SUPER_ADMIN for the successor id.');
    })
    .catch((e) => { console.error(`[ERROR] ${String(e.message).slice(0, 200)}`); process.exit(1); });
}
