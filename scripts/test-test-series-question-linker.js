// ==============================================================================
// 10Q CHALLENGE LMS — STAGE 3.5 QA TEST SUITE
// Test Series Question Linker: API, filters, one-series-per-question rules,
// concurrency, audit log and attempt preservation.
//
// Relationship rules verified (each question belongs to exactly one test series):
//   - the linker reorders a paper's own questions and may adopt unassigned ones;
//   - it refuses to drop a question from its paper (move it in Question Management instead);
//   - it refuses to take a question that belongs to another test series;
//   - "available" questions are only those that belong to no test series.
//
// Runs ONLY against a registered isolated environment (never the repository's data directory):
//   node scripts/prepare-http-suite-env.js --target <dir outside the repo>
//   DATA_STORE_DIR=<dir>/data node scripts/migrate-question-test-series.js --operator <name> --confirm
//   ISOLATED_ENV_ROOT=<dir> ISOLATED_PORT=<port> node scripts/start-isolated-server.js
//   ISOLATED_ENV_ROOT=<dir> ISOLATED_PORT=<port> node scripts/test-test-series-question-linker.js
// ==============================================================================

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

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
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords
const CREDS_ADMIN = { email: TEST_CREDS.admin.email, password: TEST_CREDS.admin.password };

const PORT = process.env.ISOLATED_PORT || process.env.PORT || 3012;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const PAPER_ID = Number(process.env.LINKER_PAPER_ID || 2);

const storePath = (name) => [path.join(ENV_ROOT, 'data', 'data', `${name}.json`), path.join(ENV_ROOT, 'data', `${name}.json`)].find((p) => fs.existsSync(p));
const readStore = (name) => { const p = storePath(name); return p ? JSON.parse(fs.readFileSync(p, 'utf8')) : []; };
const hashStore = (name) => { const p = storePath(name); return p ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : 'missing'; };
function authDbPath() {
  const dir = path.join(ENV_ROOT, 'database');
  const f = fs.existsSync(dir) && fs.readdirSync(dir).find((n) => n.endsWith('.db'));
  return f ? path.join(dir, f) : null;
}

function httpProbe(urlStr, options = {}) {
  return new Promise((resolve) => {
    const parsed = new URL(urlStr);
    const req = http.request(
      { hostname: parsed.hostname, port: parsed.port, path: parsed.pathname + parsed.search, method: options.method || 'GET', headers: options.headers || {} },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, json, text, headers: res.headers });
        });
      }
    );
    req.on('error', (error) => resolve({ status: 0, error, json: null, text: '', headers: {} }));
    if (options.body) req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    req.end();
  });
}

function getCookieHeader(probeRes) {
  const raw = probeRes.headers['set-cookie'];
  if (!raw) return '';
  return Array.isArray(raw) ? raw.map((c) => c.split(';')[0]).join('; ') : raw.split(';')[0];
}

