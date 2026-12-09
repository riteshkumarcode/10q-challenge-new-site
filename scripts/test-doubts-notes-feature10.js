/**
 * 10Q CHALLENGE LMS — FEATURE 10: STUDENT DOUBTS & INTERACTIVE NOTES QA SUITE
 * Complete architecture audit, API verification, doubts lifecycle, private attachments,
 * internal notes security barrier, notes autosave & concurrency, anti-IDOR, and baseline preservation.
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

function getCookieHeader(response) {
  const setCookies = response.headers['set-cookie'];
  if (!setCookies || !Array.isArray(setCookies)) return '';
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

function getCsrfFromProbe(response) {
  const setCookies = response.headers['set-cookie'] || [];
  // Phase 4.4 §6: honours CSRF_COOKIE_NAME (the isolated server uses 10q_csrf_token_isolated), exactly
  // as scripts/test-blogs-feature13.js does; the previous fixed pattern never matched there, so every
  // state-changing request was sent without a CSRF token.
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

async function runTestSuite() {
  console.log('========================================================================');
  console.log(' 10Q CHALLENGE LMS — FEATURE 10: STUDENT DOUBTS & NOTES QA SUITE        ');
  console.log('========================================================================\n');

  // Phase 0: Baseline Verification of Student Attempts
  console.log('--- Phase 0: Baseline Verification of Student Attempts ---');
  try {
    const invCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
    assert(invCheck.valid, `Baseline invariant check failed: ${invCheck.error}`);
    pass(`Initial attempts SHA-256 matches canonical baseline (${invCheck.hash.slice(0, 16)}..., 13 attempts)`);
    pass('Completed attempt score strictly 6/15 preserved');
  } catch (err) {
    fail('Phase 0 baseline check', err);
  }

  // Phase 1: Authentication & Anti-IDOR Authorization
  console.log('\n--- Phase 1: Authentication & Anti-IDOR Authorization ---');
  let studentHeaders = {};
  let adminHeaders = {};
  let studentCsrf = '';
  let adminCsrf = '';

  try {
    // 1. Unauthenticated doubts rejected
    const unauthDoubts = await request('GET', '/api/student/doubts');
    assert.strictEqual(unauthDoubts.status, 401, 'Unauthenticated doubts request must return 401');
    pass('Security: Unauthenticated /api/student/doubts rejected (401)');

    // 2. Unauthenticated notes rejected
    const unauthNotes = await request('GET', '/api/student/notes');
    assert.strictEqual(unauthNotes.status, 401, 'Unauthenticated notes request must return 401');
    pass('Security: Unauthenticated /api/student/notes rejected (401)');

    // 3. Student Login
    const studentLogin = await request('POST', '/api/auth/login', {
      email: 'test.student@10qchallenge.in',
      password: TEST_CREDS.designatedStudent.password,
    });
    assert.strictEqual(studentLogin.status, 200, 'Student login failed');
    studentCsrf = getCsrfFromProbe(studentLogin);
    studentHeaders = {
      Cookie: getCookieHeader(studentLogin),
      'X-CSRF-Token': studentCsrf,
    };
    pass('Student authenticated successfully (test.student@10qchallenge.in)');

    // 4. Admin Login
    const adminLogin = await request('POST', '/api/auth/login', {
      email: TEST_CREDS.admin.email,
      password: TEST_CREDS.admin.password,
    });
    assert.strictEqual(adminLogin.status, 200, 'Admin login failed');
    adminCsrf = getCsrfFromProbe(adminLogin);
    adminHeaders = {
      Cookie: getCookieHeader(adminLogin),
      'X-CSRF-Token': adminCsrf,
    };
    pass('Admin authenticated successfully (test administrator)');

    // 5. Anti-IDOR: Student cannot access admin doubts endpoint
    const studentAdminDoubts = await request('GET', '/api/admin/doubts', null, studentHeaders);
    assert.strictEqual(studentAdminDoubts.status, 403, 'Student should be forbidden from admin doubts endpoint');
    pass('Security (Anti-IDOR): Student blocked from /api/admin/doubts (403)');
  } catch (err) {
    fail('Phase 1 auth checks', err);
  }

  // Phase 1b (Phase 4.4 §6): a VALID course for the synthetic student. Doubts require active access to
  // the course (lib/doubts/service.ts). The suite used to hard-code Course 1, which is inactive in the
  // approved catalogue and which the synthetic student was never enrolled in, so doubt creation was
  // correctly refused (403) and every later phase cascaded. Now: pick an ACTIVE course from the admin
  // catalogue and have the synthetic administrator grant the synthetic student complimentary access
  // through the real, audited correction API (idempotent). No assertion was removed.
  console.log('\n--- Phase 1b: Course access for the synthetic student (complimentary grant) ---');
  let course = { id: null, title: null };
  try {
    const list = await request('GET', '/api/admin/courses', null, adminHeaders);
    assert.strictEqual(list.status, 200, 'Admin course catalogue must load');
    const active = (list.data.data || []).filter((c) => c.isActive !== false && String(c.status || '').toLowerCase() !== 'archived');
    assert(active.length > 0, 'The catalogue must contain at least one active course');
    course = { id: active[0].id, title: active[0].title };
    const me = await request('GET', '/api/auth/me', null, studentHeaders);
    assert.strictEqual(me.status, 200, 'Student identity must resolve');
    const grant = await request('POST', '/api/admin/enrollments/corrections', {
      action: 'COMPLIMENTARY_GRANT',
      userId: me.data.user.id,
      courseId: course.id,
      reason: 'Synthetic complimentary access for the Feature 10 doubts and notes suite',
      idempotencyKey: `f10grant-${me.data.user.id}-${course.id}-synthetic`,
    }, adminHeaders);
    assert([200, 201].includes(grant.status), `Complimentary grant must succeed (got ${grant.status}: ${grant.data && grant.data.error})`);
    pass(`Synthetic student has active access to course ${course.id} via the audited complimentary grant`);
  } catch (err) {
    fail('Phase 1b course access', err);
  }

  // Phase 2: Student Doubt Submission with Full Academic Hierarchy
  console.log('\n--- Phase 2: Student Doubt Submission with Academic Hierarchy ---');
  let createdDoubtId = null;

  try {
    const doubtPayload = {
      courseId: course.id,
      courseTitle: course.title,
      subjectId: 1,
      subjectName: 'Physics',
      chapterId: 1,
      chapterName: 'Kinematics & 1D Motion',
      topicId: 1,
      topicName: 'Relative Motion in 1D',
      lessonId: 1,
      lessonTitle: 'Relative Velocity Introduction',
      videoTimestampMinutes: '14:25',
      title: 'How does frame of reference change apparent acceleration in relative velocity?',
      description: 'In example 3 at $t=14:25$, if frame $B$ accelerates at $a_0$, is the pseudo force $F_p = -m a_0$ applied to both particles or only the observed particle?',
      priority: 'NORMAL',
    };

    const createRes = await request('POST', '/api/student/doubts', doubtPayload, studentHeaders);
    assert.strictEqual(createRes.status, 201, 'Doubt creation must return 201');
    assert(createRes.data.success, 'Doubt creation response must indicate success');
    assert(createRes.data.data && createRes.data.data.id, 'Doubt record must have valid id');
    createdDoubtId = createRes.data.data.id;

    assert.strictEqual(createRes.data.data.status, 'OPEN', 'Initial doubt status must be OPEN');
    assert(createRes.data.data.courseTitle, 'Course title must be present');
    assert.strictEqual(createRes.data.data.videoTimestampMinutes, '14:25');
    pass(`Doubt created with full academic lineage (ID: ${createdDoubtId}, status: OPEN)`);

    // Verify doubt listed in student doubts list
    const listRes = await request('GET', '/api/student/doubts', null, studentHeaders);
    assert.strictEqual(listRes.status, 200, 'Student doubts list must return 200');
    assert(Array.isArray(listRes.data.data), 'Doubt list data must be an array');
    const foundDoubt = listRes.data.data.find((d) => d.id === createdDoubtId);
    assert(foundDoubt, 'Newly created doubt must be present in student doubts list');
    assert(listRes.data.metrics.total >= 1, 'Student metrics total must be >= 1');
    pass('Doubt retrieved in student doubts feed with valid summary metrics');
  } catch (err) {
    fail('Phase 2 doubt creation', err);
  }

  // Phase 3: Secure Attachment Validation & Streaming Subsystem
  console.log('\n--- Phase 3: Secure Attachment Validation & Streaming Subsystem ---');
  let testAttachmentFilename = null;

  try {
    // 1. Reject invalid file type / magic bytes
    const boundary = '----WebKitFormBoundaryFeature10Test' + Date.now();
    const invalidFileBuffer = Buffer.from('MZ_EXECUTABLE_WINDOWS_BINARY_SIMULATION_PAYLOAD');
    const invalidBody = createMultipart(boundary, 'file', 'malware.exe', 'application/octet-stream', invalidFileBuffer);
    const invalidUpload = await request(
      'POST',
      '/api/student/doubts/upload',
      invalidBody,
      {
        ...studentHeaders,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      }
    );
    assert([400, 415].includes(invalidUpload.status), 'Malicious/invalid upload must be rejected');
    pass('Security: Upload rejected invalid binary/unsupported mime type (400/415)');

    // 2. Upload valid PNG image with magic bytes 89 50 4E 47 0D 0A 1A 0A
    const boundary2 = '----WebKitFormBoundaryFeature10Test' + (Date.now() + 1);
    const pngMagicHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
    const validPngBuffer = Buffer.concat([pngMagicHeader, Buffer.from('IHDR_DUMMY_IMAGE_PIXELS_FOR_FEATURE10_TEST')]);
    const validBody = createMultipart(boundary2, 'file', 'relative_motion_diagram.png', 'image/png', validPngBuffer);

    const uploadRes = await request(
      'POST',
      '/api/student/doubts/upload',
      validBody,
      {
        ...studentHeaders,
        'Content-Type': `multipart/form-data; boundary=${boundary2}`,
      }
    );

    assert.strictEqual(uploadRes.status, 201, 'Valid image upload must return 201');
    assert(uploadRes.data.success, 'Valid image upload must return success: true');
    assert(uploadRes.data.attachment && uploadRes.data.attachment.filename, 'Attachment must have stored filename');
    testAttachmentFilename = uploadRes.data.attachment.filename;
    pass(`Attachment stored in private storage (Filename: ${testAttachmentFilename})`);

    // 2b. Associate attachment with student doubt to establish authoritative DB ownership
    const attachRes = await request(
      'POST',
      `/api/student/doubts/${createdDoubtId}/replies`,
      {
        message: 'Attaching diagram illustration',
        attachments: [uploadRes.data.attachment],
      },
      studentHeaders
    );
    assert.strictEqual(attachRes.status, 201, 'Attaching file to student doubt must return 201');
    pass('Attachment successfully associated with student doubt in PostgreSQL');

    // 3. Stream private attachment
    const streamRes = await request(
      'GET',
      `/api/student/doubts/attachments/${testAttachmentFilename}`,
      null,
      studentHeaders
    );
    assert.strictEqual(streamRes.status, 200, 'Streaming attachment must return 200');
    assert.strictEqual(streamRes.headers['content-type'], 'image/png', 'Streaming content-type must match image/png');
    pass('Attachment streamed securely through server authorization endpoint');

    // 4. Path traversal protection
    const traversalRes = await request(
      'GET',
      '/api/student/doubts/attachments/..%2f..%2fetc%2fpasswd',
      null,
      studentHeaders
    );
    assert([400, 404, 403].includes(traversalRes.status), 'Path traversal must be safely rejected');
    pass('Security: Path traversal attempt sanitized and blocked');
  } catch (err) {
    fail('Phase 3 attachment subsystem', err);
  }

  // Phase 4: Admin Mentorship, Assignment & Lifecycle Transitions
  console.log('\n--- Phase 4: Admin Mentorship, Assignment & Lifecycle Transitions ---');
  try {
    assert(createdDoubtId, 'createdDoubtId required for Phase 4');

    // 1. Admin views doubts list
    const adminDoubtsList = await request('GET', '/api/admin/doubts', null, adminHeaders);
    assert.strictEqual(adminDoubtsList.status, 200, 'Admin doubts list must return 200');
    const adminFound = adminDoubtsList.data.data.find((d) => d.id === createdDoubtId);
    assert(adminFound, 'Admin must see created doubt');
    pass('Admin retrieved doubts list and located student question');

    // 2. Assign to Faculty
    const assignRes = await request(
      'POST',
      `/api/admin/doubts/${createdDoubtId}/assign`,
      {
        facultyId: 101,
        facultyName: 'Dr. Vikramaditya (BITS Pilani)',
        notes: 'Assigned for advanced relative kinematics explanation',
      },
      adminHeaders
    );
    assert.strictEqual(assignRes.status, 200, 'Assign faculty must return 200');
    pass('Doubt successfully assigned to Dr. Vikramaditya');

    // Verify status updated to ASSIGNED
    const detailAfterAssign = await request('GET', `/api/admin/doubts/${createdDoubtId}`, null, adminHeaders);
    assert.strictEqual(detailAfterAssign.data.data.status, 'ASSIGNED', 'Status must be ASSIGNED');
    assert.strictEqual(detailAfterAssign.data.data.assignedFacultyName, 'Dr. Vikramaditya (BITS Pilani)');
    pass('Status updated to ASSIGNED and faculty mapping persisted');

    // 3. Faculty marks IN_PROGRESS
    const progressRes = await request(
      'PATCH',
      `/api/admin/doubts/${createdDoubtId}`,
      { status: 'IN_PROGRESS' },
      adminHeaders
    );
    assert.strictEqual(progressRes.status, 200, 'Update status must return 200');
    pass('Status transition: ASSIGNED -> IN_PROGRESS');

    // 4. Faculty posts comprehensive solution (STUDENT_VISIBLE)
    const replyRes = await request(
      'POST',
      `/api/admin/doubts/${createdDoubtId}/replies`,
      {
        message: 'Great question! The pseudo force $\\vec{F}_p = -m \\vec{a}_0$ is applied only to particles being analyzed within the non-inertial accelerating reference frame $B$. If particle $A$ has mass $m_A$, its effective equation of motion is $m_A \\vec{a}_{A/B} = \\vec{F}_{net} - m_A \\vec{a}_0$.',
        visibility: 'STUDENT_VISIBLE',
      },
      adminHeaders
    );
    assert.strictEqual(replyRes.status, 201, 'Admin reply must return 201');
    pass('Faculty solution reply posted (STUDENT_VISIBLE)');

    // Verify status automatically updated to ANSWERED
    const detailAfterReply = await request('GET', `/api/admin/doubts/${createdDoubtId}`, null, adminHeaders);
    assert.strictEqual(detailAfterReply.data.data.status, 'ANSWERED', 'Status must be ANSWERED after faculty reply');
    pass('Status automatically transitioned to ANSWERED upon public faculty reply');

    // 5. Student views the answer
    const studentDetail = await request('GET', `/api/student/doubts/${createdDoubtId}`, null, studentHeaders);
    assert.strictEqual(studentDetail.status, 200, 'Student detail must return 200');
    assert(studentDetail.data.data.replies && studentDetail.data.data.replies.length >= 1, 'Replies array must contain faculty answer');
    const facultyReply = studentDetail.data.data.replies.find((r) => r.authorRole === 'FACULTY' || r.authorRole === 'ADMIN');
    assert(facultyReply, 'Faculty answer must be present for student');
    pass('Student successfully retrieved threaded conversation and faculty solution');

    // 6. Student resolves the doubt
    const resolveRes = await request('POST', `/api/student/doubts/${createdDoubtId}/resolve`, {}, studentHeaders);
    assert.strictEqual(resolveRes.status, 200, 'Student resolve must return 200');

    const detailAfterResolve = await request('GET', `/api/student/doubts/${createdDoubtId}`, null, studentHeaders);
    assert.strictEqual(detailAfterResolve.data.data.status, 'RESOLVED', 'Status must be RESOLVED');
    pass('Student resolved doubt: ANSWERED -> RESOLVED');

    // 7. Student reopens the doubt
    const reopenRes = await request(
      'POST',
      `/api/student/doubts/${createdDoubtId}/reopen`,
      { reason: 'Wait, what if frame B is rotating with angular velocity omega?' },
      studentHeaders
    );
    assert.strictEqual(reopenRes.status, 200, 'Student reopen must return 200');

    const detailAfterReopen = await request('GET', `/api/student/doubts/${createdDoubtId}`, null, studentHeaders);
    assert.strictEqual(detailAfterReopen.data.data.status, 'REOPENED', 'Status must be REOPENED');
    pass('Student reopened doubt: RESOLVED -> REOPENED with follow-up query');
  } catch (err) {
    fail('Phase 4 admin mentorship & lifecycle', err);
  }

  // Phase 5: Strict Internal Staff Note Barrier Protection
  console.log('\n--- Phase 5: Strict Internal Staff Note Barrier Protection ---');
  try {
    assert(createdDoubtId, 'createdDoubtId required for Phase 5');

    // 1. Admin adds confidential internal note
    const internalNoteText = 'CONFIDENTIAL_STAFF_NOTE: Student struggled with Coriolis acceleration. Suggest reviewing Chapter 2 advanced problem set before answering.';
    const internalRes = await request(
      'POST',
      `/api/admin/doubts/${createdDoubtId}/internal-notes`,
      { note: internalNoteText },
      adminHeaders
    );
    assert.strictEqual(internalRes.status, 201, 'Internal note creation must return 201');
    pass('Admin successfully posted confidential internal staff note');

    // 2. Admin retrieves conversation: Internal note MUST be visible to staff
    const staffView = await request('GET', `/api/admin/doubts/${createdDoubtId}`, null, adminHeaders);
    const staffNoteFound = staffView.data.data.replies.some(
      (r) => r.visibility === 'INTERNAL_NOTE' && r.message.includes('CONFIDENTIAL_STAFF_NOTE')
    );
    assert(staffNoteFound, 'Admin/Staff MUST be able to view internal staff notes');
    pass('Staff view confirmed: Internal note visible to faculty & admins');

    // 3. CRITICAL SECURITY BARRIER: Student retrieves conversation: Internal note MUST BE FILTERED OUT
    const studentView = await request('GET', `/api/student/doubts/${createdDoubtId}`, null, studentHeaders);
    const studentNoteLeak = studentView.data.data.replies.some(
      (r) => r.visibility === 'INTERNAL_NOTE' || r.message.includes('CONFIDENTIAL_STAFF_NOTE')
    );
    assert.strictEqual(studentNoteLeak, false, 'Internal staff note MUST NEVER leak to student');
    pass('SECURITY VERIFIED: Strict server-side barrier isolates internal notes (Zero data leakage to student)');
  } catch (err) {
    fail('Phase 5 internal note barrier', err);
  }

  // Phase 6: Interactive Student Notes Engine (CRUD, Autosave & Concurrency)
  console.log('\n--- Phase 6: Interactive Student Notes Engine (CRUD & Concurrency) ---');
  let testNoteId = null;

  try {
    // 1. Create Student Note
    const notePayload = {
      courseId: course.id,
      courseTitle: course.title,
      subjectId: 1,
      subjectName: 'Physics',
      chapterId: 1,
      chapterName: 'Kinematics & 1D Motion',
      topicId: 1,
      topicName: 'Relative Motion in 1D',
      title: 'Relative Velocity Formula Summary',
      content: '# Relative Velocity in 1D\n\n- Position: $x_{A/B} = x_A - x_B$\n- Velocity: $v_{A/B} = v_A - v_B$\n- Acceleration: $a_{A/B} = a_A - a_B$\n\n> Key tip: Always fix the frame of reference before writing signs!',
      tags: ['Physics', 'Formula', 'Relative Motion'],
      isPinned: true,
    };

    const createNoteRes = await request('POST', '/api/student/notes', notePayload, studentHeaders);
    assert.strictEqual(createNoteRes.status, 201, 'Note creation must return 201');
    assert(createNoteRes.data.success, 'Note creation response must indicate success');
    assert(createNoteRes.data.data && createNoteRes.data.data.id, 'Note record must have valid id');
    testNoteId = createNoteRes.data.data.id;

    assert.strictEqual(createNoteRes.data.data.version, 1, 'Initial note version must be 1');
    assert.strictEqual(createNoteRes.data.data.isPinned, true, 'isPinned flag must match');
    pass(`Student note created (ID: ${testNoteId}, Version: 1, Pinned: true)`);

    // 2. Autosave / Update with matching expectedVersion: 1
    const updateRes = await request(
      'PATCH',
      `/api/student/notes/${testNoteId}`,
      {
        content: '# Relative Velocity in 1D (Updated)\n\nAdded 2D vectors: $\\vec{v}_{A/B} = \\vec{v}_A - \\vec{v}_B$.',
        expectedVersion: 1,
      },
      studentHeaders
    );
    assert.strictEqual(updateRes.status, 200, 'Valid expectedVersion update must return 200');
    assert.strictEqual(updateRes.data.data.version, 2, 'Version must increment to 2');
    pass('Note update / autosave succeeded with version increment: v1 -> v2');

    // 3. Optimistic Concurrency Collision Test: Stale request with expectedVersion: 1
    const staleUpdateRes = await request(
      'PATCH',
      `/api/student/notes/${testNoteId}`,
      {
        content: 'Conflicting simultaneous edit from stale browser tab...',
        expectedVersion: 1,
      },
      studentHeaders
    );
    assert.strictEqual(staleUpdateRes.status, 409, 'Stale expectedVersion update must return 409 Conflict');
    pass('Concurrency control verified: 409 Conflict returned on stale version collision');

    // 4. Toggle Pin
    const pinRes = await request('POST', `/api/student/notes/${testNoteId}/pin`, {}, studentHeaders);
    assert.strictEqual(pinRes.status, 200, 'Pin toggle must return 200');
    assert.strictEqual(pinRes.data.isPinned, false, 'Pin state should toggle to false');

    const pinBackRes = await request('POST', `/api/student/notes/${testNoteId}/pin`, {}, studentHeaders);
    assert.strictEqual(pinBackRes.status, 200, 'Pin toggle back must return 200');
    assert.strictEqual(pinBackRes.data.isPinned, true, 'Pin state should toggle back to true');
    pass('Note pin state toggle verified (true -> false -> true)');

    // 5. Query Notes with Filters
    const queryPinned = await request('GET', '/api/student/notes?isPinned=true', null, studentHeaders);
    assert.strictEqual(queryPinned.status, 200, 'Query pinned notes must return 200');
    assert(queryPinned.data.data.some((n) => n.id === testNoteId), 'Pinned note must appear in filtered query');

    const querySearch = await request('GET', '/api/student/notes?search=Vectors', null, studentHeaders);
    assert.strictEqual(querySearch.status, 200, 'Search query must return 200');
    assert(querySearch.data.data.some((n) => n.id === testNoteId), 'Keyword search must find updated content');
    pass('Notes filtering (isPinned, keyword search) verified');

    // 6. Delete Note
    const deleteRes = await request('DELETE', `/api/student/notes/${testNoteId}`, null, studentHeaders);
    assert.strictEqual(deleteRes.status, 200, 'Note deletion must return 200');

    const getDeletedRes = await request('GET', `/api/student/notes/${testNoteId}`, null, studentHeaders);
    assert.strictEqual(getDeletedRes.status, 404, 'Deleted note must return 404');
    pass('Note deletion and soft-archive lifecycle verified');
  } catch (err) {
    fail('Phase 6 student notes engine', err);
  }

  // Phase 7: Dashboard & Classroom Integration Verification
  console.log('\n--- Phase 7: Dashboard & Classroom Integration Verification ---');
  try {
    // 1. Student dashboard endpoint reflects doubts & notes
    const dashRes = await request('GET', '/api/student/dashboard', null, studentHeaders);
    assert.strictEqual(dashRes.status, 200, 'Student dashboard must return 200');
    assert(dashRes.data.data && dashRes.data.data.doubts, 'Dashboard response must contain doubts data');
    assert(typeof dashRes.data.data.doubts.totalCount === 'number', 'doubts.totalCount must be a number');
    assert(dashRes.data.data.notes, 'Dashboard response must contain notes metrics');
    pass('Dashboard API aggregates authoritative doubts and study notes metrics');

    // 2. Verify pages return 200 HTML
    const doubtsPageRes = await request('GET', '/student/doubts', null, studentHeaders);
    assert.strictEqual(doubtsPageRes.status, 200, '/student/doubts must render 200');
    pass('Page route /student/doubts renders successfully (200 OK)');

    const notesPageRes = await request('GET', '/student/notes', null, studentHeaders);
    assert.strictEqual(notesPageRes.status, 200, '/student/notes must render 200');
    pass('Page route /student/notes renders successfully (200 OK)');

    const adminDoubtsPage = await request('GET', '/admin/doubts', null, adminHeaders);
    assert.strictEqual(adminDoubtsPage.status, 200, '/admin/doubts must render 200');
    pass('Page route /admin/doubts renders successfully (200 OK)');
  } catch (err) {
    fail('Phase 7 integration checks', err);
  }

  // Phase 8: Final Baseline Attempts Hash Verification
  console.log('\n--- Phase 8: Final Baseline Attempts Hash Verification ---');
  try {
    const postCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
    assert(postCheck.valid, `Final attempts invariant check failed: ${postCheck.error}`);
    pass(`Canonical attempts SHA-256 strictly preserved (${postCheck.hash.slice(0, 16)}..., 13 attempts)`);
    pass('Historical attempt data and scores 100% intact');
  } catch (err) {
    fail('Phase 8 final baseline verification', err);
  }

  console.log('\n========================================================================');
  console.log(` RESULTS: ${testsPassed} Passed, ${testsFailed} Failed`);
  console.log('========================================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
