#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — PHASE 3.1C: build hygiene, credential cleanup, financial test-order reporting
//
//   A. Build hygiene: scripts/sync-build.js strips database artefacts from standalone output in a
//      SANDBOX repository and never touches the sandbox's real database folders; next.config.ts
//      excludes databases from output file tracing; current build outputs contain no database.
//   B. Credentials: no tracked/untracked script contains a password with the shape of the retired
//      shared test passwords; scripts/lib/test-credentials.js fails closed, refuses the real
//      administrator mailbox and the retired password shape, generates strong passwords.
//   C. Real database: on BYTE COPIES of both login databases, the synthetic test identities do not
//      exist and no generated test credential authenticates any account.
//   D. Self-seeding auth suites run on a throw-away login database (use-temporary-auth-db).
//   E. Financial reports (isolated PGlite): test orders are classified; gateway reconciliation
//      totals still include them; genuine + test === reconciliation; dashboard split is additive.
//
// Isolation: everything runs in OS temp; the real login databases are hashed before and after.
// Usage: node scripts/test-build-hygiene-phase3-1c.js
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');
const REAL_LOGIN_DBS = [path.join(repoRoot, 'database', '10q_auth_dev.db'), path.join(frontendDir, 'database', '10q_auth_dev.db')];
const sha = (p) => (fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : 'missing');

// ------------------------------------------------------------------ parent: hash guard + child
if (!process.argv.includes('--main')) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), '10q-p31c-'));
  const before = REAL_LOGIN_DBS.map(sha);
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, P31C_PARENT: parent } });
  const after = REAL_LOGIN_DBS.map(sha);
  const same = before.every((h, i) => h === after[i]);
  console.log(`  ${same ? 'PASS' : 'FAIL'}  both real login databases byte-identical after the run (${before.map((h) => h.slice(0, 12)).join(', ')})`);
  try { fs.rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(r.status === 0 && same ? 0 : 1);
}

const parent = process.env.P31C_PARENT;
if (!parent || !path.resolve(parent).startsWith(path.resolve(os.tmpdir()))) { console.error('[GUARD] temp parent required'); process.exit(2); }

let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e && e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

