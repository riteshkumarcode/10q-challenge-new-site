#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — historical doubt import PLAN (dry run only; R3 / Workstream 6)
//
// Reads a legacy doubts.json (use a BYTE COPY) and, optionally, a BYTE COPY of the auth SQLite DB
// and a JSON export of learning.student_doubts ids, and prints what an import WOULD do.
// It never writes anything, never opens a live database for writing, and never imports.
//
// Ownership is never inferred from the reused integer studentId alone (project rule 4): a doubt is
// only proposed for import when the auth record with that id has the SAME e-mail as the doubt's
// e-mail snapshot. Records of designated test identities (identity-policy.json) are flagged
// TEST_DATA and excluded by default (owner decision pending, 3.1A report item [O]5).
//
// Usage:
//   node scripts/plan-doubt-import.js --json <copy of doubts.json> [--auth-db <copy of auth db>]
//        [--existing-ids <json array of learning.student_doubts ids>] [--policy <identity-policy.json>]
// ==============================================================================
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const jsonPath = opt('--json');
if (!jsonPath) { console.error('Usage: --json <copy of doubts.json> [--auth-db <copy>] [--existing-ids <file>] [--policy <file>]'); process.exit(2); }

const doubts = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
if (!Array.isArray(doubts)) { console.error('doubts.json is not an array'); process.exit(2); }
const existing = new Set(opt('--existing-ids') ? JSON.parse(fs.readFileSync(opt('--existing-ids'), 'utf8')).map(Number) : []);
const policyPath = opt('--policy') || path.join(__dirname, '..', 'frontend', 'lib', 'identity', 'identity-policy.json');
let testIdentities = [];
try {
  const pol = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  const t = pol.testIdentities || pol.designatedTestIdentities || pol.test_identities || [];
  testIdentities = (Array.isArray(t) ? t : [t]).map((x) => ({ id: Number(x.legacySqliteId ?? x.id ?? x.userId), email: String(x.email || '').toLowerCase() }));
} catch { /* policy optional */ }

let users = null;
if (opt('--auth-db')) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(opt('--auth-db'), { readOnly: true });
  users = new Map(db.prepare('SELECT id, email, role FROM users').all().map((u) => [Number(u.id), { email: String(u.email).toLowerCase(), role: u.role }]));
  db.close();
}

const plan = doubts.map((d) => {
  const email = String(d.studentEmail || '').toLowerCase();
  const out = { legacyId: Number(d.id), studentId: Number(d.studentId), emailSnapshot: email ? email.replace(/^(.).*(@.*)$/, '$1***$2') : null, courseId: d.courseId, createdAt: d.createdAt };
  if (existing.has(Number(d.id))) return { ...out, decision: 'SKIP_ALREADY_IN_DB' };
  if (testIdentities.some((t) => t.id === Number(d.studentId) || (t.email && t.email === email))) return { ...out, decision: 'TEST_DATA_EXCLUDED_PENDING_OWNER' };
  if (!users) return { ...out, decision: 'UNVERIFIED_NO_AUTH_COPY' };
  const u = users.get(Number(d.studentId));
  if (!u) return { ...out, decision: 'QUARANTINE_NO_ACCOUNT' };
  if (!email || u.email !== email) return { ...out, decision: 'QUARANTINE_ID_EMAIL_MISMATCH' };
  if (u.role !== 'STUDENT') return { ...out, decision: 'QUARANTINE_NOT_STUDENT' };
  return { ...out, decision: 'WOULD_IMPORT', idempotencyKey: `legacy-json-doubt-${d.id}` };
});

const counts = plan.reduce((m, p) => ((m[p.decision] = (m[p.decision] || 0) + 1), m), {});
console.log(JSON.stringify({ mode: 'DRY_RUN_NO_WRITES', source: path.basename(jsonPath), total: plan.length, counts, plan }, null, 2));
