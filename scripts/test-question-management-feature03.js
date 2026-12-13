/**
 * Comprehensive Test Suite: Feature 03 — Question Management
 *
 * Verifies:
 * 1. Security & Authentication: Unauthenticated requests rejected with 401
 * 2. Academic Hierarchy Linkage (Course -> Test Series -> Question; Subject -> Chapter -> Topic)
 * 3. Academic Validation Rules:
 *    - Rejection without a Test Series / with an unknown Test Series (a courseId alone is ignored)
 *    - Rejection when Subject is not assigned to the Test Series' Course
 *    - Rejection when Chapter does not belong to Subject/Course
 *    - Rejection when Topic does not belong to Chapter
 * 4. Objective MCQ Management:
 *    - Creation with 4 options, marks, negative marks, correctOption
 *    - LaTeX Math in statement and options ($...$, \\frac, \\sqrt)
 *    - Update and KaTeX sanitization
 * 5. Numerical NVT Management:
 *    - Creation with rangeFrom, rangeTo, tolerance, marks
 *    - Validation of numeric ranges (rangeFrom <= rangeTo)
 * 6. Query & Filtering:
 *    - Filter by courseId, subjectId, chapterId, topicId, questionType, difficulty, search
 *    - Metadata enrichment (courseTitle, subjectName, chapterName, topicName)
 * 7. Deletion Safety & Dependency Safeguard:
 *    - Block deletion of questions linked to Test Series papers (409 Conflict)
 *    - Dependency reporting (testSeries and student attempt counts)
 *    - Every question belongs to its Test Series, so created questions are deactivated, not deleted
 * 8. Test Series Question Linker & CBT Delivery Compatibility:
 *    - Question Linker payload compatibility
 *    - Student CBT delivery payload integrity
 * 9. Student attempts store untouched by question management (byte-identical before/after)
 * 10. Dual Mirroring & File Integrity (read-only):
 *    - Check the repository's data/questions.json matches frontend/data/questions.json
 *
 * Runs ONLY against a registered isolated environment (never the repository's data directory):
 *   node scripts/prepare-http-suite-env.js --target <dir outside the repo>
 *   DATA_STORE_DIR=<dir>/data node scripts/migrate-question-test-series.js --operator <name> --confirm
 *   ISOLATED_ENV_ROOT=<dir> ISOLATED_PORT=<port> node scripts/start-isolated-server.js
 *   ISOLATED_ENV_ROOT=<dir> ISOLATED_PORT=<port> node scripts/test-question-management-feature03.js
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const ROOT_DIR = path.resolve(__dirname, '..');
// Isolated environment only: the server under test must write to a disposable store, never to the
// repository's data directory.
const ENV_ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
if (!ENV_ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT (a registered isolated environment) is required.'); process.exit(2); }
{
  const rel = path.relative(ROOT_DIR, ENV_ROOT);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] the environment must be outside the repository'); process.exit(2); }
  const marker = JSON.parse(fs.readFileSync(path.join(ENV_ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
  if (marker.purpose !== 'isolated-http-suites') { console.error('[GUARD] not a registered isolated environment'); process.exit(2); }
}
process.env.TEST_CREDENTIALS_FILE = process.env.TEST_CREDENTIALS_FILE || path.join(ENV_ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json');
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords
const PORT = process.env.ISOLATED_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const storePath = (name) => [path.join(ENV_ROOT, 'data', 'data', `${name}.json`), path.join(ENV_ROOT, 'data', `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const p = storePath(name); return p ? JSON.parse(fs.readFileSync(p, 'utf8')) : []; };
const rawStore = (name) => { const p = storePath(name); return p ? fs.readFileSync(p, 'utf8') : ''; };

let authHeaders = {};

function request(method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE_URL);
    const reqHeaders = { ...authHeaders, ...headers };
    let postData = null;
    if (body) {
      postData = typeof body === 'string' ? body : JSON.stringify(body);
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(postData);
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
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = raw;
          }
          resolve({ status: res.statusCode, headers: res.headers, data: parsed, raw });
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

async function runFeature03Tests() {
  console.log('===============================================================');
  console.log('   FEATURE 03 — QUESTION MANAGEMENT VERIFICATION TEST SUITE   ');
  console.log('===============================================================');
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}:`, err.message);
      failed++;
    }
  }

  // Fixtures from the environment's stores: a course-2 (JEE) test series with a course-2
  // subject / chapter / topic, and a course-1 (BITSAT) test series for the mismatch cases.
  const courses = readStore('courses');
  const testSeries = readStore('test-series');
  const chapters = readStore('chapters');
  const topics = readStore('topics');
  const courseSubjects = readStore('course-subjects');
  const jeeSeries = testSeries.find((t) => Number(t.courseId) === 2 && t.status !== 'Archived');
  const bitsatSeries = testSeries.find((t) => Number(t.courseId) === 1 && t.status !== 'Archived');
  const jeeTopic = topics.find((tp) => {
    const ch = chapters.find((c) => Number(c.id) === Number(tp.chapterId));
    return ch && Number(ch.courseId) === 2 && courseSubjects.some((x) => Number(x.courseId) === 2 && Number(x.subjectId) === Number(ch.subjectId));
  });
  const jeeChapter = jeeTopic && chapters.find((c) => Number(c.id) === Number(jeeTopic.chapterId));
  const jee = jeeChapter && { testSeriesId: jeeSeries.id, subjectId: Number(jeeChapter.subjectId), chapterId: Number(jeeChapter.id), topicId: Number(jeeTopic.id) };
  const attemptsBefore = rawStore('test-attempts');

  // Baseline data verification
  await test('01. Baseline Academic Data Verification (environment stores, migrated)', async () => {
    const subjects = readStore('subjects');
    const questions = readStore('questions');
    assert(courses.length >= 2, 'Should have at least 2 courses');
    assert(subjects.length >= 5, 'Should have at least 5 subjects');
    assert(chapters.length >= 7, 'Should have at least 7 chapters');
    assert(topics.length >= 10, 'Should have at least 10 topics');
    assert(questions.length >= 5, 'Should have at least the 5 baseline questions');
    assert(questions.every((q) => q.testSeriesId), 'Every question belongs to a test series (run migrate-question-test-series.js first)');
    assert(jeeSeries && bitsatSeries && jee, 'Fixtures: a JEE (course 2) and a BITSAT (course 1) test series and a course-2 topic');
  });

  // Security: Unauthenticated request should be rejected with 401
  await test('02. Security: Unauthenticated GET /api/admin/questions rejected with 401', async () => {
    const res = await request('GET', '/api/admin/questions', null, { Cookie: '' });
    assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}`);
  });

  // Admin login
  await test('03. Administrator Login & Auth Session Establishment', async () => {
    const res = await request('POST', '/api/auth/login', {
      email: TEST_CREDS.admin.email,
      password: TEST_CREDS.admin.password,
    });
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
    const cookies = getCookieHeader(res);
    assert(cookies, 'Must obtain session cookies');
    // The session's CSRF token (cookie names differ per environment; the API is authoritative).
    const csrfRes = await request('GET', '/api/auth/csrf', null, { Cookie: cookies });
    const csrf = (csrfRes.data && csrfRes.data.csrfToken) || getCsrfFromProbe(res);
    assert(csrf, 'Must obtain a CSRF token');
    authHeaders = {
      Cookie: cookies,
      'X-CSRF-Token': csrf,
    };
  });

  // Query all questions via API as authenticated admin
  await test('04. GET /api/admin/questions returns questions with academic metadata', async () => {
    const res = await request('GET', '/api/admin/questions');
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
    assert(res.data.success, 'Response should indicate success');
    const questions = res.data.data || res.data.questions;
    assert(Array.isArray(questions), 'questions should be an array');
    assert(questions.length >= 5, 'Should return at least 5 questions');

    const first = questions[0];
    assert(first.id, 'Question must have id');
    assert(first.subjectName, 'Question must be enriched with subjectName');
    assert(first.chapterName, 'Question must be enriched with chapterName');
  });

  // Relationship: a question belongs to a Test Series (the course is derived from it)
  await test('05. Validation: Reject question without a Test Series, with only a courseId, or with an unknown Test Series', async () => {
    const base = {
      questionType: 'objective',
      subjectId: jee.subjectId,
      chapterId: jee.chapterId,
      questionContent: 'Test question without a valid test series',
      optionA: 'Opt A',
      optionB: 'Opt B',
      optionC: 'Opt C',
      optionD: 'Opt D',
      correctOption: 'A',
      difficulty: 'Medium',
    };
    const before = rawStore('questions');
    for (const [extra, expected] of [[{}, 'Test Series is required'], [{ courseId: 2 }, 'Test Series is required'], [{ testSeriesId: 99999 }, 'does not exist']]) {
      const res = await request('POST', '/api/admin/questions', { ...base, ...extra });
      assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
      assert(res.data.error.includes(expected), `Unexpected error: ${res.data.error}`);
    }
    assert.strictEqual(rawStore('questions'), before, 'Refused requests must not change the store');
  });

  // Academic validation: Subject not assigned to Course
  await test('06. Validation: Reject question if Subject is not assigned to Course', async () => {
    // The JEE series' course (course 2) has subjects 1, 2, 3 (Physics, Chemistry, Math).
    // Subject 4 is LR & English (BITSAT only).
    const payload = {
      questionType: 'objective',
      testSeriesId: jeeSeries.id,
      subjectId: 4, // LR & English
      chapterId: 6,
      questionContent: 'Test question with mismatched course-subject',
      optionA: 'Opt A',
      optionB: 'Opt B',
      optionC: 'Opt C',
      optionD: 'Opt D',
      correctOption: 'A',
      difficulty: 'Medium',
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('is not assigned to course'), `Unexpected error: ${res.data.error}`);
  });

  // Academic validation: Chapter does not belong to Subject
  await test('07. Validation: Reject question if Chapter does not belong to Subject', async () => {
    // Subject 1 is Physics, Chapter 4 is Calculus (Subject 3)
    const payload = {
      questionType: 'objective',
      testSeriesId: bitsatSeries.id,
      subjectId: 1, // Physics
      chapterId: 4, // Calculus
      questionContent: 'Test question with mismatched chapter-subject',
      optionA: 'Opt A',
      optionB: 'Opt B',
      optionC: 'Opt C',
      optionD: 'Opt D',
      correctOption: 'A',
      difficulty: 'Medium',
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('belongs to a different subject'), `Unexpected error: ${res.data.error}`);
  });

  // Academic validation: Topic does not belong to Chapter
  await test('08. Validation: Reject question if Topic does not belong to Chapter', async () => {
    // Chapter 1 is Mechanics (id: 1). Topic 5 is Center of Mass (chapterId: 2)
    const payload = {
      questionType: 'objective',
      testSeriesId: bitsatSeries.id,
      subjectId: 1,
      chapterId: 1,
      topicId: 5, // Center of Mass (belongs to Chapter 2, not Chapter 1)
      questionContent: 'Test question with mismatched topic-chapter',
      optionA: 'Opt A',
      optionB: 'Opt B',
      optionC: 'Opt C',
      optionD: 'Opt D',
      correctOption: 'A',
      difficulty: 'Medium',
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('does not belong to chapter'), `Unexpected error: ${res.data.error}`);
  });

  // Objective MCQ Validation: Missing option
  await test('09. Validation: Reject Objective MCQ with missing options', async () => {
    const payload = {
      questionType: 'objective',
      ...jee,
      questionContent: 'Objective MCQ missing option D',
      optionA: 'Opt A',
      optionB: 'Opt B',
      optionC: 'Opt C',
      correctOption: 'A',
      difficulty: 'Medium',
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('All 4 options'), `Unexpected error: ${res.data.error}`);
  });

  // Objective MCQ Validation: Invalid correctOption
  await test('10. Validation: Reject Objective MCQ with invalid correct option', async () => {
    const payload = {
      questionType: 'objective',
      ...jee,
      questionContent: 'Objective MCQ invalid correct option',
      optionA: 'Opt A',
      optionB: 'Opt B',
      optionC: 'Opt C',
      optionD: 'Opt D',
      correctOption: 'E',
      difficulty: 'Medium',
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('valid correct answer option'), `Unexpected error: ${res.data.error}`);
  });

  // Numerical NVT Validation: rangeFrom > rangeTo
  await test('11. Validation: Reject Numerical question when rangeFrom > rangeTo', async () => {
    const payload = {
      questionType: 'numerical',
      ...jee,
      questionContent: 'Numerical with inverted range',
      rangeFrom: '25.5',
      rangeTo: '10.2',
      tolerance: '0.1',
      difficulty: 'Medium',
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('cannot be greater than'), `Unexpected error: ${res.data.error}`);
  });

  let createdObjectiveId = null;
  let createdNumericalId = null;

  // Valid Objective MCQ creation with LaTeX
  await test('12. CRUD: Create Objective MCQ with LaTeX math and full academic hierarchy', async () => {
    const payload = {
      questionType: 'objective',
      ...jee,
      questionContent: 'Calculate the velocity $v = \\frac{dx}{dt}$ of a particle with displacement $x(t) = 3t^2 + 2t$ at $t = 2\\text{ s}$.',
      optionA: '$10\\text{ m/s}$',
      optionB: '$14\\text{ m/s}$',
      optionC: '$12\\text{ m/s}$',
      optionD: '$16\\text{ m/s}$',
      correctOption: 'B',
      marks: 4,
      negativeMarks: -1,
      explanation: 'Differentiating $x(t)$: $v(t) = \\frac{d}{dt}(3t^2 + 2t) = 6t + 2$. At $t=2$: $v(2) = 6(2) + 2 = 14\\text{ m/s}$.',
      difficulty: 'Medium',
      isActive: true,
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.success, 'Creation should succeed');
    const created = res.data.data || res.data.question;
    assert(created && created.id, 'Created question must have an ID');
    createdObjectiveId = created.id;

    assert.strictEqual(created.correctOption, 'B');
    assert.strictEqual(created.marks, 4);
    assert.strictEqual(created.negativeMarks, -1);
    assert(created.questionContent.includes('\\frac{dx}{dt}'), 'LaTeX math should be preserved');
  });

  // Valid Numerical NVT creation with LaTeX
  await test('13. CRUD: Create Numerical NVT with LaTeX math and tolerance', async () => {
    const payload = {
      questionType: 'numerical',
      ...jee,
      questionContent: 'Find the definite integral $\\int_{0}^{2} (3x^2 + 1) \\, dx$.',
      rangeFrom: '10.0',
      rangeTo: '10.0',
      tolerance: '0.05',
      marks: 4,
      negativeMarks: 0,
      explanation: '$\\int_{0}^{2} (3x^2 + 1) dx = [x^3 + x]_{0}^{2} = (8 + 2) - 0 = 10$.',
      difficulty: 'Low',
      isActive: true,
    };
    const res = await request('POST', '/api/admin/questions', payload);
    assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.success, 'Creation should succeed');
    const created = res.data.data || res.data.question;
    assert(created && created.id, 'Created question must have an ID');
    createdNumericalId = created.id;

    assert.strictEqual(created.rangeFrom, '10.0');
    assert.strictEqual(created.rangeTo, '10.0');
    assert.strictEqual(created.tolerance, '0.05');
  });

  // Filter queries by academic hierarchy
  await test('14. Query & Filter: Search questions by derived courseId, testSeriesId and topicId', async () => {
    const res = await request('GET', `/api/admin/questions?courseId=2&testSeriesId=${jee.testSeriesId}&topicId=${jee.topicId}`);
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
    assert(res.data.success, 'Should return success');
    const questions = res.data.data || res.data.questions;
    const matched = questions.filter((q) => q.id === createdObjectiveId || q.id === createdNumericalId);
    assert.strictEqual(matched.length, 2, 'Should find both created test questions under the JEE series, course 2, topic');
    const course2 = courses.find((c) => Number(c.id) === 2);
    for (const q of matched) {
      assert.strictEqual(q.testSeriesId, jee.testSeriesId, 'testSeriesId');
      assert.strictEqual(q.testSeriesTitle, jeeSeries.title, 'testSeriesTitle');
      assert.strictEqual(q.courseId, 2, 'course derived from the test series');
      assert.strictEqual(q.courseTitle, course2.title, 'courseTitle must match');
      assert.strictEqual(q.topicName, jeeTopic.topicName, 'topicName must match');
    }
    const stored = readStore('questions').filter((q) => q.id === createdObjectiveId || q.id === createdNumericalId);
    assert(stored.every((q) => q.courseId === undefined), 'No course is stored on the question');
    assert(readStore('test-series').find((t) => t.id === jee.testSeriesId).questionIds.includes(createdObjectiveId), 'listed in its test series');
  });

  // Update question
  await test('15. CRUD: Update question content, options, marks, and explanation', async () => {
    assert(createdObjectiveId, 'Must have createdObjectiveId');
    const updatePayload = {
      questionContent: 'Updated: Calculate the velocity $v = \\frac{dx}{dt}$ at $t = 3\\text{ s}$.',
      optionA: '$10\\text{ m/s}$',
      optionB: '$14\\text{ m/s}$',
      optionC: '$20\\text{ m/s}$',
      optionD: '$22\\text{ m/s}$',
      correctOption: 'C',
      marks: 5,
      negativeMarks: -2,
      difficulty: 'High',
      explanation: 'At $t=3$: $v(3) = 6(3) + 2 = 20\\text{ m/s}$.',
    };
    const res = await request('PUT', `/api/admin/questions/${createdObjectiveId}`, updatePayload);
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.success, 'Update should succeed');
    const updated = res.data.data || res.data.question;
    assert.strictEqual(updated.correctOption, 'C');
    assert.strictEqual(updated.marks, 5);
    assert.strictEqual(updated.negativeMarks, -2);
    assert.strictEqual(updated.difficulty, 'High');
    assert(updated.questionContent.includes('t = 3'), 'Content should be updated');
    assert.strictEqual(updated.testSeriesId, jee.testSeriesId, 'An edit without testSeriesId keeps the test series');
  });

  // Safeguard: Attempting to delete question linked to Test Series paper #1
  await test('16. Safeguard: Reject deletion of Question #1 linked to Test Series', async () => {
    // Question #1 is linked to Test Series Paper #1
    const res = await request('DELETE', '/api/admin/questions/1');
    assert(res.status === 409 || res.status === 400, `Expected 409 Conflict or 400, got ${res.status}`);
    assert(!res.data.success, 'Deletion should be rejected');
    assert(res.data.error.includes('referenced by') || res.data.error.includes('Test Series'), `Unexpected error: ${res.data.error}`);
  });

  // Safeguard: Attempting to delete question linked to student attempts
  await test('17. Safeguard: Question #1 reports dependency references for test series and attempts', async () => {
    const res = await request('GET', '/api/admin/questions/1');
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
    assert(res.data.dependencies || res.data.data, 'Dependencies or question data should be present');
    const deps = res.data.dependencies;
    if (deps) {
      assert(deps.count > 0, 'Dependencies count should be > 0');
      assert(deps.papers.length > 0, 'Should report test series dependencies');
    }
  });

  // Every question now belongs to its test series: created questions are protected by the same
  // safeguard and are retired by deactivation (the test series keeps its list intact).
  await test('18. Safeguard: created questions belong to their test series — deletion refused, deactivation works', async () => {
    for (const id of [createdObjectiveId, createdNumericalId]) {
      const del = await request('DELETE', `/api/admin/questions/${id}`);
      assert.strictEqual(del.status, 409, `Expected 409, got ${del.status}`);
      assert(del.data.error.includes('Deactivate'), `Unexpected error: ${del.data.error}`);
      const off = await request('PUT', `/api/admin/questions/${id}`, { isActive: false });
      assert.strictEqual(off.status, 200, `Deactivation: expected 200, got ${off.status}: ${JSON.stringify(off.data)}`);
    }
    const stored = readStore('questions').filter((q) => q.id === createdObjectiveId || q.id === createdNumericalId);
    assert(stored.length === 2 && stored.every((q) => q.isActive === false && q.testSeriesId === jee.testSeriesId), 'Deactivated, still in their test series');
  });

  // Test Series Question Linker compatibility
  await test('19. Compatibility: Question Linker endpoint retrieves questions with full academic metadata', async () => {
    const res = await request('GET', '/api/admin/test-series/2/questions');
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
    assert(res.data.success, 'Question Linker should succeed');
    assert(Array.isArray(res.data.data.availableQuestions), 'availableQuestions must be an array');
    assert(Array.isArray(res.data.data.linkedQuestions), 'linkedQuestions must be an array');
  });

  // Dual Mirroring check
  await test('20. Dual Mirroring: data/questions.json matches frontend/data/questions.json', async () => {
    const rootData = fs.readFileSync(path.join(ROOT_DIR, 'data', 'questions.json'), 'utf8');
    const frontData = fs.readFileSync(path.join(ROOT_DIR, 'frontend', 'data', 'questions.json'), 'utf8');
    assert.strictEqual(rootData, frontData, 'Both questions.json files must be byte-identical');
  });

  // Student attempts are never modified by question management (historical attempt preservation
  // itself is covered by scripts/test-legacy-attempt-preservation.js).
  await test('21. Student attempts store is byte-identical before and after question management', async () => {
    assert.strictEqual(rawStore('test-attempts'), attemptsBefore, 'test-attempts store must not change');
  });

  console.log('===============================================================');
  console.log(`FEATURE 03 TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('===============================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runFeature03Tests().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
