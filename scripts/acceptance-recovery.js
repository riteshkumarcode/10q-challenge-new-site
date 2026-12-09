#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Acceptance environment recovery (Phase 3.1D). OWNER-RUN ONLY.
//
// The current isolated acceptance environment is NOT trustworthy:
//   * its login DB has a second Super Admin on the real administrator mailbox (admin@10qchallenge.in);
//   * data/test-attempts.json and data/doubts.json were copied from development and are keyed to
//     development user IDs, so any acceptance account that receives one of those integer IDs would
//     inherit another person's learning history;
//   * its commerce DB was copied from a development snapshot (orders / enrolments of dev users).
// This tool never repairs that environment in place. It (1) inventories it read-only, (2) backs it
// up and verifies the backup byte-for-byte, and (3) builds a NEW, clean environment in a separate,
// empty directory, then verifies it. Switching the acceptance server to the new directory is a
// separate, manual owner step (documented in the Phase 3.1D report).
//
//   node scripts/acceptance-recovery.js plan  --source <env dir> --out <new env dir> --plan-file <file.json>
//       read-only: location checks, SHA-256 manifest of the source, account / risk inventory
//   node scripts/acceptance-recovery.js build --source <env dir> --out <new env dir> --backup-dir <dir>
//       --plan-file <file.json> --confirm-source-sha256 <auth db sha256 from the plan> --operator "<name>"
//       refuses if the source changed since the plan; backs it up (verified); builds + verifies
//   node scripts/acceptance-recovery.js verify --env <env dir>
//       verifies an environment built by this tool (login / admin access checks run on a temp copy)
//
// Accounts created (fresh generated passwords, written only to the git-ignored
// <out>/OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json, never printed):
//   test.admin@10qacceptance.local   ADMIN    SUPER_ADMIN  (the ONLY Super Admin)
//   test.faculty@10qacceptance.local FACULTY
//   test.student@10qacceptance.local STUDENT
//   test.student.b@10qacceptance.local STUDENT (second learner, for identity-isolation checks)
// Never: real mailboxes, admin@10qchallenge.in, copied sessions, copied attempts / doubts /
// commerce data. Nothing under --source is ever written; nothing is deleted anywhere.
// Exit codes: 0 ok, 2 refused, 1 verification failure / error.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const REPO = path.resolve(__dirname, '..');
const AUTH_DB_REL = path.join('database', '10q_auth_isolated.db');
const PG_REL = path.join('database', 'pg_commerce_isolated');
const CREDS_FILE = 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json';
const MUTABLE_STUDENT_JSON = ['test-attempts.json', 'doubts.json'];
const SUPER_ADMIN_EMAIL = 'test.admin@10qacceptance.local';
const ACCOUNTS = [
  { key: 'admin', fullName: 'Acceptance Admin Operator', email: SUPER_ADMIN_EMAIL, role: 'ADMIN', prefix: 'Adm', mobileNumber: '9999900001' },
  { key: 'faculty', fullName: 'Acceptance Faculty Mentor', email: 'test.faculty@10qacceptance.local', role: 'FACULTY', prefix: 'Fac', mobileNumber: '9999900002', targetExam: 'BITSAT' },
  { key: 'student', fullName: 'Acceptance Student Candidate', email: 'test.student@10qacceptance.local', role: 'STUDENT', prefix: 'Stu', mobileNumber: '9999900003', targetExam: 'BITSAT' },
  { key: 'studentB', fullName: 'Acceptance Student B', email: 'test.student.b@10qacceptance.local', role: 'STUDENT', prefix: 'StuB', mobileNumber: '9999900004', targetExam: 'BITSAT' },
];

class RefusedError extends Error {}
const refuse = (m) => { throw new RefusedError(m); };
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sha256Text = (t) => crypto.createHash('sha256').update(t).digest('hex');
const within = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; } else out._.push(a);
  }
  return out;
}

/** Sorted relative-path -> sha256 manifest of every file under dir (build caches excluded). */
function manifest(dir) {
  const files = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.next')) walk(p); continue; }
      if (e.isFile()) files[path.relative(dir, p).split(path.sep).join('/')] = sha256File(p);
    }
  })(dir);
  const keys = Object.keys(files).sort();
  const sorted = {}; for (const k of keys) sorted[k] = files[k];
  return { files: sorted, count: keys.length, digest: sha256Text(keys.map((k) => `${sorted[k]}  ${k}`).join('\n')) };
}

