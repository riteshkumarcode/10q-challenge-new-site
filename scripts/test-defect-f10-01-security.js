/**
 * 10Q CHALLENGE LMS — DEFECT-F10-01 AUTHORIZED SECURITY TEST SUITE
 * Complete Verification Matrix: ATT-01 through ATT-15
 * Cross-Student Attachment Security, Private Storage Isolation, Role-Based Access,
 * Fail-Closed Orphan Protection, Ambiguity Guards, and Path Traversal Prevention.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const { INVARIANTS, verifyProtectedAttemptsInvariant } = require('./lib/invariants');
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords
// Phase 4.8 (E-6): this suite registers users, promotes two of them in the auth database and writes probe
// files into attachment storage, so it runs ONLY against the isolated acceptance server (the same mandatory
// guard as the commerce / invoice suites: isolated mode, explicit PORT, isolated data store and cookie names,
// no development database path, and the server must prove it is the isolated server).
const TARGET_GUARD = require('./lib/http-suite-target-guard');
const CANONICAL_ATTEMPTS_HASH = INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH;
const ATTEMPTS_FILE = path.join(ROOT_DIR, 'data', 'test-attempts.json'); // read-only invariant check
// Phase 4.8 (E-6): no default. The previous fallback was the real database/10q_auth_dev.db.
const AUTH_DB_PATH = process.env.TEST_SQLITE_PATH || null;

/**
 * Phase 4.8 (E-6): the attachment directory OF THE SERVER UNDER TEST, resolved exactly as
 * frontend/lib/doubts/attachments.ts getDoubtAttachmentStorageDir() does when DATA_STORE_DIR is set.
 * The previous <repository>/storage/doubt_attachments is not where the isolated server looks, so the
 * orphan-file probes (ATT-10, ATT-11) never reached the code under test, and they wrote into the repository.
 */
function serverAttachmentDir() {
  const root = process.env.DATA_STORE_DIR;
  const candidates = [path.join(root, 'storage', 'doubt_attachments'), path.join(root, 'doubt_attachments')];
  return candidates.find((d) => fs.existsSync(d)) || candidates[0];
}

