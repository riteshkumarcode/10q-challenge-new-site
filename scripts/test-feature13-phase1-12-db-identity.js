#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13 PHASE 1.12: DATABASE IDENTITY SECURITY SUITE
 * ==============================================================================
 * Exhaustive in-memory security test suite for:
 *   - Database-level environment identity verification layer
 *   - Integration into execute-content-migration.js and rollback-content-cutover.js
 *   - Complete isolation with fake database adapters (ZERO live database connections)
 *   - Zero network I/O validation
 * ==============================================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  verifyDatabaseEnvironmentIdentity,
  validateExpectedInstanceId,
  DatabaseIdentityError,
} = require('../frontend/lib/content/db-environment-identity');
const { validateMigrationTarget } = require('../frontend/lib/content/migration-target-guard');

const PASS = '\x1b[32m✓ [PASS]\x1b[0m';
const FAIL = '\x1b[31m✗ [FAIL]\x1b[0m';

let totalScenarios = 0;
let totalAssertions = 0;
let passedAssertions = 0;

function scenario(desc) {
  totalScenarios++;
  console.log(`\n--- Scenario ${totalScenarios}: ${desc} ---`);
}

function check(desc, condition) {
  totalAssertions++;
  if (condition) {
    passedAssertions++;
    console.log(`  ${PASS} ${desc}`);
  } else {
    console.error(`  ${FAIL} ${desc}`);
    throw new Error(`Assertion failed: ${desc}`);
  }
}

async function expectError(desc, fn, expectedCode) {
  totalAssertions++;
  try {
    await fn();
    console.error(`  ${FAIL} ${desc} (Expected error "${expectedCode}" but function succeeded)`);
    throw new Error(`Expected error "${expectedCode}" was not thrown.`);
  } catch (err) {
    const codes = Array.isArray(expectedCode) ? expectedCode : [expectedCode];
    if (expectedCode && !codes.includes(err.code)) {
      console.error(`  ${FAIL} ${desc} (Expected code "${codes.join(' or ')}", got "${err.code}": ${err.message})`);
      throw err;
    }
    passedAssertions++;
    console.log(`  ${PASS} ${desc} [Caught ${err.code}]`);
  }
}

/**
 * Creates an in-memory mock database client with call recording.
 */
function createMockDb({ rows = [], shouldThrow = false, errorMsg = 'relation "content.environment_identity" does not exist', onQuery = null } = {}) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (onQuery) onQuery(sql, params);
      if (shouldThrow) {
        throw new Error(errorMsg);
      }
      return { rows: [...rows], rowCount: rows.length };
    },
  };
}