function verifyScrypt(pw, stored) {
  try {
    const p = String(stored).split('$');
    if (p.length !== 4 || p[0] !== 'scrypt') return false;
    const e = Buffer.from(p[3], 'hex');
    const d = crypto.scryptSync(pw, p[2], e.length, { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
    return crypto.timingSafeEqual(d, e);
  } catch { return false; }
}

(async () => {
  // ================================================================ A. build hygiene
  console.log('\nA. Build hygiene');
  await test('next.config.ts excludes runtime databases from output file tracing', async () => {
    const cfg = fs.readFileSync(path.join(frontendDir, 'next.config.ts'), 'utf8');
    assert(/outputFileTracingExcludes\s*:/.test(cfg), 'outputFileTracingExcludes missing');
    for (const g of ['database/**/*', '**/*.db', '**/*.db-wal', '**/*.sqlite', '**/pg_commerce_*/**/*']) assert(cfg.includes(`"${g}"`), `exclude ${g} missing`);
  });
  await test('scripts/sync-build.js and frontend/sync-build.js are identical (both npm postbuild paths guarded)', async () => {
    const a = fs.readFileSync(path.join(repoRoot, 'scripts', 'sync-build.js'));
    const b = fs.readFileSync(path.join(frontendDir, 'sync-build.js'));
    assert(a.equals(b), 'sync-build copies differ');
  });
  await test('sync-build in a sandbox repo: strips standalone DB copies, keeps real DB folders, rebuilds stale mirrors, skips dev cache', async () => {
    const sb = path.join(parent, 'sandbox-repo');
    const w = (rel, data = 'x') => { const p = path.join(sb, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
    w('package.json', '{}'); w('frontend/package.json', '{}'); w('frontend/app/page.tsx', '');
    const realA = w('database/10q_auth_dev.db', 'REAL-ROOT-DB');
    const realB = w('frontend/database/10q_auth_dev.db', 'REAL-FRONTEND-DB');
    const realPg = w('frontend/database/pg_commerce_dev/PG_VERSION', '16');
    w('frontend/.next/BUILD_ID', 'b');
    w('frontend/.next/standalone/server.js', '// server');
    w('frontend/.next/standalone/database/10q_auth_dev.db', 'COPY');
    w('frontend/.next/standalone/database/pg_commerce_dev/PG_VERSION', '16');
    w('frontend/.next/standalone/frontend/database/x.sqlite', 'COPY');
    w('frontend/.next/standalone/public/Thumbs.db', 'thumb');
    w('frontend/.next/server/app/admin/database/page.js', '// route named database must survive');
    w('.next/standalone/database/stale.db', 'STALE'); // stale copy from an older build
    w('.next/server/chunks/stale-old-build.js', '// stale chunk from an older build');
    w('standalone/server.js', '// stale root standalone from an older build');
    // Next dev-server cache with a directory link (made every mirror attempt fail with EEXIST)
    w('frontend/.next/dev/server/x.js', '// dev'); w('frontend/node_modules/pkg/index.js', '');
    fs.mkdirSync(path.join(sb, 'frontend/.next/dev/node_modules'), { recursive: true });
    fs.symlinkSync(path.join(sb, 'frontend/node_modules/pkg'), path.join(sb, 'frontend/.next/dev/node_modules/pkg-link'), 'junction');
    w('.next/dev/node_modules/pkg-link/index.js', ''); // pre-existing copy in the mirror (the EEXIST case)
    w('frontend/.next/cache/webpack/x.pack', 'cache');
    // Phase 4.2 fixture update: sync-build now packages the registered migrations and refuses to
    // finish without them, so the sandbox repository carries the real migration files (drafts too,
    // which must NOT be shipped). No assertion of this test was changed.
    for (const d of ['commerce', 'learning', 'content', 'drafts']) if (fs.existsSync(path.join(repoRoot, 'migrations', d))) for (const f of fs.readdirSync(path.join(repoRoot, 'migrations', d))) w(`migrations/${d}/${f}`, fs.readFileSync(path.join(repoRoot, 'migrations', d, f), 'utf8'));
    const before = [realA, realB, realPg].map(sha);
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'sync-build.js')], { cwd: sb, encoding: 'utf8' });
    assert(r.status === 0, `sync-build exit ${r.status}: ${r.stderr || r.stdout}`);
    assert([realA, realB, realPg].map(sha).every((h, i) => h === before[i]), 'a real database file was modified');
    const left = [];
    (function walk(d) { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else left.push(path.relative(sb, p).split(path.sep).join('/')); } })(sb);
    const bad = left.filter((p) => /(^|\/)(\.next|standalone)\//.test(p) && (/\.(db|sqlite|sqlite3|db-wal|db-shm)$/i.test(p) || /\/standalone\/(frontend\/)?database\//.test(p) || /pg_commerce_/.test(p)));
    assert(bad.length === 0, `database artefacts left in build output: ${bad.join(', ')}`);
    assert(left.includes('.next/server/app/admin/database/page.js'), 'route folder named "database" was wrongly removed from the mirror');
    assert(left.includes('frontend/.next/server/app/admin/database/page.js'), 'route folder named "database" was wrongly removed from the source');
    assert(/Build output contains no database files/.test(r.stdout), 'final guarantee message missing');
    assert(!/Error copying|FAIL/.test(r.stdout + r.stderr), 'mirror reported an error');
    assert(!left.includes('.next/server/chunks/stale-old-build.js'), 'stale file from an older build survived in the root .next mirror');
    assert(!left.some((p) => p.startsWith('.next/dev/') || p.startsWith('.next/cache/')), 'dev-server cache / compiler cache mirrored');
    assert(fs.readFileSync(path.join(sb, 'standalone', 'server.js'), 'utf8') === '// server', 'root standalone/ not refreshed from the fresh build');
    assert(left.includes('.next/BUILD_ID') && left.includes('frontend/.next/dev/server/x.js'), 'mirror incomplete or source dev cache touched');
  });
  await test('current build outputs (if present) contain no database artefacts', async () => {
    const roots = ['.next/standalone', 'frontend/.next/standalone', 'standalone'].map((p) => path.join(repoRoot, p)).filter(fs.existsSync);
    const found = [];
    for (const root of roots) (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules') continue;
        const p = path.join(d, e.name);
        const rel = path.relative(root, p).split(path.sep).join('/');
        if (/\.(db|db-wal|db-shm|db-journal|sqlite|sqlite3)$/i.test(e.name) || /^pg_(commerce|content)_/i.test(e.name) || rel === 'database' || rel === 'frontend/database') { found.push(path.relative(repoRoot, p)); continue; }
        if (e.isDirectory()) walk(p);
      }
    })(root);
    assert(found.length === 0, `database artefacts in build output: ${found.slice(0, 10).join(', ')}`);
    console.log(`        (${roots.length} standalone location(s) checked)`);
  });

  // ================================================================ B. credentials
  console.log('\nB. Hard-coded credentials removed');
  const RETIRED_SHAPE_LITERAL = /(['"`])(?:Admin|Faculty|Student)[A-Za-z]*Pass[A-Za-z0-9!@#$%^&*._-]+\1/;
  const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split(/\r?\n/).filter(Boolean);
  const codeFiles = listed.filter((f) => /\.(c|m)?(js|ts|tsx)$|\.(ps1|sh|sql|json)$/.test(f) && !/(^|\/)(node_modules|\.next|standalone|incident_evidence|isolated_acceptance_env)\//.test(f) && fs.existsSync(path.join(repoRoot, f)));
  await test(`no script or source file contains a retired shared test password (${codeFiles.length} files scanned)`, async () => {
    const hits = [];
    for (const f of codeFiles) {
      const src = fs.readFileSync(path.join(repoRoot, f), 'utf8');
      src.split(/\r?\n/).forEach((l, i) => { if (RETIRED_SHAPE_LITERAL.test(l)) hits.push(`${f}:${i + 1}`); });
    }
    assert(hits.length === 0, `retired password literals at: ${hits.join(', ')}`);
  });
  await test('no script pairs the real administrator mailbox with a password, nor seeds it', async () => {
    const hits = [];
    for (const f of codeFiles.filter((x) => x.startsWith('scripts/'))) {
      const L = fs.readFileSync(path.join(repoRoot, f), 'utf8').split(/\r?\n/);
      L.forEach((l, i) => {
        if (!/['"]admin@10qchallenge\.in['"]/.test(l)) return;
        const win = L.slice(Math.max(0, i - 2), i + 3).join('\n');
        if (/password\s*[:=]|passwordHash\s*:/.test(win)) hits.push(`${f}:${i + 1}`);
      });
    }
    assert(hits.length === 0, `admin mailbox paired with a password at: ${hits.join(', ')}`);
  });
  await test('every script that uses TEST_CREDS requires scripts/lib/test-credentials', async () => {
    const bad = codeFiles.filter((f) => f.startsWith('scripts/') && !f.startsWith('scripts/lib/') && /\.js$/.test(f))
      .filter((f) => { const s = fs.readFileSync(path.join(repoRoot, f), 'utf8'); return /TEST_CREDS\./.test(s) && !/require\(['"]\.\/lib\/test-credentials['"]\)/.test(s); });
    assert(bad.length === 0, bad.join(', '));
  });
  await test('the unused shared-password hashes were removed from scripts/lib/isolated-test-env.js', async () => {
    const s = fs.readFileSync(path.join(repoRoot, 'scripts', 'lib', 'isolated-test-env.js'), 'utf8');
    assert(!/(ADMIN|STUDENT|FACULTY)_HASH\s*=\s*'scrypt\$/.test(s), 'precomputed hash constants still present');
  });

  const TC = require('./lib/test-credentials');
  const noFile = { TEST_CREDENTIALS_FILE: path.join(parent, 'does-not-exist.json') };
  await test('test-credentials fails closed when no generated credential is configured', async () => {
    for (const k of Object.keys(TC.ACCOUNTS)) {
      let threw = false;
      try { TC.getTestCredentials(k, noFile); } catch (e) { threw = e instanceof TC.MissingTestCredentialError; }
      assert(threw, `account ${k} did not fail closed`);
    }
  });
  await test('test-credentials refuses the real administrator mailbox and the retired password shape', async () => {
    const strong = TC.generateTestPassword('Env');
    let t1 = false; try { TC.getTestCredentials('admin', { ...noFile, TEST_ADMIN_EMAIL: 'Admin@10QChallenge.in', TEST_ADMIN_PASSWORD: strong }); } catch (e) { t1 = /real administrator mailbox/.test(e.message); }
    assert(t1, 'real admin mailbox accepted');
    let t2 = false; try { TC.getTestCredentials('admin', { ...noFile, TEST_ADMIN_PASSWORD: 'AdminPass' + 'X1y2z3w4q5' }); } catch (e) { t2 = /retired shared test password/.test(e.message); }
    assert(t2, 'retired password shape accepted');
    let t3 = false; try { TC.getTestCredentials('admin', { ...noFile, TEST_ADMIN_PASSWORD: 'short1' }); } catch (e) { t3 = /too weak/.test(e.message); }
    assert(t3, 'weak password accepted');
  });
  await test('environment credentials are used; default admin identity is synthetic (@10qacceptance.local)', async () => {
    const pw = TC.generateTestPassword('Env');
    const c = TC.getTestCredentials('admin', { ...noFile, TEST_ADMIN_PASSWORD: pw });
    assert(c.password === pw && c.email === 'test.admin@10qacceptance.local' && c.source === 'environment', JSON.stringify({ email: c.email, source: c.source }));
  });
  await test('generated passwords are random, strong and satisfy the application strength rule', async () => {
    const a = TC.generateTestPassword(), b = TC.generateTestPassword();
    assert(a !== b && a.length >= 24 && /[A-Za-z]/.test(a) && /[0-9]/.test(a) && !TC.RETIRED_SHARED_PASSWORD_SHAPE.test(a), 'weak generated password');
    assert(TC.getRunPassword() === TC.getRunPassword(), 'runPassword must be stable within a process');
  });

  // ================================================================ C. real database (byte copies)
  console.log('\nC. Test credentials cannot authenticate against the real application database (byte copies)');
  const { DatabaseSync } = require('node:sqlite');
  const copies = REAL_LOGIN_DBS.filter(fs.existsSync).map((p, i) => { const c = path.join(parent, `login-copy-${i}.db`); fs.copyFileSync(p, c); return { src: path.relative(repoRoot, p), copy: c }; });
  const candidates = [];
  for (const k of Object.keys(TC.ACCOUNTS)) { try { const c = TC.getTestCredentials(k); candidates.push({ label: `${k} (${path.basename(String(c.source))})`, email: c.email, password: c.password }); } catch {} }
  candidates.push({ label: 'runPassword', email: null, password: TC.getRunPassword() });
  await test(`synthetic @10qacceptance.local identities do not exist in either real login database (${copies.length} copies)`, async () => {
    for (const { src, copy } of copies) {
      const db = new DatabaseSync(copy, { readOnly: true });
      const n = db.prepare("SELECT COUNT(*) AS c FROM users WHERE lower(email) LIKE '%@10qacceptance.local'").get().c;
      db.close();
      assert(Number(n) === 0, `${src}: ${n} synthetic identities present`);
    }
  });
  await test(`no configured/generated test credential authenticates any account in the real login databases (${candidates.length} credential(s))`, async () => {
    for (const { src, copy } of copies) {
      const db = new DatabaseSync(copy, { readOnly: true });
      const users = db.prepare('SELECT id, email, passwordHash FROM users').all();
      db.close();
      for (const cand of candidates) {
        const targets = cand.email ? users.filter((u) => String(u.email).toLowerCase() === cand.email.toLowerCase()) : users;
        const hit = targets.find((u) => verifyScrypt(cand.password, u.passwordHash));
        assert(!hit, `${src}: ${cand.label} authenticates user id ${hit && hit.id}`);
      }
    }
  });

  // ================================================================ D. temporary auth DB
  console.log('\nD. Self-seeding auth suites use a throw-away login database');
  await test('use-temporary-auth-db selects an isolated SQLite file in OS temp and refuses persistent stores', async () => {
    const probe = `const m=require(${JSON.stringify(path.join(repoRoot, 'scripts', 'lib', 'use-temporary-auth-db.js'))});console.log(JSON.stringify({mode:process.env.TEST_DATABASE_MODE,p:process.env.TEST_SQLITE_PATH,root:process.env.TEST_ENV_ROOT}))`;
    const env = { ...process.env }; for (const k of ['TEST_DATABASE_MODE', 'TEST_SQLITE_PATH', 'TEST_ENV_ROOT', 'DATA_STORE_DIR', 'DATABASE_URL']) delete env[k]; env.NODE_ENV = 'test';
    const ok = spawnSync(process.execPath, ['-e', probe], { env, encoding: 'utf8' });
    assert(ok.status === 0, ok.stderr);
    const o = JSON.parse(ok.stdout.trim());
    assert(o.mode === 'isolated' && path.resolve(o.p).startsWith(path.resolve(os.tmpdir())) && !/10q_auth_dev\.db/.test(o.p), JSON.stringify(o));
    try { fs.rmSync(o.root, { recursive: true, force: true }); } catch {}
    const refused = spawnSync(process.execPath, ['-e', probe], { env: { ...env, DATA_STORE_DIR: parent }, encoding: 'utf8' });
    assert(refused.status !== 0 && /DATA_STORE_DIR/.test(refused.stderr), 'DATA_STORE_DIR was not refused');
  });
  await test('run-auth-tests.js and test-phase3-auth.{js,mjs} no longer open database/10q_auth_dev.db', async () => {
    for (const f of ['run-auth-tests.js', 'test-phase3-auth.js', 'test-phase3-auth.mjs']) {
      const s = fs.readFileSync(path.join(repoRoot, 'scripts', f), 'utf8');
      assert(/use-temporary-auth-db/.test(s), `${f}: not isolated`);
      assert(!/DatabaseSync\(path\.join\(dbDir, '10q_auth_dev\.db'\)\)/.test(s), `${f}: still opens the development database`);
    }
  });
  await test('prepare-isolated-acceptance-env.js no longer seeds the real administrator mailbox and generates passwords', async () => {
    const s = fs.readFileSync(path.join(repoRoot, 'scripts', 'prepare-isolated-acceptance-env.js'), 'utf8');
    assert(!/email:\s*'admin@10qchallenge\.in'/.test(s), 'still seeds admin@10qchallenge.in');
    assert(/generateTestPassword\(/.test(s) && /OPERATOR_CREDENTIALS_DO_NOT_COMMIT\.json/.test(s), 'does not generate / record credentials');
    const r = fs.readFileSync(path.join(repoRoot, 'scripts', 'rotate-and-anonymize-isolated.js'), 'utf8');
    assert(!/standardAdmin\s*:/.test(r), 'rotate script still issues a credential for the real admin mailbox');
  });

  // ================================================================ E. financial reports
  console.log('\nE. Financial reporting: test-order classification with unchanged reconciliation totals');
  const work = path.join(parent, 'work');
  const store = path.join(parent, 'store');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  for (const f of fs.readdirSync(path.join(frontendDir, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(frontendDir, 'data', f), path.join(store, f));
  fs.cpSync(path.join(repoRoot, 'migrations'), path.join(parent, 'migrations'), { recursive: true });
  process.chdir(work);
  Object.assign(process.env, {
    TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: parent, TEST_SQLITE_PATH: path.join(parent, 'auth.db'), DATA_STORE_DIR: store,
    TEST_PGLITE_DIR: path.join(parent, 'pglite-commerce'), CONTENT_DATA_STORE_DIR: path.join(parent, 'content'), NODE_ENV: 'test',
    JWT_SECRET: 'p31c-' + crypto.randomBytes(24).toString('hex'),
  });
  delete process.env.DATABASE_URL;
  {
    // Test-harness only: one module instance per .ts file (see test-admin-phase2-completion.js).
    const Module = require('module');
    const slots = new Map();
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.') && e.name !== 'dist') walk(p); continue; }
        if (!/.(ts|tsx)$/.test(e.name)) continue;
        for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
      }
    })(path.join(frontendDir, 'lib'));
  }
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
  const { getCommerceDb } = await jiti.import('@/lib/commerce/db');
  const { runReport } = await jiti.import('@/lib/admin/reports');
  const { commerceSummary } = await jiti.import('@/lib/admin/operations-summary');
  const FC = await jiti.import('@/lib/admin/financial-classification');
  const policy = JSON.parse(fs.readFileSync(path.join(frontendDir, 'lib', 'identity', 'identity-policy.json'), 'utf8'));
  const TEST_EMAIL = policy.designatedTestIdentities[0].email;
  const stamp = Date.now();
  const db = await getCommerceDb();
  const courses = JSON.parse(fs.readFileSync(path.join(store, 'courses.json'), 'utf8'));
  const courseId = String((Array.isArray(courses) ? courses : courses.courses || [])[0]?.id ?? '1');
  const seedOrder = async (no, user, email, net, status, at) => (await db.query(
    `INSERT INTO commerce.orders (order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, coupon_code, billing_full_name, billing_email, billing_state_code, status, created_at, tax_inclusive_amount)
     VALUES ($1,$2,$3,$4,0,$4,NULL,'Seed Buyer',$5,'KA',$6,$7,$4) RETURNING id`, [no, user, courseId, net, email, status, at])).rows[0].id;
  const seedPaid = async (orderId, amt, at, ref) => {
    const a = (await db.query(`INSERT INTO commerce.payment_attempts (order_id, merchant_txn_id, attempted_amount, status, initiated_at) VALUES ($1,$2,$3,'SUCCESS',$4) RETURNING id`, [orderId, `T${ref}`, amt, at])).rows[0].id;
    return (await db.query(`INSERT INTO commerce.payments (order_id, payment_attempt_id, gateway_name, gateway_payment_id, amount, settlement_status, settled_at) VALUES ($1,$2,'PAYU',$3,$4,'SETTLED',$5) RETURNING id`, [orderId, a, `P${ref}`, amt, at])).rows[0].id;
  };
  const seedRefund = (orderId, paymentId, amt, at, ref) => db.query(`INSERT INTO commerce.refunds (order_id, payment_id, refund_reference, amount, reason, status, initiated_by, created_at) VALUES ($1,$2,$3,$4,'seed','CONFIRMED',1,$5)`, [orderId, paymentId, `R${ref}`, amt, at]);

  await test('seed: 2 genuine paid orders (2500 + 1999.50), 1 genuine pending, 1 TEST paid order (1000) with refunds', async () => {
    const g1 = await seedOrder(`G1-${stamp}`, 81001, 'real.buyer.one@example.org', 2500, 'PAID', '2026-05-10T05:00:00Z');
    const pg1 = await seedPaid(g1, 2500, '2026-05-10T05:05:00Z', `g1${stamp}`);
    const g2 = await seedOrder(`G2-${stamp}`, 81002, 'real.buyer.two@example.org', 1999.5, 'PARTIALLY_REFUNDED', '2026-05-11T05:00:00Z');
    const pg2 = await seedPaid(g2, 1999.5, '2026-05-11T05:05:00Z', `g2${stamp}`);
    await seedRefund(g2, pg2, 300, '2026-05-12T05:00:00Z', `g2${stamp}`);
    await seedOrder(`G3-${stamp}`, 81003, 'real.buyer.three@example.org', 1500, 'PENDING_PAYMENT', '2026-05-13T05:00:00Z');
    const t1 = await seedOrder(`T1-${stamp}`, 8, TEST_EMAIL.toUpperCase(), 1000, 'PARTIALLY_REFUNDED', '2026-05-14T05:00:00Z');
    const pt1 = await seedPaid(t1, 1000, '2026-05-14T05:05:00Z', `t1${stamp}`);
    await seedRefund(t1, pt1, 200, '2026-05-15T05:00:00Z', `t1${stamp}`);
    assert(pg1 && pt1);
  });
  const F = { from: '2026-05-01', to: '2026-05-31', courseId: null, exam: null };
  const val = (r, label) => { const s = r.summary.find((x) => x.label === label); if (!s) throw new Error(`summary '${label}' missing: ${r.summary.map((x) => x.label).join(' | ')}`); return s.value; };
  await test('revenue: reconciliation totals INCLUDE the test order (5499.50 settled, 500 refunds, 4999.50 net)', async () => {
    const r = await runReport('revenue', F);
    assert(val(r, 'Settled payments (gross)') === 5499.5 && val(r, 'Confirmed refunds') === 500 && val(r, 'Net recognised revenue') === 4999.5 && val(r, 'Settled payment count') === 3, JSON.stringify(r.summary));
  });
  await test('revenue: genuine commercial figures EXCLUDE the test order; genuine + test = reconciliation', async () => {
    const r = await runReport('revenue', F);
    assert(val(r, 'Genuine commercial settled payments (excludes test orders)') === 4499.5, 'genuine settled');
    assert(val(r, 'Genuine commercial confirmed refunds') === 300 && val(r, 'Genuine commercial net revenue') === 4199.5, 'genuine net');
    assert(val(r, 'Test-order settled payments (in reconciliation, not commercial)') === 1000 && val(r, 'Test-order settled payment count') === 1 && val(r, 'Test-order confirmed refunds') === 200, 'test split');
    assert(val(r, 'Genuine commercial settled payments (excludes test orders)') + val(r, 'Test-order settled payments (in reconciliation, not commercial)') === val(r, 'Settled payments (gross)'), 'split does not reconcile');
    const row = r.rows[0];
    assert(row.gross === row.genuineGross + row.testGross, JSON.stringify(row));
    assert(r.breakdown.some((b) => /Test-order analysis/.test(b.label) && b.rows.length === 1 && b.rows[0].amount === 1000), 'test-order analysis breakdown');
    assert(r.notes.some((n) => /GATEWAY RECONCILIATION/.test(n)) && r.notes.includes(FC.TEST_ORDER_REPORTING_NOTE), 'notes');
  });
  await test('payments: successful amount unchanged (reconciliation); rows classified; test payment listed, not hidden', async () => {
    const r = await runReport('payments', F);
    assert(val(r, 'Successful (SETTLED) payments') === 3 && val(r, 'Successful payment amount') === 5499.5, JSON.stringify(r.summary));
    assert(val(r, 'Genuine commercial SETTLED payment amount (excludes test orders)') === 4499.5 && val(r, 'Test-order SETTLED payments (in reconciliation)') === 1, 'split');
    assert(r.rows.length === 3 && r.rows.filter((x) => x.classification === 'TEST').length === 1 && r.columns.some((c) => c.key === 'classification'), 'rows');
  });
  await test('orders and refunds reports: classification column; totals unchanged', async () => {
    const o = await runReport('orders', F);
    assert(val(o, 'Orders created') === 4 && val(o, 'Paid orders') === 3 && val(o, 'Pending payment') === 1, JSON.stringify(o.summary));
    assert(val(o, 'Genuine commercial paid orders (excludes test orders)') === 2 && val(o, 'Test orders (designated test identities, all statuses)') === 1, 'order split');
    assert(o.rows.find((x) => x.orderNumber === `T1-${stamp}`).classification === 'TEST' && o.rows.find((x) => x.orderNumber === `G1-${stamp}`).classification === 'GENUINE', 'order rows');
    const rf = await runReport('refunds', F);
    assert(val(rf, 'Confirmed refund amount') === 500 && val(rf, 'Genuine commercial confirmed refunds (excludes test orders)') === 300 && val(rf, 'Test-order refund records') === 1, JSON.stringify(rf.summary));
  });
  await test('dashboard commerceSummary: reconciliation fields unchanged; additive genuine/test split reconciles', async () => {
    const s = await commerceSummary();
    const d = s.data || s;
    assert(d.settledPayments && d.settledPayments.amount === 5499.5 && d.confirmedRefunds.amount === 500 && d.netRecognisedRevenue === 4999.5, JSON.stringify(d.settledPayments));
    assert(d.genuineCommercial.settledPayments.amount === 4499.5 && d.genuineCommercial.netRevenue === 4199.5, JSON.stringify(d.genuineCommercial));
    assert(d.testOrders.orders === 1 && d.testOrders.settledPayments.amount === 1000 && d.testOrders.confirmedRefunds.amount === 200, JSON.stringify(d.testOrders));
  });
  await test('classification is read-only: order/payment/refund rows unchanged by reporting', async () => {
    const snap = async () => JSON.stringify((await db.query(`SELECT (SELECT json_agg(o ORDER BY id) FROM commerce.orders o) AS o, (SELECT json_agg(p ORDER BY id) FROM commerce.payments p) AS p, (SELECT json_agg(r ORDER BY id) FROM commerce.refunds r) AS r`)).rows[0]);
    const before = await snap();
    for (const k of ['orders', 'payments', 'revenue', 'refunds']) await runReport(k, F);
    await commerceSummary();
    assert(before === await snap(), 'reporting changed commerce records');
  });
  await test('splitByClassification: paisa-exact, case-insensitive, genuine + test === reconciliation', async () => {
    const rows = [{ billing_email: 'a@x.org', amount: '0.10' }, { billing_email: 'b@x.org', amount: 0.2 }, { billing_email: ` ${TEST_EMAIL.toUpperCase()} `, amount: '0.30' }, { billing_email: null, amount: 1 }];
    const s = FC.splitByClassification(rows, (r) => r.amount);
    assert(s.reconciliation.amount === 1.6 && s.genuine.amount === 1.3 && s.test.amount === 0.3 && s.reconciliation.count === 4 && s.test.count === 1, JSON.stringify(s));
    assert(FC.classifyOrder({ billing_email: null }) === 'GENUINE' && FC.classifyOrder({ billingEmail: TEST_EMAIL }) === 'TEST', 'classifyOrder');
  });

  try { await db.close(); } catch {}
  console.log(`\nPhase 3.1C: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