/** Phase 4.8 (E-6): removes the users this run registered, from the ISOLATED auth database only. */
function cleanupIsolatedUser(email) {
  if (!email || !AUTH_DB_PATH) return;
  try {
    const db = new DatabaseSync(AUTH_DB_PATH);
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (user && user.id) {
      db.prepare('DELETE FROM user_sessions WHERE userId = ?').run(user.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    }
    db.close();
  } catch (err) {
    console.error(`  (cleanup of a synthetic user failed: ${err.message})`);
  }
}

let testsPassed = 0;
let testsFailed = 0;
const testResults = [];

function pass(code, name, details = '') {
  testsPassed++;
  testResults.push({ code, name, status: 'PASS', details });
  console.log(`  ✓ PASS [${code}]: ${name}${details ? ` (${details})` : ''}`);
}

function fail(code, name, err) {
  testsFailed++;
  const msg = err ? (err.message || String(err)) : 'Assertion failed';
  testResults.push({ code, name, status: 'FAIL', error: msg });
  console.error(`  ✗ FAIL [${code}]: ${name}\n    ${msg}`);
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
          const rawString = buffer.toString('utf8');
          try {
            parsed = JSON.parse(rawString);
          } catch {
            parsed = rawString;
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            data: parsed,
            raw: rawString,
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

function getCookieHeader(response) {
  const setCookies = response.headers['set-cookie'];
  if (!setCookies || !Array.isArray(setCookies)) return '';
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

function getCsrfFromProbe(response) {
  const setCookies = response.headers['set-cookie'] || [];
  // Phase 4.8 (E-6): honours CSRF_COOKIE_NAME exactly as scripts/test-doubts-notes-feature10.js (Phase 4.4 §6).
  // The fixed pattern never matched the isolated server's 10q_csrf_token_isolated cookie, so every
  // state-changing request was sent without a CSRF token and was correctly refused (403).
  const name = (process.env.CSRF_COOKIE_NAME || '10q_csrf_token').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const c of setCookies) {
    const match = c.match(new RegExp(`^${name}=([^;]+)`));
    if (match) return decodeURIComponent(match[1]);
  }
  return '';
}

function createMultipart(boundary, fieldname, filename, contentType, buffer) {
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fieldname}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return Buffer.concat([head, buffer, tail]);
}

async function runSecuritySuite() {
  console.log('========================================================================');
  console.log(' 10Q CHALLENGE LMS — DEFECT-F10-01 TARGETED SECURITY TEST SUITE         ');
  console.log(' Verification Matrix: ATT-01 through ATT-15                             ');
  console.log('========================================================================\n');

  await TARGET_GUARD.assertIsolatedHttpTarget({ suite: 'test-defect-f10-01-security', baseUrl: BASE_URL });
  if (!AUTH_DB_PATH) {
    console.error('[GUARD] test-defect-f10-01-security: TEST_SQLITE_PATH (the isolated server auth database) is required.');
    process.exit(2);
  }

  let studentBEmail = null;
  let facultyEmail = null;
  let unassignedFacultyEmail = null;

  try {
  // Verify baseline attempts hash invariant before starting
  const preCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
  assert(preCheck.valid, `Baseline attempts invariant check failed: ${preCheck.error}`);

  // 1. Authenticate Student A
  const studentALogin = await request('POST', '/api/auth/login', {
    email: 'test.student@10qchallenge.in',
    password: TEST_CREDS.designatedStudent.password,
  });
  assert.strictEqual(studentALogin.status, 200, 'Student A login failed');
  const studentAHeaders = {
    Cookie: getCookieHeader(studentALogin),
    'X-CSRF-Token': getCsrfFromProbe(studentALogin),
  };
  const studentAUser = studentALogin.data.user;

  // 2. Authenticate Admin
  const adminLogin = await request('POST', '/api/auth/login', {
    email: TEST_CREDS.admin.email,
    password: TEST_CREDS.admin.password,
  });
  assert.strictEqual(adminLogin.status, 200, 'Admin login failed');
  const adminHeaders = {
    Cookie: getCookieHeader(adminLogin),
    'X-CSRF-Token': getCsrfFromProbe(adminLogin),
  };

  // 2b. Phase 4.8 (E-6): a VALID course for Student A (the designated test student), exactly as
  // scripts/test-doubts-notes-feature10.js Phase 1b. Doubts require active access to the course; the
  // hard-coded Course 1 is inactive in the approved catalogue and Student A was never enrolled in it, so the
  // setup doubt was correctly refused (403). The synthetic administrator grants complimentary access through
  // the real, audited correction API (idempotent). Student B and both faculty accounts get NO access.
  const catalogue = await request('GET', '/api/admin/courses', null, adminHeaders);
  assert.strictEqual(catalogue.status, 200, 'Admin course catalogue must load');
  const activeCourses = (catalogue.data.data || []).filter((c) => c.isActive !== false && String(c.status || '').toLowerCase() !== 'archived');
  assert(activeCourses.length > 0, 'The catalogue must contain at least one active course');
  const course = { id: activeCourses[0].id, title: activeCourses[0].title };
  assert(studentAUser && studentAUser.id, 'Student A identity must resolve');
  const grant = await request('POST', '/api/admin/enrollments/corrections', {
    action: 'COMPLIMENTARY_GRANT',
    userId: studentAUser.id,
    courseId: course.id,
    // Byte-identical to the doubts/notes suite request: the API treats the same idempotency key with a
    // different payload as a conflict (409), so the Feature 10 suites share ONE grant request (a replay).
    reason: 'Synthetic complimentary access for the Feature 10 doubts and notes suite',
    idempotencyKey: `f10grant-${studentAUser.id}-${course.id}-synthetic`,
  }, adminHeaders);
  assert([200, 201].includes(grant.status), `Complimentary grant must succeed (got ${grant.status}: ${grant.data && grant.data.error})`);

  // 3. Register and Authenticate Student B
  const randB = Date.now();
  studentBEmail = `sec.student.b.${randB}@10qchallenge.in`;
  const regB = await request('POST', '/api/auth/register', {
    fullName: 'Security Student B',
    email: studentBEmail,
    password: TEST_CREDS.runPassword,
  });
  assert([200, 201].includes(regB.status), 'Student B registration failed');

  const studentBLogin = await request('POST', '/api/auth/login', {
    email: studentBEmail,
    password: TEST_CREDS.runPassword,
  });
  assert.strictEqual(studentBLogin.status, 200, 'Student B login failed');
  const studentBHeaders = {
    Cookie: getCookieHeader(studentBLogin),
    'X-CSRF-Token': getCsrfFromProbe(studentBLogin),
  };

  // 4. Setup Faculty Accounts (Assigned vs Unassigned)
  const authDb = new DatabaseSync(AUTH_DB_PATH);
  facultyEmail = `faculty.assigned.${randB}@10qchallenge.in`;
  unassignedFacultyEmail = `faculty.unassigned.${randB}@10qchallenge.in`;

  await request('POST', '/api/auth/register', {
    fullName: 'Dr. Assigned Faculty',
    email: facultyEmail,
    password: TEST_CREDS.runPassword,
  });
  await request('POST', '/api/auth/register', {
    fullName: 'Dr. Unassigned Faculty',
    email: unassignedFacultyEmail,
    password: TEST_CREDS.runPassword,
  });

  // Promote users in SQLite database
  authDb.prepare("UPDATE users SET role = 'FACULTY' WHERE email IN (?, ?)").run(facultyEmail, unassignedFacultyEmail);

  const facultyLogin = await request('POST', '/api/auth/login', {
    email: facultyEmail,
    password: TEST_CREDS.runPassword,
  });
  assert.strictEqual(facultyLogin.status, 200, 'Assigned faculty login failed');
  const facultyHeaders = {
    Cookie: getCookieHeader(facultyLogin),
    'X-CSRF-Token': getCsrfFromProbe(facultyLogin),
  };
  const facultyUser = facultyLogin.data.user;

  const unassignedFacultyLogin = await request('POST', '/api/auth/login', {
    email: unassignedFacultyEmail,
    password: TEST_CREDS.runPassword,
  });
  assert.strictEqual(unassignedFacultyLogin.status, 200, 'Unassigned faculty login failed');
  const unassignedFacultyHeaders = {
    Cookie: getCookieHeader(unassignedFacultyLogin),
    'X-CSRF-Token': getCsrfFromProbe(unassignedFacultyLogin),
  };

  // -------------------------------------------------------------------------
  // Test Harness: Create Doubt & Attachments for Testing
  // -------------------------------------------------------------------------
  console.log('--- Setting Up Test Entities (Doubt, Attachments, Replies) ---');
  // Create Doubt for Student A
  const doubtRes = await request(
    'POST',
    '/api/student/doubts',
    {
      courseId: course.id,
      courseTitle: course.title,
      subjectId: 1,
      chapterId: 1,
      topicId: 1,
      title: 'Security Audit: Angular Momentum in Non-Inertial Frame',
      description: 'Setup query for DEFECT-F10-01 verification matrix.',
      priority: 'HIGH',
    },
    studentAHeaders
  );
  assert.strictEqual(doubtRes.status, 201, 'Failed to create test doubt');
  const doubtId = doubtRes.data.data.id;

  // Assign Doubt to Dr. Assigned Faculty
  const assignRes = await request(
    'POST',
    `/api/admin/doubts/${doubtId}/assign`,
    {
      facultyId: facultyUser.id,
      facultyName: facultyUser.fullName,
      notes: 'Assigned for advanced rotational mechanics review.',
    },
    adminHeaders
  );
  assert.strictEqual(assignRes.status, 200, 'Failed to assign doubt to faculty');

  // Upload Attachment 1 (for doubt question)
  const boundaryA1 = '----BoundaryA1' + Date.now();
  const pngHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
  const bodyA1 = createMultipart(
    boundaryA1,
    'file',
    'student_a_question_diagram.png',
    'image/png',
    Buffer.concat([pngHeader, Buffer.from('STUDENT_A_QUESTION_IMAGE_BYTES_12345')])
  );
  const uploadA1 = await request('POST', '/api/student/doubts/upload', bodyA1, {
    ...studentAHeaders,
    'Content-Type': `multipart/form-data; boundary=${boundaryA1}`,
  });
  assert.strictEqual(uploadA1.status, 201, 'Upload A1 failed');
  const filenameA1 = uploadA1.data.attachment.filename;

  // Attach A1 via student reply
  const replyA1 = await request(
    'POST',
    `/api/student/doubts/${doubtId}/replies`,
    {
      message: 'Student A attaches initial diagram.',
      attachments: [uploadA1.data.attachment],
    },
    studentAHeaders
  );
  assert.strictEqual(replyA1.status, 201, 'Reply A1 failed');

  // Upload Attachment 2 (for public reply)
  const boundaryA2 = '----BoundaryA2' + (Date.now() + 1);
  const bodyA2 = createMultipart(
    boundaryA2,
    'file',
    'student_a_followup_note.png',
    'image/png',
    Buffer.concat([pngHeader, Buffer.from('STUDENT_A_FOLLOWUP_IMAGE_BYTES_67890')])
  );
  const uploadA2 = await request('POST', '/api/student/doubts/upload', bodyA2, {
    ...studentAHeaders,
    'Content-Type': `multipart/form-data; boundary=${boundaryA2}`,
  });
  assert.strictEqual(uploadA2.status, 201, 'Upload A2 failed');
  const filenameA2 = uploadA2.data.attachment.filename;

  // Attach A2 via another student reply
  const replyA2 = await request(
    'POST',
    `/api/student/doubts/${doubtId}/replies`,
    {
      message: 'Student A attaches follow-up calculation.',
      attachments: [uploadA2.data.attachment],
    },
    studentAHeaders
  );
  assert.strictEqual(replyA2.status, 201, 'Reply A2 failed');

  // Upload Attachment 3 (for confidential internal staff note)
  const boundaryInternal = '----BoundaryInt' + (Date.now() + 2);
  const bodyInternal = createMultipart(
    boundaryInternal,
    'file',
    'staff_confidential_rubric.png',
    'image/png',
    Buffer.concat([pngHeader, Buffer.from('STAFF_CONFIDENTIAL_GRADING_RUBRIC_CANARY')])
  );
  const uploadInternal = await request('POST', '/api/student/doubts/upload', bodyInternal, {
    ...adminHeaders,
    'Content-Type': `multipart/form-data; boundary=${boundaryInternal}`,
  });
  assert.strictEqual(uploadInternal.status, 201, 'Upload internal failed');
  const filenameInternal = uploadInternal.data.attachment.filename;

  // Post Internal Note with Attachment via admin endpoint (visibility = 'INTERNAL_NOTE')
  const internalReplyRes = await request(
    'POST',
    `/api/admin/doubts/${doubtId}/replies`,
    {
      message: 'Staff internal grading rubric and rubric analysis.',
      visibility: 'INTERNAL_NOTE',
      attachments: [uploadInternal.data.attachment],
    },
    adminHeaders
  );
  assert.strictEqual(internalReplyRes.status, 201, 'Posting internal note reply failed');

  console.log('--- Entities successfully created. Commencing ATT-01 through ATT-15 --- \n');

  // -------------------------------------------------------------------------
  // ATT-01: Student A downloads own doubt attachment
  // -------------------------------------------------------------------------
  try {
    const res = await request('GET', `/api/student/doubts/attachments/${filenameA1}`, null, studentAHeaders);
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
    assert.strictEqual(res.headers['content-type'], 'image/png', 'Content-Type must be image/png');
    assert(res.buffer.length > 0, 'Must stream file bytes');
    assert(res.buffer.includes('STUDENT_A_QUESTION_IMAGE_BYTES_12345'), 'Payload must match original content');
    pass('ATT-01', 'Student A downloads own doubt attachment', `HTTP ${res.status}, ${res.buffer.length} bytes`);
  } catch (err) {
    fail('ATT-01', 'Student A downloads own doubt attachment', err);
  }

  // -------------------------------------------------------------------------
  // ATT-02: Student B downloads Student A attachment (Cross-Student IDOR)
  // -------------------------------------------------------------------------
  try {
    const res = await request('GET', `/api/student/doubts/attachments/${filenameA1}`, null, studentBHeaders);
    assert.strictEqual(res.status, 403, `Expected 403 Forbidden, got ${res.status}`);
    assert(!res.buffer.includes('STUDENT_A_QUESTION_IMAGE_BYTES_12345'), 'Zero file bytes must be streamed');
    assert.strictEqual(res.data.success, false, 'Expected success: false in error response');
    pass('ATT-02', 'Student B downloads Student A attachment', `Blocked HTTP ${res.status}, zero bytes leaked`);
  } catch (err) {
    fail('ATT-02', 'Student B downloads Student A attachment', err);
  }

  // -------------------------------------------------------------------------
  // ATT-03: Unauthenticated visitor requests attachment
  // -------------------------------------------------------------------------
  try {
    const res = await request('GET', `/api/student/doubts/attachments/${filenameA1}`);
    assert.strictEqual(res.status, 401, `Expected 401 Unauthorized, got ${res.status}`);
    assert(!res.buffer.includes('STUDENT_A_QUESTION_IMAGE_BYTES_12345'), 'Zero file bytes must be streamed');
    pass('ATT-03', 'Unauthenticated visitor requests attachment', `Rejected HTTP ${res.status}`);
  } catch (err) {
    fail('ATT-03', 'Unauthenticated visitor requests attachment', err);
  }

  // -------------------------------------------------------------------------
  // ATT-04: Student A accesses own public reply attachment
  // -------------------------------------------------------------------------
  try {
    const res = await request('GET', `/api/student/doubts/attachments/${filenameA2}`, null, studentAHeaders);
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
    assert(res.buffer.includes('STUDENT_A_FOLLOWUP_IMAGE_BYTES_67890'), 'Payload must match original content');
    pass('ATT-04', 'Student A accesses own public reply attachment', `HTTP ${res.status}, ${res.buffer.length} bytes`);
  } catch (err) {
    fail('ATT-04', 'Student A accesses own public reply attachment', err);
  }

  // -------------------------------------------------------------------------
  // ATT-05: Student B accesses another student's reply attachment
  // -------------------------------------------------------------------------
  try {
    const res = await request('GET', `/api/student/doubts/attachments/${filenameA2}`, null, studentBHeaders);
    assert.strictEqual(res.status, 403, `Expected 403 Forbidden, got ${res.status}`);
    assert(!res.buffer.includes('STUDENT_A_FOLLOWUP_IMAGE_BYTES_67890'), 'Zero file bytes must be streamed');
    pass('ATT-05', "Student B accesses another student's reply attachment", `Blocked HTTP ${res.status}`);
  } catch (err) {
    fail('ATT-05', "Student B accesses another student's reply attachment", err);
  }

  // -------------------------------------------------------------------------
  // ATT-06: Student accesses internal staff note attachment
  // -------------------------------------------------------------------------
  try {
    const res = await request('GET', `/api/student/doubts/attachments/${filenameInternal}`, null, studentAHeaders);
    assert.strictEqual(res.status, 403, `Expected 403 Forbidden for internal staff attachment, got ${res.status}`);
    assert(!res.buffer.includes('STAFF_CONFIDENTIAL_GRADING_RUBRIC_CANARY'), 'Zero internal bytes must leak');
    pass('ATT-06', 'Student accesses internal staff note attachment', `Blocked HTTP ${res.status}`);
  } catch (err) {
    fail('ATT-06', 'Student accesses internal staff note attachment', err);
  }

  // -------------------------------------------------------------------------
  // ATT-07: Authorized staff accesses permitted attachment
  // -------------------------------------------------------------------------
  try {
    // Admin accesses Student A attachment
    const adminResA = await request('GET', `/api/student/doubts/attachments/${filenameA1}`, null, adminHeaders);
    assert.strictEqual(adminResA.status, 200, `Admin expected 200 for A1, got ${adminResA.status}`);

    // Admin accesses Internal Note attachment
    const adminResInt = await request('GET', `/api/student/doubts/attachments/${filenameInternal}`, null, adminHeaders);
    assert.strictEqual(adminResInt.status, 200, `Admin expected 200 for internal note, got ${adminResInt.status}`);

    // Assigned Faculty accesses assigned doubt attachment
    const facultyRes = await request('GET', `/api/student/doubts/attachments/${filenameA1}`, null, facultyHeaders);
    assert.strictEqual(facultyRes.status, 200, `Assigned faculty expected 200, got ${facultyRes.status}`);

    pass('ATT-07', 'Authorized staff accesses permitted attachment', 'Admin & Assigned Faculty HTTP 200');
  } catch (err) {
    fail('ATT-07', 'Authorized staff accesses permitted attachment', err);
  }

  // -------------------------------------------------------------------------
  // ATT-08: Unauthorized faculty accesses unrelated doubt attachment
  // -------------------------------------------------------------------------
  try {
    const res = await request('GET', `/api/student/doubts/attachments/${filenameInternal}`, null, unassignedFacultyHeaders);
    assert.strictEqual(res.status, 403, `Unassigned faculty expected 403, got ${res.status}`);
    assert(!res.buffer.includes('STAFF_CONFIDENTIAL_GRADING_RUBRIC_CANARY'), 'Zero bytes streamed');
    pass('ATT-08', 'Unauthorized faculty accesses unrelated doubt attachment', `Blocked HTTP ${res.status}`);
  } catch (err) {
    fail('ATT-08', 'Unauthorized faculty accesses unrelated doubt attachment', err);
  }

  // -------------------------------------------------------------------------
  // ATT-09: Nonexistent attachment filename
  // -------------------------------------------------------------------------
  try {
    const fakeFilename = `doubt_nonexistent_file_${Date.now()}.png`;
    const res = await request('GET', `/api/student/doubts/attachments/${fakeFilename}`, null, studentAHeaders);
    assert.strictEqual(res.status, 404, `Expected 404 for nonexistent file, got ${res.status}`);
    pass('ATT-09', 'Nonexistent attachment filename', `HTTP ${res.status} Not Found`);
  } catch (err) {
    fail('ATT-09', 'Nonexistent attachment filename', err);
  }

  // -------------------------------------------------------------------------
  // ATT-10: Filename exists on disk but has no database metadata (Orphan File)
  // -------------------------------------------------------------------------
  try {
    const storageDir = serverAttachmentDir(); // Phase 4.8 (E-6): the server's own attachment directory
    if (!fs.existsSync(storageDir)) fs.mkdirSync(storageDir, { recursive: true });

    const orphanFilename = `doubt_orphan_on_disk_${Date.now()}_test.png`;
    const orphanPath = path.join(storageDir, orphanFilename);
    fs.writeFileSync(orphanPath, Buffer.concat([pngHeader, Buffer.from('UNVERIFIED_ORPHAN_FILE_ON_DISK')]));

    // Student A tries to stream orphan file
    const res = await request('GET', `/api/student/doubts/attachments/${orphanFilename}`, null, studentAHeaders);
    // Must fail closed with 404
    assert.strictEqual(res.status, 404, `Orphan file expected 404, got ${res.status}`);
    assert(!res.buffer.includes('UNVERIFIED_ORPHAN_FILE_ON_DISK'), 'Zero bytes streamed');

    // Clean up orphan file
    try { fs.unlinkSync(orphanPath); } catch {}
    pass('ATT-10', 'Filename exists on disk but has no database metadata', `Fails closed with HTTP ${res.status}`);
  } catch (err) {
    fail('ATT-10', 'Filename exists on disk but has no database metadata', err);
  }

  // -------------------------------------------------------------------------
  // ATT-11: Missing ownership metadata (Database has no record for filename)
  // -------------------------------------------------------------------------
  try {
    const unrecordedFilename = `doubt_${Date.now()}_missing_meta_${crypto.randomBytes(4).toString('hex')}.png`;
    const storageDir = serverAttachmentDir(); // Phase 4.8 (E-6): the server's own attachment directory
    const dummyPath = path.join(storageDir, unrecordedFilename);
    fs.writeFileSync(dummyPath, Buffer.concat([pngHeader, Buffer.from('DUMMY_FOR_ATT11')]));

    const res = await request('GET', `/api/student/doubts/attachments/${unrecordedFilename}`, null, studentAHeaders);
    try { fs.unlinkSync(dummyPath); } catch {}

    assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
    assert.strictEqual(res.data.success, false, 'Expected success: false');
    pass('ATT-11', 'Missing ownership metadata', `HTTP ${res.status} (Missing DB record fails closed)`);
  } catch (err) {
    fail('ATT-11', 'Missing ownership metadata', err);
  }

  // -------------------------------------------------------------------------
  // ATT-12: Ambiguous attachment ownership
  // -------------------------------------------------------------------------
  try {
    // Upload a file to disk
    const boundaryAmbiguous = '----BoundaryAmbiguous' + Date.now();
    const bodyAmbiguous = createMultipart(
      boundaryAmbiguous,
      'file',
      'ambiguous_file_test.png',
      'image/png',
      Buffer.concat([pngHeader, Buffer.from('AMBIGUOUS_FILE_CONTENT_TEST')])
    );
    const uploadAmb = await request('POST', '/api/student/doubts/upload', bodyAmbiguous, {
      ...studentAHeaders,
      'Content-Type': `multipart/form-data; boundary=${boundaryAmbiguous}`,
    });
    assert.strictEqual(uploadAmb.status, 201, 'Upload ambiguous test failed');
    const ambiguousFilename = uploadAmb.data.attachment.filename;

    // Attach same filename to two distinct replies in doubt
    await request(
      'POST',
      `/api/student/doubts/${doubtId}/replies`,
      { message: 'Ambiguous reply 1', attachments: [uploadAmb.data.attachment] },
      studentAHeaders
    );
    await request(
      'POST',
      `/api/student/doubts/${doubtId}/replies`,
      { message: 'Ambiguous reply 2', attachments: [uploadAmb.data.attachment] },
      studentAHeaders
    );

    // Requesting this ambiguous attachment must fail closed with HTTP 403 Forbidden
    const res = await request('GET', `/api/student/doubts/attachments/${ambiguousFilename}`, null, studentAHeaders);
    assert.strictEqual(res.status, 403, `Ambiguous attachment expected 403, got ${res.status}`);
    assert.strictEqual(res.data.success, false, 'Expected success: false');
    assert(res.data.error.includes('Ambiguous'), `Expected ambiguous error message, got ${res.data.error}`);
    pass('ATT-12', 'Ambiguous attachment ownership', `Fails closed with HTTP ${res.status} (${res.data.error})`);
  } catch (err) {
    fail('ATT-12', 'Ambiguous attachment ownership', err);
  }

  // -------------------------------------------------------------------------
  // ATT-13: Path traversal filename
  // -------------------------------------------------------------------------
  try {
    const traversalFilename = '..%2f..%2fpackage.json';
    const res = await request('GET', `/api/student/doubts/attachments/${traversalFilename}`, null, studentAHeaders);
    assert([400, 404].includes(res.status), `Expected 400 or 404, got ${res.status}`);
    assert(!res.raw.includes('10q-challenge-root'), 'Path traversal must never leak workspace files');
    pass('ATT-13', 'Path traversal filename', `Blocked HTTP ${res.status}`);
  } catch (err) {
    fail('ATT-13', 'Path traversal filename', err);
  }

  // -------------------------------------------------------------------------
  // ATT-14: Malformed attachment filename
  // -------------------------------------------------------------------------
  try {
    const malformedFilename = 'invalid%00name.png';
    const res = await request('GET', `/api/student/doubts/attachments/${malformedFilename}`, null, studentAHeaders);
    assert([400, 404].includes(res.status), `Expected 400 or 404, got ${res.status}`);
    pass('ATT-14', 'Malformed attachment filename', `Blocked HTTP ${res.status}`);
  } catch (err) {
    fail('ATT-14', 'Malformed attachment filename', err);
  }

  // -------------------------------------------------------------------------
  // ATT-15: Database ownership lookup failure
  // -------------------------------------------------------------------------
  try {
    // Test that the endpoint handles non-string or edge-case input safely without leaking bytes
    const malformedQuery = 'a'.repeat(500); // oversized invalid filename
    const res = await request('GET', `/api/student/doubts/attachments/${malformedQuery}`, null, studentAHeaders);
    assert([400, 404, 500].includes(res.status), `Expected error status, got ${res.status}`);
    assert(res.buffer.length < 500, 'Zero file bytes must be streamed');
    pass('ATT-15', 'Database ownership lookup failure & malformed boundary', `Fails closed (Zero file bytes streamed)`);
  } catch (err) {
    fail('ATT-15', 'Database ownership lookup failure', err);
  }

  } finally {
    // Phase 4.8 (E-6): cleanup in the isolated auth database (the shared helper opens <cwd>/database/10q_auth_dev.db).
    if (studentBEmail) cleanupIsolatedUser(studentBEmail);
    if (facultyEmail) cleanupIsolatedUser(facultyEmail);
    if (unassignedFacultyEmail) cleanupIsolatedUser(unassignedFacultyEmail);
  }

  // -------------------------------------------------------------------------
  // Final Invariance Verification
  // -------------------------------------------------------------------------
  console.log('\n--- Final Baseline Attempts Hash Verification ---');
  const postCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
  assert(postCheck.valid, `Post-run attempts invariant check failed: ${postCheck.error}`);
  pass('INV-01', 'Baseline test-attempts.json invariant strictly preserved', postCheck.hash);

  console.log('\n========================================================================');
  console.log(` RESULTS: ${testsPassed} Passed, ${testsFailed} Failed`);
  console.log('========================================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runSecuritySuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
