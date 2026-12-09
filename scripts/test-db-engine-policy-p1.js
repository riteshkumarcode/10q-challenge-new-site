#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE LMS — PHASE 1: PGLITE PRODUCTION SAFETY TESTS
//
// Exercises the REAL modules lib/commerce/db.ts, lib/content/db.ts and
// lib/db-engine-policy.ts (loaded via jiti). Every scenario runs in its own child
// process so module singletons and environment start clean.
//
// Isolation:
//  - All PGlite data dirs (DATA_STORE_DIR / TEST_PGLITE_DIR) live in a fresh OS temp
//    root that the runner deletes at the end. Repository databases are never opened.
//  - "Valid PostgreSQL" uses an in-memory pg stub (no network). "Invalid connection"
//    uses the real pg driver against a closed localhost port (127.0.0.1:1).
//  - No remote host, staging or production system is contacted.
//
// Usage: node scripts/test-db-engine-policy-p1.js
// ==============================================================================

const path = require('path');
// Expected commerce migrations = the ordered list in frontend/lib/commerce/db.ts (single source of truth).
const MIGRATION_VERSIONS = (require('fs').readFileSync(require('path').join(__dirname, '..', 'frontend', 'lib', 'commerce', 'db.ts'), 'utf8').match(/version: '(\d{2}_[a-z0-9_]+)'/g) || []).map((m) => m.slice(10, -1));
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const CASE = process.env.P1_CASE;

// ------------------------------------------------------------------------------
// Shared helpers (child side)
// ------------------------------------------------------------------------------
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}\n        -> ${err && err.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
async function expectReject(promise, nameRe, msgRe) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert(err, 'expected rejection, but call resolved');
  if (nameRe) assert(nameRe.test(err.name), `unexpected error name: ${err.name} (${err.message})`);
  if (msgRe) assert(msgRe.test(err.message), `unexpected error message: ${err.message}`);
  return err;
}
function pgliteCount() { return (globalThis.__pgliteCtor && globalThis.__pgliteCtor.count) || 0; }
function pgliteDirs() { return (globalThis.__pgliteCtor && globalThis.__pgliteCtor.dirs) || []; }
function stubPools() { return (globalThis.__pgStub && globalThis.__pgStub.pools) || []; }
function listPgDirs(dataStore) {
  const d = path.join(dataStore, 'database');
  return fs.existsSync(d) ? fs.readdirSync(d) : [];
}

function loader({ stubPg }) {
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const alias = {
    '@': frontendDir,
    '@electric-sql/pglite': path.join(process.env.P1_ROOT, 'pglite-shim.cjs'),
  };
  if (stubPg) alias.pg = path.join(process.env.P1_ROOT, 'pg-stub.cjs');
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias, interopDefault: true, moduleCache: true });
  return (rel) => jiti.import(path.join(frontendDir, rel));
}

const SECRET_URL = 'postgresql://p1_user:p1-super-secret-pass@db.p1-test.invalid:5432/p1db';
const REFUSED_URL = 'postgresql://p1_user:p1-refused-pass@127.0.0.1:1/p1db';

