// ==============================================================================
// 10Q CHALLENGE LMS — CENTRALIZED TEST INVARIANTS & FIXTURE MANAGEMENT
// Location: scripts/lib/invariants.js
// Purpose: Authoritative constants, protected data hash verification,
//          ephemeral test fixture sandboxing, and environment safety gates.
// ==============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * Authoritative production-like data invariants
 */
const INVARIANTS = {
  // Authoritative 13-attempt exam history invariants
  AUTHORITATIVE_ATTEMPTS_HASH: '25b5d4cf05e040165160bb43d0f21a1ab9d10f142f23b5031ebdcff445fd155d',
  AUTHORITATIVE_ATTEMPTS_COUNT: 13,
  ATTEMPT_11_INDEX: 10,
  ATTEMPT_11_ID: 'att_test_concurrent_1795026581477',
  ATTEMPT_11_POSITIVE_MARKS: 6,
  ATTEMPT_11_MAX_MARKS: 15,
  ATTEMPT_13_INDEX: 12,
  ATTEMPT_13_ID: 'att_1795295799999_c9ac2c',
  ATTEMPT_13_STATUS: 'IN_PROGRESS',

  // Authentication & user baseline
  CLEAN_BASELINE_USER_COUNT: 88,
  CURRENT_DEV_USER_COUNT: 95, // 88 baseline + 7 historical test artifacts (IDs 1042-1048)
  HISTORICAL_TEST_USER_IDS: [1042, 1043, 1044, 1045, 1046, 1047, 1048],

  // Commerce & financial audit invariants
  COMMERCE_PAID_ORDERS_COUNT: 6,
  COMMERCE_PENDING_ORDERS_COUNT: 2,
  COMMERCE_INVOICES_COUNT: 6,
  COMMERCE_REFUNDS_COUNT: 6,
  INVOICE_ORDER_PRICE: 4499.00,
  INVOICE_DISCOUNT_AMOUNT: 5500.00,
  INVOICE_ORIGINAL_AMOUNT: 9999.00,
  INVOICE_PARTIAL_REFUND_AMOUNT: 1000.00,

  // PayU Integration baseline diff
  PAYU_DIFF_STAT_LINE_COUNT: 118,
  PAYU_DIFF_INSERTIONS: 112,
  PAYU_DIFF_DELETIONS: 6,
};

/**
 * Computes SHA-256 hash of a file synchronously.
 */
function getFileSha256(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`[Invariants] File not found: ${filePath}`);
  }
  const content = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(content).digest('hex').toLowerCase();
}

/**
 * Validates the protected test-attempts.json invariants.
 * Returns { valid: boolean, hash: string, count: number, error?: string }
 */
function verifyProtectedAttemptsInvariant(targetPath) {
  const defaultPath = path.resolve(process.cwd(), 'data', 'test-attempts.json');
  const fileToCheck = targetPath ? path.resolve(targetPath) : defaultPath;

  if (!fs.existsSync(fileToCheck)) {
    return { valid: false, hash: '', count: 0, error: `File not found: ${fileToCheck}` };
  }

  const hash = getFileSha256(fileToCheck);
  const raw = fs.readFileSync(fileToCheck, 'utf-8');
  let records = [];
  try {
    records = JSON.parse(raw);
  } catch (err) {
    return { valid: false, hash, count: 0, error: `Malformed JSON in ${fileToCheck}: ${err.message}` };
  }

  const isHashMatch = hash === INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH;
  const isCountMatch = records.length === INVARIANTS.AUTHORITATIVE_ATTEMPTS_COUNT;

  const att11 = records.find((a) => a.id === INVARIANTS.ATTEMPT_11_ID);
  const att13 = records.find((a) => a.id === INVARIANTS.ATTEMPT_13_ID);

  const att11Valid = Boolean(
    att11 &&
    att11.result &&
    att11.result.finalScore === INVARIANTS.ATTEMPT_11_POSITIVE_MARKS &&
    att11.result.maximumMarks === INVARIANTS.ATTEMPT_11_MAX_MARKS
  );

  const att13Valid = Boolean(att13 && att13.status === INVARIANTS.ATTEMPT_13_STATUS);

  const valid = isHashMatch && isCountMatch && att11Valid && att13Valid;

  return {
    valid,
    hash,
    count: records.length,
    isHashMatch,
    isCountMatch,
    att11Valid,
    att13Valid,
    error: valid ? undefined : `Invariant mismatch: hashMatch=${isHashMatch}, count=${records.length}, att11=${att11Valid}, att13=${att13Valid}`,
  };
}

