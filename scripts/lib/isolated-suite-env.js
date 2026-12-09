// ==============================================================================
// 10Q CHALLENGE — disposable sandbox for legacy suites that spawn server.js
//
// Creates a disposable sandbox under isolated_acceptance_env/suites/ (gitignored) with:
//   data/        byte-exact copies of the repository's data/*.json (fixtures, never the originals)
//   auth.db      fresh isolated SQLite, seeded only with the accounts the suite needs
//   pglite/      fresh isolated commerce/learning PGlite
//   cwd/         server working directory with its own COPY of migrations/ (no links into the
//                repository, so nothing the server mirrors into cwd/data can reach the repo and
//                cleanup can never follow a link back into it)
// The server under test is started from cwd/ with DATA_STORE_DIR pointing at data/.
// ==============================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const repoRoot = path.resolve(__dirname, '..', '..');
const frontendDir = path.join(repoRoot, 'frontend');

async function createIsolatedSuiteEnv({ name, accounts = [] }) {
  // Inside the gitignored isolated_acceptance_env so the Next dev server's build output stays
  // within the project root (required by Next 16), never in tracked folders.
  const suitesDir = path.join(repoRoot, 'isolated_acceptance_env', 'suites');
  fs.mkdirSync(suitesDir, { recursive: true });
  const root = fs.mkdtempSync(path.join(suitesDir, `${name}-`));
  const dataDir = path.join(root, 'data');
  const runtimeCwd = path.join(root, 'cwd');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(runtimeCwd, { recursive: true });
  for (const f of fs.readdirSync(path.join(repoRoot, 'data'))) {
    const src = path.join(repoRoot, 'data', f);
    if (f.endsWith('.json') && fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(dataDir, f));
  }
  fs.cpSync(path.join(repoRoot, 'migrations'), path.join(runtimeCwd, 'migrations'), { recursive: true });

  const secret = crypto.randomBytes(32).toString('hex');
  const env = {
    ...process.env,
    TEST_DATABASE_MODE: 'isolated',
    TEST_ENV_ROOT: root,
    TEST_SQLITE_PATH: path.join(root, 'auth.db'),
    TEST_PGLITE_DIR: path.join(root, 'pglite'),
    CONTENT_DATA_STORE_DIR: path.join(root, 'content'),
    DATA_STORE_DIR: dataDir,
    SESSION_SECRET: secret,
    // Separate Next build output (relative to frontend/, inside the gitignored isolated_acceptance_env).
    NEXT_DIST_DIR: `../isolated_acceptance_env/.next_suite_${name}`,
    IS_WEBPACK_TEST: '1', // Next uses webpack (Turbopack refuses a dist dir outside frontend/)
    JWT_SECRET: secret,
  };
  delete env.DATABASE_URL;
  delete env.AUTH_COOKIE_NAME;
  delete env.CSRF_COOKIE_NAME;

  // Seed the accounts in the sandbox SQLite with the application's own schema + scrypt hashing.
  if (accounts.length) {
    const saved = {};
    for (const k of ['TEST_DATABASE_MODE', 'TEST_ENV_ROOT', 'TEST_SQLITE_PATH', 'DATA_STORE_DIR']) { saved[k] = process.env[k]; process.env[k] = env[k]; }
    const cwd = process.cwd();
    process.chdir(runtimeCwd);
    try {
      const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
      const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true });
      const { AuthDb } = await jiti.import(path.join(frontendDir, 'lib', 'auth', 'database.ts'));
      const { hashPassword } = await jiti.import(path.join(frontendDir, 'lib', 'auth', 'password.ts'));
      for (const a of accounts) {
        AuthDb.createUser({ fullName: a.fullName || a.email, email: a.email, passwordHash: await hashPassword(a.password), role: a.role, adminRole: a.adminRole, isActive: true, targetExam: a.role === 'STUDENT' ? 'BITSAT' : null });
      }
      const db = AuthDb.getDb();
      if (typeof db.close === 'function') db.close();
    } finally {
      process.chdir(cwd);
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }

  return {
    root,
    dataDir,
    runtimeCwd,
    authDbPath: env.TEST_SQLITE_PATH,
    env,
    serverEntry: path.join(repoRoot, 'server.js'),
    cleanup() {
      if (path.resolve(root).startsWith(path.resolve(suitesDir) + path.sep)) {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
      }
    },
  };
}

module.exports = { createIsolatedSuiteEnv };