// ------------------------------------------------------------------------------
// Scenarios (child side). Each returns after running its tests.
// ------------------------------------------------------------------------------
const scenarios = {
  // 1. Production + missing DATABASE_URL
  async 'prod-missing'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    await test('1a getCommerceDb rejects with DatabaseEngineConfigurationError', async () => {
      await expectReject(commerce.getCommerceDb(), /DatabaseEngineConfigurationError/, /DATABASE_URL is not configured/);
    });
    await test('1b getContentDb rejects with DatabaseEngineConfigurationError', async () => {
      await expectReject(content.getContentDb(), /DatabaseEngineConfigurationError/, /DATABASE_URL is not configured/);
    });
    await test('1c no PGlite engine constructed and no PGlite data dir created', async () => {
      assert(pgliteCount() === 0, `PGlite constructed ${pgliteCount()} time(s)`);
      assert(listPgDirs(process.env.DATA_STORE_DIR).length === 0, `dirs created: ${listPgDirs(process.env.DATA_STORE_DIR)}`);
    });
    await test('1d production + TEST_DATABASE_MODE=isolated does NOT bypass the guard', async () => {
      process.env.TEST_DATABASE_MODE = 'isolated';
      process.env.TEST_ENV_ROOT = process.env.P1_CASE_DIR;
      process.env.TEST_PGLITE_DIR = path.join(process.env.P1_CASE_DIR, 'iso-pg');
      await expectReject(commerce.getCommerceDb(), /DatabaseEngineConfigurationError/);
      assert(pgliteCount() === 0 && !fs.existsSync(process.env.TEST_PGLITE_DIR), 'isolated dir must not be opened in production');
    });
  },

  // 2. Production + blank DATABASE_URL (+ malformed values)
  async 'prod-blank'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    for (const blank of ['', '   ']) {
      await test(`2a blank DATABASE_URL (${JSON.stringify(blank)}) rejects for commerce and content`, async () => {
        process.env.DATABASE_URL = blank;
        await expectReject(commerce.getCommerceDb(), /DatabaseEngineConfigurationError/, /not configured/);
        await expectReject(content.getContentDb(), /DatabaseEngineConfigurationError/, /not configured/);
      });
    }
    const badValues = [
      ['mysql://u:secret-bad-1@h/db', /not a PostgreSQL connection string/],
      ['  postgresql://u:secret-bad-2@h/db', /malformed \(contains whitespace\)/],
      ['POSTGRES://u:secret-bad-3@h/db', /malformed \(unsupported protocol/],
    ];
    for (const [bad, msgRe] of badValues) {
      await test(`2b malformed DATABASE_URL rejects (even with ALLOW_PGLITE_IN_PRODUCTION=true): ${bad.split(':')[0].trim()}…`, async () => {
        process.env.DATABASE_URL = bad;
        for (const allow of [undefined, 'true']) {
          if (allow) process.env.ALLOW_PGLITE_IN_PRODUCTION = allow; else delete process.env.ALLOW_PGLITE_IN_PRODUCTION;
          const e1 = await expectReject(commerce.getCommerceDb(), /DatabaseEngineConfigurationError/, msgRe);
          const e2 = await expectReject(content.getContentDb(), /DatabaseEngineConfigurationError/, msgRe);
          assert(!/secret-bad/.test(e1.message + e2.message), 'error message must not echo DATABASE_URL');
        }
        delete process.env.ALLOW_PGLITE_IN_PRODUCTION;
      });
    }
    await test('2c no PGlite engine constructed and no data dir created', async () => {
      assert(pgliteCount() === 0, `PGlite constructed ${pgliteCount()} time(s)`);
      assert(listPgDirs(process.env.DATA_STORE_DIR).length === 0, 'no PGlite dirs expected');
    });
  },

  // 1-review. Malformed "postgres"-prefixed URLs are never accepted (any environment),
  // and supported forms are accepted unchanged. Policy-level: no connection attempted.
  async 'url-validation'() {
    const load = loader({ stubPg: false });
    const policy = await load('lib/db-engine-policy.ts');
    const commerce = await load('lib/commerce/db.ts');
    const malformed = [
      'postgres',                                  // pg would resolve this against host "base"
      'postgres:',
      'postgres:/db-secret-x',
      'postgresfoo://h/db-secret-x',
      'postgres://',                               // no host at all
      'postgresql://u:secret-x@/db',               // empty host, no ?host= socket
      'postgres://u:secret-x@h:notaport/db',
      'postgresql://u:secret-x@h/db ',             // trailing whitespace
      'postgresql://u:secret x@h/db',              // embedded whitespace
      'Postgresql://u:secret-x@h/db',              // non-lowercase scheme
      '\tpostgres://u:secret-x@h/db',
    ];
    for (const env of ['production', 'development', 'test']) {
      await test(`R1 ${env}: ${malformed.length} malformed postgres-like URLs all rejected; none falls back to PGlite`, async () => {
        process.env.NODE_ENV = env;
        for (const v of malformed) {
          process.env.DATABASE_URL = v;
          let err = null;
          try { policy.selectPostgresEngine('Probe'); } catch (e) { err = e; }
          assert(err && err.name === 'DatabaseEngineConfigurationError', `${JSON.stringify(v)} must be rejected in ${env}`);
          assert(/malformed/.test(err.message), `unexpected message for ${JSON.stringify(v)}: ${err.message}`);
          assert(!/secret/.test(err.message), 'message must not echo DATABASE_URL');
        }
        process.env.DATABASE_URL = 'postgres';
        await expectReject(commerce.getCommerceDb(), /DatabaseEngineConfigurationError/);
        assert(pgliteCount() === 0, 'no PGlite fallback for malformed postgres URL');
      });
    }
    const accepted = [
      'postgres://h/db',
      'postgresql://u:p%40ss@db.example.invalid:5432/db?sslmode=require',
      'postgresql://u:p@/db?host=/var/run/postgresql',
      'postgres://u:p@[::1]:5432/db',
      'postgresql://h',
    ];
    await test(`R2 ${accepted.length} supported PostgreSQL URL forms are accepted and passed through unchanged`, async () => {
      process.env.NODE_ENV = 'production';
      for (const v of accepted) {
        process.env.DATABASE_URL = v;
        const sel = policy.selectPostgresEngine('Probe');
        assert(sel.engine === 'postgres' && sel.connectionString === v, `${JSON.stringify(v)} must be accepted unchanged`);
      }
    });
    await test('R3 development keeps PGlite for non-PostgreSQL values (e.g. a Prisma "file:" URL)', async () => {
      process.env.NODE_ENV = 'development';
      for (const v of ['file:./dev.db', 'mysql://h/db', undefined]) {
        if (v === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = v;
        assert(policy.selectPostgresEngine('Probe').engine === 'pglite', `${v} should select PGlite in development`);
      }
    });
  },

  // 3. Production + valid PostgreSQL configuration (stubbed driver, no network)
  async 'prod-valid'() {
    const load = loader({ stubPg: true });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    process.env.DATABASE_URL = SECRET_URL;
    await test('3a getCommerceDb resolves via pg.Pool with the exact connection string + verified TLS', async () => {
      const db = await commerce.getCommerceDb();
      assert(db && typeof db.query === 'function', 'client expected');
      const pools = stubPools();
      assert(pools.length === 1, `expected 1 pool, got ${pools.length}`);
      assert(pools[0].connectionString === SECRET_URL, 'connection string must be passed through unchanged');
      assert(pools[0].ssl && pools[0].ssl.rejectUnauthorized === true, 'non-localhost must verify TLS (unchanged)');
    });
    await test('3b getContentDb resolves via pg.Pool', async () => {
      const db = await content.getContentDb();
      assert(db && typeof db.query === 'function', 'client expected');
      assert(stubPools().length === 2, `expected 2 pools total (commerce+content), got ${stubPools().length}`);
    });
    await test('3c no PGlite engine constructed', async () => {
      assert(pgliteCount() === 0, `PGlite constructed ${pgliteCount()} time(s)`);
      assert(listPgDirs(process.env.DATA_STORE_DIR).length === 0, 'no PGlite dirs expected');
    });
    await test('3d ALLOW_PGLITE_IN_PRODUCTION is ignored when a valid DATABASE_URL is present', async () => {
      process.env.ALLOW_PGLITE_IN_PRODUCTION = 'true';
      await commerce.getCommerceDb();
      await content.getContentDb();
      assert(pgliteCount() === 0 && stubPools().length === 2, 'must stay on the existing pools');
    });
    await commerce.closeCommerceDb();
    await content.closeContentDb();
  },

  // 4 + 10. Production + invalid PostgreSQL connection; no fallback after failure
  async 'prod-refused'() {
    const load = loader({ stubPg: false }); // REAL pg driver
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    process.env.DATABASE_URL = REFUSED_URL;
    await test('4a real pg driver: getCommerceDb rejects with a connection error', async () => {
      const e = await expectReject(commerce.getCommerceDb());
      assert(/ECONNREFUSED|connect|ETIMEDOUT|EACCES/i.test(`${e.code} ${e.message}`), `unexpected error: ${e.code} ${e.message}`);
    });
    await test('10a repeated calls after failure keep failing; never switch to PGlite', async () => {
      for (let i = 0; i < 3; i++) await expectReject(commerce.getCommerceDb());
      process.env.ALLOW_PGLITE_IN_PRODUCTION = 'true';
      await expectReject(commerce.getCommerceDb());
      delete process.env.ALLOW_PGLITE_IN_PRODUCTION;
      assert(pgliteCount() === 0, `PGlite constructed ${pgliteCount()} time(s)`);
    });
    await test('10b content: initialisation now fails closed with the connection error; still no PGlite', async () => {
      const e = await expectReject(content.getContentDb());
      assert(/ECONNREFUSED|connect/i.test(`${e.code} ${e.message}`), `unexpected error: ${e.code} ${e.message}`);
      await expectReject(content.getContentDb()); // retried, still fails, never falls back
      assert(pgliteCount() === 0, `PGlite constructed ${pgliteCount()} time(s)`);
      assert(listPgDirs(process.env.DATA_STORE_DIR).length === 0, 'no PGlite dirs expected');
    });
    await commerce.closeCommerceDb();
    await content.closeContentDb();
  },

  // 10 (dev). A configured-but-unreachable PostgreSQL never falls back to PGlite in development either.
  async 'dev-refused'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    process.env.DATABASE_URL = REFUSED_URL;
    await test('10c development + unreachable PostgreSQL: rejects, no PGlite fallback', async () => {
      await expectReject(commerce.getCommerceDb());
      await expectReject(commerce.getCommerceDb());
      assert(pgliteCount() === 0, `PGlite constructed ${pgliteCount()} time(s)`);
    });
    await commerce.closeCommerceDb();
  },

  // 5. Development + missing DATABASE_URL (default dev PGlite location, redirected to temp)
  async 'dev-missing'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    await test('5a commerce uses PGlite at $DATA_STORE_DIR/database/pg_commerce_dev and migrations apply', async () => {
      const db = await commerce.getCommerceDb();
      const r = await db.query('SELECT COUNT(*)::int AS n FROM commerce.schema_migrations;');
      assert(r.rows[0].n === MIGRATION_VERSIONS.length, `expected ${MIGRATION_VERSIONS.length} migrations, got ${r.rows[0].n}`);
      assert(pgliteDirs().some((d) => d.endsWith(path.join('database', 'pg_commerce_dev'))), `dirs: ${pgliteDirs()}`);
    });
    await test('5b content uses PGlite at $DATA_STORE_DIR/database/pg_content_dev', async () => {
      const db = await content.getContentDb();
      const r = await db.query(`SELECT to_regclass('content.blogs')::text AS t;`);
      assert(r.rows[0].t, 'content.blogs should exist');
      assert(pgliteDirs().some((d) => d.endsWith(path.join('database', 'pg_content_dev'))), `dirs: ${pgliteDirs()}`);
    });
    await test('5c exactly one engine per component', async () => {
      assert(pgliteCount() === 2, `expected 2 PGlite engines (commerce+content), got ${pgliteCount()}`);
    });
    await commerce.closeCommerceDb();
    await content.closeContentDb();
  },

  // 6 + 7 + 8. Isolated test configuration, supported dev PGlite, repeated init
  async 'dev-isolated'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    const isoDir = process.env.TEST_PGLITE_DIR;
    await test('6/7a isolated mode uses TEST_PGLITE_DIR (db-guard enforced)', async () => {
      const db = await commerce.getCommerceDb();
      await db.query('SELECT COUNT(*) FROM commerce.orders;');
      assert(pgliteDirs().length === 1 && path.resolve(pgliteDirs()[0]) === path.resolve(isoDir), `dirs: ${pgliteDirs()}`);
    });
    await test('8a multiple sequential calls reuse one engine; migrations recorded once', async () => {
      for (let i = 0; i < 4; i++) await commerce.getCommerceDb();
      const db = await commerce.getCommerceDb();
      const r = await db.query('SELECT version, COUNT(*)::int AS n FROM commerce.schema_migrations GROUP BY version;');
      assert(r.rows.length === MIGRATION_VERSIONS.length && r.rows.every((x) => x.n === 1), `migration rows: ${JSON.stringify(r.rows)}`);
      assert(pgliteCount() === 1, `expected 1 engine, got ${pgliteCount()}`);
    });
    await commerce.closeCommerceDb();
  },

  // 7b. Isolated mode without TEST_PGLITE_DIR still fails closed (existing guard preserved)
  async 'dev-isolated-missing-dir'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    await test('7b isolated mode without TEST_PGLITE_DIR rejects (existing fail-closed guard)', async () => {
      await expectReject(commerce.getCommerceDb(), null, /TEST_PGLITE_DIR/);
      assert(pgliteCount() === 0, 'no engine expected');
    });
  },

  // 9. Concurrent initialisation (PGlite) — previously opened one engine per caller
  async 'dev-concurrent'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    await test('9a 8 concurrent getCommerceDb + 8 concurrent getContentDb -> exactly one engine each', async () => {
      const results = await Promise.all([
        ...Array.from({ length: 8 }, () => commerce.getCommerceDb()),
        ...Array.from({ length: 8 }, () => content.getContentDb()),
      ]);
      assert(results.every((c) => c && typeof c.query === 'function'), 'all callers must get a client');
      const dirs = pgliteDirs();
      assert(pgliteCount() === 2, `expected 2 engines total, got ${pgliteCount()} (${dirs.join(', ')})`);
      assert(new Set(dirs).size === 2, 'one engine per data directory');
    });
    await test('9b all concurrent callers see the same data', async () => {
      const [a, b] = await Promise.all([commerce.getCommerceDb(), commerce.getCommerceDb()]);
      await a.query(`CREATE TABLE IF NOT EXISTS public.p1_probe (v INT);`);
      await a.query(`INSERT INTO public.p1_probe VALUES (42);`);
      const r = await b.query(`SELECT v FROM public.p1_probe;`);
      assert(r.rows.length === 1 && r.rows[0].v === 42, 'second caller must read the first caller\'s write');
    });
    await commerce.closeCommerceDb();
    await content.closeContentDb();
  },

  // 3-review. Close, then concurrent reopen: one new engine per component, data preserved.
  async 'dev-close-reopen'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    await test('C1 close then 8+8 concurrent reopen -> exactly one new engine per component; data persists', async () => {
      const a = await commerce.getCommerceDb();
      await content.getContentDb();
      await a.query(`CREATE TABLE IF NOT EXISTS public.p1_reopen (v INT);`);
      await a.query(`INSERT INTO public.p1_reopen VALUES (7);`);
      assert(pgliteCount() === 2, `expected 2 engines before close, got ${pgliteCount()}`);
      await commerce.closeCommerceDb();
      await content.closeContentDb();
      const clients = await Promise.all([
        ...Array.from({ length: 8 }, () => commerce.getCommerceDb()),
        ...Array.from({ length: 8 }, () => content.getContentDb()),
      ]);
      assert(pgliteCount() === 4, `expected 4 engines total (2 before + 2 after), got ${pgliteCount()}`);
      const r = await clients[0].query('SELECT v FROM public.p1_reopen;');
      assert(r.rows.length === 1 && r.rows[0].v === 7, 'row written before close must survive reopen');
      const m = await clients[0].query('SELECT COUNT(*)::int AS n FROM commerce.schema_migrations;');
      assert(m.rows[0].n === MIGRATION_VERSIONS.length, `migrations must not be duplicated on reopen (got ${m.rows[0].n})`);
    });
    await commerce.closeCommerceDb();
    await content.closeContentDb();
  },

  // 2-review. Content schema init: single in-flight run under concurrency.
  async 'dev-content-concurrent-schema'() {
    const load = loader({ stubPg: false });
    const content = await load('lib/content/db.ts');
    await test('S1 8 concurrent first getContentDb on a fresh DB run the schema SQL exactly once', async () => {
      await Promise.all(Array.from({ length: 8 }, () => content.getContentDb()));
      const execs = globalThis.__pgliteCtor.execs || 0;
      assert(execs >= 1 && execs <= 2, `expected 1-2 schema exec calls (migration + preview table), got ${execs}`);
      const db = await content.getContentDb();
      const r = await db.query(`SELECT to_regclass('content.blogs')::text AS a, to_regclass('content.blog_preview_tokens')::text AS b;`);
      assert(r.rows[0].a && r.rows[0].b, 'both content tables must exist');
    });
    await content.closeContentDb();
  },

  // 2-review. Missing migration file must not mark a schema-less DB as initialised.
  async 'dev-content-missing-migration'() {
    const load = loader({ stubPg: false });
    const content = await load('lib/content/db.ts');
    await test('S2 migration file unavailable -> getContentDb rejects (never marked initialised), and keeps rejecting', async () => {
      // Either the inline preview-table DDL fails (schema "content" absent) or the final
      // verification reports an incomplete schema — both are fail-closed outcomes.
      // Phase 4.2: a missing migration file is now reported explicitly before any DDL runs
      // ("... was not found in the application package"); the two older outcomes remain accepted.
      const re = /incomplete|schema "content" does not exist|was not found in the application package/;
      await expectReject(content.getContentDb(), null, re);
      await expectReject(content.getContentDb(), null, re);
      assert(pgliteCount() === 1, 'exactly one engine, even across retries');
    });
    await content.closeContentDb();
  },

  // 2-review. Transient schema failure is surfaced, then a later call recovers.
  async 'prod-content-retry'() {
    const load = loader({ stubPg: true });
    const content = await load('lib/content/db.ts');
    process.env.DATABASE_URL = SECRET_URL;
    globalThis.__pgStub = { pools: [], failNext: 1 };
    await test('S3 first schema query fails -> getContentDb rejects; next call retries and succeeds on the same pool', async () => {
      await expectReject(content.getContentDb(), null, /stub transient failure/);
      const db = await content.getContentDb();
      assert(db && typeof db.query === 'function', 'retry must succeed');
      assert(stubPools().length === 1, `pool must be reused, got ${stubPools().length}`);
      assert(pgliteCount() === 0, 'no PGlite expected');
    });
    await content.closeContentDb();
  },

  // 9c. Concurrent initialisation (pg.Pool, stubbed)
  async 'prod-concurrent-pool'() {
    const load = loader({ stubPg: true });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    process.env.DATABASE_URL = SECRET_URL;
    await test('9c 8 concurrent first calls per component create exactly one pg.Pool each', async () => {
      await Promise.all([
        ...Array.from({ length: 8 }, () => commerce.getCommerceDb()),
        ...Array.from({ length: 8 }, () => content.getContentDb()),
      ]);
      assert(stubPools().length === 2, `expected 2 pools, got ${stubPools().length}`);
      assert(pgliteCount() === 0, 'no PGlite expected');
    });
    await commerce.closeCommerceDb();
    await content.closeContentDb();
  },

  // Explicit, deliberate production opt-in (single-worker staging)
  async 'prod-optin'() {
    const load = loader({ stubPg: false });
    const commerce = await load('lib/commerce/db.ts');
    const content = await load('lib/content/db.ts');
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...a) => { warnings.push(a.join(' ')); };
    try {
      await test('OPT-IN production + ALLOW_PGLITE_IN_PRODUCTION=true uses PGlite and warns once per component', async () => {
        await commerce.getCommerceDb();
        await commerce.getCommerceDb();
        await content.getContentDb();
        const engineWarnings = warnings.filter((w) => w.includes('[DB ENGINE WARNING]'));
        assert(pgliteCount() === 2, `expected 2 engines, got ${pgliteCount()}`);
        assert(engineWarnings.length === 2, `expected 2 warnings, got ${engineWarnings.length}`);
      });
      await test('OPT-IN only literal "true" enables it ("1", "TRUE", "yes" are rejected)', async () => {
        const policy = await load('lib/db-engine-policy.ts');
        for (const v of ['1', 'TRUE', 'yes', '']) {
          process.env.ALLOW_PGLITE_IN_PRODUCTION = v;
          let threw = false;
          try { policy.selectPostgresEngine('Probe'); } catch (e) { threw = e.name === 'DatabaseEngineConfigurationError'; }
          assert(threw, `value ${JSON.stringify(v)} must not enable PGlite`);
        }
        process.env.ALLOW_PGLITE_IN_PRODUCTION = 'true';
      });
    } finally {
      console.warn = origWarn;
    }
    await commerce.closeCommerceDb();
    await content.closeContentDb();
  },
};

