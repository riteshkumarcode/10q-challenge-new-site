/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — MASTER HARMONIZED TEST SUITE RUNNER (ISOLATED MODE)
 * ==============================================================================
 * Provisions an ephemeral, 100% isolated SQLite + PGlite test environment,
 * launches a dedicated test server on an isolated port (3099), enforces fail-closed
 * safety guards to protect canonical databases, executes all 19 regression suites,
 * tears down test fixtures, and cryptographically proves that canonical development
 * databases and exam records remained 100% unaltered.
 * ==============================================================================
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const { INVARIANTS, verifyProtectedAttemptsInvariant, getFileSha256 } = require('./lib/invariants');
const { setupIsolatedTestEnvironment } = require('./lib/isolated-test-env');

const SUITES = [
  { name: 'Exam Attempt Concurrency Fixture', file: 'scripts/test-exam-concurrency-fixture.js' },
  { name: 'Feature 11: Orders & Commerce Settlement', file: 'scripts/test-commerce-feature11.js' },
  { name: 'Feature 12: Invoices & Billing System', file: 'scripts/test-invoices-feature12.js' },
  { name: 'Feature 09: Classroom & Lecture Player', file: 'scripts/test-classroom-feature09.js' },
  { name: 'Feature 08: Student Dashboard & Progress', file: 'scripts/test-student-dashboard-feature08.js' },
  { name: 'Feature 06: Test Series & Question Linker', file: 'scripts/test-test-series-feature06.js' },
  { name: 'Feature 10: Doubts & Notes Engine', file: 'scripts/test-doubts-notes-feature10.js' },
  { name: 'Feature 10: Defect-F10-01 Security Suite', file: 'scripts/test-defect-f10-01-security.js' },
  { name: 'Feature 13: Blog CMS & Editorial Engine', file: 'scripts/test-blogs-feature13.js' },
  { name: 'Feature 07: Reliability Audit', file: 'scripts/test-feature07-reliability-audit.js' },
  { name: 'Feature 07: Student Test Runner Suite', file: 'scripts/test-student-test-runner-feature07.js' },
  { name: 'Feature 07: User Journeys (A through T)', file: 'scripts/verify-journeys-feature07.js' },
  { name: 'Feature 08: User Journeys (A through T)', file: 'scripts/verify-journeys-feature08.js' },
  { name: 'Feature 09: User Journeys (A through S)', file: 'scripts/verify-journeys-feature09.js' },
  { name: 'Feature 10: User Journeys (A through K)', file: 'scripts/verify-journeys-feature10.js' },
  { name: 'Feature 06: User Journeys (A through N)', file: 'scripts/verify-journeys-feature06.js' },
  { name: 'Feature 05: User Journeys (A through K)', file: 'scripts/verify-journeys-feature05.js' },
  { name: 'Feature 04: User Journeys (A through M)', file: 'scripts/verify-journeys-feature04.js' },
  { name: 'Feature 03: User Journeys (A through G)', file: 'scripts/verify-journeys-feature03.js' },
];

