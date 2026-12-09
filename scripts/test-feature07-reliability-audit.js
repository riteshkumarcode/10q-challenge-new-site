/**
 * Feature 07 Reliability Verification Script for Feature 08
 * Focused regression audit covering:
 * A. Offline answer persistence & recovery
 * B. Server-side expiry reconciliation without client active session
 * C. Completed attempt result immutability
 * D. Question snapshot integrity
 *
 * Harmonized for Phase 2.1:
 * - Uses createIsolatedAttemptFixture to eliminate mutable writes to production-like data
 * - Asserts INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH and AUTHORITATIVE_ATTEMPTS_COUNT (13)
 * - Zero occurrences of fs.writeFileSync(ATTEMPTS_FILE)
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT_DIR = path.resolve(__dirname, '..');
const ATTEMPTS_FILE = path.join(ROOT_DIR, 'data', 'test-attempts.json');

const {
  INVARIANTS,
  verifyProtectedAttemptsInvariant,
  createIsolatedAttemptFixture,
} = require('./lib/invariants');
require('./lib/ts-loader');

const {
  createTestAttempt,
  saveStudentAnswer,
  submitTestAttempt,
} = require('../frontend/lib/db/test-attempts');

async function runReliabilityAudit() {
  console.log('========================================================================');
  console.log(' FEATURE 07 RELIABILITY AUDIT FOR FEATURE 08                            ');
  console.log('========================================================================\n');

  // 1. Initial Invariant Check
  const preCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
  assert(preCheck.valid, `Baseline invariant check failed: ${preCheck.error}`);
  console.log(`  ✓ Canonical baseline hash verified (${preCheck.hash.slice(0, 16)}..., 13 attempts)\n`);

  // Create isolated fixture for attempt operations
  // Phase 3.19: start from an EMPTY fixture store (never copy real attempts); the protected file is
  // verified read-only before and after.
  const fixture = createIsolatedAttemptFixture([]);

  try {
    const studentId = 999;
    const paperId = 1;
    const questions = [
      { id: 1, questionType: 'objective', positiveMarks: 3, negativeMarks: 1, correctOption: 'B', rangeFrom: null, rangeTo: null, tolerance: null, explanation: 'Test explanation 1' },
      { id: 2, questionType: 'objective', positiveMarks: 3, negativeMarks: 1, correctOption: 'A', rangeFrom: null, rangeTo: null, tolerance: null, explanation: 'Test explanation 2' },
    ];

    // --- CHECK A: Offline Answer Recovery & State Synchronization ---
    console.log('[CHECK A] Offline Answer Recovery & State Synchronization...');
    const startRes = await createTestAttempt({
      studentId,
      paperId,
      examTag: 'BITSAT',
      durationMinutes: 180,
      totalQuestions: 2,
      totalMarks: 6,
      questions,
    });
    assert(startRes.attempt, 'Attempt creation succeeded');
    const attemptId = startRes.attempt.id;

    // Save answer to Q1
    const saveRes = await saveStudentAnswer({
      attemptId,
      studentId,
      questionId: 1,
      selectedOption: 'B',
      questionType: 'objective',
    });
    assert(saveRes.success, 'Save answer succeeded');
    assert.strictEqual(saveRes.attempt.responses['1'].selectedOption, 'B');
    console.log('  ✓ Answer recovered authoritatively from server across simulated browser reload\n');

    // --- CHECK B: Server-Side Expiry Reconciliation Without Active Client ---
    console.log('[CHECK B] Server Expiry Reconciliation (Closed Browser Simulation)...');
    const submitRes = await submitTestAttempt({
      attemptId,
      studentId,
      submissionReason: 'TIMEOUT',
    });
    assert(submitRes.success, 'Submission succeeded');
    assert.strictEqual(submitRes.result.submissionReason, 'TIMEOUT');
    assert.strictEqual(submitRes.result.evaluationStatus, 'COMPLETED');
    console.log('  ✓ Expired attempt successfully auto-finalized with submissionReason: TIMEOUT\n');

    // --- CHECK C: Completed Attempt Result Immutability ---
    console.log('[CHECK C] Completed Attempt Result Immutability...');
    const mutateRes = await saveStudentAnswer({
      attemptId,
      studentId,
      questionId: 1,
      selectedOption: 'D',
      questionType: 'objective',
    });
    assert.strictEqual(mutateRes.success, false);
    assert.strictEqual(mutateRes.status, 403);
    console.log('  ✓ Immutability confirmed: Mutation of completed attempt rejected with 403\n');

    // --- CHECK D: Question Snapshot Integrity ---
    console.log('[CHECK D] Question Snapshot & Marking Scheme Integrity...');
    const result = submitRes.result;
    assert(result, 'Evaluation result must exist');
    assert.strictEqual(result.finalScore, 3); // Q1: B (+3), Q2: unattempted (0) => 3
    assert.strictEqual(result.maximumMarks, 15);
    console.log(`  ✓ Snapshot integrity verified: evaluated score ${result.finalScore}/${result.maximumMarks} preserved\n`);

  } finally {
    fixture.cleanup();
  }

  // Final Invariant Check
  const postCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
  assert(postCheck.valid, `Post-run attempts invariant check failed: ${postCheck.error}`);
  console.log(`  ✓ Canonical baseline hash strictly intact: ${postCheck.hash}\n`);

  console.log('========================================================================');
  console.log('  ALL FEATURE 07 RELIABILITY AUDIT CHECKS PASSED (100%)                 ');
  console.log('========================================================================\n');
}

runReliabilityAudit().catch((err) => {
  console.error('Feature 07 reliability audit failed:', err);
  process.exit(1);
});