// ---------------------------------------------------------------------------------------------
// 1. Location checks
function checkLocations({ source, out, backupDir }) {
  if (!source) refuse('--source <acceptance env dir> is required (there is no default).');
  const src = path.resolve(source);
  if (!fs.existsSync(path.join(src, AUTH_DB_REL))) refuse(`not an acceptance environment: ${path.join(src, AUTH_DB_REL)} is missing.`);
  for (const real of [path.join(REPO, 'database'), path.join(REPO, 'frontend', 'database'), path.join(REPO, 'data'), path.join(REPO, 'frontend', 'data')]) {
    if (within(src, real) || within(real, src)) refuse(`source overlaps a real development store (${real}).`);
  }
  if (fs.existsSync(path.join(src, 'database', '10q_auth_dev.db'))) refuse('source contains a development login DB (10q_auth_dev.db); refusing.');
  const res = { source: src };
  if (out !== undefined) {
    if (!out) refuse('--out <new env dir> is required.');
    const o = path.resolve(out);
    if (within(o, src) || within(src, o)) refuse('--out must not be inside --source (or contain it): the original is never modified.');
    if (within(o, path.join(REPO, 'database')) || within(o, path.join(REPO, 'data')) || /[\\/](\.next|standalone)([\\/]|$)/.test(o)) refuse('--out must not be a development store or build output.');
    if (fs.existsSync(o) && fs.readdirSync(o).length) refuse(`--out ${o} exists and is not empty; this tool never overwrites an environment.`);
    res.out = o;
  }
  if (backupDir !== undefined) {
    if (!backupDir) refuse('--backup-dir <dir> is required.');
    const b = path.resolve(backupDir);
    if (within(b, src) || (res.out && within(b, res.out))) refuse('--backup-dir must be outside --source and --out.');
    res.backupDir = b;
  }
  return res;
}

// ---------------------------------------------------------------------------------------------
// 2. Read-only inventory of the source environment
function inventory(src) {
  const db = new DatabaseSync(path.join(src, AUTH_DB_REL), { readOnly: true });
  let accounts, sessions;
  try {
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    accounts = db.prepare(`SELECT id, email, role, isActive${cols.includes('adminRole') ? ', adminRole' : ''} FROM users ORDER BY id`).all()
      .map((u) => ({ id: Number(u.id), email: u.email, role: u.role, isActive: Number(u.isActive), adminRole: u.adminRole ?? null }));
    sessions = Number(db.prepare('SELECT COUNT(*) AS c FROM user_sessions').get().c);
  } finally { db.close(); }
  const ids = new Set(accounts.map((a) => a.id));
  const mutable = {};
  for (const f of MUTABLE_STUDENT_JSON) {
    const p = path.join(src, 'data', f);
    if (!fs.existsSync(p)) { mutable[f] = { present: false }; continue; }
    let arr = []; try { const j = JSON.parse(fs.readFileSync(p, 'utf8')); arr = Array.isArray(j) ? j : []; } catch {}
    const byUser = {};
    for (const r of arr) { const k = String(r.userId ?? r.studentId ?? 'unknown'); byUser[k] = (byUser[k] || 0) + 1; }
    mutable[f] = { present: true, records: arr.length, byUser, keyedToIdsNotInThisDb: Object.keys(byUser).filter((k) => !ids.has(Number(k))) };
  }
  const supers = accounts.filter((a) => a.adminRole === 'SUPER_ADMIN');
  const risks = [];
  for (const s of supers) if (s.email !== SUPER_ADMIN_EMAIL) risks.push(`Super Admin on a non-acceptance mailbox: id ${s.id} (${s.email})`);
  for (const a of accounts) if (!/@10qacceptance\.local$/i.test(a.email)) risks.push(`account outside @10qacceptance.local: id ${a.id} (${a.email}, ${a.role})`);
  for (const [f, m] of Object.entries(mutable)) if (m.present && m.records) risks.push(`${f}: ${m.records} records keyed to user IDs ${Object.keys(m.byUser).join(', ')} (inheritance risk for any account receiving those IDs)`);
  if (fs.existsSync(path.join(src, PG_REL))) risks.push('commerce DB present (copied from a development snapshot by the previous setup); the clean build starts an empty one');
  return { accounts, sessions, superAdmins: supers.map((s) => ({ id: s.id, email: s.email })), mutable, risks };
}

