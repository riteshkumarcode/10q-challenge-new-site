// ==============================================================================
// 10Q CHALLENGE — mandatory target guard for HTTP-driven commerce suites
//   (scripts/test-invoices-feature12.js, scripts/test-commerce-feature11.js)
//
// These suites create users' orders, coupons, payments, refunds and invoices THROUGH the server
// under test. Before this guard they defaulted to http://127.0.0.1:3000 (whatever server runs
// there, possibly one on the real development databases) and the invoice suite opened
// database/pg_commerce_dev directly when neither PORT nor isolated mode was set.
//
// assertIsolatedHttpTarget() refuses (exit 2, before any request or write) unless:
//   1. TEST_DATABASE_MODE=isolated and NODE_ENV is not production; DATABASE_URL is unset;
//   2. PORT is set explicitly and the target host is 127.0.0.1/localhost;
//   3. DATA_STORE_DIR (the server's data store, used for expected prices) is inside
//      isolated_acceptance_env/ — or inside a registered environment outside the repository
//      (ISOLATED_ENV_ROOT + ISOLATED_HTTP_SUITE_ENV.json marker, Phase 3.19) — and is not a real
//      repository data folder;
//   4. no PGlite/SQLite path names a development database (pg_commerce_dev, 10q_auth_dev.db);
//   5. AUTH_COOKIE_NAME / CSRF_COOKIE_NAME are the isolated names (*_isolated), and the server
//      itself proves it is the isolated acceptance server: an unauthenticated GET /api/auth/csrf
//      (no database write) must set a cookie named CSRF_COOKIE_NAME.
// ==============================================================================
const fs = require('fs');
const path = require('path');
const http = require('http');

const REPO = path.resolve(__dirname, '..', '..');
const ISOLATED_ROOT = path.join(REPO, 'isolated_acceptance_env');
const REAL_DATA = [path.join(REPO, 'data'), path.join(REPO, 'frontend', 'data'), path.join(REPO, 'frontend', 'src', 'data'), path.join(REPO, 'database'), path.join(REPO, 'frontend', 'database')];

const norm = (p) => path.resolve(p).toLowerCase();
const within = (child, parent) => { const c = norm(child), p = norm(parent); return c === p || c.startsWith(p + path.sep); };
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

