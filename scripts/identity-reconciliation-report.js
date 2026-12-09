#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.1A identity reconciliation analysis (READ-ONLY, byte copies only).
//
//   node scripts/identity-reconciliation-report.js [--out <file.json>] [--reveal]
//
// * Every source (login databases, snapshots, JSON stores, PGlite directories) is first byte-copied
//   into a fresh OS temp folder; only the copies are opened. Each source is hashed before and
//   after; the run fails if any source changed.
// * Nothing is mapped, merged or written: the output is a classification + mapping PROPOSAL.
// * E-mails are masked (a***@domain) unless --reveal is given (owner-only, local use).
// Refuses when DATABASE_URL is set or NODE_ENV=production.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const R = require('./lib/identity-reconciliation');

const repo = path.resolve(__dirname, '..');
const fe = path.join(repo, 'frontend');
const args = process.argv.slice(2);
const reveal = args.includes('--reveal');
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
if ((process.env.DATABASE_URL || '').trim()) { console.error('[REFUSED] DATABASE_URL is set.'); process.exit(2); }
if (process.env.NODE_ENV === 'production') { console.error('[REFUSED] NODE_ENV=production.'); process.exit(2); }

const mask = (e) => {
  if (!e) return e;
  if (reveal) return e;
  const [l, d] = String(e).split('@');
  return `${(l || '').slice(0, 1)}***@${d || ''}`;
};
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function hashTree(dir) {
  const h = crypto.createHash('sha256');
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else h.update(path.relative(dir, p)).update(fs.readFileSync(p));
    }
  })(dir);
  return h.digest('hex');
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), '10q-idrec-'));
const sourceHashes = [];
function copyFile(rel) {
  const src = path.join(repo, rel);
  if (!fs.existsSync(src)) return null;
  const before = sha(src);
  const dst = path.join(work, rel.replace(/[\\/:]/g, '__'));
  fs.copyFileSync(src, dst);
  for (const sfx of ['-wal', '-shm']) if (fs.existsSync(src + sfx)) fs.copyFileSync(src + sfx, dst + sfx);
  sourceHashes.push({ rel, before, kind: 'file' });
  return dst;
}
function copyDir(rel) {
  const src = path.join(repo, rel);
  if (!fs.existsSync(path.join(src, 'PG_VERSION'))) return null;
  const before = hashTree(src);
  const dst = path.join(work, rel.replace(/[\\/:]/g, '__'));
  fs.cpSync(src, dst, { recursive: true });
  sourceHashes.push({ rel, before, kind: 'dir' });
  return dst;
}

// ---- 1. Login databases and snapshots ----------------------------------------------------
const AUTH_SOURCES = [
  { key: 'root', rel: 'database/10q_auth_dev.db', label: 'Recovered login DB (repo root)' },
  { key: 'fe', rel: 'frontend/database/10q_auth_dev.db', label: 'Frontend login DB' },
  { key: 'snap_1118', rel: 'backups/pre-phase42-commerce-backup/database/10q_auth_dev.db', label: 'Snapshot 2026-11-18 (pre-phase42)' },
  { key: 'snap_1122a', rel: 'backups/pre_restoration_safety_backup_20261122_1215/sqlite/10q_auth_dev.db', label: 'Snapshot 2026-11-22 12:15 (pre-restoration)' },
  { key: 'snap_1122b', rel: 'backups/release_backup_phase2_1_7_20261122_1220/sqlite/10q_auth_dev.db', label: 'Snapshot 2026-11-22 12:20 (release phase2.1.7)' },
  { key: 'snap_1122c', rel: 'backups/pre_phase3_safety_backup_20261122_1232/database/10q_auth_dev.db', label: 'Snapshot 2026-11-22 12:32 (pre-phase3)' },
  { key: 'snap_head', rel: 'scratch/head_auth.db', label: 'scratch/head_auth.db (2026-11-22)' },
  { key: 'snap_1125', rel: 'backups/pre_p0_backup_20261125/database/10q_auth_dev.db', label: 'Snapshot 2026-11-25 (pre-P0)' },
  { key: 'snap_1204', rel: 'backups/incident_evidence_legacy_suite_20261204/pollution-state/database/10q_auth_dev.db', label: 'Incident evidence 2026-12-04 (pollution state)' },
  { key: 'isolated', rel: 'isolated_acceptance_env/database/10q_auth_isolated.db', label: 'Isolated acceptance env' },
];