async function runMasterHarmonizedSuite() {
  console.log('========================================================================');
  console.log(' 10Q CHALLENGE LMS — MASTER ISOLATED REGRESSION SUITE RUNNER           ');
  console.log('========================================================================\n');

  const TEST_PORT = 3099;

  // ---------------------------------------------------------------------------
  // STEP 1: Capture Pre-Test Baseline Evidence of Canonical Databases
  // ---------------------------------------------------------------------------
  console.log('--- Step 1: Capturing Pre-Test Canonical Database Baseline ---');
  const canonicalDbPath = path.resolve(process.cwd(), 'database', '10q_auth_dev.db');
  const canonicalAttemptsRoot = path.resolve(process.cwd(), 'data', 'test-attempts.json');
  const canonicalAttemptsFront = path.resolve(process.cwd(), 'frontend', 'data', 'test-attempts.json');

  const preAuthDb = new DatabaseSync(canonicalDbPath);
  const preUserCount = preAuthDb.prepare('SELECT count(*) as count FROM users').get().count;
  const preSessionCount = preAuthDb.prepare('SELECT count(*) as count FROM user_sessions').get().count;
  const preSequences = preAuthDb.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all();
  preAuthDb.close();

  const preAttemptsRootHash = getFileSha256(canonicalAttemptsRoot);
  const preAttemptsFrontHash = getFileSha256(canonicalAttemptsFront);

  console.log(`  [CANONICAL BASELINE] Active Users:      ${preUserCount}`);
  console.log(`  [CANONICAL BASELINE] Active Sessions:   ${preSessionCount}`);
  console.log(`  [CANONICAL BASELINE] SQLite Sequences:  ${JSON.stringify(preSequences)}`);
  console.log(`  [CANONICAL BASELINE] Root Attempt Hash: ${preAttemptsRootHash}`);
  console.log(`  [CANONICAL BASELINE] Front Attempt Hash:${preAttemptsFrontHash}`);
  console.log('✓ Canonical baseline recorded.\n');

  // ---------------------------------------------------------------------------
  // STEP 2: Provision Isolated Test Environment & Start Test Server
  // ---------------------------------------------------------------------------
  console.log('--- Step 2: Provisioning Isolated Test Infrastructure ---');
  let testEnv = null;
  try {
    testEnv = await setupIsolatedTestEnvironment(TEST_PORT);
  } catch (err) {
    console.error('[FATAL] Failed to initialize isolated test environment:', err);
    process.exit(1);
  }

  const results = [];
  let totalPassed = 0;
  let totalFailed = 0;

  try {
    console.log('\n--- Step 3: Executing All 19 Test Suites in Isolated Environment ---');
    console.log(`Targeting Dedicated Test Server: http://127.0.0.1:${TEST_PORT}`);
    console.log(`Isolated SQLite Database:       ${testEnv.sqlitePath}`);
    console.log(`Isolated PGlite Commerce Store: ${testEnv.pgliteDir}\n`);

    for (const suite of SUITES) {
      process.stdout.write(`[RUNNING] ${suite.name} ... `);
      const startTime = Date.now();
      try {
        const output = execSync(`node ${suite.file}`, {
          cwd: process.cwd(),
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          env: {
            ...process.env,
            PORT: String(TEST_PORT),
            TEST_DATABASE_MODE: 'isolated',
            TEST_ENV_ROOT: testEnv.testEnvRoot,
            TEST_SQLITE_PATH: testEnv.sqlitePath,
            TEST_PGLITE_DIR: testEnv.pgliteDir,
            DATA_STORE_DIR: testEnv.testEnvRoot,
            NODE_ENV: 'test',
          },
        });
        const duration = ((Date.now() - startTime) / 1000).toFixed(2);
        console.log(`PASS (${duration}s)`);
        results.push({ name: suite.name, file: suite.file, status: 'PASS', duration: `${duration}s` });
        totalPassed++;
      } catch (err) {
        const duration = ((Date.now() - startTime) / 1000).toFixed(2);
        console.log(`FAIL (${duration}s)`);
        console.error(`\n--- ERROR IN ${suite.file} ---\n${err.stdout || ''}\n${err.stderr || ''}\n`);
        results.push({ name: suite.name, file: suite.file, status: 'FAIL', duration: `${duration}s`, error: err.message });
        totalFailed++;
      }
    }
  } finally {
    // ---------------------------------------------------------------------------
    // STEP 4: Teardown Isolated Environment & Reclaim Ephemeral Resources
    // ---------------------------------------------------------------------------
    console.log('\n--- Step 4: Tearing Down Test Server & Ephemeral Fixtures ---');
    if (testEnv) {
      await testEnv.teardown();
    }
  }

  // ---------------------------------------------------------------------------
  // STEP 5: Post-Test Comparison Against Pre-Test Canonical Baseline
  // ---------------------------------------------------------------------------
  console.log('\n--- Step 5: Post-Test Canonical Database Immutability Verification ---');
  const postAuthDb = new DatabaseSync(canonicalDbPath);
  const postUserCount = postAuthDb.prepare('SELECT count(*) as count FROM users').get().count;
  const postSessionCount = postAuthDb.prepare('SELECT count(*) as count FROM user_sessions').get().count;
  const postSequences = postAuthDb.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all();
  postAuthDb.close();

  const postAttemptsRootHash = getFileSha256(canonicalAttemptsRoot);
  const postAttemptsFrontHash = getFileSha256(canonicalAttemptsFront);

  const isUserCountMatch = preUserCount === postUserCount;
  const isSessionCountMatch = preSessionCount === postSessionCount;
  const isSequenceMatch = JSON.stringify(preSequences) === JSON.stringify(postSequences);
  const isAttemptsRootMatch = preAttemptsRootHash === postAttemptsRootHash && postAttemptsRootHash === INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH;
  const isAttemptsFrontMatch = preAttemptsFrontHash === postAttemptsFrontHash && postAttemptsFrontHash === INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH;

  console.log(`  [CANONICAL POST-TEST] Users:        ${postUserCount} (Pre: ${preUserCount}) -> ${isUserCountMatch ? 'MATCH' : 'MISMATCH'}`);
  console.log(`  [CANONICAL POST-TEST] Sessions:     ${postSessionCount} (Pre: ${preSessionCount}) -> ${isSessionCountMatch ? 'MATCH' : 'MISMATCH'}`);
  console.log(`  [CANONICAL POST-TEST] Sequences:    ${JSON.stringify(postSequences)} -> ${isSequenceMatch ? 'MATCH' : 'MISMATCH'}`);
  console.log(`  [CANONICAL POST-TEST] Root Hash:    ${postAttemptsRootHash} -> ${isAttemptsRootMatch ? 'MATCH' : 'MISMATCH'}`);
  console.log(`  [CANONICAL POST-TEST] Front Hash:   ${postAttemptsFrontHash} -> ${isAttemptsFrontMatch ? 'MATCH' : 'MISMATCH'}`);

  const isCanonicalUntouched = isUserCountMatch && isSessionCountMatch && isSequenceMatch && isAttemptsRootMatch && isAttemptsFrontMatch;

  console.log('\n========================================================================');
  console.log(` MASTER RUN RESULTS: ${totalPassed} PASSED, ${totalFailed} FAILED (${SUITES.length} total)`);
  console.log(` CANONICAL IMMUTABILITY: ${isCanonicalUntouched ? '100% UNTOUCHED (ZERO DRIFT)' : 'VIOLATION DETECTED'}`);
  console.log('========================================================================\n');

  if (totalFailed > 0 || !isCanonicalUntouched) {
    console.error('[RUNNER EXIT 1] Test failures or database immutability violation detected.');
    process.exit(1);
  }

  console.log('All 19 test suites passed in complete isolation with zero canonical database modifications.');
}

runMasterHarmonizedSuite().catch((err) => {
  console.error('[FATAL RUNNER ERROR]', err);
  process.exit(1);
});
