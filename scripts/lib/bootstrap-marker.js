// ==============================================================================
// 10Q CHALLENGE — Super Admin bootstrap marker (Phase 4.3, gap G-4)
//
// After the first SUPER_ADMIN is assigned offline, a marker file is written NEXT TO the login
// database (production: /data/database/BOOTSTRAP_COMPLETED.json). Once it exists, the offline
// bootstrap tools refuse a second bootstrap; only an explicit, audited recovery
// (--recovery --incident <ref>) may proceed, and recovery runs are recorded in separate
// BOOTSTRAP_RECOVERY_<timestamp>.json files. The original marker is never rewritten.
// The marker holds no secret: timestamps, the account's integer id and publicId, the operator,
// and audit-row ids. No e-mail address, password, token or hash.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');

const MARKER_NAME = 'BOOTSTRAP_COMPLETED.json';

function markerPath(dbPath) {
  return path.join(path.dirname(path.resolve(dbPath)), MARKER_NAME);
}

function readMarker(dbPath) {
  const p = markerPath(dbPath);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { unreadable: true }; }
}

/** Writes the marker exactly once ('wx'). Returns the path, or throws if it already exists. */
function writeMarker(dbPath, record) {
  const p = markerPath(dbPath);
  fs.writeFileSync(p, JSON.stringify({ kind: 'BOOTSTRAP_COMPLETED', ...record }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return p;
}

/** Recovery runs never touch the original marker; each one gets its own record. */
function writeRecoveryRecord(dbPath, record) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const p = path.join(path.dirname(path.resolve(dbPath)), `BOOTSTRAP_RECOVERY_${stamp}.json`);
  fs.writeFileSync(p, JSON.stringify({ kind: 'BOOTSTRAP_RECOVERY', ...record }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return p;
}

// ---- Phase 4.4: backup / restore -------------------------------------------------------------
// After every identity restore, scripts/backup/tenq-backup.js writes RESTORED_FROM_BACKUP_<id>.json
// next to the restored database. Its presence permanently closes FIRST-TIME bootstrap (an old
// backup taken before the bootstrap must never reopen it) but still allows the audited recovery.
const RESTORE_RECORD_RE = /^RESTORED_FROM_BACKUP_[A-Za-z0-9_-]+\.json$/;

function listRestoreRecords(dbPath) {
  const dir = path.dirname(path.resolve(dbPath));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => RESTORE_RECORD_RE.test(f)).sort();
}

// ---- Phase 4.6: pre-launch owner replacement ---------------------------------------------------
// scripts/replace-owner-admin.js writes BOOTSTRAP_REPLACEMENT_<timestamp>.json next to the database.
// Like a restore record, it closes FIRST-TIME bootstrap (the replacement already created the new
// owner account); the original BOOTSTRAP_COMPLETED.json, if any, is never rewritten or removed.
const REPLACEMENT_RECORD_RE = /^BOOTSTRAP_REPLACEMENT_[A-Za-z0-9_-]+\.json$/;

function listReplacementRecords(dbPath) {
  const dir = path.dirname(path.resolve(dbPath));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => REPLACEMENT_RECORD_RE.test(f)).sort();
}

function writeReplacementRecord(dbPath, record) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const p = path.join(path.dirname(path.resolve(dbPath)), `BOOTSTRAP_REPLACEMENT_${stamp}.json`);
  fs.writeFileSync(p, JSON.stringify({ kind: 'BOOTSTRAP_REPLACEMENT', ...record }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return p;
}

/** Why first-time bootstrap is closed for this database, or null when it is still open. */
function bootstrapClosedReason(dbPath) {
  if (fs.existsSync(markerPath(dbPath))) return 'bootstrap marker present';
  if (listRestoreRecords(dbPath).length) return 'data restored from a backup';
  if (listReplacementRecords(dbPath).length) return 'owner replaced before launch';
  return null;
}

/**
 * Checks the marker against the login database (an open node:sqlite DatabaseSync).
 * absent | corrupt (unreadable / wrong kind / missing fields) | inconsistent (the user, publicId or
 * audit row it names is not in the database) | consistent.
 */
function assessMarker(dbPath, db) {
  const p = markerPath(dbPath);
  if (!fs.existsSync(p)) return { state: 'absent', problems: [] };
  let m;
  try { m = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { state: 'corrupt', problems: ['marker is not valid JSON'] }; }
  const problems = [];
  if (!m || m.kind !== 'BOOTSTRAP_COMPLETED') problems.push('kind is not BOOTSTRAP_COMPLETED');
  if (!Number.isInteger(m && m.userId)) problems.push('userId missing');
  if (!(m && typeof m.at === 'string' && !Number.isNaN(Date.parse(m.at)))) problems.push('at missing');
  if (problems.length) return { state: 'corrupt', problems };
  const u = db.prepare('SELECT id, role, publicId FROM users WHERE id = ?').get(m.userId);
  if (!u) problems.push(`user ${m.userId} named by the marker does not exist`);
  else {
    if (u.role !== 'ADMIN') problems.push(`user ${m.userId} is not an administrator`);
    if (m.publicId && u.publicId !== m.publicId) problems.push(`publicId of user ${m.userId} differs from the marker`);
  }
  if (Number.isInteger(m.auditLogId) && !db.prepare('SELECT 1 FROM admin_activity_logs WHERE id = ?').get(m.auditLogId)) problems.push(`audit row ${m.auditLogId} named by the marker does not exist`);
  return { state: problems.length ? 'inconsistent' : 'consistent', problems };
}

module.exports = { MARKER_NAME, RESTORE_RECORD_RE, REPLACEMENT_RECORD_RE, markerPath, readMarker, writeMarker, writeRecoveryRecord, writeReplacementRecord, listRestoreRecords, listReplacementRecords, bootstrapClosedReason, assessMarker };