function loadAuth(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    const users = db.prepare('SELECT * FROM users ORDER BY id').all().map((u) => ({ ...u, adminRole: cols.includes('adminRole') ? u.adminRole : undefined }));
    const seq = (db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get() || {}).seq ?? null;
    const sess = {};
    for (const r of db.prepare('SELECT userId, COUNT(*) n, MAX(createdAt) last FROM user_sessions GROUP BY userId').all()) sess[r.userId] = { n: Number(r.n), last: r.last };
    const logs = {};
    for (const r of db.prepare('SELECT userId, COUNT(*) n, MAX(timestamp) last FROM admin_activity_logs GROUP BY userId').all()) logs[r.userId] = { n: Number(r.n), last: r.last };
    return { cols, users, seq, sess, logs, hasAdminRole: cols.includes('adminRole') };
  } finally { db.close(); }
}

const auth = {};
for (const s of AUTH_SOURCES) {
  const c = copyFile(s.rel);
  if (!c) { auth[s.key] = { ...s, missing: true }; continue; }
  const sha256 = sourceHashes[sourceHashes.length - 1].before;
  try { auth[s.key] = { ...s, sha256, ...loadAuth(c) }; }
  catch (e) { auth[s.key] = { ...s, sha256, missing: true, unreadable: String(e.message || e) }; }
}
const byId = (k) => new Map((auth[k].users || []).map((u) => [u.id, u]));
const byEmail = (k) => new Map((auth[k].users || []).map((u) => [String(u.email).toLowerCase(), u]));
const root = byId('root');
const snapKeys = AUTH_SOURCES.map((s) => s.key).filter((k) => k !== 'root' && k !== 'isolated' && !auth[k].missing);

// ---- 2. Root vs frontend, by ID and by e-mail ---------------------------------------------
const pub = (u) => u && ({ id: u.id, email: mask(u.email), fullName: u.fullName, role: u.role, adminRole: u.adminRole, isActive: !!u.isActive, createdAt: u.createdAt });
const rootVsFe = { byId: [], byEmail: [], onlyInFe: [], onlyInRoot: (auth.root.users || []).length };
const feId = byId('fe');
for (const [id, f] of feId) {
  const r = root.get(id);
  rootVsFe.byId.push({ id, root: pub(r), fe: pub(f), ...R.classifyAccounts(r, f) });
  const re = byEmail('root').get(String(f.email).toLowerCase());
  rootVsFe.byEmail.push({ email: mask(f.email), rootId: re ? re.id : null, feId: id, ...(re ? R.classifyAccounts(re, f) : { status: 'SOURCE_MISSING', reason: 'e-mail not present in the recovered login DB' }) });
  if (!r && !re) rootVsFe.onlyInFe.push(pub(f));
}

// ---- 3. Per-ID lineage across snapshots (recreated / re-assigned IDs) ---------------------
const lineage = {};
const allIds = new Set();
for (const k of ['root', ...snapKeys]) for (const u of auth[k].users || []) allIds.add(u.id);
for (const id of [...allIds].sort((a, b) => a - b)) {
  const r = root.get(id);
  const rows = snapKeys.map((k) => {
    const u = byId(k).get(id);
    return { source: k, present: !!u, status: r && u ? R.classifyAccounts(u, r).status : (u ? 'SOURCE_MISSING' : null), email: u ? mask(u.email) : null, role: u ? u.role : null };
  });
  lineage[id] = { rootPresent: !!r, rows };
}
const idConflicts = Object.entries(lineage)
  .filter(([, v]) => v.rows.some((x) => x.present && x.status && x.status !== 'CONFIRMED_MATCH'))
  .map(([id, v]) => ({ id: Number(id), root: v.rootPresent ? pub(root.get(Number(id))) : null, conflicts: v.rows.filter((x) => x.present && x.status !== 'CONFIRMED_MATCH') }));

