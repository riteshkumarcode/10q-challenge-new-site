#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 4.2 production configuration tests (no network, no database, no secrets printed)
//
//   A. PayU mode: only runtime PAYU_ENV; never inferred from URLs; typed configuration errors
//   B. Production environment validation (startup gate) and placeholder-secret rejection (JWT)
//   C. PostgreSQL TLS policy (parsed host, SSL URL parameters stripped, no weakening in production)
//   D. Packaging / deployment files: migrations, health routes, single process, legacy retirement,
//      Caddy canonical redirects and internal-route blocking
// ==============================================================================
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const repo = path.resolve(__dirname, '..');
const frontendDir = path.join(repo, 'frontend');
let passed = 0, failed = 0;
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  PASS ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
const rnd = () => crypto.randomBytes(36).toString('base64');
const read = (p) => fs.readFileSync(path.join(repo, p), 'utf8').replace(/\r\n/g, '\n');

(async () => {
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: false });
  const payu = await jiti.import(path.join(frontendDir, 'lib/commerce/payu.ts'));
  const cfg = await jiti.import(path.join(frontendDir, 'lib/config/production-env.ts'));
  const tls = await jiti.import(path.join(frontendDir, 'lib/db-tls.ts'));

  console.log('\nA. PayU mode');
  const mode = (env) => { try { return payu.resolvePayuMode(env); } catch (e) { return e; } };
  await test('production + PAYU_ENV=production -> production', () => assert(mode({ NODE_ENV: 'production', PAYU_ENV: 'production' }) === 'production'));
  await test('sandbox / test / mixed case -> sandbox', () => {
    for (const v of ['sandbox', 'test', ' SANDBOX ']) assert(mode({ NODE_ENV: 'production', PAYU_ENV: v }) === 'sandbox', v);
  });
  await test('production without PAYU_ENV -> PaymentConfigurationError (message kept for p22)', () => {
    const e = mode({ NODE_ENV: 'production' });
    assert(e instanceof payu.PaymentConfigurationError && /PAYU_ENV must be set explicitly/.test(e.message));
  });
  await test('production URL NEVER implies live mode (no PAYU_ENV, production app/site URL)', () => {
    const e = mode({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://10qchallenge.tech', NEXT_PUBLIC_SITE_URL: 'https://10qchallenge.tech', APP_URL: 'https://10qchallenge.tech' });
    assert(e instanceof payu.PaymentConfigurationError, 'must refuse, not infer production');
  });
  await test('NEXT_PUBLIC_PAYU_ENV is ignored (build-time value cannot select the mode)', () => {
    assert(mode({ NODE_ENV: 'production', NEXT_PUBLIC_PAYU_ENV: 'production' }) instanceof payu.PaymentConfigurationError);
    assert(mode({ NODE_ENV: 'development', NEXT_PUBLIC_PAYU_ENV: 'production' }) === 'sandbox');
  });
  await test('invalid value refused in every environment, value not echoed', () => {
    for (const ne of ['production', 'development', 'test']) {
      const e = mode({ NODE_ENV: ne, PAYU_ENV: 'live-zzqv' });
      assert(e instanceof payu.PaymentConfigurationError && !/zzqv/.test(e.message), ne);
    }
  });
  await test('development without PAYU_ENV -> sandbox', () => assert(mode({ NODE_ENV: 'development' }) === 'sandbox'));
  await test('assertConfigured: production + sandbox key -> PaymentConfigurationError', () => {
    const keep = { ...process.env };
    try {
      Object.assign(process.env, { NODE_ENV: 'production', PAYU_ENV: 'production', PAYU_MERCHANT_KEY: 'gtKFFx', PAYU_MERCHANT_SALT: rnd() });
      let err = null; try { payu.PayUService.assertConfigured(); } catch (e) { err = e; }
      assert(err instanceof payu.PaymentConfigurationError, String(err));
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  });
  await test('create-order checks payment configuration BEFORE creating an order and answers 503', () => {
    const s = read('frontend/app/api/checkout/create-order/route.ts');
    const a = s.indexOf('PayUService.assertConfigured()'), b = s.indexOf('OrderService.createOrder(');
    assert(a > 0 && b > a, 'assertConfigured must precede createOrder');
    assert(/PaymentConfigurationError[\s\S]{0,400}status: 503/.test(s), '503 mapping');
  });

  console.log('\nB. Production environment validation');
  const CA = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
  const good = () => ({
    NODE_ENV: 'production', DATA_STORE_DIR: '/data', DATABASE_URL: 'postgresql://tenq_app:' + crypto.randomBytes(12).toString('hex') + '@postgres:5432/tenq',
    PGSSLROOTCERT: '/run/tenq-tls/ca.crt', JWT_SECRET: rnd(), CRON_SECRET: rnd(), INTERNAL_REVALIDATION_SECRET: rnd(),
    APP_URL: 'https://10qchallenge.tech', PAYU_ENV: 'sandbox', PASSWORD_BLOCKLIST_FILE: '/run/tenq-config/password-blocklist.json',
  });
  const probs = (env, built = 'https://10qchallenge.tech') => cfg.productionEnvironmentProblems(env, built);
  await test('complete production configuration -> no problems', () => { const p = probs(good()); assert(p.length === 0, p.join(' | ')); });
  await test('Phase 4.4: a relative PASSWORD_BLOCKLIST_FILE -> refused', () => { const e = good(); e.PASSWORD_BLOCKLIST_FILE = 'config/blocklist.json'; assert(probs(e).some((p) => /PASSWORD_BLOCKLIST_FILE must be an absolute path/.test(p)), probs(e).join(' | ')); });
  for (const k of ['DATA_STORE_DIR', 'DATABASE_URL', 'JWT_SECRET', 'CRON_SECRET', 'INTERNAL_REVALIDATION_SECRET', 'APP_URL', 'PAYU_ENV', 'PASSWORD_BLOCKLIST_FILE']) {
    await test(`missing ${k} -> refused`, () => { const e = good(); delete e[k]; assert(probs(e).some((p) => p.includes(k.replace('JWT_SECRET', 'JWT_SECRET'))), probs(e).join(' | ')); });
  }
  await test('messages never contain secret values', () => {
    const e = good(); e.JWT_SECRET = 'short-zzqv'; e.CRON_SECRET = 'change_me_' + 'q'.repeat(30); e.PAYU_ENV = 'zzqvmode';
    const all = probs(e).join(' ');
    assert(!/zzqv|change_me_q/.test(all), 'value leaked');
  });
  const published = ['10QChallenge_SecureKey_SuperSecret_2025_Min256BitsLong!', '10QChallenge_SecureKey_SuperSecret_2026_Minimum256BitsLongRequired!'];
  await test('published repository secrets (old example + dev fallback) refused', () => {
    for (const v of published) assert(cfg.productionSecretProblem('JWT_SECRET', v), 'accepted a published secret');
  });
  await test('placeholders / low-variety refused; generated secrets accepted', () => {
    for (const v of ['change_me_please_change_me_please_1234', 'replace-with-a-long-random-string-0000000', 'your_jwt_secret_goes_here_0123456789abc', '<generate with openssl rand -base64 48>', 'a'.repeat(64), 'abababababababababababababababababab'])
      assert(cfg.productionSecretProblem('X', v), 'accepted: placeholder #' + v.length);
    for (let i = 0; i < 200; i++) assert(cfg.productionSecretProblem('X', rnd()) === null, 'rejected a generated secret');
  });
  await test('JWT signing refuses the old .env.production.example phrase in production', async () => {
    const keep = { ...process.env };
    try {
      Object.assign(process.env, { NODE_ENV: 'production', JWT_SECRET: published[0] });
      const jwt = await jiti.import(path.join(frontendDir, 'lib/auth/jwt.ts'));
      let err = null; try { await jwt.signJwt({ userId: 1, email: 'x@10qacceptance.local', role: 'STUDENT', sessionId: 's', fullName: 'x' }); } catch (e) { err = e; }
      assert(err && err.name === 'JwtConfigurationError', String(err && err.message));
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  });
  await test('http / localhost application URL refused in production', () => {
    assert(probs({ ...good(), APP_URL: 'http://10qchallenge.tech' }).some((p) => /https/.test(p)));
    assert(probs(good(), 'http://localhost:3000').some((p) => /compiled/.test(p)));
  });
  await test('runtime APP_URL different from the compiled URL -> refused (rebuild required)', () => {
    assert(probs({ ...good(), APP_URL: 'https://10qchallenge.com' }).some((p) => /does not match/.test(p)));
  });
  await test('LOCAL_PRODUCTION_REHEARSAL: loopback http accepted; refused with the real domain', () => {
    const e = { ...good(), LOCAL_PRODUCTION_REHEARSAL: 'true', APP_URL: 'http://127.0.0.1:3105', DATABASE_URL: 'postgresql://u:p@127.0.0.1:54329/db' };
    delete e.CRON_SECRET; delete e.INTERNAL_REVALIDATION_SECRET; delete e.PGSSLROOTCERT;
    assert(probs(e, 'http://localhost:3000').length === 0, probs(e, 'http://localhost:3000').join(' | '));
    assert(probs({ ...e, APP_URL: 'https://10qchallenge.tech' }, 'https://10qchallenge.tech').some((p) => /LOCAL_PRODUCTION_REHEARSAL/.test(p)));
    assert(probs({ ...e, CRON_SECRET: 'weak' }, 'http://localhost:3000').some((p) => /CRON_SECRET/.test(p)), 'weak secret still refused in rehearsal');
  });
  await test('PAYU_ENV=production requires non-sandbox, non-placeholder merchant credentials', () => {
    assert(probs({ ...good(), PAYU_ENV: 'production' }).some((p) => /PAYU_MERCHANT_KEY/.test(p)));
    assert(probs({ ...good(), PAYU_ENV: 'production', PAYU_MERCHANT_KEY: 'gtKFFx', PAYU_MERCHANT_SALT: rnd() }).some((p) => /PAYU_MERCHANT_KEY/.test(p)));
    assert(probs({ ...good(), PAYU_ENV: 'production', PAYU_MERCHANT_KEY: 'k' + rnd(), PAYU_MERCHANT_SALT: rnd(), PAYU_PAYMENT_URL: 'https://test.payu.in/_payment' }).some((p) => /PAYU_PAYMENT_URL/.test(p)));
  });
  await test('PostgreSQL TLS cannot be weakened in production', () => {
    assert(probs({ ...good(), DATABASE_URL: good().DATABASE_URL + '?sslmode=no-verify' }).some((p) => /SSL parameters/.test(p)));
    assert(probs({ ...good(), DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' }).some((p) => /DATABASE_SSL_REJECT_UNAUTHORIZED/.test(p)));
    const e = good(); delete e.PGSSLROOTCERT; assert(probs(e).some((p) => /trusted CA/.test(p)));
    assert(probs({ ...e, DATABASE_SSL_CA: CA }).length === 0);
  });
  await test('startup gate wired: instrumentation exits 78 on configuration problems', () => {
    const s = read('frontend/instrumentation-node.ts');
    assert(/productionEnvironmentProblems\(process\.env, process\.env\.NEXT_PUBLIC_APP_URL\)/.test(s) && (s.match(/process\.exit\(78\)/g) || []).length >= 2 && /phase-production-build/.test(s));
  });

  console.log('\nC. PostgreSQL TLS policy');
  await test('remote host -> verified TLS; "localhost" inside db/user name no longer disables TLS', () => {
    const t = tls.postgresPoolTarget('postgresql://localhost_user:p@db.example.invalid:5432/localhost_db');
    assert(t.ssl && t.ssl.rejectUnauthorized === true, JSON.stringify(t.ssl));
  });
  await test('loopback host -> no TLS; DATABASE_SSL=require forces verified TLS', () => {
    assert(tls.postgresPoolTarget('postgresql://u:p@127.0.0.1:5432/d').ssl === false);
    process.env.DATABASE_SSL = 'require';
    try { const t = tls.postgresPoolTarget('postgresql://u:p@127.0.0.1:5432/d'); assert(t.ssl && t.ssl.rejectUnauthorized === true); } finally { delete process.env.DATABASE_SSL; }
  });
  await test('SSL URL parameters are stripped (sslmode=no-verify cannot override verification)', () => {
    const t = tls.postgresPoolTarget('postgresql://u:p@postgres:5432/d?sslmode=no-verify&application_name=x&SSL=false');
    assert(!/sslmode|ssl=/i.test(t.connectionString) && /application_name=x/.test(t.connectionString) && t.ssl.rejectUnauthorized === true);
  });
  await test('DATABASE_SSL_REJECT_UNAUTHORIZED=false ignored in production, honoured in development only', () => {
    const keep = process.env.NODE_ENV;
    process.env.DATABASE_SSL_REJECT_UNAUTHORIZED = 'false';
    try {
      process.env.NODE_ENV = 'production'; assert(tls.postgresPoolTarget('postgresql://u:p@postgres/d').ssl.rejectUnauthorized === true);
      process.env.NODE_ENV = 'development'; assert(tls.postgresPoolTarget('postgresql://u:p@postgres/d').ssl.rejectUnauthorized === false);
    } finally { process.env.NODE_ENV = keep; delete process.env.DATABASE_SSL_REJECT_UNAUTHORIZED; }
  });
  await test('both pools use the shared TLS policy (no substring host check left)', () => {
    for (const f of ['frontend/lib/commerce/db.ts', 'frontend/lib/content/db.ts']) {
      const s = read(f);
      assert(/postgresPoolTarget\(databaseUrl\)/.test(s) && !/databaseUrl\.includes\('localhost'\)/.test(s), f);
    }
  });

  console.log('\nD. Packaging and deployment files');
  await test('every migration file registered in lib/commerce/db.ts is packaged by sync-build', () => {
    const reg = [...read('frontend/lib/commerce/db.ts').matchAll(/path\.join\('(commerce|learning)', '([0-9][^']+\.sql)'\)/g)].map((m) => `${m[1]}/${m[2]}`);
    const sb = read('scripts/sync-build.js');
    assert(reg.length >= 9, 'found ' + reg.length);
    for (const m of [...reg, 'content/01_blog_cms_schema.sql']) assert(sb.includes(`'${m}'`), 'not packaged: ' + m);
    assert(!/drafts\//.test(sb.split('REQUIRED_MIGRATIONS')[1].split('];')[0]), 'drafts must not be packaged');
  });
  await test('sync-build copies identical (both npm postbuild paths package migrations)', () => {
    assert(fs.readFileSync(path.join(repo, 'scripts/sync-build.js')).equals(fs.readFileSync(path.join(frontendDir, 'sync-build.js'))));
  });
  await test('sync-build in a sandbox: migrations packaged into standalone/, drafts excluded', () => {
    const sb = fs.mkdtempSync(path.join(require('os').tmpdir(), 'p42-sb-'));
    try {
      const w = (p, c) => { fs.mkdirSync(path.dirname(path.join(sb, p)), { recursive: true }); fs.writeFileSync(path.join(sb, p), c); };
      w('frontend/package.json', '{}'); w('frontend/app/.keep', ''); w('frontend/.next/BUILD_ID', 'x'); w('frontend/.next/standalone/frontend/server.js', '// s');
      for (const d of ['commerce', 'learning', 'content', 'drafts']) for (const f of fs.readdirSync(path.join(repo, 'migrations', d))) w(`migrations/${d}/${f}`, fs.readFileSync(path.join(repo, 'migrations', d, f)));
      const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'sync-build.js')], { cwd: sb, encoding: 'utf8' });
      assert(r.status === 0, `exit ${r.status}: ${(r.stderr || '').slice(0, 300)}`);
      for (const st of ['standalone', '.next/standalone']) {
        assert(fs.existsSync(path.join(sb, st, 'migrations/content/01_blog_cms_schema.sql')), st + ' content');
        assert(fs.existsSync(path.join(sb, st, 'migrations/commerce/07_order_lifecycle.sql')), st + ' commerce');
        assert(!fs.existsSync(path.join(sb, st, 'migrations/drafts')), st + ' drafts shipped');
      }
      fs.rmSync(path.join(sb, 'migrations/content/01_blog_cms_schema.sql'));
      const r2 = spawnSync(process.execPath, [path.join(repo, 'scripts', 'sync-build.js')], { cwd: sb, encoding: 'utf8' });
      assert(r2.status !== 0 && /required migrations missing/.test(r2.stderr), 'missing migration must fail the build');
    } finally { fs.rmSync(sb, { recursive: true, force: true }); }
  });
  await test('content schema: missing migration file fails visibly (no silent skip)', () => {
    const s = read('frontend/lib/content/db.ts');
    assert(/if \(!migrationSql\) \{\s*throw new Error/.test(s) && !/if \(migrationSql\) \{/.test(s));
  });
  await test('health routes: liveness has no dependencies; readiness returns only ok/fail', () => {
    const live = read('frontend/app/api/health/live/route.ts'), ready = read('frontend/app/api/health/ready/route.ts');
    assert(!/import .*(database|db)/i.test(live), 'liveness must not touch databases');
    assert(/SELECT 1/.test(ready) && /TIMEOUT_MS/.test(ready) && !/err(or)?\.message/.test(ready.split('export async function GET')[1]), 'readiness body');
    const mw = read('frontend/middleware.ts'); assert(!/\/api/.test(mw.split('matcher')[1].split(']')[0]), 'middleware must not match /api');
  });
  await test('single process: PM2 configs pinned to 1 fork instance; compose app has 1 replica', () => {
    for (const f of ['ecosystem.config.js', 'frontend/ecosystem.config.js']) { const s = read(f); assert(/instances: 1,/.test(s) && /exec_mode: 'fork'/.test(s) && !/cluster'/.test(s.replace(/\/\/.*$/gm, '')), f); }
    const c = read('deploy/docker-compose.production.yml'); assert(/replicas: 1/.test(c));
  });
  await test('compose: PostgreSQL has no published ports, TLS on, internal network; hba rejects non-TLS', () => {
    const c = read('deploy/docker-compose.production.yml');
    const pg = c.split(/\n  postgres:\n/)[1].split(/\nnetworks:\n/)[0];
    assert(!/^\s+ports:/m.test(pg), 'postgres ports published');
    assert(/-c ssl=on/.test(pg) && /networks: \[db\]/.test(pg) && /internal: true/.test(c));
    const hba = read('deploy/postgres/pg_hba.conf'); assert(/hostnossl\s+all\s+all\s+0\.0\.0\.0\/0\s+reject/.test(hba) && !/^host\s/m.test(hba));
  });
  await test('Caddy: canonical .tech, 301 for www.tech, no site block or redirect for the old .in domain, HSTS, internal + readiness blocked', () => {
    const c = read('deploy/Caddyfile');
    assert(/^10qchallenge\.tech \{\n\timport app_proxy/m.test(c) && /^www\.10qchallenge\.tech \{[\s\S]*?redir https:\/\/10qchallenge\.tech\{uri\} permanent/m.test(c));
    const active = c.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    assert(!/10qchallenge\.in\b/.test(active), 'the old .in domain appears in an active Caddy directive');
    assert(/Strict-Transport-Security/.test(c) && /@internal path \/api\/internal\/\* \/api\/health\/ready/.test(c) && /respond @internal 404/.test(c));
  });
  await test('legacy .NET/SQL Server compose retired: not at root, archive redacted, no secret from it in active files', () => {
    assert(!fs.existsSync(path.join(repo, 'docker-compose.yml')) && !fs.existsSync(path.join(frontendDir, 'Dockerfile')));
    // The retired file is read from the LAST commit that still contained it (W-49-3): HEAD while the
    // retirement is uncommitted, otherwise the parent of the commit that deleted it. Never a fixed HEAD.
    const git = (args) => (spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout || '');
    let orig = git(['show', 'HEAD:docker-compose.yml']);
    if (!orig) {
      const deletedIn = git(['log', '-1', '--format=%H', '--diff-filter=D', 'HEAD', '--', 'docker-compose.yml']).trim();
      if (/^[0-9a-f]{40}$/.test(deletedIn)) orig = git(['show', `${deletedIn}^:docker-compose.yml`]);
    }
    const secrets = [...orig.matchAll(/(?:SA_PASSWORD=|Password=|Jwt__Key=|MerchantKey=\$\{[A-Z_]+:-)([^;\s}]+)/g)].map((m) => m[1]).filter((v) => v.length >= 6);
    assert(secrets.length >= 2, 'could not read retired values from git history');
    const active = ['legacy/dotnet-sqlserver/docker-compose.legacy.yml.ARCHIVED', 'Dockerfile', '.dockerignore', 'deploy/docker-compose.production.yml', 'deploy/Caddyfile', 'deploy/env/app.env.example', 'deploy/env/postgres.env.example', '.env.production.example', '.github/workflows/ci-cd.yml'];
    for (const f of active) { const s = read(f); for (const v of secrets) assert(!s.includes(v), `retired credential present in ${f}`); }
  });
  await test('Node 24: Dockerfile, CI (.nvmrc) and engines agree; no Node 20 in active build files', () => {
    assert(/^ARG NODE_IMAGE=node:24-bookworm-slim$/m.test(read('Dockerfile')));
    assert(read('.nvmrc').trim() === '24' && /node-version-file: \.nvmrc/.test(read('.github/workflows/ci-cd.yml')));
    for (const f of ['package.json', 'frontend/package.json']) assert(JSON.parse(read(f)).engines.node === '>=24.0.0 <25', f);
    assert(!/node:20|node-version: 20|dotnet/i.test(read('Dockerfile') + read('.github/workflows/ci-cd.yml')));
  });
  await test('.env.production.example: no stale keys, no usable secret', () => {
    const s = read('.env.production.example');
    assert(!/NEXT_PUBLIC_API_URL|NEXT_PUBLIC_PAYU_KEY/.test(s) && /^PAYU_ENV=sandbox$/m.test(s) && /^JWT_SECRET=$/m.test(s));
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