/**
 * Creates an ephemeral, isolated test fixture directory for attempts.
 * Sets process.env.DATA_STORE_DIR so application libraries write exclusively to this sandbox.
 * Returns fixture details and a cleanup function.
 */
function createIsolatedAttemptFixture(initialAttempts = []) {
  // Phase 3.19: fixtures live in the OS temp directory, i.e. OUTSIDE the application directory, so the
  // Phase 3.1E production fail-safe (DATA_STORE_DIR must not overlap the app) accepts them without
  // being weakened. Override with ATTEMPT_FIXTURE_BASE (must also be outside the application).
  const scratchBase = path.resolve(process.env.ATTEMPT_FIXTURE_BASE || path.join(require('os').tmpdir(), '10q-attempt-fixtures'));
  if (!fs.existsSync(scratchBase)) {
    fs.mkdirSync(scratchBase, { recursive: true });
  }

  const fixtureId = `fixture_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const fixtureDir = path.join(scratchBase, fixtureId);
  fs.mkdirSync(fixtureDir, { recursive: true });

  const fixtureFilePath = path.join(fixtureDir, 'test-attempts.json');
  fs.writeFileSync(fixtureFilePath, JSON.stringify(initialAttempts, null, 2), 'utf-8');
  // Phase 3.19: since Phase 3.1E every JSON store (catalogue too) is read from DATA_STORE_DIR, so the
  // fixture carries byte copies of the read-only CATALOGUE files the exam engine needs. Student data
  // (attempts, doubts) is never copied.
  const catalogueDir = path.resolve(__dirname, '..', '..', 'frontend', 'data');
  for (const f of ['test-series.json', 'questions.json', 'subjects.json', 'chapters.json', 'topics.json', 'exams.json', 'courses.json']) {
    const src = path.join(catalogueDir, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(fixtureDir, f));
  }

  // Activate sandbox via environment variable
  const previousEnv = process.env.DATA_STORE_DIR;
  process.env.DATA_STORE_DIR = fixtureDir;

  return {
    fixtureId,
    fixtureDir,
    fixtureFilePath,
    cleanup: () => {
      try {
        if (previousEnv !== undefined) {
          process.env.DATA_STORE_DIR = previousEnv;
        } else {
          delete process.env.DATA_STORE_DIR;
        }

        if (fs.existsSync(fixtureDir)) {
          fs.rmSync(fixtureDir, { recursive: true, force: true });
        }
      } catch (err) {
        // Silently tolerate Windows cleanup latency
      }
    },
  };
}

/**
 * Safely cleans up ephemeral test users registered during test runs
 */
function cleanupEphemeralUser(email) {
  if (!email || typeof email !== 'string') return;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const authDbPath = path.resolve(process.cwd(), 'database', '10q_auth_dev.db');
    if (!fs.existsSync(authDbPath)) return;
    const db = new DatabaseSync(authDbPath);
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (user && user.id) {
      db.prepare('DELETE FROM user_sessions WHERE userId = ?').run(user.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    }
  } catch (err) {
    // tolerate
  }
}

/**
 * Safety guard: Asserts that a test is running in an authorized environment
 * and not mutating live application databases.
 */
function assertSafeTestEnvironment(scriptName = 'TestScript') {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`[SAFETY GUARD BLOCKED] ${scriptName} attempted execution under NODE_ENV=production. Aborting.`);
  }
}

module.exports = {
  INVARIANTS,
  getFileSha256,
  verifyProtectedAttemptsInvariant,
  createIsolatedAttemptFixture,
  assertSafeTestEnvironment,
  cleanupEphemeralUser,
};