function plan(a) {
  const loc = checkLocations({ source: a.source, out: a.out });
  const authDbSha256 = sha256File(path.join(loc.source, AUTH_DB_REL));
  const m = manifest(loc.source);
  const inv = inventory(loc.source);
  const p = {
    kind: '10q-acceptance-recovery-plan', createdAt: new Date().toISOString(),
    source: loc.source, out: loc.out, authDbSha256, sourceManifestDigest: m.digest, sourceFileCount: m.count,
    inventory: inv,
    willCreate: ACCOUNTS.map(({ email, role }) => ({ email, role, adminRole: email === SUPER_ADMIN_EMAIL ? 'SUPER_ADMIN' : null })),
    contentFrom: path.join(REPO, 'data'),
    emptyStores: [...MUTABLE_STUDENT_JSON.map((f) => `data/${f}`), 'storage/doubt_attachments/', `${PG_REL.split(path.sep).join('/')}/ (fresh)`],
  };
  if (a['plan-file']) {
    const pf = path.resolve(a['plan-file']);
    if (within(pf, loc.source)) refuse('--plan-file must be outside --source.');
    fs.mkdirSync(path.dirname(pf), { recursive: true });
    fs.writeFileSync(pf, JSON.stringify(p, null, 2));
  }
  return p;
}

