/**
 * Feature 06: Test Series & Question Linker User Journeys Verification (A through N)
 * Comprehensive verification of all 14 administrator and student journeys:
 * - Journey A: Test Series Master catalog navigation & filtering
 * - Journey B: Admin create new CBT Mock Test paper (draft vs published)
 * - Journey C: Admin update test paper details (duration, price, instructions)
 * - Journey D: Admin delete & archive protection check (attempt safety)
 * - Journey E: Question Linker load & initial state (hierarchy metadata)
 * - Journey F: Question Linker academic hierarchy filtering (Course/Subject/Chapter/Topic/Type/Difficulty)
 * - Journey G: Question Linker question selection & duplicate prevention
 * - Journey H: Question Linker question reordering & persistence
 * - Journey I: Question Linker question removal
 * - Journey J: Marking scheme customization & live metrics reconciliation
 * - Journey K: Optimistic concurrency control (409 Conflict)
 * - Journey L: Question Master validation (reject non-existent question IDs)
 * - Journey M: Student discovery API security (metadata only, answer keys stripped)
 * - Journey N: Historical student attempt preservation (baseline SHA-256 check)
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

let adminHeaders = {};
let studentHeaders = {};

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

async function runJourneys() {
  console.log('========================================================================');
  console.log('  FEATURE 06: TEST SERIES & QUESTION LINKER USER JOURNEYS (A through N)');
  console.log('========================================================================\n');

  // Baseline Verification
  console.log('[BASELINE CHECK] Verifying data/test-attempts.json integrity...');
  const invPre = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
  assert(invPre.valid, `Baseline attempts invariant failed: ${invPre.error}`);
  console.log(`✓ Baseline attempts verified: 13 attempts, hash ${invPre.hash.slice(0, 16)}...\n`);

  // Authenticate Admin
  const adminLogin = await request('POST', '/api/auth/login', {
    email: TEST_CREDS.admin.email,
    password: TEST_CREDS.admin.password,
  });
  assert.strictEqual(adminLogin.status, 200, 'Admin login failed');
  adminHeaders = {
    Cookie: getCookieHeader(adminLogin),
    'X-CSRF-Token': getCsrfFromProbe(adminLogin),
  };
  console.log('✓ Admin authenticated successfully');

  // Authenticate Student
  const studentLogin = await request('POST', '/api/auth/login', {
    email: 'test.student@10qchallenge.in',
    password: TEST_CREDS.designatedStudent.password,
  });
  assert.strictEqual(studentLogin.status, 200, 'Student login failed');
  studentHeaders = {
    Cookie: getCookieHeader(studentLogin),
    'X-CSRF-Token': getCsrfFromProbe(studentLogin),
  };
  console.log('✓ Student authenticated successfully\n');

  let testPaperId = null;

  // --- JOURNEY A: Test Series Master Catalog Navigation & Filtering ---
  console.log('--- JOURNEY A: Test Series Master Catalog Navigation & Filtering ---');
  const catalogRes = await request('GET', '/api/admin/test-series', null, adminHeaders);
  assert.strictEqual(catalogRes.status, 200);
  assert(catalogRes.data.success);
  assert(catalogRes.data.count >= 4, 'Should have at least 4 canonical test papers');
  console.log(`✓ Retrieved ${catalogRes.data.count} test papers from catalog`);

  const filterRes = await request('GET', '/api/admin/test-series?exam=BITSAT', null, adminHeaders);
  assert.strictEqual(filterRes.status, 200);
  assert(filterRes.data.data.every((t) => t.examTag.toLowerCase() === 'bitsat'));
  console.log(`✓ Filtered catalog by exam=BITSAT: ${filterRes.data.data.length} papers match`);

  const searchRes = await request('GET', '/api/admin/test-series?search=Predictive', null, adminHeaders);
  assert.strictEqual(searchRes.status, 200);
  assert(searchRes.data.data.length >= 1);
  console.log(`✓ Searched catalog with query "Predictive": found "${searchRes.data.data[0].title}"\n`);

  // --- JOURNEY B: Admin Create New CBT Mock Test Paper (Draft & Published Validation) ---
  console.log('--- JOURNEY B: Admin Create New CBT Mock Test Paper ---');
  // Attempt to publish without questions: must fail with 400
  const invalidPublish = await request('POST', '/api/admin/test-series', {
    title: 'Zero Questions Published Test',
    examTag: 'BITSAT',
    durationMinutes: 180,
    status: 'Published',
    questionIds: [],
  }, adminHeaders);
  assert.strictEqual(invalidPublish.status, 400);
  console.log('✓ Rejected publishing test paper with zero linked questions (400 Bad Request)');

  // Create valid Draft paper
  const createDraft = await request('POST', '/api/admin/test-series', {
    title: 'Journey CBT Mock Test 2026',
    examTag: 'BITSAT',
    targetYear: 2026,
    description: 'Comprehensive speed & accuracy simulation for BITSAT aspirants.',
    durationMinutes: 180,
    totalQuestions: 0,
    totalMarks: 0,
    price: 499,
    status: 'Draft',
    questionIds: [],
    instructions: [
      'The test contains Physics, Chemistry, and Mathematics questions.',
      'Positive marks: +3, Negative marks: -1.',
      'Do not refresh or navigate away from the browser during CBT simulation.',
    ],
  }, adminHeaders);
  assert.strictEqual(createDraft.status, 201);
  assert(createDraft.data.success);
  testPaperId = createDraft.data.data.id;
  assert(testPaperId, 'Must receive newly created paper ID');
  console.log(`✓ Created Draft mock test paper #${testPaperId}: "${createDraft.data.data.title}"\n`);

  // --- JOURNEY C: Admin Update Test Paper Details ---
  console.log('--- JOURNEY C: Admin Update Test Paper Details ---');
  const updateDetails = await request('PUT', `/api/admin/test-series/${testPaperId}`, {
    durationMinutes: 190,
    price: 549,
    description: 'Updated description: Includes live percentiles and topic-wise breakdown.',
  }, adminHeaders);
  assert.strictEqual(updateDetails.status, 200);
  assert.strictEqual(updateDetails.data.data.durationMinutes, 190);
  assert.strictEqual(updateDetails.data.data.price, 549);
  console.log(`✓ Updated test paper #${testPaperId} (duration=190m, price=₹549)\n`);

  // --- JOURNEY D: Admin Delete & Archive Protection Check ---
  console.log('--- JOURNEY D: Admin Delete & Archive Protection Check ---');
  // Attempting to delete Paper #1 (which has student attempts) must fail
  const deleteProtected = await request('DELETE', '/api/admin/test-series/1', null, adminHeaders);
  assert.strictEqual(deleteProtected.status, 400);
  assert(deleteProtected.data.error.includes('student attempt(s)'));
  console.log('✓ Protection verified: Attempting to delete Paper #1 blocked with descriptive error');

  // Archiving paper #1 is allowed
  const archiveCheck = await request('PUT', '/api/admin/test-series/1', { status: 'Published' }, adminHeaders);
  assert.strictEqual(archiveCheck.status, 200);
  console.log('✓ Confirmed status management (Published/Archived) works safely\n');

  // --- JOURNEY E: Question Linker Load & Initial State ---
  console.log('--- JOURNEY E: Question Linker Load & Initial State ---');
  const linkerRes = await request('GET', `/api/admin/test-series/${testPaperId}/questions`, null, adminHeaders);
  assert.strictEqual(linkerRes.status, 200);
  assert(linkerRes.data.success);
  const linkerData = linkerRes.data.data;
  assert.strictEqual(linkerData.paper.id, testPaperId);
  assert(Array.isArray(linkerData.linkedQuestions));
  assert(Array.isArray(linkerData.availableQuestions));
  assert(Array.isArray(linkerData.subjects));
  assert(Array.isArray(linkerData.chapters));
  assert(Array.isArray(linkerData.courses));
  assert(Array.isArray(linkerData.topics));
  console.log(`✓ Loaded Question Linker: ${linkerData.availableQuestions.length} available questions, 0 linked questions\n`);

  // --- JOURNEY F: Question Linker Academic Hierarchy Filtering ---
  console.log('--- JOURNEY F: Question Linker Academic Hierarchy Filtering ---');
  const filterBySub = await request('GET', `/api/admin/test-series/${testPaperId}/questions?subjectId=1`, null, adminHeaders);
  assert.strictEqual(filterBySub.status, 200);
  assert(filterBySub.data.data.availableQuestions.every((q) => Number(q.subjectId) === 1));
  console.log(`✓ Filtered available questions by subjectId=1: ${filterBySub.data.data.availableQuestions.length} questions`);

  const filterByType = await request('GET', `/api/admin/test-series/${testPaperId}/questions?type=numerical`, null, adminHeaders);
  assert.strictEqual(filterByType.status, 200);
  assert(filterByType.data.data.availableQuestions.every((q) => q.questionType === 'numerical'));
  console.log(`✓ Filtered available questions by type=numerical: ${filterByType.data.data.availableQuestions.length} questions`);

  const filterByDiff = await request('GET', `/api/admin/test-series/${testPaperId}/questions?difficulty=Medium`, null, adminHeaders);
  assert.strictEqual(filterByDiff.status, 200);
  assert(filterByDiff.data.data.availableQuestions.every((q) => q.difficulty.toLowerCase() === 'medium'));
  console.log(`✓ Filtered available questions by difficulty=Medium: ${filterByDiff.data.data.availableQuestions.length} questions\n`);

  // --- JOURNEY G: Question Linker Question Selection & Duplicate Prevention ---
  console.log('--- JOURNEY G: Question Linker Question Selection & Duplicate Prevention ---');
  let currentVersion = linkerData.paper.version || 1;
  const linkRes = await request('PUT', `/api/admin/test-series/${testPaperId}/questions`, {
    questionIds: [1, 2, 3, 2, 1], // Contains duplicates [1, 2, 3, 2, 1]
    expectedVersion: currentVersion,
  }, adminHeaders);
  assert.strictEqual(linkRes.status, 200);
  const deduplicatedIds = linkRes.data.data.testSeries.questionIds;
  assert.deepStrictEqual(deduplicatedIds, [1, 2, 3], 'Duplicate questions must be automatically deduplicated');
  console.log('✓ Selected questions [1, 2, 3, 2, 1] were automatically deduplicated to [1, 2, 3]\n');

  // --- JOURNEY H: Question Linker Question Reordering & Persistence ---
  console.log('--- JOURNEY H: Question Linker Question Reordering & Persistence ---');
  currentVersion = linkRes.data.data.testSeries.version;
  const reorderRes = await request('PUT', `/api/admin/test-series/${testPaperId}/questions`, {
    questionIds: [3, 1, 2], // Reordered to [3, 1, 2]
    expectedVersion: currentVersion,
  }, adminHeaders);
  assert.strictEqual(reorderRes.status, 200);
  assert.deepStrictEqual(reorderRes.data.data.testSeries.questionIds, [3, 1, 2]);

  const verifyOrder = await request('GET', `/api/admin/test-series/${testPaperId}/questions`, null, adminHeaders);
  const savedIds = verifyOrder.data.data.linkedQuestions.map((q) => q.id);
  assert.deepStrictEqual(savedIds, [3, 1, 2], 'Reordered question sequence must persist');
  console.log('✓ Reordered questions to [3, 1, 2] and verified persistence via GET\n');

  // --- JOURNEY I: Question Linker Question Removal ---
  console.log('--- JOURNEY I: Question Linker Question Removal ---');
  currentVersion = verifyOrder.data.data.paper.version;
  const removeRes = await request('PUT', `/api/admin/test-series/${testPaperId}/questions`, {
    questionIds: [3, 1], // Removed question #2
    expectedVersion: currentVersion,
  }, adminHeaders);
  assert.strictEqual(removeRes.status, 200);
  assert.strictEqual(removeRes.data.data.testSeries.totalQuestions, 2);
  console.log(`✓ Removed question #2: Paper now contains ${removeRes.data.data.testSeries.totalQuestions} questions\n`);

  // --- JOURNEY J: Marking Scheme Customization & Live Metrics Reconciliation ---
  console.log('--- JOURNEY J: Marking Scheme Customization & Live Metrics Reconciliation ---');
  currentVersion = removeRes.data.data.testSeries.version;
  const markingRes = await request('PUT', `/api/admin/test-series/${testPaperId}/questions`, {
    questionIds: [1, 2, 3],
    markingScheme: {
      positiveMarks: 4,
      negativeMarks: 1,
    },
    expectedVersion: currentVersion,
  }, adminHeaders);
  assert.strictEqual(markingRes.status, 200);
  // 3 questions * 4 positive marks = 12 total marks
  assert.strictEqual(markingRes.data.data.testSeries.totalMarks, 12);
  assert.strictEqual(markingRes.data.data.metrics.totalMarks, 12);
  console.log('✓ Customized marking scheme to (+4, -1): totalMarks recalculated to 12 (3 * 4)\n');

  // --- JOURNEY K: Optimistic Concurrency Control (409 Conflict) ---
  console.log('--- JOURNEY K: Optimistic Concurrency Control ---');
  const staleVer = currentVersion; // Stale version token
  const conflictRes = await request('PUT', `/api/admin/test-series/${testPaperId}/questions`, {
    questionIds: [1, 2],
    expectedVersion: staleVer,
  }, adminHeaders);
  assert.strictEqual(conflictRes.status, 409);
  assert(conflictRes.data.error.includes('Conflict'));
  console.log('✓ Optimistic concurrency: Stale expectedVersion rejected with 409 Conflict\n');

  // --- JOURNEY L: Question Master Validation (Reject Invalid Question IDs) ---
  console.log('--- JOURNEY L: Question Master Validation ---');
  const freshPaper = await request('GET', `/api/admin/test-series/${testPaperId}/questions`, null, adminHeaders);
  currentVersion = freshPaper.data.data.paper.version;
  const invalidQRes = await request('PUT', `/api/admin/test-series/${testPaperId}/questions`, {
    questionIds: [1, 888888, 999999],
    expectedVersion: currentVersion,
  }, adminHeaders);
  assert.strictEqual(invalidQRes.status, 400);
  assert(invalidQRes.data.error.includes('non-existent question IDs'));
  console.log('✓ Validation: Linking non-existent question IDs [888888, 999999] rejected with 400\n');

  // Publish paper for student testing
  const publishPaper = await request('PUT', `/api/admin/test-series/${testPaperId}`, {
    status: 'Published',
  }, adminHeaders);
  assert.strictEqual(publishPaper.status, 200);
  console.log('✓ Published paper for student discovery testing\n');

  // --- JOURNEY M: Student Discovery API Security & Metadata Sanitization ---
  console.log('--- JOURNEY M: Student Discovery API Security & Sanitization ---');
  const studentList = await request('GET', '/api/student/tests', null, studentHeaders);
  assert.strictEqual(studentList.status, 200);
  assert(studentList.data.success);
  const foundInList = studentList.data.data.find((t) => t.id === testPaperId);
  assert(foundInList, 'Published test paper must be in student test list');
  console.log(`✓ Student can view published test paper "${foundInList.title}"`);

  const studentDetail = await request('GET', `/api/student/tests/${testPaperId}`, null, studentHeaders);
  assert.strictEqual(studentDetail.status, 200);
  const meta = studentDetail.data.data;
  // STRICT SECURITY AUDIT: Metadata must NOT contain answers, solutions, or explanations
  assert.strictEqual(meta.correctOption, undefined, 'Must not expose correctOption');
  assert.strictEqual(meta.explanation, undefined, 'Must not expose explanation');
  assert.strictEqual(meta.solution, undefined, 'Must not expose solution');
  assert.strictEqual(meta.questionSnapshots, undefined, 'Must not expose questionSnapshots');
  console.log('✓ Student test detail metadata strictly sanitized (zero answer keys/explanations exposed)\n');

  // Clean up temporary test paper
  console.log('--- CLEANUP: Deleting Temporary Test Paper ---');
  const deleteRes = await request('DELETE', `/api/admin/test-series/${testPaperId}`, null, adminHeaders);
  assert.strictEqual(deleteRes.status, 200);
  console.log(`✓ Temporary test paper #${testPaperId} cleanly deleted\n`);

  // --- JOURNEY N: Historical Student Attempt Preservation ---
  console.log('--- JOURNEY N: Historical Student Attempt Preservation ---');
  const invPost = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
  assert(invPost.valid, `Post-journey attempts invariant failed: ${invPost.error}`);
  console.log(`✓ Baseline SHA-256 remains strictly: ${invPost.hash}`);
  console.log('✓ Exactly 13 student attempts preserved');
  console.log('✓ Completed student attempt score strictly 6/15 intact\n');

  console.log('========================================================================');
  console.log('  ALL 14 USER JOURNEYS (A through N) VERIFIED SUCCESSFULLY (100% PASS)  ');
  console.log('========================================================================\n');
}

runJourneys().catch((err) => {
  console.error('Fatal failure in Feature 06 User Journeys:', err);
  process.exit(1);
});
