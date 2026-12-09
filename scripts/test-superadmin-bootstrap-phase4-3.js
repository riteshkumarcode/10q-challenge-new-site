#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.3 Super Admin bootstrap hardening tests (gaps G-1 … G-6).
//
// Every database here is a disposable SQLite file created from scratch in a fresh OS-temp
// directory, by the application's own schema routine (lib/auth/database.ts) plus the owner-run
// lms_01 migration (scripts/migrate-auth-lms.js). The real login databases are only fingerprinted
// (before/after); the suite fails if any of them changes. No e-mail is sent (no provider set).
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const repo = path.resolve(__dirname, '..');
const frontendDir = path.join(repo, 'frontend');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

for (const k of Object.keys(process.env)) if (/^(DATABASE_URL|DATA_STORE_DIR|EMAIL_|SMTP_|RESEND|SENDGRID|SETUP_ADMIN_SECRET)/.test(k)) delete process.env[k];
if (process.env.NODE_ENV === 'production') { console.error('refusing: NODE_ENV=production'); process.exit(2); }

const PROTECTED = [path.join(repo, 'database', '10q_auth_dev.db'), path.join(repo, 'frontend', 'database', '10q_auth_dev.db')].filter((p) => fs.existsSync(p));
const before = PROTECTED.map(sha);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'p43-bootstrap-'));
Object.assign(process.env, { TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: T, NODE_ENV: 'test', JWT_SECRET: 'p43-' + crypto.randomBytes(24).toString('hex') });

const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));

const { createOwnerAdmin } = require('./create-owner-admin');
const { assignAdminRole, scriptsContainRetiredPasswords } = require('./assign-admin-role');
const { setCredentialStatus } = require('./set-credential-status');
const { removeAdminRole } = require('./remove-admin-role');
const marker = require('./lib/bootstrap-marker');
const { isUuidV7 } = require('./lib/uuidv7');

let passed = 0; let failed = 0;
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