// ------------------------------------------------------------------------------
// Scenario environments (runner side)
// ------------------------------------------------------------------------------
const plan = [
  { name: 'prod-missing', env: { NODE_ENV: 'production' } },
  { name: 'prod-blank', env: { NODE_ENV: 'production' } },
  { name: 'url-validation', env: { NODE_ENV: 'production' } },
  { name: 'dev-close-reopen', env: { NODE_ENV: 'development' } },
  { name: 'dev-content-concurrent-schema', env: { NODE_ENV: 'development' } },
  // cwd = the empty case dir, so the content migration file cannot be found.
  { name: 'dev-content-missing-migration', env: { NODE_ENV: 'development' }, cwdIsCaseDir: true },
  { name: 'prod-content-retry', env: { NODE_ENV: 'production' } },
  { name: 'prod-valid', env: { NODE_ENV: 'production' } },
  { name: 'prod-refused', env: { NODE_ENV: 'production' } },
  { name: 'dev-refused', env: { NODE_ENV: 'development' } },
  { name: 'dev-missing', env: { NODE_ENV: 'development' } },
  { name: 'dev-isolated', env: { NODE_ENV: 'test', TEST_DATABASE_MODE: 'isolated', ISO: '1' } },
  { name: 'dev-isolated-missing-dir', env: { NODE_ENV: 'test', TEST_DATABASE_MODE: 'isolated', ISO_NO_DIR: '1' } },
  { name: 'dev-concurrent', env: { NODE_ENV: 'development' } },
  { name: 'prod-concurrent-pool', env: { NODE_ENV: 'production' } },
  { name: 'prod-optin', env: { NODE_ENV: 'production', ALLOW_PGLITE_IN_PRODUCTION: 'true' } },
];