function registeredRoot(env) {
  if (!env.ISOLATED_ENV_ROOT) return { ok: false, reason: 'not set' };
  const root = real(env.ISOLATED_ENV_ROOT);
  if (within(root, REPO)) return { ok: false, reason: `ISOLATED_ENV_ROOT must be outside the repository (got ${root})` };
  let marker = null;
  try { marker = JSON.parse(fs.readFileSync(path.join(root, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8')); } catch { /* missing */ }
  if (!marker || marker.purpose !== 'isolated-http-suites' || norm(marker.root || '') !== norm(root)) return { ok: false, reason: `ISOLATED_ENV_ROOT ${root} has no valid ISOLATED_HTTP_SUITE_ENV.json registration marker` };
  return { ok: true, root };
}

function checkEnvironment({ baseUrl, pgliteDir }, env = process.env) {
  const problems = [];
  if (env.TEST_DATABASE_MODE !== 'isolated') problems.push('TEST_DATABASE_MODE must be "isolated"');
  if (env.NODE_ENV === 'production') problems.push('NODE_ENV=production is refused');
  if (env.DATABASE_URL) problems.push('DATABASE_URL must not be set');
  if (!env.PORT) problems.push('PORT must be set explicitly (no default target server)');
  let host = '';
  try { host = new URL(baseUrl).hostname; } catch { problems.push(`invalid base URL ${baseUrl}`); }
  if (host && !['127.0.0.1', 'localhost'].includes(host)) problems.push(`target host must be local (got ${host})`);
  const store = env.DATA_STORE_DIR;
  // Phase 3.19: a freshly prepared, REGISTERED environment outside the repository is equivalent to
  // isolated_acceptance_env/ (scripts/prepare-http-suite-env.js). It must carry the registration
  // marker naming its own real path; every other check below still applies unchanged.
  const registered = registeredRoot(env);
  if (env.ISOLATED_ENV_ROOT && !registered.ok) problems.push(registered.reason);
  const allowedRoot = registered.ok ? registered.root : ISOLATED_ROOT;
  if (!store) problems.push('DATA_STORE_DIR must point at the isolated server data store');
  else {
    const r = real(store);
    if (!within(r, allowedRoot)) problems.push(`DATA_STORE_DIR must be inside ${registered.ok ? 'the registered isolated environment' : 'isolated_acceptance_env/'} (got ${r})`);
    if (REAL_DATA.some((d) => within(r, d))) problems.push(`DATA_STORE_DIR is a real repository data folder (${r})`);
  }
  for (const [name, p] of [['TEST_PGLITE_DIR / suite PGlite path', pgliteDir || env.TEST_PGLITE_DIR], ['TEST_SQLITE_PATH', env.TEST_SQLITE_PATH]]) {
    if (!p) continue;
    const r = real(p);
    if (/pg_commerce_dev|pg_content_dev|10q_auth_dev\.db/i.test(r) || REAL_DATA.some((d) => within(r, d))) problems.push(`${name} names a development database (${r})`);
  }
  for (const k of ['AUTH_COOKIE_NAME', 'CSRF_COOKIE_NAME']) {
    if (!/_isolated$/.test(String(env[k] || ''))) problems.push(`${k} must be the isolated cookie name (*_isolated)`);
  }
  return problems;
}

function probeIsolatedServer(baseUrl, csrfCookieName) {
  return new Promise((resolve) => {
    const u = new URL('/api/auth/csrf', baseUrl);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'GET', timeout: 15000 }, (res) => {
      res.resume();
      const cookies = [].concat(res.headers['set-cookie'] || []);
      resolve(cookies.some((c) => c.startsWith(`${csrfCookieName}=`)) ? null : `server at ${baseUrl} did not identify as the isolated acceptance server (no ${csrfCookieName} cookie)`);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve(`server at ${baseUrl} not reachable (${e.message})`));
    req.end();
  });
}

async function assertIsolatedHttpTarget({ suite, baseUrl, pgliteDir }) {
  const problems = checkEnvironment({ baseUrl, pgliteDir });
  if (!problems.length) {
    const p = await probeIsolatedServer(baseUrl, process.env.CSRF_COOKIE_NAME);
    if (p) problems.push(p);
  }
  if (problems.length) {
    console.error(`[GUARD] ${suite}: refusing to run.\n  - ${problems.join('\n  - ')}`);
    console.error('  Run against the isolated acceptance server, for example:\n' +
      '    node scripts/prepare-isolated-acceptance-env.js\n' +
      '    PAYU_POST_SERVICE_URL=http://127.0.0.1:47123 node scripts/start-isolated-server.js\n' +
      '    TEST_DATABASE_MODE=isolated PORT=3005 DATA_STORE_DIR=isolated_acceptance_env/data \\\n' +
      '      AUTH_COOKIE_NAME=10q_auth_token_isolated CSRF_COOKIE_NAME=10q_csrf_token_isolated \\\n' +
      `      PAYU_VERIFY_STUB_PORT=47123 TEST_PGLITE_DIR=isolated_acceptance_env/database/pg_commerce_isolated node scripts/${suite}.js`);
    process.exit(2);
  }
  console.log(`[GUARD] ${suite}: isolated target verified (${baseUrl}, data store ${path.relative(REPO, real(process.env.DATA_STORE_DIR))})`);
}

/** The attempt store the server under test uses (the isolated copy), for the protected-attempt invariant. */
function isolatedAttemptsFile() {
  const store = process.env.DATA_STORE_DIR;
  return [path.join(store, 'test-attempts.json'), path.join(store, 'data', 'test-attempts.json')].find((p) => fs.existsSync(p)) || path.join(store, 'test-attempts.json');
}

/**
 * Phase 3.19: attempts invariant for HTTP suites.
 *   isolated_acceptance_env/ (holds the historical copy): the original canonical check.
 *   registered environment (never holds real attempts): the repository's protected
 *   data/test-attempts.json must still match the canonical hash (read-only), AND the server's
 *   attempts store must be byte-identical before and after the run (commerce never touches it).
 */
let attemptsBaseline = null;
function attemptsInvariantCheck(stage) {
  const { verifyProtectedAttemptsInvariant } = require('./invariants');
  if (!registeredRoot(process.env).ok) return verifyProtectedAttemptsInvariant(isolatedAttemptsFile());
  const repoCheck = verifyProtectedAttemptsInvariant(path.join(REPO, 'data', 'test-attempts.json'));
  if (!repoCheck.valid) return { valid: false, error: `repository protected attempts: ${repoCheck.error}` };
  const f = isolatedAttemptsFile();
  const h = fs.existsSync(f) ? require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex') : 'missing';
  if (stage === 'pre') { attemptsBaseline = h; return { valid: true, hash: h }; }
  if (attemptsBaseline === null) return { valid: false, error: 'no pre-run baseline recorded' };
  return h === attemptsBaseline ? { valid: true, hash: h } : { valid: false, error: `server attempts store changed during the run (${attemptsBaseline.slice(0, 12)} -> ${h.slice(0, 12)})` };
}

module.exports = { assertIsolatedHttpTarget, checkEnvironment, isolatedAttemptsFile, attemptsInvariantCheck };