async function runQuestionLinkerTests() {
  console.log('================================================================');
  console.log('10Q CHALLENGE LMS — STAGE 3.5 QUESTION LINKER QA SUITE');
  console.log(`Isolated environment: ${ENV_ROOT} (port ${PORT}, paper #${PAPER_ID})`);
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;
  function assert(condition, message, details = '') {
    if (condition) { console.log(`  ✓ PASS: ${message}`); passed++; }
    else { console.error(`  ✗ FAIL: ${message} ${details ? '(' + details + ')' : ''}`); failed++; }
  }
  const linkerUrl = (q = '') => `${BASE_URL}/api/admin/test-series/${PAPER_ID}/questions${q}`;

  // --- Phase 0: baselines ---
  console.log('--- Phase 0: Baseline Snapshots ---');
  const initialAttemptsHash = hashStore('test-attempts');
  assert(initialAttemptsHash !== 'missing', 'environment test-attempts store exists');
  const seriesBefore = readStore('test-series');
  const paperBefore = seriesBefore.find((t) => Number(t.id) === PAPER_ID);
  assert(paperBefore && (paperBefore.questionIds || []).length >= 3, `Paper #${PAPER_ID} exists with >= 3 questions`);
  const otherSeries = seriesBefore.find((t) => Number(t.id) !== PAPER_ID && (t.questionIds || []).length > 0);
  assert(!!otherSeries, 'Another test series with questions exists (for the cross-series rule)');
  const originalIds = (paperBefore?.questionIds || []).map(Number);
  const originalMarking = paperBefore?.markingScheme || { positiveMarks: 3, negativeMarks: 1 };

  const ready = await httpProbe(`${BASE_URL}/api/auth/me`);
  assert(ready.status === 401 || ready.status === 200, `Isolated server is listening on port ${PORT} (${ready.status})`);
  if (!(ready.status === 401 || ready.status === 200)) { console.error('Start the isolated server first.'); process.exit(1); }

  // --- Phase 1: security ---
  console.log('\n--- Phase 1: Security & Access Control ---');
  const unauthGet = await httpProbe(linkerUrl());
  assert(unauthGet.status === 401 || unauthGet.status === 403, `Unauthenticated GET is blocked (${unauthGet.status})`);
  const unauthPut = await httpProbe(linkerUrl(), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: { questionIds: originalIds } });
  assert(unauthPut.status === 401 || unauthPut.status === 403, `Unauthenticated PUT is blocked (${unauthPut.status})`);

  // --- Phase 2: admin login ---
  console.log('\n--- Phase 2: Administrator Login ---');
  const loginProbe = await httpProbe(`${BASE_URL}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE_URL }, body: CREDS_ADMIN });
  assert(loginProbe.status === 200, `Admin login succeeded (${loginProbe.status})`);
  const adminCookies = getCookieHeader(loginProbe);
  const csrfRes = await httpProbe(`${BASE_URL}/api/auth/csrf`, { headers: { Cookie: adminCookies } });
  const csrfToken = csrfRes.json && csrfRes.json.csrfToken;
  assert(!!adminCookies, 'Admin auth cookies obtained');
  assert(!!csrfToken, 'Admin CSRF token obtained');
  const authHeaders = { Cookie: adminCookies, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json', Origin: BASE_URL };

  // --- Phase 3: GET ---
  console.log('\n--- Phase 3: GET Question Linker API & Metadata ---');
  const getRes = await httpProbe(linkerUrl(), { headers: authHeaders });
  assert(getRes.status === 200, `GET returned 200 OK (${getRes.status})`);
  const data = getRes.json && getRes.json.data;
  assert(data && data.paper && data.paper.id === PAPER_ID, `Paper metadata matches ID ${PAPER_ID} (${data?.paper?.title})`);
  assert(data && Number(data.paper.courseId) === Number(paperBefore?.courseId), `Paper course is reported (course #${data?.paper?.courseId})`);
  assert(data && data.paper.markingScheme !== undefined, 'Paper has markingScheme defined');
  assert(data && JSON.stringify(data.linkedQuestions.map((q) => q.id)) === JSON.stringify(originalIds), `linkedQuestions follow the paper order [${originalIds.join(', ')}]`);
  assert(data && data.linkedQuestions.every((q) => Number(q.testSeriesId) === PAPER_ID), 'Every linked question belongs to this paper (question.testSeriesId)');
  assert(data && Array.isArray(data.availableQuestions) && data.availableQuestions.every((q) => !q.testSeriesId), `availableQuestions only lists questions without a test series (${data?.availableQuestions?.length})`);
  assert(data && Array.isArray(data.subjects) && data.subjects.length > 0, `Active subjects list returned (${data?.subjects?.length})`);
  assert(data && Array.isArray(data.chapters) && data.chapters.length > 0, `Active chapters list returned (${data?.chapters?.length})`);
  assert(data && data.metrics && data.metrics.totalQuestions === data.linkedQuestions.length, 'Metrics totalQuestions matches linked questions count');

  if (data && data.subjects.length > 0) {
    const sub = data.subjects[0];
    const f = await httpProbe(linkerUrl(`?subjectId=${sub.id}`), { headers: authHeaders });
    assert(f.status === 200 && f.json.data.availableQuestions.every((q) => Number(q.subjectId) === Number(sub.id)), `?subjectId=${sub.id} filter returns only that subject`);
  }
  const typeRes = await httpProbe(linkerUrl('?type=numerical'), { headers: authHeaders });
  assert(typeRes.status === 200 && typeRes.json.data.availableQuestions.every((q) => q.questionType === 'numerical'), '?type=numerical filter returns only numerical questions');

  // --- Phase 4: PUT rules ---
  console.log('\n--- Phase 4: PUT Linking Rules, Reordering & Concurrency ---');
  const questionsHashBefore = hashStore('questions');

  const invalidPut = await httpProbe(linkerUrl(), { method: 'PUT', headers: authHeaders, body: { questionIds: [...originalIds, 999999] } });
  assert(invalidPut.status === 400, `Reject non-existent question ID with 400 (${invalidPut.status})`);

  const conflictPut = await httpProbe(linkerUrl(), { method: 'PUT', headers: authHeaders, body: { questionIds: originalIds, expectedVersion: 999 } });
  assert(conflictPut.status === 409, `Reject version mismatch with 409 Conflict (${conflictPut.status})`);

  const removePut = await httpProbe(linkerUrl(), { method: 'PUT', headers: authHeaders, body: { questionIds: originalIds.slice(1) } });
  assert(removePut.status === 400 && /must belong to a test series/i.test(removePut.json?.error || ''), `Refuse dropping a question from its paper (400: ${removePut.json?.error})`);

  const foreignId = Number(otherSeries.questionIds[0]);
  const adoptPut = await httpProbe(linkerUrl(), { method: 'PUT', headers: authHeaders, body: { questionIds: [...originalIds, foreignId] } });
  assert(adoptPut.status === 400 && /belongs to test series/i.test(adoptPut.json?.error || ''), `Refuse taking question #${foreignId} from series #${otherSeries.id} (400: ${adoptPut.json?.error})`);

  assert(hashStore('questions') === questionsHashBefore, 'Refused requests left the questions store byte-identical');
  const afterRefusals = readStore('test-series').find((t) => Number(t.id) === PAPER_ID);
  assert(JSON.stringify((afterRefusals.questionIds || []).map(Number)) === JSON.stringify(originalIds), 'Refused requests left the paper question list unchanged');

  const currentVer = afterRefusals.version || 1;
  const reorderedIds = [...originalIds].reverse();
  const updateRes = await httpProbe(linkerUrl(), { method: 'PUT', headers: authHeaders, body: { questionIds: reorderedIds, markingScheme: { positiveMarks: 4, negativeMarks: 1 }, expectedVersion: currentVer } });
  assert(updateRes.status === 200 && updateRes.json?.success === true, `Reorder + marking update saved (${updateRes.status})`);
  assert(JSON.stringify(updateRes.json?.data?.testSeries?.questionIds) === JSON.stringify(reorderedIds), `Saved order is [${reorderedIds.join(', ')}]`);
  assert(updateRes.json?.data?.testSeries?.totalMarks === reorderedIds.length * 4, `Recalculated total marks ${updateRes.json?.data?.testSeries?.totalMarks} (expected ${reorderedIds.length * 4})`);

  const verifyGet = await httpProbe(linkerUrl(), { headers: authHeaders });
  assert(JSON.stringify(verifyGet.json.data.linkedQuestions.map((q) => q.id)) === JSON.stringify(reorderedIds), 'GET confirms the persisted order');
  const qs = readStore('questions');
  assert(originalIds.every((id) => Number(qs.find((q) => Number(q.id) === id)?.testSeriesId) === PAPER_ID), 'Reordering kept every question in this test series');

  const restoreRes = await httpProbe(linkerUrl(), { method: 'PUT', headers: authHeaders, body: { questionIds: originalIds, markingScheme: { positiveMarks: originalMarking.positiveMarks, negativeMarks: originalMarking.negativeMarks } } });
  assert(restoreRes.status === 200, `Paper #${PAPER_ID} restored to its original order and marking (${restoreRes.status})`);

  // --- Phase 5: audit log ---
  console.log('\n--- Phase 5: Admin Activity Audit Log Verification ---');
  const dbPath = authDbPath();
  assert(!!dbPath, 'Environment auth database found');
  if (dbPath) {
    const authDb = new DatabaseSync(dbPath, { readOnly: true });
    const logs = authDb.prepare("SELECT * FROM admin_activity_logs WHERE action = 'UPDATE_TEST_QUESTIONS' ORDER BY id DESC LIMIT 5").all();
    authDb.close();
    assert(logs.length > 0, `Found ${logs.length} UPDATE_TEST_QUESTIONS audit entries`);
    if (logs.length) assert(String(logs[0].entityId) === String(PAPER_ID), `Audit log recorded entity ID ${logs[0].entityId}`);
  }

  // --- Phase 6: attempts preserved ---
  console.log('\n--- Phase 6: Attempt Protection ---');
  assert(hashStore('test-attempts') === initialAttemptsHash, 'test-attempts store is byte-identical to the baseline');

  console.log('\n================================================================');
  console.log(`STAGE 3.5 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');
  if (failed > 0) process.exit(1);
}

runQuestionLinkerTests().catch((err) => {
  console.error('[FATAL ERROR IN TEST SUITE]', err);
  process.exit(1);
});