// E-mails that appear under different IDs in different snapshots (re-created accounts).
const emailIds = {};
for (const k of ['root', ...snapKeys]) for (const u of auth[k].users || []) {
  const e = String(u.email).toLowerCase();
  (emailIds[e] = emailIds[e] || new Set()).add(u.id);
}
const recreated = Object.entries(emailIds).filter(([, s]) => s.size > 1).map(([e, s]) => ({ email: mask(e), ids: [...s].sort((a, b) => a - b) }));

// Shared names / mobiles / password hashes inside the recovered DB.
const groupBy = (arr, f) => arr.reduce((m, x) => { const k = f(x); if (k) (m[k] = m[k] || []).push(x.id); return m; }, {});
const rootUsers = auth.root.users || [];
const shared = {
  names: Object.entries(groupBy(rootUsers, (u) => String(u.fullName || '').trim().toLowerCase())).filter(([, v]) => v.length > 1).map(([k, v]) => ({ name: k, ids: v })),
  mobiles: Object.entries(groupBy(rootUsers, (u) => String(u.mobileNumber || '').replace(/\D/g, '').slice(-10) || null)).filter(([, v]) => v.length > 1).map(([, v]) => ({ ids: v })),
  passwordHashes: Object.entries(groupBy(rootUsers, (u) => u.passwordHash)).filter(([, v]) => v.length > 1).map(([, v]) => ({ ids: v })),
  duplicateEmails: Object.entries(groupBy(rootUsers, (u) => String(u.email).toLowerCase())).filter(([, v]) => v.length > 1).map(([k, v]) => ({ email: mask(k), ids: v })),
};

// ---- 4. Historical ownership records ------------------------------------------------------
const history = [];
const histFor = (id) => snapKeys.map((k) => ({ source: k, account: byId(k).get(id) || null }));
for (const [rel, kind] of [['data/test-attempts.json', 'test_attempt'], ['frontend/data/test-attempts.json', 'test_attempt (frontend copy)'], ['data/doubts.json', 'doubt (JSON)'], ['frontend/data/doubts.json', 'doubt (JSON, frontend copy)']]) {
  const c = copyFile(rel);
  if (!c) continue;
  const raw = JSON.parse(fs.readFileSync(c, 'utf8'));
  const arr = Array.isArray(raw) ? raw : (raw.attempts || raw.doubts || Object.values(raw));
  for (const x of arr) {
    const rec = { ownerId: Number(x.studentId), snapshotEmail: x.studentEmail, snapshotName: x.studentName, createdAt: x.createdAt || x.startedAt };
    const vsRoot = R.classifyHistoricalRecord(rec, root.get(rec.ownerId) || null, histFor(rec.ownerId));
    const vsFe = R.classifyHistoricalRecord(rec, feId.get(rec.ownerId) || null, []);
    history.push({ source: rel, kind, recordId: x.id, ownerId: rec.ownerId, snapshotEmail: mask(rec.snapshotEmail), createdAt: rec.createdAt, vsRecoveredDb: vsRoot, vsFrontendDb: vsFe });
  }
}

async function pgRecords(rel, pairKey) {
  const c = copyDir(rel);
  if (!c) return [];
  const { pathToFileURL } = require('url');
  const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite', { paths: [fe] })).href);
  const db = new PGlite(c); await db.waitReady;
  const out = [];
  try {
    const cols = (await db.query(`SELECT table_schema s, table_name t, column_name c FROM information_schema.columns WHERE table_schema IN ('commerce','learning') AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema IN ('commerce','learning'))`)).rows;
    const tables = {};
    for (const r of cols) (tables[`${r.s}.${r.t}`] = tables[`${r.s}.${r.t}`] || []).push(r.c);
    for (const [t, cs] of Object.entries(tables)) {
      const owner = cs.find((x) => x === 'user_id') || cs.find((x) => x === 'student_id');
      if (!owner) continue;
      const emailCol = cs.find((x) => /email/.test(x));
      const created = cs.find((x) => x === 'created_at');
      const idc = cs.includes('id') ? 'id' : cs[0];
      const rows = (await db.query(`SELECT ${idc}::text AS rid, ${owner}::text AS owner${emailCol ? `, ${emailCol}::text AS email` : ''}${created ? `, ${created}::text AS created` : ''} FROM ${t}`)).rows;
      const acct = pairKey === 'root' ? root : feId;
      for (const r of rows) {
        const rec = { ownerId: Number(r.owner), snapshotEmail: r.email || null, createdAt: r.created || null };
        out.push({ source: rel, kind: t, recordId: r.rid, ownerId: rec.ownerId, snapshotEmail: mask(rec.snapshotEmail), createdAt: rec.createdAt,
          vsPairedDb: R.classifyHistoricalRecord(rec, acct.get(rec.ownerId) || null, pairKey === 'root' ? histFor(rec.ownerId) : []) });
      }
    }
  } finally { await db.close(); }
  return out;
}

