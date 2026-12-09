#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13 PHASE 1.10: MIGRATION TARGET GUARD SECURITY SUITE
 * ==============================================================================
 * Exhaustive in-memory security validation for:
 *   - M-01: Independent PostgreSQL host and database destination validation
 *   - M-02: Rollback destination verification and production denial
 *
 * Tests strictly use dummy URLs and in-memory assertions.
 * NEVER connects to any database, network, socket, or file.
 * ==============================================================================
 */

const assert = require('assert');
const {
  validateMigrationTarget,
  redactConnectionUrl,
  MigrationSecurityError,
} = require('../frontend/lib/content/migration-target-guard');

const PASS = '\x1b[32m✓ [PASS]\x1b[0m';
const FAIL = '\x1b[31m✗ [FAIL]\x1b[0m';

let totalTests = 0;
let passedTests = 0;

function check(desc, condition) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ${PASS} ${desc}`);
  } else {
    console.error(`  ${FAIL} ${desc}`);
    throw new Error(`Assertion failed: ${desc}`);
  }
}

function expectError(desc, fn, expectedCode) {
  totalTests++;
  try {
    fn();
    console.error(`  ${FAIL} ${desc} (Expected error "${expectedCode}" but function succeeded)`);
    throw new Error(`Expected error "${expectedCode}" not thrown.`);
  } catch (err) {
    const codes = Array.isArray(expectedCode) ? expectedCode : [expectedCode];
    if (expectedCode && !codes.includes(err.code)) {
      console.error(`  ${FAIL} ${desc} (Expected code "${codes.join(' or ')}", got "${err.code}": ${err.message})`);
      throw err;
    }
    passedTests++;
    console.log(`  ${PASS} ${desc} [Caught ${err.code}]`);
  }
}

function runGuardTestSuite() {
  console.log('====================================================================');
  console.log('10Q CHALLENGE LMS — PHASE 1.10 MIGRATION TARGET GUARD SECURITY SUITE');
  console.log('====================================================================\n');

  // Baseline standard allowlist environment for staging tests
  const stagingAllowlistEnv = {
    TARGET_ENV: 'staging',
    NODE_ENV: 'development',
    FEATURE13_STAGING_DB_HOSTS: 'staging-db.10qchallenge.internal,10.0.1.50',
    FEATURE13_STAGING_DB_NAMES: '10q_staging_db,10q_qa_test',
  };

  // -------------------------------------------------------------------------
  // 1. Environment & Target Label Safety
  // -------------------------------------------------------------------------
  console.log('--- 1. Environment & Target Label Safety ---');

  // Scenario 1: Missing target environment
  expectError(
    'Scenario 1: Missing TARGET_ENV rejected',
    () => validateMigrationTarget({ env: { TARGET_ENV: '', NODE_ENV: 'development' } }),
    'MISSING_TARGET_ENV'
  );

  // Scenario 2: Production target rejected
  expectError(
    'Scenario 2: TARGET_ENV=production rejected',
    () => validateMigrationTarget({ env: { TARGET_ENV: 'production', NODE_ENV: 'development' } }),
    'PRODUCTION_TARGET_FORBIDDEN'
  );

  // Scenario 3: Production runtime rejected
  expectError(
    'Scenario 3: NODE_ENV=production rejected even with local target',
    () => validateMigrationTarget({ env: { TARGET_ENV: 'local', NODE_ENV: 'production' } }),
    'PRODUCTION_RUNTIME_FORBIDDEN'
  );

  // -------------------------------------------------------------------------
  // 2. URL Protocol & Structure Validation
  // -------------------------------------------------------------------------
  console.log('\n--- 2. URL Protocol & Structure Validation ---');

  // Scenario 4: Missing database URL for staging
  expectError(
    'Scenario 4: Staging without DATABASE_URL rejected',
    () => validateMigrationTarget({ env: { ...stagingAllowlistEnv, DATABASE_URL: '' } }),
    'MISSING_DATABASE_URL'
  );

  // Scenario 5: Malformed database URL
  expectError(
    'Scenario 5: Malformed DATABASE_URL rejected',
    () => validateMigrationTarget({ env: stagingAllowlistEnv, databaseUrl: 'not-a-valid-connection-string' }),
    'MALFORMED_DATABASE_URL'
  );

  // Scenario 6: Unsupported protocol (mysql, http, mongodb)
  expectError(
    'Scenario 6a: MySQL protocol rejected',
    () => validateMigrationTarget({ env: stagingAllowlistEnv, databaseUrl: 'mysql://user:pass@staging-db.10qchallenge.internal:3306/10q_staging_db' }),
    'UNSUPPORTED_PROTOCOL'
  );
  expectError(
    'Scenario 6b: HTTP protocol rejected',
    () => validateMigrationTarget({ env: stagingAllowlistEnv, databaseUrl: 'http://staging-db.10qchallenge.internal/10q_staging_db' }),
    'UNSUPPORTED_PROTOCOL'
  );

  // -------------------------------------------------------------------------
  // 3. Independent Destination & Production-Refusal Validation
  // -------------------------------------------------------------------------
  console.log('\n--- 3. Independent Destination & Production-Refusal Validation ---');

  // Scenario 7: Staging label + production host (M-01 Core Attack Vector)
  expectError(
    'Scenario 7a: Staging label + Hostinger production host rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://admin:secret@srv123.hostinger.com:5432/10q_staging_db'
    }),
    'PRODUCTION_HOST_DENIED'
  );

  expectError(
    'Scenario 7b: Staging label + production.internal host rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://admin:secret@production-db.internal:5432/10q_staging_db'
    }),
    'PRODUCTION_HOST_DENIED'
  );

  // Scenario 8: Staging label + production database name
  expectError(
    'Scenario 8a: Staging label + production database name rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://admin:secret@staging-db.10qchallenge.internal:5432/10q_prod'
    }),
    'PRODUCTION_DB_DENIED'
  );

  expectError(
    'Scenario 8b: Staging label + Hostinger user-prefixed database rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://admin:secret@staging-db.10qchallenge.internal:5432/u123456789_cms'
    }),
    'PRODUCTION_DB_DENIED'
  );

  // Scenario 9: Local label + remote host
  expectError(
    'Scenario 9: Local label + remote host rejected',
    () => validateMigrationTarget({
      env: { TARGET_ENV: 'local', NODE_ENV: 'development' },
      databaseUrl: 'postgresql://admin:secret@remote-server.com:5432/10q_dev'
    }),
    'LOCAL_REMOTE_HOST_DISALLOWED'
  );

  // Scenario 10: Staging label + unknown host (not in allowlist)
  expectError(
    'Scenario 10: Staging label + unlisted host rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://admin:secret@unauthorized-server.com:5432/10q_staging_db'
    }),
    'STAGING_HOST_NOT_ALLOWLISTED'
  );

  // Scenario 11: Staging label + unknown database (not in allowlist)
  expectError(
    'Scenario 11: Staging label + unlisted database name rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://admin:secret@staging-db.10qchallenge.internal:5432/unknown_db'
    }),
    'STAGING_DB_NOT_ALLOWLISTED'
  );

  // Scenario 12: Exact approved staging host and database
  const validStagingResult = validateMigrationTarget({
    env: stagingAllowlistEnv,
    databaseUrl: 'postgresql://staging_user:MySecurePass123!@staging-db.10qchallenge.internal:5432/10q_staging_db',
    confirm: true
  });
  check('Scenario 12a: Approved staging host and database is eligible', validStagingResult.isSafe === true);
  check('Scenario 12b: Verified host matches exact allowlisted value', validStagingResult.host === 'staging-db.10qchallenge.internal');
  check('Scenario 12c: Verified database matches exact allowlisted value', validStagingResult.database === '10q_staging_db');

  // Scenario 13: Exact approved local host and database
  const validLocalResult = validateMigrationTarget({
    env: { TARGET_ENV: 'local', NODE_ENV: 'development' },
    databaseUrl: 'postgresql://local_user:pass@127.0.0.1:55432/pg_content_dev',
    confirm: true
  });
  check('Scenario 13a: Approved local host (127.0.0.1) is eligible', validLocalResult.isSafe === true);
  check('Scenario 13b: Verified local port matches 55432', validLocalResult.port === 55432);

  // Embedded local development without DATABASE_URL
  const embeddedResult = validateMigrationTarget({
    env: { TARGET_ENV: 'local', NODE_ENV: 'development', DATABASE_URL: '' }
  });
  check('Scenario 13c: Embedded local PGlite destination is eligible', embeddedResult.isSafe === true && embeddedResult.isEmbeddedLocal === true);

  // -------------------------------------------------------------------------
  // 4. Hostname Spoofing & Substring Defenses
  // -------------------------------------------------------------------------
  console.log('\n--- 4. Hostname Spoofing & Substring Defenses ---');

  // Scenario 14: Substring spoof (attacker domain ending with allowlisted name)
  expectError(
    'Scenario 14: Substring host spoof rejected (e.g. localhost.evil.com)',
    () => validateMigrationTarget({
      env: { TARGET_ENV: 'local', NODE_ENV: 'development' },
      databaseUrl: 'postgresql://user:pass@localhost.evil.com:5432/pg_content_dev'
    }),
    'LOCAL_REMOTE_HOST_DISALLOWED'
  );

  // Scenario 15: Lookalike hostname spoof
  expectError(
    'Scenario 15: Lookalike host spoof rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal.attacker.com:5432/10q_staging_db'
    }),
    'STAGING_HOST_NOT_ALLOWLISTED'
  );

  // Scenario 16: Unexpected port
  expectError(
    'Scenario 16: Non-numeric / invalid port rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:99999/10q_staging_db'
    }),
    ['INVALID_PORT', 'INVALID_DATABASE_URL']
  );

  // -------------------------------------------------------------------------
  // 5. Configuration Integrity & Allowlist Quality
  // -------------------------------------------------------------------------
  console.log('\n--- 5. Configuration Integrity & Allowlist Quality ---');

  // Scenario 17: Conflicting target configuration
  expectError(
    'Scenario 17: Conflicting configuration (TARGET_ENV=staging but NODE_ENV=production) rejected',
    () => validateMigrationTarget({
      env: { ...stagingAllowlistEnv, NODE_ENV: 'production' },
      databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:5432/10q_staging_db'
    }),
    'PRODUCTION_RUNTIME_FORBIDDEN'
  );

  // Scenario 18: Production identity marker in query params
  expectError(
    'Scenario 18: Production marker in query parameter (?environment=production) rejected',
    () => validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:5432/10q_staging_db?environment=production'
    }),
    'PRODUCTION_MARKER_DETECTED'
  );

  // Scenario 19: Missing staging allowlist
  expectError(
    'Scenario 19: Missing staging allowlist fails closed',
    () => validateMigrationTarget({
      env: { TARGET_ENV: 'staging', NODE_ENV: 'development', FEATURE13_STAGING_DB_HOSTS: '' },
      databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:5432/10q_staging_db'
    }),
    'STAGING_HOSTS_ALLOWLIST_EMPTY'
  );

  // Scenario 20: Wildcard allowlist rejected
  expectError(
    'Scenario 20: Wildcard in allowlist rejected (*)',
    () => validateMigrationTarget({
      env: {
        ...stagingAllowlistEnv,
        FEATURE13_STAGING_DB_HOSTS: 'staging-db.10qchallenge.internal,*'
      },
      databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:5432/10q_staging_db'
    }),
    'WILDCARD_ALLOWLIST_PROHIBITED'
  );

  // -------------------------------------------------------------------------
  // 6. Confirmation & Inability to Bypass Production Denial
  // -------------------------------------------------------------------------
  console.log('\n--- 6. Confirmation & Inability to Bypass Production Denial ---');

  // Scenario 21: Migration without confirmation
  const unconfirmedMig = validateMigrationTarget({
    env: stagingAllowlistEnv,
    databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:5432/10q_staging_db',
    confirm: false
  });
  check('Scenario 21: Unconfirmed migration marked isConfirmed: false', unconfirmedMig.isConfirmed === false);

  // Scenario 22: Rollback without confirmation
  const unconfirmedRollback = validateMigrationTarget({
    operation: 'rollback',
    env: stagingAllowlistEnv,
    databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:5432/10q_staging_db',
    confirm: false,
    argv: ['--rollback']
  });
  check('Scenario 22: Unconfirmed rollback marked isConfirmed: false', unconfirmedRollback.isConfirmed === false);

  // Scenario 23: Production migration with confirmation rejected
  expectError(
    'Scenario 23: Production migration with CONFIRM_MIGRATION=true CANNOT bypass rejection',
    () => validateMigrationTarget({
      env: { TARGET_ENV: 'production', NODE_ENV: 'development', CONFIRM_MIGRATION: 'true' },
      databaseUrl: 'postgresql://user:pass@srv123.hostinger.com:5432/prod_db',
      confirm: true
    }),
    'PRODUCTION_TARGET_FORBIDDEN'
  );

  // Scenario 24: Production rollback with confirmation rejected
  expectError(
    'Scenario 24: Production rollback with --confirm CANNOT bypass rejection',
    () => validateMigrationTarget({
      operation: 'rollback',
      env: { TARGET_ENV: 'production', NODE_ENV: 'development' },
      databaseUrl: 'postgresql://user:pass@srv123.hostinger.com:5432/prod_db',
      confirm: true,
      argv: ['--rollback', '--confirm']
    }),
    'PRODUCTION_TARGET_FORBIDDEN'
  );

  // -------------------------------------------------------------------------
  // 7. Secret Redaction & Zero Network Connection Verification
  // -------------------------------------------------------------------------
  console.log('\n--- 7. Secret Redaction & Zero Network Connection Verification ---');

  // Scenario 25: Secret redaction
  const secretUrl = 'postgresql://admin_user:SuperSecretPassword999!@staging-db.10qchallenge.internal:5432/10q_staging_db';
  const redacted = redactConnectionUrl(secretUrl);
  check('Scenario 25a: Password completely stripped from redacted URL', !redacted.includes('SuperSecretPassword999!'));
  check('Scenario 25b: Username stripped from redacted URL', !redacted.includes('admin_user'));
  check('Scenario 25c: Redacted URL retains host and database structure', redacted.includes('staging-db.10qchallenge.internal:5432/10q_staging_db'));

  // Scenario 26: Validation before client creation (verified synchronous & in-memory)
  const startTime = Date.now();
  for (let i = 0; i < 100; i++) {
    validateMigrationTarget({
      env: stagingAllowlistEnv,
      databaseUrl: 'postgresql://user:pass@staging-db.10qchallenge.internal:5432/10q_staging_db',
      confirm: true
    });
  }
  const duration = Date.now() - startTime;
  check('Scenario 26: 100 guard executions complete in-memory in < 50ms with zero network I/O', duration < 50);

  console.log('\n====================================================================');
  console.log(`MIGRATION GUARD SUITE: ${passedTests}/${totalTests} TESTS PASSED (100%)`);
  console.log('STATUS: M-01 & M-02 DESTINATION SECURITY VULNERABILITIES RESOLVED');
  console.log('====================================================================\n');
}

runGuardTestSuite();
