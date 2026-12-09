// ==============================================================================
// 10Q CHALLENGE LMS — ISOLATED TEST ENVIRONMENT & TEST SERVER LIFECYCLE
// Location: scripts/lib/isolated-test-env.js
// Purpose: Provisions ephemeral, completely isolated SQLite & PGlite databases,
//          launches dedicated test server on isolated port, and enforces fail-closed
//          safety guards so canonical development and production data are untouched.
// ==============================================================================

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('node:crypto');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { PGlite } = require('@electric-sql/pglite');
const { assertSafeDatabaseTarget } = require('./test-env-guard');

const ROOT_DIR = path.resolve(__dirname, '..', '..');

// Phase 3.1C: the unused precomputed hashes of the retired shared test passwords were removed.
// Suites obtain generated credentials from scripts/lib/test-credentials.js.

/**
 * Provisions a completely isolated test environment with fresh SQLite, fresh PGlite,
 * and launches an isolated Next.js test server instance on the specified port.
 */
async function setupIsolatedTestEnvironment(port = 3099) {
  const timestamp = Date.now();
  const rand = crypto.randomBytes(4).toString('hex');
  const testEnvRoot = path.resolve(ROOT_DIR, `.tmp-test-env-${timestamp}-${rand}`);

  // Create isolated directory structure
  const dbDir = path.join(testEnvRoot, 'database');
  const pgliteDir = path.join(testEnvRoot, 'pg_commerce');
  const dataDir = path.join(testEnvRoot, 'data');
  const frontDataDir = path.join(testEnvRoot, 'frontend', 'data');
  fs.mkdirSync(dbDir, { recursive: true });
  fs.mkdirSync(pgliteDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(frontDataDir, { recursive: true });

  const sqlitePath = path.join(dbDir, 'test_auth.db');

  // Set environment variables before validating targets
  process.env.TEST_DATABASE_MODE = 'isolated';
  process.env.TEST_ENV_ROOT = testEnvRoot;
  process.env.TEST_SQLITE_PATH = sqlitePath;
  process.env.TEST_PGLITE_DIR = pgliteDir;
  process.env.DATA_STORE_DIR = testEnvRoot;

  // Enforce fail-closed guards on resolved paths
  assertSafeDatabaseTarget(sqlitePath, 'sqlite');
  assertSafeDatabaseTarget(pgliteDir, 'pglite');

  // 1. Initialize disposable SQLite database from canonical baseline snapshot
  console.log(`[TEST-ENV] Initializing isolated SQLite database at ${sqlitePath}...`);
  const canonicalSqlite = path.join(ROOT_DIR, 'database', '10q_auth_dev.db');
  fs.copyFileSync(canonicalSqlite, sqlitePath);

  // 2. Initialize disposable PGlite commerce database from canonical baseline snapshot
  console.log(`[TEST-ENV] Initializing isolated PGlite database at ${pgliteDir}...`);
  const canonicalPg = path.join(ROOT_DIR, 'database', 'pg_commerce_dev');
  fs.cpSync(canonicalPg, pgliteDir, {
    recursive: true,
    filter: (src) => !src.endsWith('postmaster.pid'),
  });

  // Seed sample orders & invoices for test assertions in Feature 12
  const testPg = new PGlite(pgliteDir);
  await testPg.waitReady;
  await testPg.exec(`
    DO $$
    DECLARE
      v_ord_id UUID;
      v_pay_id UUID;
      v_inv_num VARCHAR(64);
      v_seq INT;
      i INT;
    BEGIN
      FOR i IN 1..6 LOOP
        v_ord_id := gen_random_uuid();
        v_pay_id := gen_random_uuid();
        v_seq := nextval('commerce.invoice_number_seq');
        v_inv_num := '10Q-INV-2026-' || LPAD(v_seq::text, 5, '0');

        INSERT INTO commerce.orders (
          id, order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount,
          billing_full_name, billing_email, billing_state_code, status
        ) VALUES (
          v_ord_id, '10Q-ORD-2026-0000' || i, 8, '1', 4999.00, 0.00, 4999.00,
          'Advik Sharma', 'test.student@10qchallenge.in', 'KA', 'PAID'
        );

        INSERT INTO commerce.payments (
          id, order_id, gateway_name, gateway_payment_id, amount, settlement_status, settled_at
        ) VALUES (
          v_pay_id, v_ord_id, 'PAYU', 'PAYU_HIST_' || i, 4999.00, 'SETTLED', NOW()
        );

        INSERT INTO commerce.order_items (
          order_id, product_id, product_title_snapshot, unit_price, line_total
        ) VALUES (
          v_ord_id, '1', 'BITSAT 2026 Master Crash Course', 4999.00, 4999.00
        );

        INSERT INTO commerce.invoices (
          invoice_number, order_id, payment_id, user_id,
          billing_full_name, billing_email, billing_state_code,
          original_amount, discount_amount, final_amount,
          gateway_name, gateway_payment_id, merchant_txn_id,
          status, issued_at
        ) VALUES (
          v_inv_num, v_ord_id, v_pay_id, 8,
          'Advik Sharma', 'test.student@10qchallenge.in', 'KA',
          4999.00, 0.00, 4999.00,
          'PAYU', 'PAYU_HIST_' || i, 'HIST_TXN_' || i,
          'ISSUED', NOW()
        );
      END LOOP;
    END $$;
  `);
  await testPg.close();

  // 3. Copy clean baseline data files into isolated data directories
  const rootDataDir = path.join(ROOT_DIR, 'data');
  const files = fs.readdirSync(rootDataDir);
  for (const file of files) {
    if (file.endsWith('.json')) {
      fs.copyFileSync(path.join(rootDataDir, file), path.join(dataDir, file));
      fs.copyFileSync(path.join(rootDataDir, file), path.join(frontDataDir, file));
      fs.copyFileSync(path.join(rootDataDir, file), path.join(testEnvRoot, file));
    }
  }

  // 4. Start dedicated isolated test server on port
  console.log(`[TEST-ENV] Launching isolated application server on port ${port}...`);
  const serverProcess = spawn('node', ['server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      TEST_DATABASE_MODE: 'isolated',
      TEST_ENV_ROOT: testEnvRoot,
      TEST_SQLITE_PATH: sqlitePath,
      TEST_PGLITE_DIR: pgliteDir,
      DATA_STORE_DIR: testEnvRoot,
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProcess.stdout.on('data', (d) => {
    const s = d.toString();
    if (s.includes('Ready') || s.includes('error') || s.includes('Error')) {
      // console.log(`[TestServer ${port}]`, s.trim());
    }
  });

  serverProcess.stderr.on('data', (d) => {
    console.error(`[TestServer ${port} Stderr]`, d.toString().trim());
  });

  // 5. Poll for server readiness & verify database identity
  let isReady = false;
  let healthInfo = null;

  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      healthInfo = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/api/internal/test-health`, (res) => {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, body: JSON.parse(d || '{}') });
            } catch (err) {
              resolve({ status: res.statusCode, body: null });
            }
          });
        });
        req.on('error', reject);
        req.setTimeout(1500, () => req.destroy());
      });

      if (healthInfo && healthInfo.status === 200 && healthInfo.body?.isIsolated) {
        isReady = true;
        break;
      }
    } catch (_) {}
  }

  if (!isReady || !healthInfo || !healthInfo.body?.isIsolated) {
    try { serverProcess.kill(); } catch (_) {}
    throw new Error(`[TEST-ENV FATAL] Isolated test server failed to reach healthy state on port ${port} within 30s.`);
  }

  console.log(`[TEST-ENV] Test server online on port ${port}. Confirmed isolated database identities:`);
  console.log(`  - SQLite: ${healthInfo.body.sqlitePath}`);
  console.log(`  - PGlite: ${healthInfo.body.pgliteDir}`);

  return {
    testEnvRoot,
    port,
    serverProcess,
    sqlitePath,
    pgliteDir,
    healthInfo: healthInfo.body,
    teardown: async () => {
      console.log(`\n[TEST-ENV] Tearing down isolated test environment on port ${port}...`);
      try {
        serverProcess.kill('SIGKILL');
      } catch (_) {}

      // Wait briefly for OS handles to release
      await new Promise((r) => setTimeout(r, 1000));

      if (fs.existsSync(testEnvRoot)) {
        try {
          fs.rmSync(testEnvRoot, { recursive: true, force: true });
          console.log(`[TEST-ENV] Disposable test environment cleaned up: ${testEnvRoot}`);
        } catch (err) {
          console.warn(`[TEST-ENV] Transient cleanup delay for ${testEnvRoot}:`, err.message);
        }
      }

      delete process.env.TEST_DATABASE_MODE;
      delete process.env.TEST_ENV_ROOT;
      delete process.env.TEST_SQLITE_PATH;
      delete process.env.TEST_PGLITE_DIR;
      delete process.env.DATA_STORE_DIR;
    },
  };
}

module.exports = {
  setupIsolatedTestEnvironment,
};