// ---- 5. Admin roster ----------------------------------------------------------------------
function adminRoster() {
  return rootUsers.filter((u) => u.role === 'ADMIN').map((u) => ({
    id: u.id, email: mask(u.email), domain: String(u.email).split('@')[1], fullName: u.fullName,
    role: u.role, adminRole: u.adminRole === undefined ? '(no column)' : u.adminRole, isActive: !!u.isActive,
    createdAt: u.createdAt, updatedAt: u.updatedAt,
    sessions: (auth.root.sess[u.id] || { n: 0 }).n, lastSession: (auth.root.sess[u.id] || {}).last || null,
    adminLogs: (auth.root.logs[u.id] || { n: 0 }).n, lastAdminLog: (auth.root.logs[u.id] || {}).last || null,
    lineage: lineage[u.id] ? lineage[u.id].rows.filter((x) => x.present).map((x) => `${x.source}:${x.status}`) : [],
  }));
}

(async () => {
  const pg = [...await pgRecords('database/pg_commerce_dev', 'root'), ...await pgRecords('frontend/database/pg_commerce_dev', 'fe')];

  // Verify sources unchanged.
  const changed = sourceHashes.filter((s) => (s.kind === 'dir' ? hashTree(path.join(repo, s.rel)) : sha(path.join(repo, s.rel))) !== s.before).map((s) => s.rel);

  const report = {
    generatedAt: new Date().toISOString(), masked: !reveal,
    sources: AUTH_SOURCES.map((s) => ({ key: s.key, label: s.label, rel: s.rel, missing: !!auth[s.key].missing, unreadable: auth[s.key].unreadable || null, sha256: auth[s.key].sha256 || null,
      users: (auth[s.key].users || []).length, admins: (auth[s.key].users || []).filter((u) => u.role === 'ADMIN').length,
      students: (auth[s.key].users || []).filter((u) => u.role === 'STUDENT').length, faculty: (auth[s.key].users || []).filter((u) => u.role === 'FACULTY').length,
      sqliteSequence: auth[s.key].seq ?? null, hasAdminRoleColumn: !!auth[s.key].hasAdminRole,
      minId: Math.min(...(auth[s.key].users || [{ id: NaN }]).map((u) => u.id)), maxId: Math.max(...(auth[s.key].users || [{ id: NaN }]).map((u) => u.id)) })),
    rootVsFe, idConflicts, recreated, shared,
    rootIdRoles: rootUsers.filter((u) => u.id <= 45).map((u) => ({ id: u.id, role: u.role })),
    history, pg, adminRoster: adminRoster(),
    summary: {
      historyByStatus: [...history.map((h) => h.vsRecoveredDb.status), ...pg.map((p) => p.vsPairedDb.status)].reduce((m, s) => ((m[s] = (m[s] || 0) + 1), m), {}),
    },
    sourcesUnchanged: changed.length === 0, changedSources: changed,
  };
  const json = JSON.stringify(report, null, 2);
  if (outFile) fs.writeFileSync(outFile, json); else console.log(json);
  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  console.error(`[identity-reconciliation] sources copied: ${sourceHashes.length}; sources unchanged: ${changed.length === 0}`);
  process.exit(changed.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack); process.exit(1); });