function writeShims(root) {
  fs.writeFileSync(path.join(root, 'pglite-shim.cjs'), `
const real = require(${JSON.stringify(require.resolve('@electric-sql/pglite', { paths: [frontendDir] }))});
globalThis.__pgliteCtor = globalThis.__pgliteCtor || { count: 0, dirs: [] };
class CountingPGlite extends real.PGlite {
  constructor(dir, ...rest) { globalThis.__pgliteCtor.count++; globalThis.__pgliteCtor.dirs.push(String(dir)); super(dir, ...rest); }
  exec(sql, ...rest) { globalThis.__pgliteCtor.execs = (globalThis.__pgliteCtor.execs || 0) + 1; return super.exec(sql, ...rest); }
}
module.exports = { ...real, PGlite: CountingPGlite };
`);
  fs.writeFileSync(path.join(root, 'pg-stub.cjs'), `
globalThis.__pgStub = globalThis.__pgStub || { pools: [] };
// Literal on purpose: this block is serialized into a stub module where outer constants do not exist.
// Keep in step with the migration list in frontend/lib/commerce/db.ts.
const VERSIONS = ['01_init_commerce_schema','02_settlement_procedure','03_orders_coupons_settlement_schema','04_invoices_schema','05_init_learning_schema','06_doubts_and_notes_schema','07_enrolment_corrections','08_entitlement_lifecycle','09_order_lifecycle','10_student_uuid'];
function respond(sql) {
  if (globalThis.__pgStub.failNext > 0) { globalThis.__pgStub.failNext--; throw new Error('stub transient failure'); }
  if (/blogs_exists/.test(sql)) return { rows: [{ blogs_exists: 'stub', tokens_exists: 'stub' }], rowCount: 1 };
  if (/SELECT version FROM commerce\\.schema_migrations/.test(sql)) return { rows: VERSIONS.map((v) => ({ version: v })), rowCount: VERSIONS.length };
  if (/obj_exists/.test(sql)) return { rows: [{ obj_exists: 'stub' }], rowCount: 1 };
  if (/tbl_exists/.test(sql)) return { rows: [{ tbl_exists: 'stub' }], rowCount: 1 };
  return { rows: [], rowCount: 0 };
}
class Pool {
  constructor(cfg) { globalThis.__pgStub.pools.push({ connectionString: cfg.connectionString, ssl: cfg.ssl, max: cfg.max }); }
  async query(sql) { return respond(sql); }
  async connect() { return { query: async (sql) => respond(sql), release() {} }; }
  async end() {}
}
module.exports = { Pool };
`);
}