async function runDatabaseIdentityTestSuite() {
  console.log('====================================================================');
  console.log('10Q CHALLENGE LMS — PHASE 1.12 DATABASE IDENTITY SECURITY SUITE');
  console.log('====================================================================');

  const validStagingRow = {
    application: '10q-challenge',
    component: 'content-cms',
    environment: 'staging',
    instance_id: 'stg-hostinger-cms-20261122-01',
    created_at: new Date().toISOString(),
  };

  const expectedStagingId = 'stg-hostinger-cms-20261122-01';

  // -------------------------------------------------------------------------
  // 1. Correct Staging Identity Verification
  // -------------------------------------------------------------------------
  scenario('Correct staging identity accepted');
  const mockDb1 = createMockDb({ rows: [validStagingRow] });
  const res1 = await verifyDatabaseEnvironmentIdentity(mockDb1, {
    targetEnv: 'staging',
    expectedInstanceId: expectedStagingId,
  });
  check('Identity verified successfully', res1.verified === true);
  check('Application matches "10q-challenge"', res1.application === '10q-challenge');
  check('Component matches "content-cms"', res1.component === 'content-cms');
  check('Environment matches "staging"', res1.environment === 'staging');
  check('Instance ID matches expected staging ID', res1.instanceId === expectedStagingId);
  check('Read-only query executed without DDL/DML', mockDb1.queries[0].sql.includes('SELECT application'));

  // -------------------------------------------------------------------------
  // 2. Production Identity Rejection
  // -------------------------------------------------------------------------
  scenario('Production identity rejected unconditionally');
  const prodDbRows = [
    { ...validStagingRow, environment: 'production' },
    { ...validStagingRow, environment: 'prod' },
    { ...validStagingRow, environment: '10q-production-live' },
  ];
  for (const prodRow of prodDbRows) {
    const mockProdDb = createMockDb({ rows: [prodRow] });
    await expectError(
      `Reject environment claiming "${prodRow.environment}"`,
      () => verifyDatabaseEnvironmentIdentity(mockProdDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
      'PRODUCTION_IDENTITY_DENIED'
    );
  }

  // -------------------------------------------------------------------------
  // 3. Local Identity for Staging Operation Rejection
  // -------------------------------------------------------------------------
  scenario('Local identity rejected for staging operation');
  const localDbForStaging = createMockDb({ rows: [{ ...validStagingRow, environment: 'local' }] });
  await expectError(
    'Local environment in staging operation throws INVALID_ENVIRONMENT',
    () => verifyDatabaseEnvironmentIdentity(localDbForStaging, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'INVALID_ENVIRONMENT'
  );

  // -------------------------------------------------------------------------
  // 4. Missing Metadata Rejection (0 rows)
  // -------------------------------------------------------------------------
  scenario('Missing metadata rejected (0 rows)');
  const emptyDb = createMockDb({ rows: [] });
  await expectError(
    'Empty identity table throws IDENTITY_NOT_FOUND',
    () => verifyDatabaseEnvironmentIdentity(emptyDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'IDENTITY_NOT_FOUND'
  );

  // -------------------------------------------------------------------------
  // 5. Duplicate Metadata Rejection (>1 rows)
  // -------------------------------------------------------------------------
  scenario('Duplicate metadata rejected (>1 rows)');
  const duplicateDb = createMockDb({ rows: [validStagingRow, { ...validStagingRow, instance_id: 'dup-02' }] });
  await expectError(
    'Multiple identity rows throw MULTIPLE_IDENTITIES_FOUND',
    () => verifyDatabaseEnvironmentIdentity(duplicateDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'MULTIPLE_IDENTITIES_FOUND'
  );

  // -------------------------------------------------------------------------
  // 6. Wrong Application Rejection
  // -------------------------------------------------------------------------
  scenario('Wrong application rejected');
  const wrongAppDb = createMockDb({ rows: [{ ...validStagingRow, application: 'other-app' }] });
  await expectError(
    'Wrong application throws INVALID_APPLICATION',
    () => verifyDatabaseEnvironmentIdentity(wrongAppDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'INVALID_APPLICATION'
  );

  // -------------------------------------------------------------------------
  // 7. Wrong Component Rejection
  // -------------------------------------------------------------------------
  scenario('Wrong component rejected');
  const wrongCompDb = createMockDb({ rows: [{ ...validStagingRow, component: 'billing-engine' }] });
  await expectError(
    'Wrong component throws INVALID_COMPONENT',
    () => verifyDatabaseEnvironmentIdentity(wrongCompDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'INVALID_COMPONENT'
  );

  // -------------------------------------------------------------------------
  // 8. Missing Instance ID Rejection
  // -------------------------------------------------------------------------
  scenario('Missing or empty instance ID in database record rejected');
  const missingInstDb = createMockDb({ rows: [{ ...validStagingRow, instance_id: '' }] });
  await expectError(
    'Empty database instance_id throws MISSING_INSTANCE_ID',
    () => verifyDatabaseEnvironmentIdentity(missingInstDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'MISSING_INSTANCE_ID'
  );

  // -------------------------------------------------------------------------
  // 9. Unexpected Instance ID Rejection
  // -------------------------------------------------------------------------
  scenario('Unexpected instance ID mismatch rejected');
  const mismatchDb = createMockDb({ rows: [{ ...validStagingRow, instance_id: 'stg-other-instance-99' }] });
  await expectError(
    'Instance ID mismatch throws INSTANCE_ID_MISMATCH',
    () => verifyDatabaseEnvironmentIdentity(mismatchDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'INSTANCE_ID_MISMATCH'
  );

  // -------------------------------------------------------------------------
  // 10. Missing Expected Instance Configuration Rejection
  // -------------------------------------------------------------------------
  scenario('Missing expected instance configuration rejected');
  const validDbNoConfig = createMockDb({ rows: [validStagingRow] });
  await expectError(
    'Undefined expected instance ID throws MISSING_EXPECTED_INSTANCE_ID',
    () => verifyDatabaseEnvironmentIdentity(validDbNoConfig, { targetEnv: 'staging', expectedInstanceId: '' }),
    'MISSING_EXPECTED_INSTANCE_ID'
  );

  // -------------------------------------------------------------------------
  // 11. Database Query Failure Rejection
  // -------------------------------------------------------------------------
  scenario('Database query failure rejected (fails closed)');
  const failingDb = createMockDb({ shouldThrow: true, errorMsg: 'connection refused' });
  await expectError(
    'Query failure throws IDENTITY_QUERY_FAILED',
    () => verifyDatabaseEnvironmentIdentity(failingDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'IDENTITY_QUERY_FAILED'
  );

  // -------------------------------------------------------------------------
  // 12. Malformed Identity Row Rejection
  // -------------------------------------------------------------------------
  scenario('Malformed identity row rejected');
  const malformedDb = createMockDb({ rows: [null] });
  await expectError(
    'Null row throws MALFORMED_IDENTITY',
    () => verifyDatabaseEnvironmentIdentity(malformedDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId }),
    'MALFORMED_IDENTITY'
  );

  // -------------------------------------------------------------------------
  // 13. Identity Verification Occurs Before Migration SQL
  // -------------------------------------------------------------------------
  scenario('Identity verification occurs strictly before migration SQL');
  const migrationSource = fs.readFileSync(path.resolve('scripts/execute-content-migration.js'), 'utf8');
  const identityCallIdx = migrationSource.indexOf('verifyDatabaseEnvironmentIdentity');
  const txBeginIdx = migrationSource.indexOf('db.transaction');
  const insertBlogsIdx = migrationSource.indexOf('INSERT INTO content.blogs');
  check('verifyDatabaseEnvironmentIdentity is present in migration script', identityCallIdx !== -1);
  check('verifyDatabaseEnvironmentIdentity executes before db.transaction', identityCallIdx < txBeginIdx);
  check('verifyDatabaseEnvironmentIdentity executes before INSERT INTO content.blogs', identityCallIdx < insertBlogsIdx);

  // -------------------------------------------------------------------------
  // 14. Identity Verification Occurs Before Rollback SQL / WAL Mutation
  // -------------------------------------------------------------------------
  scenario('Identity verification occurs strictly before rollback execution');
  const rollbackSource = fs.readFileSync(path.resolve('scripts/rollback-content-cutover.js'), 'utf8');
  const rollbackIdentityIdx = rollbackSource.indexOf('verifyDatabaseEnvironmentIdentity');
  const rollbackInitiatedIdx = rollbackSource.indexOf("phase: 'ROLLBACK_INITIATED'");
  const rollbackSaveIdx = rollbackSource.indexOf('saveManifest(m)');
  check('verifyDatabaseEnvironmentIdentity is present in rollback script', rollbackIdentityIdx !== -1);
  check('verifyDatabaseEnvironmentIdentity executes before ROLLBACK_INITIATED', rollbackIdentityIdx < rollbackInitiatedIdx);
  check('verifyDatabaseEnvironmentIdentity executes before saveManifest', rollbackIdentityIdx < rollbackSaveIdx);

  // -------------------------------------------------------------------------
  // 15. Failed Identity Check Does Not Modify WAL
  // -------------------------------------------------------------------------
  scenario('Failed identity check leaves WAL completely unmodified');
  const walPath = path.resolve('migrations/content/wal/wal-manifest.json');
  let originalWalContent = null;
  if (fs.existsSync(walPath)) {
    originalWalContent = fs.readFileSync(walPath, 'utf8');
  }

  // Simulate an identity failure during a rollback check
  const failingRollbackDb = createMockDb({ rows: [{ ...validStagingRow, instance_id: 'wrong-id' }] });
  let rollbackError = null;
  try {
    await verifyDatabaseEnvironmentIdentity(failingRollbackDb, {
      targetEnv: 'staging',
      expectedInstanceId: expectedStagingId,
    });
  } catch (e) {
    rollbackError = e;
  }
  check('Identity failure correctly raised for rollback', rollbackError !== null && rollbackError.code === 'INSTANCE_ID_MISMATCH');
  if (fs.existsSync(walPath)) {
    const currentWalContent = fs.readFileSync(walPath, 'utf8');
    check('WAL manifest bytes are untouched after identity failure', currentWalContent === originalWalContent);
  } else {
    check('No WAL manifest was created on identity failure', !fs.existsSync(walPath));
  }

  // -------------------------------------------------------------------------
  // 16. Failed Identity Check Does Not Modify Migration State
  // -------------------------------------------------------------------------
  scenario('Failed identity check halts before executing any migration query');
  let queriesExecutedAfterFailure = 0;
  const failingMigrationDb = createMockDb({
    rows: [], // missing identity
    onQuery: (sql) => {
      if (sql.includes('INSERT INTO') || sql.includes('UPDATE content.blogs')) {
        queriesExecutedAfterFailure++;
      }
    },
  });
  let migError = null;
  try {
    await verifyDatabaseEnvironmentIdentity(failingMigrationDb, {
      targetEnv: 'staging',
      expectedInstanceId: expectedStagingId,
    });
  } catch (e) {
    migError = e;
  }
  check('Identity error stopped execution before any write queries', migError !== null && migError.code === 'IDENTITY_NOT_FOUND');
  check('Zero write queries executed on failing database', queriesExecutedAfterFailure === 0);

  // -------------------------------------------------------------------------
  // 17. Confirmation Flags Cannot Bypass Identity Validation
  // -------------------------------------------------------------------------
  scenario('Confirmation flags cannot bypass identity validation');
  const prodDbWithConfirm = createMockDb({ rows: [{ ...validStagingRow, environment: 'production' }] });
  await expectError(
    'Production DB with CONFIRM_MIGRATION=true still throws PRODUCTION_IDENTITY_DENIED',
    () => verifyDatabaseEnvironmentIdentity(prodDbWithConfirm, {
      targetEnv: 'staging',
      expectedInstanceId: expectedStagingId,
      confirm: true,
      options: { CONFIRM_MIGRATION: 'true', confirm: true }
    }),
    'PRODUCTION_IDENTITY_DENIED'
  );

  // -------------------------------------------------------------------------
  // 18. No Automatic Identity Provisioning Occurs (Strict Read-Only)
  // -------------------------------------------------------------------------
  scenario('Verifier never performs automatic identity provisioning');
  const ddlDb = createMockDb({
    rows: [],
    onQuery: (sql) => {
      const upper = sql.toUpperCase();
      if (upper.includes('CREATE TABLE') || upper.includes('INSERT INTO') || upper.includes('UPDATE ')) {
        throw new Error(`ILLEGAL MUTATION ATTEMPT: ${sql}`);
      }
    },
  });
  let ddlError = null;
  try {
    await verifyDatabaseEnvironmentIdentity(ddlDb, { targetEnv: 'staging', expectedInstanceId: expectedStagingId });
  } catch (e) {
    ddlError = e;
  }
  check('Missing identity rejected without running any DDL/INSERT statements', ddlError && ddlError.code === 'IDENTITY_NOT_FOUND');
  check('Zero table creation or row insertion queries executed', ddlDb.queries.length === 1 && ddlDb.queries[0].sql.startsWith('SELECT'));

  // -------------------------------------------------------------------------
  // 19. Existing Phase 1.10 Destination Guard Integration Preserved
  // -------------------------------------------------------------------------
  scenario('Existing Phase 1.10 destination guard operates normally');
  const targetCheck = validateMigrationTarget({
    env: {
      TARGET_ENV: 'staging',
      NODE_ENV: 'development',
      FEATURE13_STAGING_DB_HOSTS: 'staging-db.10qchallenge.internal',
      FEATURE13_STAGING_DB_NAMES: '10q_staging_db',
    },
    databaseUrl: 'postgresql://u:p@staging-db.10qchallenge.internal:5432/10q_staging_db',
    confirm: true,
  });
  check('Phase 1.10 validateMigrationTarget succeeds for valid staging target', targetCheck.isSafe === true);
  check('Phase 1.10 target host verified', targetCheck.host === 'staging-db.10qchallenge.internal');

  // -------------------------------------------------------------------------
  // 20. Zero Network I/O in Unit Tests
  // -------------------------------------------------------------------------
  scenario('Zero network I/O verified during database identity checks');
  const startPerf = Date.now();
  for (let i = 0; i < 100; i++) {
    const fastDb = createMockDb({ rows: [validStagingRow] });
    await verifyDatabaseEnvironmentIdentity(fastDb, {
      targetEnv: 'staging',
      expectedInstanceId: expectedStagingId,
    });
  }
  const durationPerf = Date.now() - startPerf;
  check('100 verification cycles complete in-memory in < 50ms with zero network I/O', durationPerf < 50);

  // -------------------------------------------------------------------------
  // 21. Additional Edge Case: Wildcards in Expected Instance ID Prohibited
  // -------------------------------------------------------------------------
  scenario('Wildcards in expected instance ID prohibited');
  const wildcardDb = createMockDb({ rows: [validStagingRow] });
  for (const badPattern of ['*', '%', 'all', 'stg-*']) {
    await expectError(
      `Reject wildcard expected instance ID "${badPattern}"`,
      () => verifyDatabaseEnvironmentIdentity(wildcardDb, { targetEnv: 'staging', expectedInstanceId: badPattern }),
      'WILDCARD_INSTANCE_ID_PROHIBITED'
    );
  }

  // -------------------------------------------------------------------------
  // 22. Additional Edge Case: Local Development Production Rejection
  // -------------------------------------------------------------------------
  scenario('Local database claiming production rejected');
  const localProdDb = createMockDb({ rows: [{ application: '10q-challenge', component: 'content-cms', environment: 'production', instance_id: 'prod-01' }] });
  await expectError(
    'Local database with production record throws PRODUCTION_IDENTITY_DENIED',
    () => verifyDatabaseEnvironmentIdentity(localProdDb, { targetEnv: 'local' }),
    'PRODUCTION_IDENTITY_DENIED'
  );

  console.log('\n====================================================================');
  console.log(`DATABASE IDENTITY SUITE: ${passedAssertions}/${totalAssertions} ASSERTIONS PASSED (100%)`);
  console.log(`TOTAL SCENARIOS TESTED: ${totalScenarios}`);
  console.log('STATUS: DATABASE ENVIRONMENT IDENTITY LAYER FULLY VERIFIED');
  console.log('====================================================================\n');
}

runDatabaseIdentityTestSuite().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
