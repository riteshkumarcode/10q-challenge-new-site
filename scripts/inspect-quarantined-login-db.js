#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — read-only investigation of a QUARANTINED login database (Phase 3.1B)
//
//   node scripts/inspect-quarantined-login-db.js [--db <path>] [--reveal]
//   (default --db: frontend/database/10q_auth_dev.db)
//
// The original file is never opened: it is hashed, byte-copied into a fresh OS temp folder, the
// copy is opened with SQLite readOnly, and the original is hashed again (must be identical).
// The copy is deleted afterwards. E-mails are masked unless --reveal is given.
// The file must match a quarantined fingerprint in frontend/lib/identity/identity-policy.json.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const POLICY = require('../frontend/lib/identity/identity-policy.json');

const args = process.argv.slice(2);
const dbArg = args.includes('--db') ? args[args.indexOf('--db') + 1] : path.join(__dirname, '..', 'frontend', 'database', '10q_auth_dev.db');
const reveal = args.includes('--reveal');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const mask = (e) => (reveal || !e ? e : `${String(e).slice(0, 1)}***@${String(e).split('@')[1] || ''}`);

const src = path.resolve(dbArg);
if (!fs.existsSync(src)) { console.error(`[REFUSED] not found: ${src}`); process.exit(2); }
const before = sha(src);
const q = POLICY.quarantinedLoginDatabases.find((d) => d.sha256 === before);
if (!q) { console.error(`[REFUSED] ${src} (sha256 ${before.slice(0, 16)}…) is not a registered quarantined login database.`); process.exit(2); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), '10q-quarantine-inspect-'));
const copy = path.join(dir, 'quarantined-copy.db');
fs.copyFileSync(src, copy);
const db = new DatabaseSync(copy, { readOnly: true });
try {
  const users = db.prepare('SELECT id, fullName, email, role, isActive, createdAt FROM users ORDER BY id').all();
  const seq = (db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get() || {}).seq ?? null;
  console.log(`Quarantined login database: ${q.id} (${q.originalPath})`);
  console.log(`sha256: ${before}`);
  console.log(`users: ${users.length}; sqlite_sequence(users): ${seq}`);
  console.table(users.map((u) => ({ id: u.id, email: mask(u.email), role: u.role, isActive: !!u.isActive, createdAt: u.createdAt })));
  console.log(`sessions: ${db.prepare('SELECT COUNT(*) c FROM user_sessions').get().c}; audit rows: ${db.prepare('SELECT COUNT(*) c FROM admin_activity_logs').get().c}`);
  console.log(`Never merge: ${JSON.stringify(q.neverMerge)}`);
} finally {
  db.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const after = sha(src);
console.log(after === before ? 'Original file byte-identical after inspection.' : 'WARNING: original file changed!');
process.exit(after === before ? 0 : 1);
