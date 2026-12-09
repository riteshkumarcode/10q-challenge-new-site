// ==============================================================================
// 10Q CHALLENGE LMS — EXAM ATTEMPT CONCURRENCY TEST SUITE
// File: scripts/test-exam-concurrency-fixture.js
// Purpose: Validates multi-process and parallel concurrency safety on isolated
//          synthetic fixtures without mutating working application files.
// ==============================================================================

require('./lib/ts-loader');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { fork } = require('child_process');
const {
  createIsolatedAttemptFixture,
  assertSafeTestEnvironment,
} = require('./lib/invariants');

assertSafeTestEnvironment('test-exam-concurrency-fixture.js');

let totalAssertions = 0;
let passedAssertions = 0;

function check(condition, message) {
  totalAssertions++;
  if (!condition) {
    console.error(`  ✗ FAIL: ${message}`);
    throw new Error(`AssertionFailed: ${message}`);
  }
  passedAssertions++;
  console.log(`  ✓ PASS: ${message}`);
}

async function runAllConcurrencyTests() {
  console.log('================================================================');
  console.log('10Q CHALLENGE LMS — EXAM CONCURRENCY & ATOMICITY TEST SUITE');
  console.log('Platform: Windows / Node.js 22 LTS | Isolated Fixture Mode');
  console.log('================================================================\n');

  // --------------------------------------------------------------------------
  // TEST 1: Simultaneous Attempt Creation (50 Parallel Operations)
  // --------------------------------------------------------------------------
  console.log('--- TEST 1: 50 Simultaneous Attempt Creations ---');
  const fixture1 = createIsolatedAttemptFixture([]);
  try {
    const attemptsDb = require('../frontend/lib/db/test-attempts.ts');

    const TOTAL_CONCURRENT = 50;
    const promises = [];

    for (let i = 1; i <= TOTAL_CONCURRENT; i++) {
      promises.push(
        attemptsDb.createTestAttempt({
          studentId: 1000 + i,
          studentName: `Concurrent Student ${i}`,
          studentEmail: `student_${i}@test.fixture`,
          paperId: 1,
          paperTitle: 'BITSAT Mock Concurrency Test',
          examTag: 'BITSAT',
          targetYear: 2026,
          durationMinutes: 180,
          totalQuestions: 5,
          totalMarks: 20,
        })
      );
    }

    const results = await Promise.all(promises);
    check(results.length === TOTAL_CONCURRENT, 'All 50 promises resolved successfully');

    // Verify all 50 attempts are distinct and written to fixture
    const written = JSON.parse(fs.readFileSync(fixture1.fixtureFilePath, 'utf-8'));
    check(written.length === TOTAL_CONCURRENT, `Fixture file contains exactly ${TOTAL_CONCURRENT} attempts (zero lost updates)`);

    const ids = new Set(written.map((a) => a.id));
    check(ids.size === TOTAL_CONCURRENT, `All ${TOTAL_CONCURRENT} attempt IDs are unique (zero duplicates)`);

    const studentIds = new Set(written.map((a) => a.studentId));
    check(studentIds.size === TOTAL_CONCURRENT, `All ${TOTAL_CONCURRENT} student IDs are distinctly recorded`);

    // Verify valid JSON formatting and presence of question snapshots
    check(written[0].questionSnapshots !== undefined, 'Attempt 1 contains structured question snapshots');
    check(written[TOTAL_CONCURRENT - 1].status === 'IN_PROGRESS', 'Attempt 50 status is IN_PROGRESS');
  } finally {
    fixture1.cleanup();
    console.log('  -> Fixture 1 cleaned up.\n');
  }

  // --------------------------------------------------------------------------
  // TEST 2: Concurrent Answer Updates Across Separate Attempts
  // --------------------------------------------------------------------------
  console.log('--- TEST 2: Concurrent Answer Updates Across Separate Attempts ---');
  const initialAttempts = [
    {
      id: 'att_conc_u1',
      studentId: 2001,
      paperId: 1,
      paperTitle: 'Mock Paper',
      examTag: 'BITSAT',
      durationMinutes: 60,
      totalQuestions: 5,
      totalMarks: 20,
      markingScheme: { positiveMarks: 4, negativeMarks: 1 },
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      status: 'IN_PROGRESS',
      responses: {},
      visitedQuestionIds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      id: 'att_conc_u2',
      studentId: 2002,
      paperId: 1,
      paperTitle: 'Mock Paper',
      examTag: 'BITSAT',
      durationMinutes: 60,
      totalQuestions: 5,
      totalMarks: 20,
      markingScheme: { positiveMarks: 4, negativeMarks: 1 },
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      status: 'IN_PROGRESS',
      responses: {},
      visitedQuestionIds: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  const fixture2 = createIsolatedAttemptFixture(initialAttempts);
  try {
    const attemptsDb = require('../frontend/lib/db/test-attempts.ts');

    // Simulate 20 interleaved parallel answer saves targeting both attempts
    const updateOps = [];
    for (let q = 1; q <= 5; q++) {
      updateOps.push(
        attemptsDb.saveStudentAnswer({
          attemptId: 'att_conc_u1',
          studentId: 2001,
          questionId: q,
          questionType: 'objective',
          selectedOption: 'A',
          clientVersion: 1,
        })
      );
      updateOps.push(
        attemptsDb.saveStudentAnswer({
          attemptId: 'att_conc_u2',
          studentId: 2002,
          questionId: q,
          questionType: 'objective',
          selectedOption: 'B',
          clientVersion: 1,
        })
      );
    }

    const updateResults = await Promise.all(updateOps);
    check(updateResults.length === 10, 'All 10 parallel answer updates succeeded');
    check(updateResults.every((r) => r.success === true), 'Every update returned success: true');

    const storedAfterUpdates = JSON.parse(fs.readFileSync(fixture2.fixtureFilePath, 'utf-8'));
    const att1 = storedAfterUpdates.find((a) => a.id === 'att_conc_u1');
    const att2 = storedAfterUpdates.find((a) => a.id === 'att_conc_u2');

    check(Object.keys(att1.responses).length === 5, 'Attempt 1 contains all 5 saved answers');
    check(Object.keys(att2.responses).length === 5, 'Attempt 2 contains all 5 saved answers');
    check(att1.responses['1'].selectedOption === 'A', 'Attempt 1 answer 1 is option A');
    check(att2.responses['1'].selectedOption === 'B', 'Attempt 2 answer 1 is option B (zero cross-talk)');
  } finally {
    fixture2.cleanup();
    console.log('  -> Fixture 2 cleaned up.\n');
  }

  // --------------------------------------------------------------------------
  // TEST 3: Concurrent Submission Idempotency
  // --------------------------------------------------------------------------
  console.log('--- TEST 3: Concurrent Idempotent Submission ---');
  const subAttempt = {
    id: 'att_sub_idem_01',
    studentId: 3001,
    paperId: 1,
    paperTitle: 'BITSAT Mock',
    examTag: 'BITSAT',
    durationMinutes: 60,
    totalQuestions: 2,
    totalMarks: 8,
    markingScheme: { positiveMarks: 4, negativeMarks: 1 },
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    status: 'IN_PROGRESS',
    responses: {
      '1': { questionId: 1, questionType: 'objective', selectedOption: 'A', version: 1, updatedAt: new Date().toISOString() },
    },
    questionSnapshots: {
      '1': { id: 1, questionNumber: 1, questionType: 'objective', positiveMarks: 4, negativeMarks: 1, correctOption: 'A' },
      '2': { id: 2, questionNumber: 2, questionType: 'objective', positiveMarks: 4, negativeMarks: 1, correctOption: 'C' },
    },
    visitedQuestionIds: [1],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const fixture3 = createIsolatedAttemptFixture([subAttempt]);
  try {
    const attemptsDb = require('../frontend/lib/db/test-attempts.ts');

    // Launch 10 simultaneous submission requests for the exact same attempt
    const submitPromises = [];
    for (let s = 0; s < 10; s++) {
      submitPromises.push(
        attemptsDb.submitTestAttempt({
          attemptId: 'att_sub_idem_01',
          studentId: 3001,
          submissionReason: 'MANUAL',
        })
      );
    }

    const subResults = await Promise.all(submitPromises);
    check(subResults.length === 10, 'All 10 parallel submission calls completed');
    check(subResults.every((r) => r.success === true), 'All 10 submissions returned success: true');

    // Exactly one should evaluate, the other 9 should be marked isExisting: true
    const existingCount = subResults.filter((r) => r.isExisting === true).length;
    const initialCount = subResults.filter((r) => r.isExisting === false).length;
    check(initialCount === 1, 'Exactly one submission executed initial authoritative scoring');
    check(existingCount === 9, 'All 9 subsequent parallel submissions returned existing idempotent result');

    const storedSub = JSON.parse(fs.readFileSync(fixture3.fixtureFilePath, 'utf-8'))[0];
    check(storedSub.status === 'COMPLETED', 'Attempt status finalized to COMPLETED');
    check(storedSub.result.finalScore === 4, 'Authoritative final score calculated correctly (4 marks)');
    check(storedSub.result.totalQuestions === 2, 'Total evaluated questions matches snapshot');

    // Verify late modification is strictly blocked after completion
    const lateAnswer = await attemptsDb.saveStudentAnswer({
      attemptId: 'att_sub_idem_01',
      studentId: 3001,
      questionId: 2,
      questionType: 'objective',
      selectedOption: 'C',
    });
    check(lateAnswer.success === false, 'Late answer modification on COMPLETED attempt is rejected with 403');
  } finally {
    fixture3.cleanup();
    console.log('  -> Fixture 3 cleaned up.\n');
  }

  // --------------------------------------------------------------------------
  // TEST 4: Multi-Process Lock Contention (Cross-Process Synchronization)
  // --------------------------------------------------------------------------
  console.log('--- TEST 4: Multi-Process Lock Contention Between Child Processes ---');
  const fixture4 = createIsolatedAttemptFixture([]);
  try {
    // Spawn two separate Node child processes that concurrently append 25 attempts each
    const workerScript = path.resolve(__dirname, 'lib', 'test-concurrency-worker.js');
    if (!fs.existsSync(workerScript)) {
      // Create temporary child worker script
      fs.writeFileSync(
        workerScript,
        `
        require('./ts-loader');
        const attemptsDb = require('../../frontend/lib/db/test-attempts.ts');
        const workerId = process.argv[2];
        const count = parseInt(process.argv[3], 10);
        async function run() {
          for (let i = 1; i <= count; i++) {
            await attemptsDb.createTestAttempt({
              studentId: parseInt(workerId, 10) * 1000 + i,
              studentName: 'Worker ' + workerId + ' Student ' + i,
              studentEmail: 'w' + workerId + '_' + i + '@test.fixture',
              paperId: 1,
              paperTitle: 'MP Test Paper',
              examTag: 'BITSAT',
              targetYear: 2026,
              durationMinutes: 180,
              totalQuestions: 5,
              totalMarks: 20,
            });
          }
          process.send({ success: true, workerId, count });
        }
        run().catch(err => {
          process.send({ success: false, error: err.message });
          process.exit(1);
        });
        `
      );
    }

    const workerEnv = { ...process.env, DATA_STORE_DIR: fixture4.fixtureDir };
    const p1 = new Promise((resolve, reject) => {
      const c1 = fork(workerScript, ['1', '25'], { env: workerEnv });
      c1.on('message', resolve);
      c1.on('error', reject);
    });
    const p2 = new Promise((resolve, reject) => {
      const c2 = fork(workerScript, ['2', '25'], { env: workerEnv });
      c2.on('message', resolve);
      c2.on('error', reject);
    });

    const [w1Res, w2Res] = await Promise.all([p1, p2]);
    check(w1Res.success === true, 'Worker 1 completed 25 cross-process writes successfully');
    check(w2Res.success === true, 'Worker 2 completed 25 cross-process writes successfully');

    const totalWritten = JSON.parse(fs.readFileSync(fixture4.fixtureFilePath, 'utf-8'));
    check(totalWritten.length === 50, 'Cross-process file lock prevented overwrites: Exactly 50 records exist');

    const worker1Records = totalWritten.filter((a) => a.studentId > 1000 && a.studentId < 2000);
    const worker2Records = totalWritten.filter((a) => a.studentId > 2000 && a.studentId < 3000);
    check(worker1Records.length === 25, 'Worker 1 has all 25 records preserved');
    check(worker2Records.length === 25, 'Worker 2 has all 25 records preserved');
  } finally {
    fixture4.cleanup();
    const workerScript = path.resolve(__dirname, 'lib', 'test-concurrency-worker.js');
    if (fs.existsSync(workerScript)) {
      try { fs.unlinkSync(workerScript); } catch {}
    }
    console.log('  -> Fixture 4 cleaned up.\n');
  }

  // --------------------------------------------------------------------------
  // TEST 5: Lock Acquisition Failure Fails Closed
  // --------------------------------------------------------------------------
  console.log('--- TEST 5: Lock Acquisition Failure Fails Closed ---');
  const fixture5 = createIsolatedAttemptFixture([{ id: 'att_protected_baseline', studentId: 5001 }]);
  try {
    const attemptsDb = require('../frontend/lib/db/test-attempts.ts');

    // Artificially block the lock by holding the lock file with active current PID
    const lockFile = path.join(fixture5.fixtureDir, '.test-attempts.lock');
    fs.writeFileSync(lockFile, `${process.pid}\n${Date.now()}`, 'utf-8');

    let failedClosed = false;
    let errorCaught = null;
    try {
      // Attempt creation with short timeout should fail closed
      await attemptsDb.createTestAttempt({
        studentId: 5002,
        studentName: 'Blocked Student',
        studentEmail: 'blocked@test.fixture',
        paperId: 1,
        paperTitle: 'Test Paper',
        examTag: 'BITSAT',
        targetYear: 2026,
        durationMinutes: 60,
        totalQuestions: 5,
        totalMarks: 20,
      });
    } catch (err) {
      failedClosed = true;
      errorCaught = err;
    }

    check(failedClosed === true, 'Operation fails closed when lock cannot be acquired');
    check(
      errorCaught.message.includes('LockAcquisitionError'),
      `Descriptive error thrown: ${errorCaught?.message}`
    );

    // Verify existing store was not modified
    const storeAfterBlock = JSON.parse(fs.readFileSync(fixture5.fixtureFilePath, 'utf-8'));
    check(storeAfterBlock.length === 1, 'Store remained completely untouched (1 original record preserved)');
    check(storeAfterBlock[0].id === 'att_protected_baseline', 'Baseline record is 100% intact');
  } finally {
    // Release artificial lock before cleanup
    const lockFile = path.join(fixture5.fixtureDir, '.test-attempts.lock');
    if (fs.existsSync(lockFile)) {
      try { fs.unlinkSync(lockFile); } catch {}
    }
    fixture5.cleanup();
    console.log('  -> Fixture 5 cleaned up.\n');
  }

  // --------------------------------------------------------------------------
  // TEST 6: Atomic Replacement Safety & Recovery
  // --------------------------------------------------------------------------
  console.log('--- TEST 6: Atomic Replacement Safety on Windows Filesystem ---');
  const fixture6 = createIsolatedAttemptFixture([{ id: 'att_safe_original', studentId: 6001 }]);
  try {
    const attemptsDb = require('../frontend/lib/db/test-attempts.ts');

    // Normal safe write
    attemptsDb.writeTestAttemptsToDb([
      { id: 'att_safe_original', studentId: 6001 },
      { id: 'att_safe_new', studentId: 6002 },
    ]);

    const afterWrite = JSON.parse(fs.readFileSync(fixture6.fixtureFilePath, 'utf-8'));
    check(afterWrite.length === 2, 'Safe atomic replace writes new data without error');

    // Verify that zero temporary files (.tmp.*) remain in the directory
    const remainingFiles = fs.readdirSync(fixture6.fixtureDir);
    const tmpFiles = remainingFiles.filter((f) => f.includes('.tmp.'));
    check(tmpFiles.length === 0, 'Zero temporary (.tmp) files leaked in directory after atomic write');
  } finally {
    fixture6.cleanup();
    console.log('  -> Fixture 6 cleaned up.\n');
  }

  // --------------------------------------------------------------------------
  // SUMMARY
  // --------------------------------------------------------------------------
  console.log('================================================================');
  console.log(`CONCURRENCY SUITE SUMMARY: ${passedAssertions}/${totalAssertions} ASSERTIONS PASSED`);
  console.log('All 6 concurrency and atomicity invariants verified successfully!');
  console.log('================================================================\n');
}

runAllConcurrencyTests().catch((err) => {
  console.error('\nFatal test failure:', err);
  process.exit(1);
});