function runRunner() {
  const tmp = path.resolve(os.tmpdir());
  const root = fs.mkdtempSync(path.join(tmp, '10q-p1-dbengine-'));
  writeShims(root);
  console.log('10Q Phase 1 — PGlite Production Safety Tests');
  console.log(`Disposable root: ${root}\n`);

  let totalPass = 0;
  let totalFail = 0;
  let childErrors = 0;
  for (const sc of plan) {
    const caseDir = path.join(root, sc.name);
    fs.mkdirSync(caseDir, { recursive: true });
    const env = { ...process.env };
    for (const k of ['DATABASE_URL', 'DATA_STORE_DIR', 'CONTENT_DATA_STORE_DIR', 'TEST_DATABASE_MODE', 'TEST_ENV_ROOT', 'TEST_PGLITE_DIR', 'TEST_SQLITE_PATH', 'ALLOW_PGLITE_IN_PRODUCTION']) delete env[k];
    Object.assign(env, sc.env, {
      P1_CASE: sc.name,
      P1_ROOT: root,
      P1_CASE_DIR: caseDir,
      DATA_STORE_DIR: path.join(caseDir, 'data_store'),
    });
    // Phase 3.1D: production PGlite requires the persistent store to EXIST (a missing mount fails safe),
    // so the opt-in case provisions it like a real deployment would.
    if (sc.name === 'prod-optin') fs.mkdirSync(env.DATA_STORE_DIR, { recursive: true });
    if (sc.env.ISO || sc.env.ISO_NO_DIR) env.TEST_ENV_ROOT = caseDir;
    if (sc.env.ISO) env.TEST_PGLITE_DIR = path.join(caseDir, 'isolated_pglite');
    delete env.ISO; delete env.ISO_NO_DIR;

    console.log(`[${sc.name}] NODE_ENV=${env.NODE_ENV}${env.TEST_DATABASE_MODE ? ' TEST_DATABASE_MODE=isolated' : ''}${env.ALLOW_PGLITE_IN_PRODUCTION ? ' ALLOW_PGLITE_IN_PRODUCTION=true' : ''}`);
    const child = spawnSync(process.execPath, [__filename], { cwd: sc.cwdIsCaseDir ? caseDir : frontendDir, env, encoding: 'utf8', timeout: 240000 });
    const out = `${child.stdout || ''}${child.stderr || ''}`;
    const lines = out.split(/\r?\n/).filter((l) => /^\s+(PASS|FAIL)\s/.test(l) || /^\s+->/.test(l));
    lines.forEach((l) => console.log(l));
    const p = lines.filter((l) => /^\s+PASS\s/.test(l)).length;
    const f = lines.filter((l) => /^\s+FAIL\s/.test(l)).length;
    totalPass += p;
    totalFail += f;
    if (child.status !== 0 && f === 0) {
      childErrors++;
      console.log(`  FAIL  child exited ${child.status} without reporting a test failure:\n${out.split(/\r?\n/).filter((l) => !/^\s+at /.test(l)).slice(-15).join('\n')}`);
    }
    if (out.includes(SECRET_URL) || out.includes('p1-super-secret-pass') || out.includes('p1-refused-pass')) {
      totalFail++;
      console.log('  FAIL  output leaked a DATABASE_URL credential');
    }
  }

  let removed = false;
  try { fs.rmSync(root, { recursive: true, force: true }); removed = !fs.existsSync(root); } catch (e) {
    console.log(`[cleanup] could not remove ${root}: ${e.message}`);
  }
  console.log(`\nResult: ${totalPass} passed, ${totalFail + childErrors} failed`);
  console.log(`Disposable root removed: ${removed}`);
  process.exit(totalFail === 0 && childErrors === 0 && removed ? 0 : 1);
}

if (CASE) {
  const fn = scenarios[CASE];
  if (!fn) { console.error(`unknown case ${CASE}`); process.exit(2); }
  // Child safety: every data dir must live inside the runner's temp root.
  const root = process.env.P1_ROOT && path.resolve(process.env.P1_ROOT);
  const tmp = path.resolve(os.tmpdir());
  for (const k of ['DATA_STORE_DIR', 'TEST_PGLITE_DIR', 'TEST_ENV_ROOT']) {
    if (process.env[k] && (!root || !root.startsWith(tmp) || !path.resolve(process.env[k]).startsWith(root))) {
      console.error(`[P1 TEST GUARD] ${k} must be inside the disposable temp root.`);
      process.exit(2);
    }
  }
  fn().then(() => process.exit(failed === 0 ? 0 : 1)).catch((e) => { console.error('FATAL', e); process.exit(1); });
} else {
  runRunner();
}
