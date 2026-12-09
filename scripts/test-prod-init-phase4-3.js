#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.3 tests for scripts/prod-init/tenq-prod-init.js (plan §4).
//
// DISPOSABLE TARGETS ONLY:
//   * one throw-away Docker postgres:16 container created by this suite (tmpfs data directory, no
//     volume; port published on 127.0.0.1 only; random passwords generated here), removed at the
//     end with `docker rm -f <the container this suite created>`;
//   * temporary DATA_STORE_DIRs under the OS temp directory.
// Never touches database/, backups/, isolated_acceptance_env/, D:/10q_lms_acceptance_env_*, any
// existing container or volume. The repository data folders and login databases are fingerprinted
// before and after; the suite fails if any changed.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const TOOL = path.join(REPO, 'scripts', 'prod-init', 'tenq-prod-init.js');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function dirDigest(dir) {
  if (!fs.existsSync(dir)) return 'missing';
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p)); }
  return h.digest('hex');
}
const WATCH = [path.join(REPO, 'data'), path.join(REPO, 'frontend', 'data'), path.join(REPO, 'database'), path.join(REPO, 'frontend', 'database')];
const before = WATCH.map(dirDigest);

let passed = 0, failed = 0;
const results = [];
function test(name, fn) { try { fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

const rnd = () => crypto.randomBytes(18).toString('base64url');
const SUPER_PW = rnd();
const APP_PW = rnd();
const NAME = `p43init-${crypto.randomBytes(4).toString('hex')}`;
const docker = (args, opts = {}) => spawnSync('docker', args, { encoding: 'utf8', ...opts });
const psql = (db, sql, user = 'postgres') => {
  const r = docker(['exec', '-e', `PGPASSWORD=${user === 'postgres' ? SUPER_PW : APP_PW}`, NAME, 'psql', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-U', user, '-d', db, '-tAc', sql]);
  if (r.status !== 0) throw new Error(`psql ${db}: ${r.stderr}`);
  return r.stdout.trim();
};
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'p43-prodinit-'));
let port;
function cleanup() {
  docker(['rm', '-f', NAME]);
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}

try {
  // ---- disposable PostgreSQL 16 ------------------------------------------------------------------
  const run = docker(['run', '-d', '--name', NAME, '-e', `POSTGRES_PASSWORD=${SUPER_PW}`, '-p', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data:rw', 'postgres:16']);
  if (run.status !== 0) throw new Error(`docker run failed: ${run.stderr}`);
  port = docker(['port', NAME, '5432/tcp']).stdout.trim().split('\n')[0].split(':').pop();
  for (let i = 0; i < 60; i++) { if (docker(['exec', NAME, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status === 0) break; sleep(1000); }
  sleep(1500);
  psql('postgres', `CREATE ROLE tenq_app LOGIN PASSWORD '${APP_PW}'`);
  for (const db of ['tenq', 'tenq_nonempty', 'tenq_stage', 'tenq_dev']) psql('postgres', `CREATE DATABASE ${db} OWNER tenq_app`);
  psql('tenq_nonempty', 'CREATE SCHEMA commerce; CREATE TABLE commerce.orders (id int); INSERT INTO commerce.orders VALUES (42);', 'tenq_app');
  psql('tenq_stage', 'CREATE SCHEMA content; CREATE TABLE content.environment_identity (id int);', 'tenq_app');
  console.log(`\nDisposable PostgreSQL 16 container ${NAME} on 127.0.0.1:${port}\n`);

  const url = (db, user = 'tenq_app', pw = APP_PW) => `postgresql://${user}:${encodeURIComponent(pw)}@127.0.0.1:${port}/${db}`;
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const mkData = (name) => { const d = path.join(T, name); fs.mkdirSync(d, { recursive: true }); return d; };

  // Approved content source (synthetic freeze of the working-tree catalogue) + sha256 manifest.
  const approved = path.join(T, 'approved-content');
  fs.mkdirSync(approved);
  for (const f of fs.readdirSync(path.join(REPO, 'frontend', 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(REPO, 'frontend', 'data', f), path.join(approved, f));
  const manifestFile = path.join(T, 'approved-manifest.json');
  fs.writeFileSync(manifestFile, JSON.stringify({ files: Object.fromEntries(fs.readdirSync(approved).map((f) => [f, sha(path.join(approved, f))])) }, null, 2));

  // Phase 4.4: preflight requires the password reuse blocklist (digests only; generated by the tool).
  const blocklistFile = path.join(T, 'config', 'password-blocklist.json');
  require('./password-blocklist').writeBlocklist(blocklistFile, {});
  const tool = (phase, { dataDir, db = 'tenq', dbUrl, env = {}, args = [], confirm = false, token } = {}) => {
    const e = { ...process.env, NODE_ENV: 'production', DATA_STORE_DIR: dataDir, DATABASE_URL: dbUrl || url(db), PASSWORD_BLOCKLIST_FILE: blocklistFile, ...env };
    for (const k of ['TEST_DATABASE_MODE', 'TEST_SQLITE_PATH', 'TEST_PGLITE_DIR', 'TEST_ENV_ROOT', 'CONTENT_DATA_STORE_DIR', 'EMAIL_PROVIDER']) if (!(k in env)) delete e[k];
    if (confirm) e.TENQ_INIT_CONFIRM = token === undefined ? `INIT-${db}-${today}` : token;
    const a = [TOOL, phase, '--data-dir', dataDir, '--operator', 'P43 Synthetic Operator', '--expect-db-name', db, '--expect-db-owner', 'tenq_app',
      '--owner-approval', 'SYNTHETIC-TEST-ONLY', '--content-source', approved, '--content-manifest', manifestFile, ...args, ...(confirm ? ['--confirm'] : [])];
    const report = path.join(T, `report-${crypto.randomBytes(4).toString('hex')}.json`);
    a.push('--report', report); // the application modules log to stdout; the report file holds only the result
    const r = spawnSync(process.execPath, a, { encoding: 'utf8', env: e, cwd: T, timeout: 300000 });
    let out = {}; try { out = JSON.parse(fs.readFileSync(report, 'utf8')); } catch { out = { raw: (r.stdout + r.stderr).slice(-1500) }; }
    return { code: r.status, out, text: r.stdout + r.stderr };
  };
  const tables = (db) => Number(psql(db, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema IN ('commerce','learning','content','identity')", 'tenq_app'));
  const filesIn = (d) => { const out = []; (function w(x) { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) w(p); else out.push(path.relative(d, p)); } })(d); return out; };

  console.log('1. Environment and target refusals (nothing written)');
  const D0 = mkData('refusals');
  test('NODE_ENV other than production is refused', () => { const r = tool('preflight', { dataDir: D0, env: { NODE_ENV: 'development' } }); assert(r.code === 2 && /NODE_ENV/.test(r.out.reason), r.text); });
  test('PGlite / file DATABASE_URL is refused', () => {
    for (const u of ['pglite://local', 'file:///tmp/x.db']) { const r = tool('preflight', { dataDir: D0, dbUrl: u }); assert(r.code === 2 && /PostgreSQL URL|not a valid URL/.test(r.out.reason), r.text); }
  });
  test('DATA_STORE_DIR different from --data-dir is refused', () => { const r = tool('preflight', { dataDir: D0, env: { DATA_STORE_DIR: mkData('other') } }); assert(r.code === 2 && /differ/.test(r.out.reason), r.text); });
  test('a data directory inside the repository is refused', () => {
    const inside = path.join(REPO, 'tmp');
    const r = tool('preflight', { dataDir: inside, env: { DATA_STORE_DIR: inside } });
    assert(r.code === 2 && /repository|does not exist/.test(r.out.reason), r.text);
  });
  test('a development-looking database name is refused', () => { const r = tool('preflight', { dataDir: D0, db: 'tenq_dev' }); assert(r.code === 2 && /development \/ test \/ staging/.test(r.out.reason), r.text); });
  test('a superuser connection is refused', () => { const r = tool('preflight', { dataDir: D0, dbUrl: url('tenq', 'postgres', SUPER_PW) }); assert(r.code === 2 && /superuser/.test(r.out.reason), r.text); });
  test('Phase 4.4: a missing PASSWORD_BLOCKLIST_FILE is refused at preflight', () => {
    const r = tool('preflight', { dataDir: D0, env: { PASSWORD_BLOCKLIST_FILE: '' } });
    assert(r.code === 2 && /PASSWORD_BLOCKLIST_FILE must be set/.test(r.out.reason), r.text);
  });
  test('Phase 4.4: a blocklist without the retired credential digests is refused at preflight', () => {
    const partial = path.join(T, 'config', 'partial-blocklist.json');
    fs.writeFileSync(partial, JSON.stringify({ format: '10q-password-blocklist/1', algorithm: 'sha256', hashes: ['0'.repeat(64)] }));
    const r = tool('preflight', { dataDir: D0, env: { PASSWORD_BLOCKLIST_FILE: partial } });
    assert(r.code === 2 && /retired credential/.test(r.out.reason), r.text);
  });
  test('a database identifying itself as staging is refused', () => { const r = tool('preflight', { dataDir: D0, db: 'tenq_stage' }); assert(r.code === 2 && /STAGING/.test(r.out.reason), r.text); });
  test('commerce on a non-empty database is refused; the existing row is unchanged', () => {
    const r = tool('commerce', { dataDir: D0, db: 'tenq_nonempty', confirm: true });
    assert(r.code === 2 && /non-empty|already contains/.test(r.out.reason), r.text);
    assert(psql('tenq_nonempty', 'SELECT id FROM commerce.orders', 'tenq_app') === '42');
  });
  test('--confirm with a missing or wrong confirmation token is refused', () => {
    assert(tool('auth', { dataDir: D0, confirm: true, token: '' }).code === 2);
    const r = tool('auth', { dataDir: D0, confirm: true, token: 'INIT-tenq-19990101' });
    assert(r.code === 2 && /TENQ_INIT_CONFIRM/.test(r.out.reason), r.text);
  });
  test('refusals created no store: only the audit log (REFUSED lines of confirmed runs); target database has no tables', () => {
    const files = filesIn(D0).map((f) => f.split(path.sep).join('/'));
    assert(files.every((f) => f === 'audit/initialization.log.jsonl'), files.join(','));
    if (files.length) assert(fs.readFileSync(path.join(D0, 'audit', 'initialization.log.jsonl'), 'utf8').trim().split(/\r?\n/).every((l) => JSON.parse(l).result === 'REFUSED'));
    assert(tables('tenq') === 0);
  });

  console.log('\n2. Dry run of all phases');
  const D = mkData('prod-data');
  test('`all` without --confirm: every phase checked, plan printed, nothing created', () => {
    const r = tool('all', { dataDir: D });
    assert(r.code === 0 && r.out.status === 'DRY_RUN_OK', r.text);
    assert(['preflight', 'auth', 'commerce', 'content-schema', 'content-store'].every((p) => r.out.results[p]), Object.keys(r.out.results).join());
    assert(filesIn(D).length === 0 && tables('tenq') === 0, 'dry run wrote');
  });
  test('content manifest mismatch is refused before anything is written', () => {
    const bad = path.join(T, 'bad-manifest.json');
    const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); m.files['courses.json'] = '0'.repeat(64); fs.writeFileSync(bad, JSON.stringify(m));
    const r = tool('all', { dataDir: D, confirm: true, args: ['--content-manifest', bad] });
    assert(r.code === 2 && /differs from the owner-approved manifest/.test(r.out.reason), r.text);
    assert(filesIn(D).length === 0 && tables('tenq') === 0, 'partial initialization after refusal');
  });

  console.log('\n3. Confirmed initialization on the empty disposable target');
  let applied;
  test('`all --confirm`: auth, commerce (10 versions), content schema and content store created empty', () => {
    applied = tool('all', { dataDir: D, confirm: true });
    assert(applied.code === 0 && applied.out.status === 'APPLIED', applied.text.slice(-1500));
    const f = applied.out.results;
    assert(f.auth.facts.users === 0 && f.auth.facts.publicId && f.auth.facts.lms01, JSON.stringify(f.auth.facts));
    assert(f.commerce.facts.versions === 10 && f.commerce.facts.last === '10_student_uuid' && f.commerce.facts.rows === 0, JSON.stringify(f.commerce.facts));
    assert(JSON.stringify(f.commerce.facts.removedSeedCoupons) === '["BITSAT500","EARLYBIRD","RANKER10"]', JSON.stringify(f.commerce.facts.removedSeedCoupons));
    assert(psql('tenq', 'SELECT COUNT(*) FROM commerce.coupons', 'tenq_app') === '0', 'seed coupons left in production');
    assert(f['content-schema'].facts.rows === 0);
    assert(psql('tenq', "SELECT last_value || ':' || is_called FROM commerce.invoice_number_seq", 'tenq_app') === '1:false', 'invoice_number_seq not at start');
  });
  test('student data and retired stores were not copied; doubt attachments directory empty', () => {
    for (const x of ['test-attempts.json', 'doubts.json', 'coupons.json']) assert(!fs.existsSync(path.join(D, 'data', x)), x);
    assert(fs.existsSync(path.join(D, 'data', 'courses.json')) && sha(path.join(D, 'data', 'courses.json')) === sha(path.join(approved, 'courses.json')));
    assert(fs.readdirSync(path.join(D, 'storage', 'doubt_attachments')).length === 0);
  });
  test('audit log: one SUCCESS line per applied phase; no password or credential-bearing URL anywhere', () => {
    const log = fs.readFileSync(path.join(D, 'audit', 'initialization.log.jsonl'), 'utf8');
    const lines = log.trim().split('\n').map((l) => JSON.parse(l));
    assert(['auth', 'commerce', 'content-schema', 'content-store', 'verify'].every((p) => lines.some((l) => l.phase === p && l.result === 'SUCCESS')), JSON.stringify(lines.map((l) => l.phase)));
    for (const s of [APP_PW, SUPER_PW, encodeURIComponent(APP_PW), `tenq_app:${APP_PW}`]) assert(!log.includes(s) && !applied.text.includes(s), 'secret leaked');
  });

  console.log('\n4. Idempotency and the completion marker');
  test('re-running auth is refused and the auth store is byte-identical', () => {
    const db = path.join(D, 'database', '10q_auth_dev.db'); const h = sha(db);
    const r = tool('auth', { dataDir: D, confirm: true });
    assert(r.code === 2 && /already exists/.test(r.out.reason), r.text);
    assert(sha(db) === h);
  });
  test('re-running commerce is refused (non-empty)', () => { const r = tool('commerce', { dataDir: D, confirm: true }); assert(r.code === 2 && /already contains|already records/.test(r.out.reason), r.text); });
  test('the marker is refused without a completed backup taken after verification', () => {
    const r = tool('marker', { dataDir: D, confirm: true });
    assert(r.code === 2 && /backup/.test(r.out.reason), r.text);
  });
  test('marker with a completed backup record: written once; every phase then refuses ALREADY_INITIALIZED', () => {
    // Synthetic stand-in for a tenq-backup COMPLETE directory (the backup tool itself is covered by test-backup-dr-phase4-3.js).
    const b = path.join(T, 'backup-1'); fs.mkdirSync(b);
    const mbuf = Buffer.from(JSON.stringify({ backupId: 'synthetic-1', startedAt: new Date().toISOString() }));
    fs.writeFileSync(path.join(b, 'manifest.json'), mbuf);
    fs.writeFileSync(path.join(b, 'COMPLETE'), JSON.stringify({ backupId: 'synthetic-1', manifestSha256: crypto.createHash('sha256').update(mbuf).digest('hex') }));
    const r = tool('marker', { dataDir: D, confirm: true, args: ['--backup-dir', b] });
    assert(r.code === 0, r.text);
    const m = JSON.parse(fs.readFileSync(path.join(D, 'database', 'INITIALIZATION_COMPLETED.json'), 'utf8'));
    assert(m.registry.length === 10 && m.firstBackup.backupId === 'synthetic-1' && !JSON.stringify(m).includes(APP_PW));
    for (const ph of ['preflight', 'auth', 'commerce', 'all']) { const x = tool(ph, { dataDir: D }); assert(x.code === 2 && /ALREADY_INITIALIZED/.test(x.out.reason), `${ph}: ${x.text}`); }
  });

  console.log('\n5. The application after initialization');
  test('first application start: no new migration applied; a new registration gets a UUIDv7 publicId', () => {
    const probe = `
      const path = require('path');
      const { createJiti } = require(path.join(${JSON.stringify(path.join(REPO, 'frontend'))}, 'node_modules', 'jiti'));
      const j = createJiti(path.join(${JSON.stringify(path.join(REPO, 'frontend'))}, 'package.json'), { alias: { '@': ${JSON.stringify(path.join(REPO, 'frontend'))} }, interopDefault: true });
      (async () => {
        process.chdir(${JSON.stringify(REPO)});
        const { AuthDb, closeSqliteDb } = await j.import(${JSON.stringify(path.join(REPO, 'frontend', 'lib', 'auth', 'database.ts'))});
        const u = AuthDb.createUser({ fullName: 'Probe', email: 'probe@test.invalid', passwordHash: 'scrypt$synthetic$x', role: 'STUDENT' });
        const pub = AuthDb.findUserById(u.id).publicId; closeSqliteDb();
        const { getCommerceDb, closeCommerceDb } = await j.import(${JSON.stringify(path.join(REPO, 'frontend', 'lib', 'commerce', 'db.ts'))});
        const db = await getCommerceDb();
        const n = (await db.query('SELECT COUNT(*)::int AS n FROM commerce.schema_migrations')).rows[0].n; await closeCommerceDb();
        console.log(JSON.stringify({ pub, n }));
      })().catch((e) => { console.error(e.message); process.exit(1); });`;
    const r = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8', cwd: T, env: { ...process.env, NODE_ENV: 'production', DATA_STORE_DIR: D, DATABASE_URL: url('tenq'), TEST_DATABASE_MODE: '', TEST_SQLITE_PATH: '', JWT_SECRET: rnd() + rnd() } });
    assert(r.status === 0, r.stderr.slice(-800));
    const o = JSON.parse(r.stdout.trim().split('\n').pop());
    assert(/^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(o.pub) && o.n === 10, JSON.stringify(o));
  });
  // Phase 4.3 final verification gate: the seed-coupon expectation is proven against what migration 03
  // really inserts, and a row that differs in any column is never treated as removable.
  console.log('\n5. Seed coupons: exact match against migration 03');
  const { SEED_COUPON_ROWS, seedCouponDifferences } = require(TOOL);
  psql('postgres', 'CREATE DATABASE seedproof OWNER tenq_app');
  for (const f of ['commerce/01_init_commerce_schema.sql', 'commerce/03_orders_coupons_settlement_schema.sql']) {
    const r = docker(['exec', '-i', '-e', `PGPASSWORD=${APP_PW}`, NAME, 'psql', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-U', 'tenq_app', '-d', 'seedproof', '-q', '-f', '-'], { input: fs.readFileSync(path.join(REPO, 'migrations', f), 'utf8') });
    if (r.status !== 0) throw new Error(`apply ${f}: ${r.stderr.slice(-400)}`);
  }
  const seedRows = () => JSON.parse(psql('seedproof', "SELECT COALESCE(json_agg(c ORDER BY c.code), '[]') FROM commerce.coupons c", 'tenq_app'));
  test('migration 03 inserts exactly BITSAT500, EARLYBIRD, RANKER10 and each equals the tool expectation in every seeded column', () => {
    const rows = seedRows();
    assert(JSON.stringify(rows.map((r) => r.code)) === JSON.stringify(Object.keys(SEED_COUPON_ROWS).sort()), rows.map((r) => r.code).join());
    for (const r of rows) { const d = seedCouponDifferences(r); assert(Array.isArray(d) && d.length === 0, `${r.code}: ${JSON.stringify(d)}`); }
  });
  test('a seed row changed in any single column (value, description, expiry, scope, active flag, counter) is NOT a removable match', () => {
    const changes = { discount_value: '25.00', description: 'edited', expires_at: '2027-01-31T23:59:59Z', applicable_courses: '["2"]', is_active: false, times_redeemed: 79, per_student_redemption_limit: 3 };
    const base = seedRows().find((r) => r.code === 'EARLYBIRD');
    for (const [col, v] of Object.entries(changes)) { const d = seedCouponDifferences({ ...base, [col]: v }); assert(d && d.length === 1 && d[0] === col, `${col}: ${JSON.stringify(d)}`); }
    assert(seedCouponDifferences({ ...base, code: 'LAUNCH2027' }) === null, 'a non-seed code must never match');
  });
  test('on real PostgreSQL: an edited seed row is detected after an UPDATE; the database is left as is (no delete by the matcher)', () => {
    psql('seedproof', "UPDATE commerce.coupons SET discount_value = 25 WHERE code = 'EARLYBIRD'", 'tenq_app');
    const d = Object.fromEntries(seedRows().map((r) => [r.code, seedCouponDifferences(r)]));
    assert(d.EARLYBIRD.join() === 'discount_value' && d.BITSAT500.length === 0 && d.RANKER10.length === 0, JSON.stringify(d));
    assert(psql('seedproof', 'SELECT COUNT(*) FROM commerce.coupons', 'tenq_app') === '3');
  });

  // Phase 4.4 §5: the removal routine itself (exported removeSeedCoupons), run in a child process
  // with a real `pg` client against the disposable database. Output carries codes / messages only.
  const removeSeeds = () => {
    const probe = `const { Client } = require(${JSON.stringify(path.join(REPO, 'frontend', 'node_modules', 'pg'))});
      const { removeSeedCoupons } = require(${JSON.stringify(TOOL)});
      (async () => { const c = new Client({ connectionString: process.env.SEED_DB_URL }); await c.connect();
        try { console.log(JSON.stringify({ ok: true, removed: await removeSeedCoupons(c) })); }
        catch (e) { console.log(JSON.stringify({ ok: false, error: e.message })); } finally { await c.end(); } })();`;
    const r = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8', cwd: T, env: { ...process.env, SEED_DB_URL: url('seedproof') } });
    const text = r.stdout + r.stderr;
    if (text.includes(APP_PW) || text.includes(SUPER_PW)) throw new Error('a database password appeared in the removal output');
    try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { throw new Error(`removal probe failed: ${text.slice(-600)}`); }
  };
  const couponCodes = () => psql('seedproof', "SELECT COALESCE(string_agg(code, ',' ORDER BY code), '') FROM commerce.coupons", 'tenq_app');
  test('Phase 4.4: removeSeedCoupons refuses when a seed row was edited; nothing removed', () => {
    const r = removeSeeds();
    assert(!r.ok && /differ from the migration-03 seed; nothing removed: EARLYBIRD \(discount_value\)/.test(r.error), JSON.stringify(r));
    assert(couponCodes() === 'BITSAT500,EARLYBIRD,RANKER10');
  });
  test('Phase 4.4: removeSeedCoupons refuses when a real (non-seed) coupon exists; the real coupon and the seeds stay', () => {
    psql('seedproof', "UPDATE commerce.coupons SET discount_value = 20 WHERE code = 'EARLYBIRD'", 'tenq_app');
    psql('seedproof', "INSERT INTO commerce.coupons (code, description, discount_type, discount_value, is_active) VALUES ('SYNTHLAUNCH', 'synthetic real-looking coupon', 'FLAT', 100, true)", 'tenq_app');
    const r = removeSeeds();
    assert(!r.ok && /SYNTHLAUNCH \(not a seed code\)/.test(r.error), JSON.stringify(r));
    assert(couponCodes() === 'BITSAT500,EARLYBIRD,RANKER10,SYNTHLAUNCH');
    psql('seedproof', "DELETE FROM commerce.coupons WHERE code = 'SYNTHLAUNCH'", 'tenq_app'); // disposable DB: undo the synthetic row
  });
  test('Phase 4.4: removeSeedCoupons refuses when any redemption exists; nothing removed', () => {
    // A synthetic redemption row (FK to orders bypassed with replication role on the disposable DB only).
    psql('seedproof', "SET session_replication_role = replica; INSERT INTO commerce.coupon_redemptions (coupon_id, student_id, order_id, discount_amount) SELECT id, 999001, gen_random_uuid(), 500 FROM commerce.coupons WHERE code = 'BITSAT500'", 'postgres');
    const r = removeSeeds();
    assert(!r.ok && /coupon redemptions exist .* nothing removed/.test(r.error), JSON.stringify(r));
    assert(couponCodes() === 'BITSAT500,EARLYBIRD,RANKER10');
    psql('seedproof', 'DELETE FROM commerce.coupon_redemptions', 'postgres');
  });
  test('Phase 4.4: exact, unused seeds are removed (codes only returned); no coupon is created; a second run removes nothing', () => {
    const r = removeSeeds();
    assert(r.ok && JSON.stringify(r.removed) === '["BITSAT500","EARLYBIRD","RANKER10"]', JSON.stringify(r));
    assert(couponCodes() === '');
    const again = removeSeeds();
    assert(again.ok && again.removed.length === 0, JSON.stringify(again));
    assert(psql('seedproof', 'SELECT COUNT(*) FROM commerce.coupons', 'tenq_app') === '0');
  });

} catch (e) {
  failed++;
  console.log(`  FAIL  harness: ${e.message}`);
} finally {
  cleanup();
  const untouched = WATCH.map(dirDigest).every((h, i) => h === before[i]);
  console.log(`  ${untouched ? 'PASS' : 'FAIL'}  repository data folders and login databases are byte-identical after the run`);
  if (!untouched) failed++; else passed++;
  const gone = docker(['ps', '-a', '--filter', `name=${NAME}`, '--format', '{{.Names}}']).stdout.trim() === '';
  console.log(`  ${gone ? 'PASS' : 'FAIL'}  disposable container ${NAME} removed`);
  if (!gone) failed++; else passed++;
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
