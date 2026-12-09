/**
 * 10Q CHALLENGE LMS — ISOLATED ACCEPTANCE SERVER RUNNER
 *
 * Runs the application on port 3005 with 100% strict isolation.
 */

const path = require('path');
const fs = require('fs');

const ROOT_DIR = path.resolve(__dirname, '..');
// Phase 3.19: ISOLATED_ENV_ROOT selects a registered environment created by
// scripts/prepare-http-suite-env.js (outside the repository, with its marker). Default unchanged.
let ISOLATED_ROOT = path.join(ROOT_DIR, 'isolated_acceptance_env');
let SESSION_SECRET_OVERRIDE = null;
if (process.env.ISOLATED_ENV_ROOT) {
  const root = fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
  const rel = path.relative(ROOT_DIR, root);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('[GUARD] ISOLATED_ENV_ROOT must be outside the repository');
  const marker = JSON.parse(fs.readFileSync(path.join(root, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
  if (marker.purpose !== 'isolated-http-suites' || path.resolve(marker.root).toLowerCase() !== root.toLowerCase()) throw new Error('[GUARD] invalid ISOLATED_HTTP_SUITE_ENV.json marker');
  ISOLATED_ROOT = root;
  SESSION_SECRET_OVERRIDE = fs.readFileSync(path.join(root, 'session.secret'), 'utf8').trim();
}

// Strict environment isolation overrides
process.env.PORT = process.env.ISOLATED_PORT || '3005';
process.env.IS_WEBPACK_TEST = '1';
// Next.js requires distDir inside the project: a registered environment compiles into the git-ignored
// frontend/.next_http_suite (build cache only; no data). The default environment is unchanged.
process.env.NEXT_DIST_DIR = process.env.ISOLATED_ENV_ROOT ? '.next_http_suite' : '../isolated_acceptance_env/.next_isolated';
process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = ISOLATED_ROOT;
process.env.TEST_SQLITE_PATH = path.join(ISOLATED_ROOT, 'database', '10q_auth_isolated.db');
process.env.TEST_PGLITE_DIR = path.join(ISOLATED_ROOT, 'database', 'pg_commerce_isolated');
process.env.DATA_STORE_DIR = path.join(ISOLATED_ROOT, 'data');
process.env.SESSION_SECRET = SESSION_SECRET_OVERRIDE || 'c090a59b52eef734cfce6605df6620b1a6ff68176143f28fba7510bb251c8589';
process.env.JWT_SECRET = process.env.SESSION_SECRET;
process.env.AUTH_COOKIE_NAME = '10q_auth_token_isolated';
process.env.CSRF_COOKIE_NAME = '10q_csrf_token_isolated';
process.env.NEXT_PUBLIC_APP_URL = `http://localhost:${process.env.PORT}`;
process.env.PAYU_MODE = 'sandbox';
process.env.PAYU_KEY = 'isolated_sandbox_key';
process.env.PAYU_SALT = 'isolated_sandbox_salt';
process.env.NODE_ENV = 'development';

// Clear postmaster.pid if leftover in isolated PGlite
const isolatedPid = path.join(process.env.TEST_PGLITE_DIR, 'postmaster.pid');
if (fs.existsSync(isolatedPid)) {
  fs.unlinkSync(isolatedPid);
}

console.log('========================================================================');
console.log('  STARTING ISOLATED ACCEPTANCE APPLICATION SERVER (PORT ' + process.env.PORT + ')       ');
console.log('========================================================================');
console.log('  • Isolated Root:   ', process.env.TEST_ENV_ROOT);
console.log('  • Isolated SQLite: ', process.env.TEST_SQLITE_PATH);
console.log('  • Isolated PGlite: ', process.env.TEST_PGLITE_DIR);
console.log('  • Isolated Data:   ', process.env.DATA_STORE_DIR);
console.log('  • Mode:            ', process.env.TEST_DATABASE_MODE);
console.log('========================================================================\n');

// Isolated working directory. The JSON stores also mirror writes into cwd/data and
// cwd/frontend/data (and blogs into cwd/frontend/src/data), so running from the repository
// root wrote test traffic into the repository's data folders. server.js locates the app via
// __dirname, and every store reads DATA_STORE_DIR first, so only the read-only inputs that
// are resolved from cwd (migrations, public assets) are linked in.
const RUNTIME_CWD = path.join(ISOLATED_ROOT, 'runtime-cwd');
fs.mkdirSync(RUNTIME_CWD, { recursive: true });
for (const [link, target] of [['migrations', path.join(ROOT_DIR, 'migrations')], ['public', path.join(ROOT_DIR, 'frontend', 'public')]]) {
  const p = path.join(RUNTIME_CWD, link);
  if (!fs.existsSync(p)) fs.symlinkSync(target, p, 'junction');
}
for (const mirror of [path.join(RUNTIME_CWD, 'data'), path.join(RUNTIME_CWD, 'frontend')]) {
  if (fs.existsSync(mirror) && fs.lstatSync(mirror).isSymbolicLink()) throw new Error(`[GUARD] ${mirror} must not link into the repository`);
}
process.chdir(RUNTIME_CWD);
console.log('  • Working directory:', RUNTIME_CWD);

// Start server
require('../server.js');