let dbMod; let PR;
/** Creates a brand-new auth store with the application schema; optionally applies lms_01. */
async function freshStore(name, { lms01 = true } = {}) {
  const dir = path.join(T, name, 'database');
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'auth-synthetic.db'); // the dev filename is refused by db-guard in test mode
  dbMod.closeSqliteDb();
  process.env.TEST_SQLITE_PATH = dbPath;
  dbMod.AuthDb.countAdmins(); // opens -> creates the schema
  dbMod.closeSqliteDb();
  { const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); }
  if (lms01) {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'migrate-auth-lms.js'), '--db', dbPath, '--apply', '--backup-dir', path.join(T, name, 'bk')], { encoding: 'utf8' });
    assert(r.status === 0, `migrate-auth-lms failed: ${r.stderr || r.stdout}`);
    const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close();
  }
  for (const s of ['-wal', '-shm']) if (fs.existsSync(dbPath + s)) fs.rmSync(dbPath + s);
  return dbPath;
}
const q = (dbPath, sql, ...a) => { const d = new DatabaseSync(dbPath, { readOnly: true }); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const withApp = (dbPath, fn) => { dbMod.closeSqliteDb(); process.env.TEST_SQLITE_PATH = dbPath; try { return fn(); } finally { dbMod.closeSqliteDb(); const d = new DatabaseSync(dbPath); d.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;'); d.close(); for (const s of ['-wal', '-shm']) if (fs.existsSync(dbPath + s)) fs.rmSync(dbPath + s); } };

const OWNER = 'owner.p43@test.invalid';
const base = { fullName: 'Owner P43', operator: 'P43 Test', allowTestDomain: true };

(async () => {
  dbMod = await load('lib/auth/database.ts');
  PR = await load('lib/auth/password-reset.ts');

  console.log('\n1. G-1 permanent identity at creation');
  const noLms = await freshStore('no-lms', { lms01: false });
  await test('refuses when users.publicId is missing (lms_01 not applied)', async () => {
    const h = sha(noLms);
    const r = createOwnerAdmin({ db: noLms, email: OWNER, ...base, confirm: true });
    assert(r.refused && /publicId is missing/.test(r.reason), r.reason);
    assert(sha(noLms) === h, 'database changed');
  });

  const S = await freshStore('main');
  let owner;
  await test('dry run writes nothing', async () => {
    const h = sha(S);
    const r = createOwnerAdmin({ db: S, email: OWNER, ...base });
    assert(r.ok && !r.applied && r.plan.mode === 'FIRST_ADMIN', r.reason);
    assert(sha(S) === h);
  });
  await test('creates exactly one role-less admin with a UUIDv7 publicId, RESET_REQUIRED and an audit row', async () => {
    const r = createOwnerAdmin({ db: S, email: OWNER, ...base, confirm: true });
    assert(r.ok && r.applied, r.reason);
    owner = r.plan;
    const [u] = q(S, 'SELECT * FROM users WHERE id = ?', owner.id);
    assert(isUuidV7(u.publicId) && u.publicId === owner.publicId, 'publicId');
    assert(u.role === 'ADMIN' && u.adminRole === null && u.credentialStatus === 'RESET_REQUIRED', 'state');
    assert(String(u.passwordHash).startsWith('CREDENTIAL_REVOKED$'), 'usable password');
    assert(u.emailVerifiedAt === null, 'verified before mailbox proof');
    const logs = q(S, "SELECT * FROM admin_activity_logs WHERE action = 'OWNER_ADMIN_CREATED_OFFLINE'");
    assert(logs.length === 1 && JSON.parse(logs[0].details).publicId === u.publicId, 'audit');
  });

  console.log('\n2. G-2 first-admin guard');
  await test('refuses a second offline admin while any admin exists', async () => {
    const h = sha(S);
    const r = createOwnerAdmin({ db: S, email: 'second.p43@test.invalid', ...base, confirm: true });
    assert(r.refused && /already exist/.test(r.reason), r.reason);
    assert(sha(S) === h);
  });
  await test('--incident without --recovery is refused; --recovery without a completed bootstrap is refused', async () => {
    assert(/only valid together with --recovery/.test(createOwnerAdmin({ db: S, email: 'x.p43@test.invalid', ...base, incident: 'INC-1' }).reason || ''));
    assert(/requires --incident/.test(createOwnerAdmin({ db: S, email: 'x.p43@test.invalid', ...base, recovery: true }).reason || ''));
    assert(/bootstrap marker missing/.test(createOwnerAdmin({ db: S, email: 'x.p43@test.invalid', ...base, recovery: true, incident: 'INC-1' }).reason || ''));
  });

  console.log('\n3. G-3 mailbox proof through the reset link');
  let changedAt;
  await test('a successful reset clears RESET_REQUIRED and sets emailVerifiedAt', async () => {
    withApp(S, () => {
      const t = PR.issuePasswordResetToken(owner.id);
      assert(typeof t === 'string', 'token');
      const r = PR.resetPasswordWithToken(t, 'scrypt$synthetic$not-a-real-hash');
      assert(r.ok, r.error);
    });
    const [u] = q(S, 'SELECT * FROM users WHERE id = ?', owner.id);
    assert(u.credentialStatus === null && u.passwordChangedAt && u.emailVerifiedAt === u.passwordChangedAt, JSON.stringify({ c: u.credentialStatus, v: u.emailVerifiedAt }));
    changedAt = u.passwordChangedAt;
  });
  await test('an earlier verification date is kept by a later reset', async () => {
    const S2 = await freshStore('keep-verified');
    const c = createOwnerAdmin({ db: S2, email: OWNER, ...base, confirm: true });
    { const d = new DatabaseSync(S2); d.prepare('UPDATE users SET emailVerifiedAt = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', c.plan.id); d.close(); }
    withApp(S2, () => { assert(PR.resetPasswordWithToken(PR.issuePasswordResetToken(c.plan.id), 'scrypt$synthetic$x').ok); });
    assert(q(S2, 'SELECT emailVerifiedAt v FROM users WHERE id = ?', c.plan.id)[0].v === '2026-01-01T00:00:00.000Z');
  });
  await test('a reset on a store without the lms_01 column still works (backward compatible)', async () => {
    const S3 = await freshStore('legacy-reset', { lms01: false });
    const id = withApp(S3, () => dbMod.AuthDb.createUser({ fullName: 'Legacy', email: 'legacy.p43@test.invalid', passwordHash: 'scrypt$synthetic$y', role: 'STUDENT' }).id);
    withApp(S3, () => { assert(PR.resetPasswordWithToken(PR.issuePasswordResetToken(id), 'scrypt$synthetic$z').ok); });
  });

  console.log('\n4. Gated SUPER_ADMIN assignment and G-4 bootstrap marker');
  await test('the repository scripts/ hold no retired shared password (prerequisite P-6)', async () => {
    assert(scriptsContainRetiredPasswords().length === 0);
  });
  await test('no file git tracks or could pick up (tracked + untracked, not ignored) contains a retired shared password', async () => {
    const { RETIRED_PASSWORD_SHA256 } = require('./assign-admin-role');
    const ls = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert(ls.status === 0, 'git ls-files failed');
    const hits = [];
    for (const rel of ls.stdout.split('\0').filter(Boolean)) {
      if (!/\.(c|m)?(js|ts|tsx|jsx|json|ps1|sh|md|sql|ya?ml|env|example|txt)$/i.test(rel)) continue;
      const p = path.join(repo, rel);
      let src; try { if (fs.statSync(p).size > 5e6) continue; src = fs.readFileSync(p, 'utf8'); } catch { continue; }
      const cands = new Set(src.match(/[A-Za-z0-9!@#$%^&*_\-.+=?]{6,64}/g) || []);
      for (const m of src.matchAll(/(['"`])((?:\.|(?!\1)[^\\r\n]){6,64})\1/g)) cands.add(m[2]);
      for (const c of cands) if (RETIRED_PASSWORD_SHA256.has(crypto.createHash('sha256').update(c).digest('hex'))) { hits.push(rel); break; }
    }
    assert(hits.length === 0, `retired password present in: ${hits.join(', ')}`); // paths only, never the value
  });
  await test('assignment after a fresh login writes the marker (no secret inside)', async () => {
    await new Promise((r) => setTimeout(r, 5));
    withApp(S, () => dbMod.AuthDb.createSession({ sessionId: crypto.randomUUID(), userId: owner.id, csrfToken: 'c', expiresAt: new Date(Date.now() + 3600e3).toISOString() }));
    const r = assignAdminRole({ db: S, userId: owner.id, email: OWNER, role: 'SUPER_ADMIN', operator: 'P43 Test', ownerConfirmedMailbox: true, confirm: true });
    assert(r.ok && r.applied && r.markerFile && !r.markerError, r.reason || r.markerError);
    const m = marker.readMarker(S);
    assert(m.kind === 'BOOTSTRAP_COMPLETED' && m.publicId === owner.publicId && m.userId === owner.id && Number.isInteger(m.auditLogId), JSON.stringify(m));
    const raw = fs.readFileSync(marker.markerPath(S), 'utf8');
    assert(!raw.includes('@') && !/CREDENTIAL_REVOKED|scrypt|token/i.test(raw), 'marker contains sensitive data');
  });
  await test('a second bootstrap is refused because of the marker, before the database is opened', async () => {
    const h = sha(S);
    const r = createOwnerAdmin({ db: S, email: 'late.p43@test.invalid', ...base, confirm: true });
    assert(r.refused && /bootstrap already completed/.test(r.reason), r.reason);
    assert(sha(S) === h);
  });

  console.log('\n5. G-6 last Super Admin guard; G-5 credential status');
  const superId = owner.id;
  await test('removing the last usable Super Admin is refused without --recovery', async () => {
    const r = removeAdminRole({ db: S, userId: superId, email: OWNER, reason: 'test removal', operator: 'P43 Test', confirm: true });
    assert(r.refused && /last usable Super Admin/.test(r.reason), r.reason);
  });
  await test('even with --recovery, the last Super Admin must first be marked COMPROMISED', async () => {
    const r = removeAdminRole({ db: S, userId: superId, email: OWNER, reason: 'test removal', operator: 'P43 Test', recovery: true, incident: 'INC-P43', confirm: true });
    assert(r.refused && /COMPROMISED first/.test(r.reason), r.reason);
  });
  await test('set-credential-status: argument and identity checks; dry run writes nothing', async () => {
    assert(/--reason/.test(setCredentialStatus({ db: S, userId: superId, email: OWNER, status: 'COMPROMISED', operator: 'P43' }).reason));
    assert(/must be one of/.test(setCredentialStatus({ db: S, userId: superId, email: OWNER, status: 'NONE', reason: 'abcde', operator: 'P43' }).reason));
    assert(/does not match/.test(setCredentialStatus({ db: S, userId: superId, email: 'other@test.invalid', status: 'COMPROMISED', reason: 'abcde', operator: 'P43' }).reason));
    const h = sha(S);
    const r = setCredentialStatus({ db: S, userId: superId, email: OWNER, status: 'COMPROMISED', reason: 'synthetic incident', operator: 'P43' });
    assert(r.ok && !r.applied && r.plan.liveSessionsToRevoke === 1, JSON.stringify(r));
    assert(sha(S) === h);
  });
  await test('set-credential-status COMPROMISED: status set, sessions revoked (kept, not deleted), audit row', async () => {
    const r = setCredentialStatus({ db: S, userId: superId, email: OWNER, status: 'COMPROMISED', reason: 'synthetic incident', operator: 'P43', confirm: true });
    assert(r.ok && r.applied && r.plan.revokedSessions === 1, r.reason);
    const [u] = q(S, 'SELECT credentialStatus FROM users WHERE id = ?', superId);
    assert(u.credentialStatus === 'COMPROMISED');
    assert(q(S, 'SELECT COUNT(*) c FROM user_sessions WHERE userId = ?', superId)[0].c === 1, 'session deleted');
    assert(q(S, "SELECT COUNT(*) c FROM admin_activity_logs WHERE action = 'CREDENTIAL_STATUS_SET_OFFLINE'")[0].c === 1);
    assert(setCredentialStatus({ db: S, userId: superId, email: OWNER, status: 'COMPROMISED', reason: 'again', operator: 'P43', confirm: true }).refused, 'same status twice');
  });

  console.log('\n6. Emergency recovery (bootstrap design §8)');
  let successor;
  await test('successor creation with --recovery --incident: BOOTSTRAP_RECOVERY audit row; original marker unchanged', async () => {
    const mh = sha(marker.markerPath(S));
    const r = createOwnerAdmin({ db: S, email: 'successor.p43@test.invalid', ...base, recovery: true, incident: 'INC-P43', confirm: true });
    assert(r.ok && r.applied && r.plan.mode === 'RECOVERY' && isUuidV7(r.plan.publicId), r.reason);
    successor = r.plan;
    assert(q(S, "SELECT COUNT(*) c FROM admin_activity_logs WHERE action = 'BOOTSTRAP_RECOVERY'")[0].c === 1);
    assert(sha(marker.markerPath(S)) === mh, 'marker rewritten');
    assert(fs.readdirSync(path.dirname(S)).some((f) => f.startsWith('BOOTSTRAP_RECOVERY_')), 'recovery record');
  });
  await test('while the compromised Super Admin still holds the role, the successor cannot be assigned', async () => {
    const r = assignAdminRole({ db: S, userId: successor.id, email: 'successor.p43@test.invalid', role: 'SUPER_ADMIN', operator: 'P43', ownerConfirmedMailbox: true });
    assert(r.refused && /already has 1 active Super Admin/.test(r.reason), r.reason);
  });
  await test('recovery removal of the compromised last Super Admin: role NULL, audit row, row kept', async () => {
    const r = removeAdminRole({ db: S, userId: superId, email: OWNER, reason: 'compromised account', operator: 'P43', recovery: true, incident: 'INC-P43', confirm: true });
    assert(r.ok && r.applied && r.plan.lastSuperAdminRecoveryOverride, r.reason);
    const [u] = q(S, 'SELECT adminRole, role, isActive FROM users WHERE id = ?', superId);
    assert(u.adminRole === null && u.role === 'ADMIN' && u.isActive === 1);
    assert(q(S, "SELECT COUNT(*) c FROM admin_activity_logs WHERE action = 'ADMIN_ROLE_REMOVED_OFFLINE'")[0].c === 1);
  });
  await test('successor: reset, fresh login, SUPER_ADMIN assigned; recovery record, marker unchanged', async () => {
    const mh = sha(marker.markerPath(S));
    withApp(S, () => { assert(PR.resetPasswordWithToken(PR.issuePasswordResetToken(successor.id), 'scrypt$synthetic$s').ok); });
    await new Promise((r) => setTimeout(r, 5));
    withApp(S, () => dbMod.AuthDb.createSession({ sessionId: crypto.randomUUID(), userId: successor.id, csrfToken: 'c', expiresAt: new Date(Date.now() + 3600e3).toISOString() }));
    const r = assignAdminRole({ db: S, userId: successor.id, email: 'successor.p43@test.invalid', role: 'SUPER_ADMIN', operator: 'P43', ownerConfirmedMailbox: true, confirm: true });
    assert(r.ok && r.applied && /BOOTSTRAP_RECOVERY_/.test(r.markerFile || ''), r.reason || r.markerError);
    assert(sha(marker.markerPath(S)) === mh, 'marker rewritten');
    assert(q(S, "SELECT COUNT(*) c FROM users WHERE adminRole = 'SUPER_ADMIN'")[0].c === 1);
  });
  await test('a non-last Super Admin can be removed without --recovery; the last one cannot', async () => {
    // Synthetic: give the old (now clean) account the role back directly, then remove it normally.
    const d = new DatabaseSync(S); d.prepare("UPDATE users SET adminRole = 'SUPER_ADMIN', credentialStatus = NULL WHERE id = ?").run(superId); d.close();
    const r = removeAdminRole({ db: S, userId: superId, email: OWNER, reason: 'cleanup', operator: 'P43', confirm: true });
    assert(r.ok && r.applied && !r.plan.lastSuperAdminRecoveryOverride, r.reason);
    assert(removeAdminRole({ db: S, userId: successor.id, email: 'successor.p43@test.invalid', reason: 'cleanup', operator: 'P43', confirm: true }).refused);
  });

  // Phase 4.3 final verification gate: marker edge cases and backup/restore behaviour.
  console.log('\n6b. Marker missing / corrupted; restore from backup');
  const TOOL = require('./backup/tenq-backup.js');
  // The SQLite file only = a store restored WITHOUT its marker (a pre-Phase-4.4 backup, or a deleted marker).
  const restoredLike = (name) => {
    const dir = path.join(T, name, 'database'); fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, 'auth-synthetic.db'); fs.copyFileSync(S, p); return p;
  };
  // Phase 4.4 §4 closed the Phase 4.3 gap: the marker and its records are now captured (component
  // "bootstrap", identity group) and every restore writes RESTORED_FROM_BACKUP_<id>.json. The full
  // backup -> restore proof runs the real tool image: scripts/test-bootstrap-dr-phase4-4.js.
  await test('backup scope (Phase 4.4): marker, recovery and restore records are captured as component "bootstrap" in the identity group', async () => {
    assert(TOOL.classify('database/auth-synthetic.db') === 'sqlite');
    assert(TOOL.classify(`database/${marker.MARKER_NAME}`) === 'bootstrap', TOOL.classify(`database/${marker.MARKER_NAME}`));
    assert(TOOL.classify('database/BOOTSTRAP_RECOVERY_2026-12-09T00-00-00-000Z.json') === 'bootstrap');
    assert(TOOL.classify('database/RESTORED_FROM_BACKUP_tenq-20261209T000000Z-abcdef.json') === 'bootstrap');
    assert(TOOL.GROUPS.identity.includes('bootstrap') && !TOOL.GROUPS.content.includes('bootstrap'));
  });
  await test('restored store (no marker) with an admin present: a new bootstrap is still refused by the admin-exists guard (G-2); nothing written', async () => {
    const R1 = restoredLike('restored-1');
    assert(!marker.readMarker(R1), 'marker unexpectedly present');
    assert(q(R1, "SELECT COUNT(*) c FROM users WHERE adminRole = 'SUPER_ADMIN'")[0].c >= 1, 'restored store lost its Super Admin');
    const h = sha(R1);
    const r = createOwnerAdmin({ db: R1, email: 'late.p43@test.invalid', ...base, confirm: true });
    assert(r.refused && /administrator account\(s\) already exist/.test(r.reason), r.reason);
    assert(sha(R1) === h && !marker.readMarker(R1), 'store or marker changed');
  });
  await test('store with neither marker nor restore record: --recovery is refused (nothing to recover from)', async () => {
    const R2 = restoredLike('restored-2');
    const h = sha(R2);
    const r = createOwnerAdmin({ db: R2, email: 'late.p43@test.invalid', ...base, recovery: true, incident: 'INC-P43-RESTORE', confirm: true });
    assert(r.refused && /bootstrap marker missing/.test(r.reason), r.reason);
    assert(sha(R2) === h);
  });
  await test('Phase 4.4: store restored by the tool (restore record, no marker): first-time bootstrap closed; --recovery permitted (dry run)', async () => {
    const R3 = restoredLike('restored-3');
    fs.writeFileSync(path.join(path.dirname(R3), 'RESTORED_FROM_BACKUP_tenq-20261209T000000Z-abcdef.json'), JSON.stringify({ kind: 'RESTORED_FROM_BACKUP' }));
    const h = sha(R3);
    const first = createOwnerAdmin({ db: R3, email: 'late.p43@test.invalid', ...base, confirm: true });
    assert(first.refused && /data restored from a backup/.test(first.reason), first.reason);
    const rec = createOwnerAdmin({ db: R3, email: 'late.p43@test.invalid', ...base, recovery: true, incident: 'INC-P44-RESTORE' });
    assert(rec.ok && !rec.applied && rec.plan.mode === 'RECOVERY', rec.reason);
    assert(sha(R3) === h);
  });
  await test('corrupted (unparseable) marker on an EMPTY store: bootstrap refused (fails closed), nothing written', async () => {
    const C = await freshStore('corrupt-marker');
    fs.writeFileSync(marker.markerPath(C), '{"kind": "BOOTSTRAP_COMPL', { mode: 0o600 });
    const m = marker.readMarker(C);
    assert(m && m.unreadable === true, JSON.stringify(m));
    const h = sha(C);
    const r = createOwnerAdmin({ db: C, email: 'late.p43@test.invalid', ...base, confirm: true });
    assert(r.refused && /bootstrap already completed/.test(r.reason), r.reason);
    assert(sha(C) === h && q(C, 'SELECT COUNT(*) c FROM users')[0].c === 0);
    assert(fs.readFileSync(marker.markerPath(C), 'utf8') === '{"kind": "BOOTSTRAP_COMPL', 'corrupted marker was rewritten');
  });
  await test('marker deleted on the LIVE store with an admin present: bootstrap still refused (G-2), marker not silently recreated', async () => {
    const L = restoredLike('marker-deleted'); // same state as the live store after an operator deletes the marker
    const r = createOwnerAdmin({ db: L, email: 'late.p43@test.invalid', ...base, confirm: true });
    assert(r.refused && /already exist/.test(r.reason), r.reason);
    assert(!fs.existsSync(marker.markerPath(L)));
  });

  console.log('\n7. Isolation');
  await test('real login databases unchanged', async () => {
    assert(JSON.stringify(PROTECTED.map(sha)) === JSON.stringify(before), 'a protected database changed');
  });

  dbMod.closeSqliteDb();
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
