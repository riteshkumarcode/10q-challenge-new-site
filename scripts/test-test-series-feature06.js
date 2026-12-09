/**
 * Feature 06: Test Series & Question Linker Test Suite
 * Comprehensive automated QA for assessment configuration, question linking,
 * academic hierarchy filtering, optimistic concurrency, and attempt preservation.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const { INVARIANTS, verifyProtectedAttemptsInvariant } = require('./lib/invariants');
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords
const CANONICAL_ATTEMPTS_HASH = INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH;
const ATTEMPTS_FILE = path.join(ROOT_DIR, 'data', 'test-attempts.json');

let testsPassed = 0;
let testsFailed = 0;

function pass(name) {
  testsPassed++;
  console.log(`  ✓ PASS: ${name}`);
}

function fail(name, err) {
  testsFailed++;
  console.error(`  ✗ FAIL: ${name}`, err ? `\n    ${err.message || err}` : '');
}

function computeFileHash(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  return crypto.createHash('sha256').update(content).digest('hex');
}

function request(method, urlPath, body = null, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE_URL);
    const reqHeaders = { ...customHeaders };
    let postData = null;

    if (body) {
      if (Buffer.isBuffer(body)) {
        postData = body;
        reqHeaders['Content-Length'] = body.length;
      } else if (typeof body === 'object') {
        postData = JSON.stringify(body);
        reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = Buffer.byteLength(postData);
      } else {
        postData = String(body);
        reqHeaders['Content-Length'] = Buffer.byteLength(postData);
      }
    }

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          let parsed;
          try {
            parsed = JSON.parse(buffer.toString('utf8'));
          } catch {
            parsed = buffer.toString('utf8');
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            data: parsed,
            buffer,
          });
        });
      }
    );

    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

function getCookieHeader(probeRes) {
  const raw = probeRes.headers['set-cookie'];
  if (!raw) return '';
  return Array.isArray(raw)
    ? raw.map((c) => c.split(';')[0]).join('; ')
    : raw.split(';')[0];
}

function getCsrfFromProbe(probeRes) {
  const raw = probeRes.headers['set-cookie'] || [];
  const cookies = Array.isArray(raw) ? raw : [raw];
  for (const c of cookies) {
    const match = c.match(/10q_csrf_token=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }
  return '';
}

async function runTestSuite() {
  console.log('========================================================================');
  console.log('  10Q CHALLENGE LMS — FEATURE 06: TEST SERIES & QUESTION LINKER QA SUITE');
  console.log('========================================================================\n');

  // Phase 0: Baseline Attempts Verification
  console.log('--- Phase 0: Baseline Verification of Student Attempts ---');
  try {
    const invCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
    assert(invCheck.valid, `Baseline invariant check failed: ${invCheck.error}`);
    pass(`Initial attempts SHA-256 matches canonical baseline (${invCheck.hash.slice(0, 16)}..., 13 attempts)`);
    pass('Completed attempt score strictly 6/15 preserved');
  } catch (err) {
    fail('Phase 0 baseline check', err);
  }

  // Phase 1: Security & RBAC Protection
  console.log('\n--- Phase 1: Security & RBAC Protection ---');
  let adminHeaders = {};
  let studentHeaders = {};

  try {
    const unauthGet = await request('GET', '/api/admin/test-series');
    assert.strictEqual(unauthGet.status, 401, 'Unauthenticated GET /api/admin/test-series must be 401');
    pass('Unauthenticated GET /api/admin/test-series blocked (401)');

    const unauthPut = await request('PUT', '/api/admin/test-series/2/questions', { questionIds: [1, 2] });
    assert.strictEqual(unauthPut.status, 401, 'Unauthenticated PUT /api/admin/test-series/2/questions must be 401');
    pass('Unauthenticated PUT /api/admin/test-series/2/questions blocked (401)');

    // Login as Student
    const studentLogin = await request('POST', '/api/auth/login', {
      email: 'test.student@10qchallenge.in',
      password: TEST_CREDS.designatedStudent.password,
    });
    assert.strictEqual(studentLogin.status, 200, 'Student login succeeded');
    studentHeaders = {
      Cookie: getCookieHeader(studentLogin),
      'X-CSRF-Token': getCsrfFromProbe(studentLogin),
    };
    pass('Student login succeeded');

    // Student attempting admin endpoint
    const studentAdminAccess = await request('GET', '/api/admin/test-series', null, studentHeaders);
    assert.strictEqual(studentAdminAccess.status, 403, 'Student access to admin test series must be 403 Forbidden');
    pass('Student blocked from admin test series endpoint (403)');

    // Login as Admin
    const adminLogin = await request('POST', '/api/auth/login', {
      email: TEST_CREDS.admin.email,
      password: TEST_CREDS.admin.password,
    });
    assert.strictEqual(adminLogin.status, 200, 'Admin login succeeded');
    adminHeaders = {
      Cookie: getCookieHeader(adminLogin),
      'X-CSRF-Token': getCsrfFromProbe(adminLogin),
    };
    pass('Admin login succeeded & session obtained');
  } catch (err) {
    fail('Phase 1 Security & RBAC', err);
  }

  // Phase 2: Test Series Master CRUD Operations
  console.log('\n--- Phase 2: Test Series Master CRUD Operations ---');
  let createdPaperId = null;

  try {
    // List all tests
    const listRes = await request('GET', '/api/admin/test-series', null, adminHeaders);
    assert.strictEqual(listRes.status, 200, 'GET /api/admin/test-series must return 200');
    assert(listRes.data.success, 'Response success must be true');
    assert(Array.isArray(listRes.data.data), 'Data must be an array');
    pass(`GET /api/admin/test-series returned ${listRes.data.count} test papers`);

    // Filtering by exam tag
    const filterBitsat = await request('GET', '/api/admin/test-series?exam=BITSAT', null, adminHeaders);
    assert.strictEqual(filterBitsat.status, 200);
    assert(filterBitsat.data.data.every((t) => t.examTag.toLowerCase() === 'bitsat'), 'All tests must be BITSAT');
    pass('Filtering by exam tag (?exam=BITSAT) succeeded');

    // Search
    const searchRes = await request('GET', '/api/admin/test-series?search=Predictive', null, adminHeaders);
    assert.strictEqual(searchRes.status, 200);
    assert(searchRes.data.data.length >= 1, 'Search for Predictive should return test');
    pass('Search mock tests (?search=Predictive) succeeded');

    // Validation: Reject empty title
    const emptyTitleRes = await request('POST', '/api/admin/test-series', { title: '' }, adminHeaders);
    assert.strictEqual(emptyTitleRes.status, 400);
    pass('Validation: Reject creation with empty title (400)');

    // Validation: Reject invalid duration
    const badDurationRes = await request('POST', '/api/admin/test-series', { title: 'Test Paper', durationMinutes: -5 }, adminHeaders);
    assert.strictEqual(badDurationRes.status, 400);
    pass('Validation: Reject creation with non-positive duration (400)');

    // Validation: Reject publishing test with zero questions
    const zeroQPublishedRes = await request('POST', '/api/admin/test-series', {
      title: 'Zero Q Test',
      durationMinutes: 180,
      status: 'Published',
      questionIds: [],
    }, adminHeaders);
    assert.strictEqual(zeroQPublishedRes.status, 400);
    pass('Validation: Reject publishing test paper with zero linked questions (400)');

    // Create Draft Test Paper
    const createDraftRes = await request('POST', '/api/admin/test-series', {
      title: 'Automated Feature 06 Mock Test (Draft)',
      examTag: 'BITSAT',
      targetYear: 2026,
      description: 'Temporary mock test for Feature 06 automated test verification.',
      durationMinutes: 180,
      totalQuestions: 0,
      totalMarks: 0,
      price: 299,
      status: 'Draft',
      questionIds: [],
      instructions: ['Read questions carefully.', 'Calculators are allowed for numerical questions.'],
    }, adminHeaders);
    assert.strictEqual(createDraftRes.status, 201, 'POST /api/admin/test-series must return 201 Created');
    assert(createDraftRes.data.success, 'Create response success must be true');
    createdPaperId = createDraftRes.data.data.id;
    assert(createdPaperId, 'Created paper must have an ID');
    pass(`Created new test paper #${createdPaperId} in Draft status`);

    // Fetch created paper
    const getCreatedRes = await request('GET', `/api/admin/test-series/${createdPaperId}`, null, adminHeaders);
    assert.strictEqual(getCreatedRes.status, 200);
    assert.strictEqual(getCreatedRes.data.data.title, 'Automated Feature 06 Mock Test (Draft)');
    pass(`GET /api/admin/test-series/${createdPaperId} retrieved created paper`);

    // Update created paper
    const updateRes = await request('PUT', `/api/admin/test-series/${createdPaperId}`, {
      price: 349,
      description: 'Updated description for automated test.',
    }, adminHeaders);
    assert.strictEqual(updateRes.status, 200);
    assert.strictEqual(updateRes.data.data.price, 349);
    assert.strictEqual(updateRes.data.data.description, 'Updated description for automated test.');
    pass('PUT /api/admin/test-series/[id] updated paper metadata');

    // Attempt Protection Check: Cannot delete Paper #1 which has active student attempts
    const deleteAttemptedRes = await request('DELETE', '/api/admin/test-series/1', null, adminHeaders);
    assert.strictEqual(deleteAttemptedRes.status, 400, 'Deleting paper with attempts must return 400');
    assert(deleteAttemptedRes.data.error.includes('referenced by'), 'Error must mention student attempts');
    pass('Attempt Protection: Rejects deleting Paper #1 referenced by student attempts (400)');
  } catch (err) {
    fail('Phase 2 CRUD Operations', err);
  }

  // Phase 3: Question Linker Operations & Concurrency
  console.log('\n--- Phase 3: Question Linker Operations & Concurrency ---');
  try {
    assert(createdPaperId, 'Must have created paper ID');

    // 1. GET Question Linker data
    const linkerRes = await request('GET', `/api/admin/test-series/${createdPaperId}/questions`, null, adminHeaders);
    assert.strictEqual(linkerRes.status, 200);
    assert(linkerRes.data.success);
    const linkerData = linkerRes.data.data;
    assert(Array.isArray(linkerData.linkedQuestions));
    assert(Array.isArray(linkerData.availableQuestions));
    assert(Array.isArray(linkerData.subjects));
    assert(Array.isArray(linkerData.chapters));
    assert(Array.isArray(linkerData.courses));
    assert(Array.isArray(linkerData.topics));
    pass('GET Question Linker returned complete academic hierarchy (courses, subjects, chapters, topics)');

    // 2. Academic Filtering
    const subFilter = await request('GET', `/api/admin/test-series/${createdPaperId}/questions?subjectId=1`, null, adminHeaders);
    assert.strictEqual(subFilter.status, 200);
    assert(subFilter.data.data.availableQuestions.every((q) => Number(q.subjectId) === 1));
    pass('Linker query filter by subject (?subjectId=1) verified');

    const numFilter = await request('GET', `/api/admin/test-series/${createdPaperId}/questions?type=numerical`, null, adminHeaders);
    assert.strictEqual(numFilter.status, 200);
    assert(numFilter.data.data.availableQuestions.every((q) => q.questionType === 'numerical'));
    pass('Linker query filter by type (?type=numerical) verified');

    // 3. Link Questions to Paper
    const currentVersion = linkerData.paper.version || 1;
    const linkRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, {
      questionIds: [1, 2, 3],
      markingScheme: { positiveMarks: 3, negativeMarks: 1 },
      expectedVersion: currentVersion,
    }, adminHeaders);
    assert.strictEqual(linkRes.status, 200);
    assert.strictEqual(linkRes.data.data.testSeries.totalQuestions, 3);
    assert.strictEqual(linkRes.data.data.testSeries.totalMarks, 9);
    pass('Linked 3 questions [1, 2, 3] with positiveMarks=3 => totalMarks=9');

    // 4. Question Reordering
    const newVersion = linkRes.data.data.testSeries.version;
    const reorderRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, {
      questionIds: [3, 1, 2],
      expectedVersion: newVersion,
    }, adminHeaders);
    assert.strictEqual(reorderRes.status, 200);
    const verifyReorder = await request('GET', `/api/admin/test-series/${createdPaperId}/questions`, null, adminHeaders);
    const orderedIds = verifyReorder.data.data.linkedQuestions.map((q) => q.id);
    assert.deepStrictEqual(orderedIds, [3, 1, 2], 'Reordered question order must be preserved');
    pass('Question reordering [3, 1, 2] verified and persisted');

    // 5. Concurrency Conflict (Optimistic Locking)
    const staleVersion = currentVersion; // Older version
    const conflictRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, {
      questionIds: [1, 2],
      expectedVersion: staleVersion,
    }, adminHeaders);
    assert.strictEqual(conflictRes.status, 409, 'Expected 409 Conflict on stale version');
    pass('Optimistic Concurrency: Stale expectedVersion rejected with 409 Conflict');

    // 6. Validation: Reject non-existent question ID
    const latestVersion = verifyReorder.data.data.paper.version;
    const invalidQRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, {
      questionIds: [1, 999999],
      expectedVersion: latestVersion,
    }, adminHeaders);
    assert.strictEqual(invalidQRes.status, 400);
    assert(invalidQRes.data.error.includes('non-existent question IDs'));
    pass('Validation: Reject linking non-existent question ID [999999] (400)');

    // 7. Publish Paper with Questions
    const publishRes = await request('PUT', `/api/admin/test-series/${createdPaperId}`, {
      status: 'Published',
    }, adminHeaders);
    assert.strictEqual(publishRes.status, 200);
    assert.strictEqual(publishRes.data.data.status, 'Published');
    pass('Paper successfully updated to Published status');
  } catch (err) {
    fail('Phase 3 Question Linker', err);
  }

  // Phase 4: Student Discovery API & Security Sanitization
  console.log('\n--- Phase 4: Student Discovery API & Security Sanitization ---');
  try {
    // Student list tests
    const studentListRes = await request('GET', '/api/student/tests', null, studentHeaders);
    assert.strictEqual(studentListRes.status, 200);
    assert(studentListRes.data.success);
    const publishedTests = studentListRes.data.data;
    assert(publishedTests.some((t) => t.id === createdPaperId), 'Newly published paper must appear in student test list');
    pass('Student can discover published mock tests (/api/student/tests)');

    // Student fetch paper detail
    const studentPaperRes = await request('GET', `/api/student/tests/${createdPaperId}`, null, studentHeaders);
    assert.strictEqual(studentPaperRes.status, 200);
    const paperDetail = studentPaperRes.data.data;
    assert.strictEqual(paperDetail.id, createdPaperId);
    assert.strictEqual(paperDetail.title, 'Automated Feature 06 Mock Test (Draft)');
    // Strict security assertions: student metadata must NEVER contain answer keys or solutions
    assert.strictEqual(paperDetail.correctOption, undefined);
    assert.strictEqual(paperDetail.explanation, undefined);
    assert.strictEqual(paperDetail.questionSnapshots, undefined);
    pass('Student paper details fetched without answer keys, correct options, or explanations');
  } catch (err) {
    fail('Phase 4 Student Discovery & Security', err);
  }

  // Phase 5: Cleanup & Attempt Protection
  console.log('\n--- Phase 5: Cleanup & Attempt Protection Verification ---');
  try {
    if (createdPaperId) {
      const deleteRes = await request('DELETE', `/api/admin/test-series/${createdPaperId}`, null, adminHeaders);
      assert.strictEqual(deleteRes.status, 200, 'Deleting temporary test paper without attempts should succeed');
      pass(`Temporary test paper #${createdPaperId} deleted cleanly`);
    }

    const postCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
    assert(postCheck.valid, `Attempts invariant check failed: ${postCheck.error}`);
    pass(`Final attempts SHA-256 remains strictly ${postCheck.hash.slice(0, 16)}..., 13 attempts`);
    pass('Baseline attempt score strictly 6/15 intact');
  } catch (err) {
    fail('Phase 5 Cleanup & Protection', err);
  }

  // Summary
  console.log('\n========================================================================');
  console.log(`FEATURE 06 QA TEST SUITE RESULT: ${testsPassed} PASSED, ${testsFailed} FAILED`);
  console.log('========================================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Fatal error in Feature 06 QA Suite:', err);
  process.exit(1);
});