// ---------------------------------------------------------------------------------------------
// 3. Backup (verified)
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name.startsWith('.next')) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d); else if (e.isFile()) fs.copyFileSync(s, d);
  }
}
function backup(src, backupDir, expected) {
  const dest = path.join(backupDir, `acceptance-env-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  if (fs.existsSync(dest)) refuse(`backup target already exists: ${dest}`);
  copyTree(src, dest);
  const m = manifest(dest);
  if (m.digest !== expected.digest) throw new Error('backup verification FAILED: backup manifest differs from the source');
  fs.writeFileSync(path.join(dest, 'MANIFEST.sha256'), Object.entries(m.files).map(([k, v]) => `${v}  ${k}`).join('\n') + '\n');
  return { path: dest, manifestDigest: m.digest, files: m.count, authDbSha256: sha256File(path.join(dest, AUTH_DB_REL)) };
}

// ---------------------------------------------------------------------------------------------
// 4. Clean build
function runChild(mode, env) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'lib', 'acceptance-env-child.js'), mode], {
    env: { ...cleanEnv(), ...env }, encoding: 'utf8', timeout: 300000,
  });
  if (r.status !== 0) throw new Error(`${mode} step failed (exit ${r.status}): ${(r.stderr || '').split('\n').filter(Boolean).slice(-5).join(' | ')}`);
  const line = (r.stdout || '').split('\n').reverse().find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`${mode} step produced no result`);
  return JSON.parse(line.slice(7));
}
function cleanEnv() {
  const e = { ...process.env };
  for (const k of ['DATABASE_URL', 'DATA_STORE_DIR', 'CONTENT_DATA_STORE_DIR', 'TEST_SQLITE_PATH', 'TEST_PGLITE_DIR', 'TEST_ENV_ROOT', 'TEST_DATABASE_MODE']) delete e[k];
  e.NODE_ENV = 'test';
  return e;
}
function envVarsFor(root) {
  return {
    TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: root,
    TEST_SQLITE_PATH: path.join(root, AUTH_DB_REL), TEST_PGLITE_DIR: path.join(root, PG_REL),
    DATA_STORE_DIR: root, JWT_SECRET: 'acceptance-recovery-' + crypto.randomBytes(24).toString('hex'),
  };
}

function buildClean(out, contentFrom) {
  fs.mkdirSync(path.join(out, 'data'), { recursive: true });
  fs.mkdirSync(path.join(out, 'database'), { recursive: true });
  fs.mkdirSync(path.join(out, 'storage', 'documents'), { recursive: true });
  fs.mkdirSync(path.join(out, 'storage', 'doubt_attachments'), { recursive: true });
  // Content (build input) is copied; student-generated stores start EMPTY.
  const copied = [];
  for (const f of fs.readdirSync(contentFrom).filter((x) => x.endsWith('.json'))) {
    if (MUTABLE_STUDENT_JSON.includes(f)) continue;
    fs.copyFileSync(path.join(contentFrom, f), path.join(out, 'data', f));
    copied.push(f);
  }
  for (const f of MUTABLE_STUDENT_JSON) fs.writeFileSync(path.join(out, 'data', f), '[]\n');
  const docs = path.join(REPO, 'storage', 'documents');
  if (fs.existsSync(docs)) for (const f of fs.readdirSync(docs)) if (/\.pdf$/i.test(f)) fs.copyFileSync(path.join(docs, f), path.join(out, 'storage', 'documents', f));

  // Fresh credentials (never printed).
  const { generateTestPassword } = require('./lib/test-credentials');
  const creds = {};
  for (const a of ACCOUNTS) creds[a.key] = { email: a.email, role: a.role, password: generateTestPassword(a.prefix) };
  fs.writeFileSync(path.join(out, CREDS_FILE), JSON.stringify({ generatedAt: new Date().toISOString(), generatedBy: 'acceptance-recovery.js', accounts: creds }, null, 2), { mode: 0o600 });

  // Schema via the application's own initialisation, accounts, single Super Admin, fresh commerce DB.
  const r = runChild('init', { ...envVarsFor(out), P31D_ACCOUNTS: JSON.stringify(ACCOUNTS), P31D_CREDS: path.join(out, CREDS_FILE), P31D_SUPER_ADMIN: SUPER_ADMIN_EMAIL });
  return { contentCopied: copied.length, ...r };
}

// ---------------------------------------------------------------------------------------------
// 5. Verification
function verify(envDir) {
  const root = path.resolve(envDir);
  const checks = [];
  const ok = (name, pass, detail) => checks.push({ name, pass: !!pass, detail });
  const dbFile = path.join(root, AUTH_DB_REL);
  const db = new DatabaseSync(dbFile, { readOnly: true });
  let users;
  try {
    users = db.prepare('SELECT * FROM users ORDER BY id').all().map((u) => ({ ...u, adminRole: u.adminRole ?? null, credentialStatus: u.credentialStatus ?? null }));
    ok('only the intended accounts exist', users.length === ACCOUNTS.length && ACCOUNTS.every((a) => users.some((u) => u.email === a.email && u.role === a.role)), users.map((u) => u.email).join(', '));
    const supers = users.filter((u) => u.adminRole === 'SUPER_ADMIN');
    ok(`exactly one SUPER_ADMIN, and it is ${SUPER_ADMIN_EMAIL}`, supers.length === 1 && supers[0].email === SUPER_ADMIN_EMAIL, supers.map((u) => u.email).join(', '));
    ok('no other account holds any admin role', users.filter((u) => u.email !== SUPER_ADMIN_EMAIL).every((u) => u.adminRole === null));
    ok('no real or development mailbox (only @10qacceptance.local)', users.every((u) => /@10qacceptance\.local$/i.test(u.email)));
    ok('all accounts active, no credential flag', users.every((u) => Number(u.isActive) === 1 && !u.credentialStatus));
    ok('no sessions carried over', Number(db.prepare('SELECT COUNT(*) AS c FROM user_sessions').get().c) === 0);
  } finally { db.close(); }
  for (const f of MUTABLE_STUDENT_JSON) {
    let arr = null; try { arr = JSON.parse(fs.readFileSync(path.join(root, 'data', f), 'utf8')); } catch {}
    ok(`data/${f} is empty (no inherited history)`, Array.isArray(arr) && arr.length === 0);
  }
  ok('storage/doubt_attachments is empty', fs.existsSync(path.join(root, 'storage', 'doubt_attachments')) && fs.readdirSync(path.join(root, 'storage', 'doubt_attachments')).length === 0);
  // No JSON store references any account ID as a learner.
  const ids = new Set(users.map((u) => String(u.id)));
  const refs = [];
  for (const f of fs.readdirSync(path.join(root, 'data')).filter((x) => x.endsWith('.json'))) {
    let j; try { j = JSON.parse(fs.readFileSync(path.join(root, 'data', f), 'utf8')); } catch { continue; }
    (function walk(v) {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === 'object') {
        for (const k of ['userId', 'studentId', 'user_id', 'student_id']) if (v[k] !== undefined && ids.has(String(v[k]))) refs.push(`${f}:${k}=${v[k]}`);
        Object.values(v).forEach(walk);
      }
    })(j);
  }
  ok('no JSON store attributes records to any acceptance account', refs.length === 0, refs.slice(0, 5).join(', '));

  // Live checks on a TEMP COPY (the delivered environment keeps zero sessions).
  const hasCreds = fs.existsSync(path.join(root, CREDS_FILE));
  ok('operator credentials file present (git-ignored)', hasCreds);
  if (!hasCreds) return { ok: false, checks };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p31d-accept-verify-'));
  try {
    copyTree(root, tmp);
    const live = runChild('verify', { ...envVarsFor(tmp), P31D_CREDS: path.join(tmp, CREDS_FILE), P31D_SUPER_ADMIN: SUPER_ADMIN_EMAIL });
    for (const c of live.checks) checks.push(c);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true }); // the temp copy only (path from mkdtemp)
  }
  return { ok: checks.every((c) => c.pass), checks };
}

// ---------------------------------------------------------------------------------------------
function build(a) {
  const loc = checkLocations({ source: a.source, out: a.out, backupDir: a['backup-dir'] });
  if (!a.operator || String(a.operator).trim().length < 2) refuse('--operator "<name>" is required.');
  if (!a['plan-file'] || !fs.existsSync(a['plan-file'])) refuse('--plan-file from a previous `plan` run is required.');
  const p = JSON.parse(fs.readFileSync(a['plan-file'], 'utf8'));
  if (p.kind !== '10q-acceptance-recovery-plan' || path.resolve(p.source) !== loc.source || path.resolve(p.out) !== loc.out) refuse('plan file does not match --source / --out.');
  const nowSha = sha256File(path.join(loc.source, AUTH_DB_REL));
  if (a['confirm-source-sha256'] !== p.authDbSha256) refuse('--confirm-source-sha256 does not equal the auth DB SHA-256 recorded in the plan.');
  if (nowSha !== p.authDbSha256) refuse('the source auth DB changed since the plan; run plan again.');
  const before = manifest(loc.source);
  if (before.digest !== p.sourceManifestDigest) refuse('the source environment changed since the plan; run plan again.');

  const bk = backup(loc.source, loc.backupDir, before);
  const built = buildClean(loc.out, path.join(REPO, 'data'));
  const v = verify(loc.out);
  const after = manifest(loc.source);
  const report = {
    kind: '10q-acceptance-recovery-result', at: new Date().toISOString(), operator: String(a.operator).trim(),
    source: { path: loc.source, authDbSha256: nowSha, manifestDigest: before.digest, unchangedAfterRun: after.digest === before.digest },
    backup: bk, out: loc.out, built: { contentFilesCopied: built.contentCopied, accounts: built.accounts, commerceTables: built.commerceTables },
    verification: v,
  };
  fs.writeFileSync(path.join(loc.out, 'RECOVERY_REPORT.json'), JSON.stringify(report, null, 2));
  if (!report.source.unchangedAfterRun) throw new Error('the source environment changed during the run');
  return report;
}

function main(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  const cmd = a._[0] || 'plan';
  try {
    if (cmd === 'plan') {
      const p = plan(a);
      console.log(`[PLAN — read-only, nothing written${a['plan-file'] ? ' except the plan file' : ''}]`);
      console.log(JSON.stringify({ source: p.source, out: p.out, authDbSha256: p.authDbSha256, sourceFiles: p.sourceFileCount, accounts: p.inventory.accounts.length, superAdmins: p.inventory.superAdmins, risks: p.inventory.risks, willCreate: p.willCreate }, null, 2));
      return 0;
    }
    if (cmd === 'build') {
      const r = build(a);
      console.log(`[BUILT] ${r.out}  verification: ${r.verification.ok ? 'PASS' : 'FAIL'}`);
      for (const c of r.verification.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.name}`);
      return r.verification.ok ? 0 : 1;
    }
    if (cmd === 'verify') {
      if (!a.env) refuse('--env <dir> is required.');
      const v = verify(a.env);
      for (const c of v.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.name}${!c.pass && c.detail ? ` (${c.detail})` : ''}`);
      return v.ok ? 0 : 1;
    }
    refuse(`unknown command ${cmd} (plan | build | verify)`);
  } catch (e) {
    if (e instanceof RefusedError) { console.error(`[REFUSED] ${e.message}`); return 2; }
    console.error(`[ERROR] ${e.message}`);
    return 1;
  }
}

module.exports = { main, plan, build, verify, checkLocations, inventory, manifest, ACCOUNTS, SUPER_ADMIN_EMAIL, RefusedError };
if (require.main === module) process.exit(main());
