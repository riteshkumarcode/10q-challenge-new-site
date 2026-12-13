/**
 * Feature 06: Test Series & Question Linker Test Suite
 * Comprehensive automated QA for assessment configuration, question linking,
 * academic hierarchy filtering, optimistic concurrency, and attempt preservation.
 *
 * Course -> Test Series -> Questions: a test series needs a course, starts empty (Draft), and
 * receives its questions from Question Management (question.testSeriesId); the linker then
 * reorders them and sets the marking scheme.
 *
 * Runs ONLY against a registered isolated environment (never the repository's data directory):
 *   node scripts/prepare-http-suite-env.js --target <dir outside the repo>
 *   DATA_STORE_DIR=<dir>/data node scripts/migrate-question-test-series.js --operator <name> --confirm
 *   ISOLATED_ENV_ROOT=<dir> ISOLATED_PORT=<port> node scripts/start-isolated-server.js
 *   ISOLATED_ENV_ROOT=<dir> ISOLATED_PORT=<port> node scripts/test-test-series-feature06.js
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_ROOT = process.env.ISOLATED_ENV_ROOT && fs.realpathSync.native(path.resolve(process.env.ISOLATED_ENV_ROOT));
if (!ENV_ROOT) { console.error('[GUARD] ISOLATED_ENV_ROOT (a registered isolated environment) is required.'); process.exit(2); }
{
  const rel = path.relative(ROOT_DIR, ENV_ROOT);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error('[GUARD] the environment must be outside the repository'); process.exit(2); }
  const marker = JSON.parse(fs.readFileSync(path.join(ENV_ROOT, 'ISOLATED_HTTP_SUITE_ENV.json'), 'utf8'));
  if (marker.purpose !== 'isolated-http-suites') { console.error('[GUARD] not a registered isolated environment'); process.exit(2); }
}
process.env.TEST_CREDENTIALS_FILE = process.env.TEST_CREDENTIALS_FILE || path.join(ENV_ROOT, 'OPERATOR_CREDENTIALS_DO_NOT_COMMIT.json');
const PORT = process.env.ISOLATED_PORT || process.env.PORT || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords
const storePath = (name) => [path.join(ENV_ROOT, 'data', 'data', `${name}.json`), path.join(ENV_ROOT, 'data', `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const p = storePath(name); return p ? JSON.parse(fs.readFileSync(p, 'utf8')) : []; };
const ATTEMPTS_FILE = storePath('test-attempts');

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

async function loginAs(email, password) {
  const res = await request('POST', '/api/auth/login', { email, password }, { Origin: BASE_URL });
  assert.strictEqual(res.status, 200, `Login for ${email} must succeed (got ${res.status})`);
  const cookie = getCookieHeader(res);
  // The session's CSRF token (cookie names differ per environment; the API is authoritative).
  const csrfRes = await request('GET', '/api/auth/csrf', null, { Cookie: cookie });
  const csrf = (csrfRes.data && csrfRes.data.csrfToken) || getCsrfFromProbe(res);
  assert(csrf, 'Must obtain a CSRF token');
  return { Cookie: cookie, 'X-CSRF-Token': csrf, Origin: BASE_URL };
}

async function runTestSuite() {
  console.log('========================================================================');
  console.log('  10Q CHALLENGE LMS — FEATURE 06: TEST SERIES & QUESTION LINKER QA SUITE');
  console.log(`  Isolated environment: ${ENV_ROOT} (port ${PORT})`);
  console.log('========================================================================\n');

  // Phase 0: Baseline Attempts Snapshot (this environment's own attempts store)
  console.log('--- Phase 0: Baseline Snapshot of Student Attempts ---');
  let baselineAttemptsHash = null;
  let attemptedPaperId = null;
  try {
    assert(ATTEMPTS_FILE, 'Environment test-attempts store must exist');
    baselineAttemptsHash = computeFileHash(ATTEMPTS_FILE);
    const attempts = JSON.parse(fs.readFileSync(ATTEMPTS_FILE, 'utf8'));
    attemptedPaperId = attempts.length ? Number(attempts[0].paperId) : null;
    pass(`Baseline attempts SHA-256 recorded (${baselineAttemptsHash.slice(0, 16)}..., ${attempts.length} attempt(s))`);
  } catch (err) {
    fail('Phase 0 baseline snapshot', err);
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

    studentHeaders = await loginAs(TEST_CREDS.designatedStudent.email, TEST_CREDS.designatedStudent.password);
    pass('Student login succeeded');

    const studentAdminAccess = await request('GET', '/api/admin/test-series', null, studentHeaders);
    assert.strictEqual(studentAdminAccess.status, 403, 'Student access to admin test series must be 403 Forbidden');
    pass('Student blocked from admin test series endpoint (403)');

    adminHeaders = await loginAs(TEST_CREDS.admin.email, TEST_CREDS.admin.password);
    pass('Admin login succeeded & session obtained');
  } catch (err) {
    fail('Phase 1 Security & RBAC', err);
  }

  // Phase 2: Test Series Master CRUD Operations
  console.log('\n--- Phase 2: Test Series Master CRUD Operations ---');
  let createdPaperId = null;
  const TITLE = `Automated Feature 06 Mock Test ${Date.now()}`;
  try {
    const listRes = await request('GET', '/api/admin/test-series', null, adminHeaders);
    assert.strictEqual(listRes.status, 200, 'GET /api/admin/test-series must return 200');
    assert(listRes.data.success && Array.isArray(listRes.data.data), 'List must be an array');
    pass(`GET /api/admin/test-series returned ${listRes.data.count} test papers`);

    const filterBitsat = await request('GET', '/api/admin/test-series?exam=BITSAT', null, adminHeaders);
    assert.strictEqual(filterBitsat.status, 200);
    assert(filterBitsat.data.data.every((t) => t.examTag.toLowerCase() === 'bitsat'), 'All tests must be BITSAT');
    pass('Filtering by exam tag (?exam=BITSAT) succeeded');

    const searchRes = await request('GET', '/api/admin/test-series?search=Predictive', null, adminHeaders);
    assert.strictEqual(searchRes.status, 200);
    assert(searchRes.data.data.length >= 1, 'Search for Predictive should return test');
    pass('Search mock tests (?search=Predictive) succeeded');

    const base = { title: TITLE, examTag: 'JEE', targetYear: 2026, durationMinutes: 180, courseId: 2 };

    const emptyTitleRes = await request('POST', '/api/admin/test-series', { ...base, title: '' }, adminHeaders);
    assert.strictEqual(emptyTitleRes.status, 400);
    pass('Validation: Reject creation with empty title (400)');

    const badDurationRes = await request('POST', '/api/admin/test-series', { ...base, durationMinutes: -5, status: 'Draft' }, adminHeaders);
    assert.strictEqual(badDurationRes.status, 400);
    pass('Validation: Reject creation with non-positive duration (400)');

    // Final LMS rule: a series without a course is an Independent series (sold on its own), so it
    // needs its own price before it can be published; an unknown course is still refused.
    const unknownCourseRes = await request('POST', '/api/admin/test-series', { ...base, courseId: 999999, status: 'Draft' }, adminHeaders);
    assert.strictEqual(unknownCourseRes.status, 400, `An unknown course must be refused (got ${unknownCourseRes.status})`);
    const noPriceIndependentRes = await request('POST', '/api/admin/test-series', { ...base, courseId: undefined, status: 'Published', price: 0 }, adminHeaders);
    assert.strictEqual(noPriceIndependentRes.status, 400, `An independent series cannot be published without a price (got ${noPriceIndependentRes.status})`);
    pass('Validation: Reject an unknown Course, and an Independent series published without a price (400)');

    const withQuestionsRes = await request('POST', '/api/admin/test-series', { ...base, status: 'Draft', questionIds: [1, 2, 3] }, adminHeaders);
    assert.strictEqual(withQuestionsRes.status, 400, 'Questions must not be attached at creation');
    assert(/Question Management/.test(withQuestionsRes.data.error || ''), 'Error must point at Question Management');
    pass('Validation: Reject linking questions at creation — they join from Question Management (400)');

    const zeroQPublishedRes = await request('POST', '/api/admin/test-series', { ...base, status: 'Published', questionIds: [] }, adminHeaders);
    assert.strictEqual(zeroQPublishedRes.status, 400);
    pass('Validation: Reject publishing test paper with zero linked questions (400)');

    const seriesBefore = readStore('test-series').length;
    const createDraftRes = await request('POST', '/api/admin/test-series', {
      ...base,
      description: 'Temporary mock test for Feature 06 automated test verification.',
      price: 299,
      status: 'Draft',
      instructions: ['Read questions carefully.', 'Calculators are allowed for numerical questions.'],
    }, adminHeaders);
    assert.strictEqual(createDraftRes.status, 201, `POST /api/admin/test-series must return 201 Created (got ${createDraftRes.status}: ${JSON.stringify(createDraftRes.data)})`);
    createdPaperId = createDraftRes.data.data.id;
    assert(createdPaperId, 'Created paper must have an ID');
    assert.strictEqual(createDraftRes.data.data.status, 'Draft');
    assert.strictEqual(Number(createDraftRes.data.data.courseId), 2);
    assert.strictEqual(readStore('test-series').length, seriesBefore + 1, 'Exactly one series added');
    pass(`Created new test paper #${createdPaperId} in Draft status under course #2`);

    const getCreatedRes = await request('GET', `/api/admin/test-series/${createdPaperId}`, null, adminHeaders);
    assert.strictEqual(getCreatedRes.status, 200);
    assert.strictEqual(getCreatedRes.data.data.title, TITLE);
    pass(`GET /api/admin/test-series/${createdPaperId} retrieved created paper`);

    const updateRes = await request('PUT', `/api/admin/test-series/${createdPaperId}`, {
      price: 349,
      description: 'Updated description for automated test.',
    }, adminHeaders);
    assert.strictEqual(updateRes.status, 200, `Update must succeed (got ${updateRes.status}: ${JSON.stringify(updateRes.data)})`);
    assert.strictEqual(updateRes.data.data.price, 349);
    assert.strictEqual(updateRes.data.data.description, 'Updated description for automated test.');
    pass('PUT /api/admin/test-series/[id] updated paper metadata');

    if (attemptedPaperId) {
      const deleteAttemptedRes = await request('DELETE', `/api/admin/test-series/${attemptedPaperId}`, null, adminHeaders);
      assert.strictEqual(deleteAttemptedRes.status, 400, 'Deleting paper with attempts must return 400');
      assert(deleteAttemptedRes.data.error.includes('referenced by'), 'Error must mention student attempts');
      pass(`Attempt Protection: Rejects deleting Paper #${attemptedPaperId} referenced by student attempts (400)`);
    }
  } catch (err) {
    fail('Phase 2 CRUD Operations', err);
  }

  // Phase 3: Questions join from Question Management; linker reorders; concurrency
  console.log('\n--- Phase 3: Question Linking, Reordering & Concurrency ---');
  let newQuestionIds = [];
  try {
    assert(createdPaperId, 'Must have created paper ID');

    const linkerRes = await request('GET', `/api/admin/test-series/${createdPaperId}/questions`, null, adminHeaders);
    assert.strictEqual(linkerRes.status, 200);
    const linkerData = linkerRes.data.data;
    for (const k of ['linkedQuestions', 'availableQuestions', 'subjects', 'chapters', 'courses', 'topics']) {
      assert(Array.isArray(linkerData[k]), `${k} must be an array`);
    }
    assert.strictEqual(linkerData.linkedQuestions.length, 0, 'A new series starts empty');
    assert(linkerData.availableQuestions.every((q) => !q.testSeriesId), 'Available questions belong to no test series');
    pass('GET Question Linker returned complete academic hierarchy; new series is empty');

    const subFilter = await request('GET', `/api/admin/test-series/${createdPaperId}/questions?subjectId=1`, null, adminHeaders);
    assert.strictEqual(subFilter.status, 200);
    assert(subFilter.data.data.availableQuestions.every((q) => Number(q.subjectId) === 1));
    pass('Linker query filter by subject (?subjectId=1) verified');

    const numFilter = await request('GET', `/api/admin/test-series/${createdPaperId}/questions?type=numerical`, null, adminHeaders);
    assert.strictEqual(numFilter.status, 200);
    assert(numFilter.data.data.availableQuestions.every((q) => q.questionType === 'numerical'));
    pass('Linker query filter by type (?type=numerical) verified');

    // Taking another series' questions through the linker is refused.
    const foreign = readStore('test-series').find((t) => Number(t.id) !== createdPaperId && (t.questionIds || []).length > 0);
    const stealRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, { questionIds: foreign.questionIds.slice(0, 2) }, adminHeaders);
    assert.strictEqual(stealRes.status, 400, 'Questions of another series must not be linked here');
    assert(/belongs to test series/.test(stealRes.data.error || ''));
    pass(`Linker refuses questions that belong to series #${foreign.id} (400)`);

    // Add 3 questions from Question Management, using a course-2 subject / chapter / topic.
    const chapters = readStore('chapters');
    const courseSubjects = readStore('course-subjects');
    const jeeTopic = readStore('topics').find((tp) => {
      const ch = chapters.find((c) => Number(c.id) === Number(tp.chapterId));
      return ch && Number(ch.courseId) === 2 && courseSubjects.some((x) => Number(x.courseId) === 2 && Number(x.subjectId) === Number(ch.subjectId));
    });
    const jeeChapter = jeeTopic && chapters.find((c) => Number(c.id) === Number(jeeTopic.chapterId));
    assert(jeeChapter, 'A course-2 chapter and topic must exist');
    const template = { subjectId: Number(jeeChapter.subjectId), chapterId: Number(jeeChapter.id), topicId: Number(jeeTopic.id) };
    for (let i = 1; i <= 3; i++) {
      const qRes = await request('POST', '/api/admin/questions', {
        questionType: 'objective',
        testSeriesId: createdPaperId,
        subjectId: template.subjectId,
        chapterId: template.chapterId,
        ...(template.topicId ? { topicId: template.topicId } : {}),
        questionContent: `Feature 06 linker question ${i}: what is $${i} + ${i}$?`,
        optionA: `${2 * i}`, optionB: `${2 * i + 1}`, optionC: `${2 * i + 2}`, optionD: `${2 * i + 3}`,
        correctOption: 'A',
        marks: 4,
        negativeMarks: -1,
        difficulty: 'Low',
        isActive: true,
      }, adminHeaders);
      assert.strictEqual(qRes.status, 201, `Question creation must succeed (got ${qRes.status}: ${JSON.stringify(qRes.data)})`);
      newQuestionIds.push(Number((qRes.data.data || qRes.data.question).id));
    }
    const paperNow = readStore('test-series').find((t) => Number(t.id) === createdPaperId);
    assert.deepStrictEqual(paperNow.questionIds.map(Number), newQuestionIds, 'Questions joined the series in creation order');
    pass(`Question Management added questions [${newQuestionIds.join(', ')}] to series #${createdPaperId}`);

    const v1 = (await request('GET', `/api/admin/test-series/${createdPaperId}/questions`, null, adminHeaders)).data.data.paper.version;
    const markRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, {
      questionIds: newQuestionIds,
      markingScheme: { positiveMarks: 3, negativeMarks: 1 },
      expectedVersion: v1,
    }, adminHeaders);
    assert.strictEqual(markRes.status, 200, `Marking update must succeed (got ${markRes.status}: ${JSON.stringify(markRes.data)})`);
    assert.strictEqual(markRes.data.data.testSeries.totalQuestions, 3);
    assert.strictEqual(markRes.data.data.testSeries.totalMarks, 9);
    pass('Marking scheme positiveMarks=3 on 3 questions => totalMarks=9');

    const reordered = [newQuestionIds[2], newQuestionIds[0], newQuestionIds[1]];
    const reorderRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, {
      questionIds: reordered,
      expectedVersion: markRes.data.data.testSeries.version,
    }, adminHeaders);
    assert.strictEqual(reorderRes.status, 200);
    const verifyReorder = await request('GET', `/api/admin/test-series/${createdPaperId}/questions`, null, adminHeaders);
    assert.deepStrictEqual(verifyReorder.data.data.linkedQuestions.map((q) => q.id), reordered, 'Reordered question order must be preserved');
    pass(`Question reordering [${reordered.join(', ')}] verified and persisted`);

    const conflictRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, { questionIds: newQuestionIds, expectedVersion: v1 }, adminHeaders);
    assert.strictEqual(conflictRes.status, 409, 'Expected 409 Conflict on stale version');
    pass('Optimistic Concurrency: Stale expectedVersion rejected with 409 Conflict');

    const latestVersion = verifyReorder.data.data.paper.version;
    const invalidQRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, { questionIds: [...reordered, 999999], expectedVersion: latestVersion }, adminHeaders);
    assert.strictEqual(invalidQRes.status, 400);
    assert(invalidQRes.data.error.includes('non-existent question IDs'));
    pass('Validation: Reject linking non-existent question ID [999999] (400)');

    const dropRes = await request('PUT', `/api/admin/test-series/${createdPaperId}/questions`, { questionIds: reordered.slice(1), expectedVersion: latestVersion }, adminHeaders);
    assert.strictEqual(dropRes.status, 400, 'Dropping a question from its series must be refused');
    pass('Linker refuses removing a question from its only test series (400)');

    const publishRes = await request('PUT', `/api/admin/test-series/${createdPaperId}`, { status: 'Published' }, adminHeaders);
    assert.strictEqual(publishRes.status, 200, `Publish must succeed (got ${publishRes.status}: ${JSON.stringify(publishRes.data)})`);
    assert.strictEqual(publishRes.data.data.status, 'Published');
    pass('Paper successfully updated to Published status');
  } catch (err) {
    fail('Phase 3 Question Linker', err);
  }

  // Phase 4: Student Discovery API & Security Sanitization
  console.log('\n--- Phase 4: Student Discovery API & Security Sanitization ---');
  try {
    const studentListRes = await request('GET', '/api/student/tests', null, studentHeaders);
    assert.strictEqual(studentListRes.status, 200);
    assert(studentListRes.data.data.some((t) => t.id === createdPaperId), 'Newly published paper must appear in student test list');
    pass('Student can discover published mock tests (/api/student/tests)');

    const studentPaperRes = await request('GET', `/api/student/tests/${createdPaperId}`, null, studentHeaders);
    assert.strictEqual(studentPaperRes.status, 200);
    const paperDetail = studentPaperRes.data.data;
    assert.strictEqual(paperDetail.id, createdPaperId);
    assert.strictEqual(paperDetail.title, TITLE);
    const body = JSON.stringify(studentPaperRes.data);
    assert.strictEqual(paperDetail.correctOption, undefined);
    assert.strictEqual(paperDetail.explanation, undefined);
    assert.strictEqual(paperDetail.questionSnapshots, undefined);
    assert(!body.includes('"correctOption"'), 'No answer keys anywhere in the student payload');
    pass('Student paper details fetched without answer keys, correct options, or explanations');
  } catch (err) {
    fail('Phase 4 Student Discovery & Security', err);
  }

  // Phase 5: Cleanup & Attempt Protection
  console.log('\n--- Phase 5: Cleanup & Attempt Protection Verification ---');
  try {
    if (createdPaperId) {
      const deleteRes = await request('DELETE', `/api/admin/test-series/${createdPaperId}`, null, adminHeaders);
      assert.strictEqual(deleteRes.status, 400, 'A series that still owns questions must not be deleted');
      assert(/still has \d+ question/.test(deleteRes.data.error || ''), deleteRes.data.error);
      pass(`Deleting series #${createdPaperId} that owns questions is refused (400)`);

      for (const qid of newQuestionIds) {
        const d = await request('PUT', `/api/admin/questions/${qid}`, { isActive: false }, adminHeaders);
        assert.strictEqual(d.status, 200, `Deactivate question #${qid}`);
      }
      const archiveRes = await request('PUT', `/api/admin/test-series/${createdPaperId}`, { status: 'Archived' }, adminHeaders);
      assert.strictEqual(archiveRes.status, 200, `Archive must succeed (got ${archiveRes.status}: ${JSON.stringify(archiveRes.data)})`);
      const afterList = await request('GET', '/api/student/tests', null, studentHeaders);
      assert(!afterList.data.data.some((t) => t.id === createdPaperId), 'Archived paper is hidden from students');
      pass(`Temporary series #${createdPaperId} archived and its questions deactivated (hidden from students)`);
    }

    assert.strictEqual(computeFileHash(ATTEMPTS_FILE), baselineAttemptsHash, 'Attempts store must be byte-identical');
    pass('Final attempts store SHA-256 identical to the baseline');
  } catch (err) {
    fail('Phase 5 Cleanup & Protection', err);
  }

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
