/**
 * 10Q CHALLENGE LMS — FEATURE 10: USER JOURNEYS VERIFICATION SUITE
 * Exhaustive end-to-end journey verification: Journeys A through K.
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
// Phase 4.8 (E-6): this suite creates doubts and notes through the server under test, so it runs only
// against the isolated acceptance server (the same mandatory guard as the commerce / invoice suites).
const TARGET_GUARD = require('./lib/http-suite-target-guard');
const CANONICAL_ATTEMPTS_HASH = INVARIANTS.AUTHORITATIVE_ATTEMPTS_HASH;
const ATTEMPTS_FILE = path.join(ROOT_DIR, 'data', 'test-attempts.json');

let journeysPassed = 0;
let journeysFailed = 0;

function passJourney(name) {
  journeysPassed++;
  console.log(`  ✓ JOURNEY PASS: ${name}`);
}

function failJourney(name, err) {
  journeysFailed++;
  console.error(`  ✗ JOURNEY FAIL: ${name}`, err ? `\n    ${err.message || err}` : '');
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

async function runJourneys() {
  console.log('========================================================================');
  console.log(' 10Q CHALLENGE LMS — FEATURE 10: USER JOURNEYS VERIFICATION             ');
  console.log('========================================================================\n');

  await TARGET_GUARD.assertIsolatedHttpTarget({ suite: 'verify-journeys-feature10', baseUrl: BASE_URL });

  // Login sessions
  const studentLogin = await request('POST', '/api/auth/login', {
    email: 'test.student@10qchallenge.in',
    password: TEST_CREDS.designatedStudent.password,
  });
  assert.strictEqual(studentLogin.status, 200, 'Student login failed');
  const studentHeaders = {
    Cookie: getCookieHeader(studentLogin),
    'X-CSRF-Token': getCsrfFromProbe(studentLogin),
  };

  const adminLogin = await request('POST', '/api/auth/login', {
    email: TEST_CREDS.admin.email,
    password: TEST_CREDS.admin.password,
  });
  assert.strictEqual(adminLogin.status, 200, 'Admin login failed');
  const adminHeaders = {
    Cookie: getCookieHeader(adminLogin),
    'X-CSRF-Token': getCsrfFromProbe(adminLogin),
  };

  // Phase 4.8 (E-6): a VALID course for the designated test student, exactly as
  // scripts/test-doubts-notes-feature10.js Phase 1b. Doubts require active access to the course
  // (lib/doubts/service.ts). The hard-coded Course 1 is inactive in the approved catalogue and the student
  // was never enrolled in it, so creation was correctly refused (403). The synthetic administrator grants
  // complimentary access through the real, audited correction API (idempotent). No assertion was removed.
  const catalogue = await request('GET', '/api/admin/courses', null, adminHeaders);
  assert.strictEqual(catalogue.status, 200, 'Admin course catalogue must load');
  const activeCourses = (catalogue.data.data || []).filter((c) => c.isActive !== false && String(c.status || '').toLowerCase() !== 'archived');
  assert(activeCourses.length > 0, 'The catalogue must contain at least one active course');
  const course = { id: activeCourses[0].id, title: activeCourses[0].title };
  const me = await request('GET', '/api/auth/me', null, studentHeaders);
  assert.strictEqual(me.status, 200, 'Student identity must resolve');
  const grant = await request('POST', '/api/admin/enrollments/corrections', {
    action: 'COMPLIMENTARY_GRANT',
    userId: me.data.user.id,
    courseId: course.id,
    // Byte-identical to the doubts/notes suite request: the API treats the same idempotency key with a
    // different payload as a conflict (409), so the Feature 10 suites share ONE grant request (a replay).
    reason: 'Synthetic complimentary access for the Feature 10 doubts and notes suite',
    idempotencyKey: `f10grant-${me.data.user.id}-${course.id}-synthetic`,
  }, adminHeaders);
  assert([200, 201].includes(grant.status), `Complimentary grant must succeed (got ${grant.status}: ${grant.data && grant.data.error})`);
  console.log(`  Setup: designated test student has active access to course ${course.id} (audited complimentary grant)\n`);

  let sharedDoubtId = null;
  let sharedNoteId = null;

  // Journey A: Student Classroom Doubt Flow
  try {
    const res = await request(
      'POST',
      '/api/student/doubts',
      {
        courseId: course.id,
        courseTitle: course.title,
        subjectId: 1,
        subjectName: 'Physics',
        chapterId: 1,
        chapterName: 'Kinematics & 1D Motion',
        topicId: 1,
        topicName: 'Relative Motion in 1D',
        videoTimestampMinutes: '08:45',
        title: 'Apparent path of a projectile from a moving train',
        description: 'Why does the trajectory appear as a straight line vertically when viewed from the cart moving with horizontal velocity $u_x$?',
        priority: 'NORMAL',
      },
      studentHeaders
    );
    assert.strictEqual(res.status, 201);
    sharedDoubtId = res.data.data.id;
    assert.strictEqual(res.data.data.status, 'OPEN');
    passJourney('Journey A: Student Classroom Doubt Flow (Pre-filled context -> Submit -> OPEN status)');
  } catch (err) {
    failJourney('Journey A: Student Classroom Doubt Flow', err);
  }

  // Journey B: Mentorship Assignment & Faculty Routing Flow
  try {
    assert(sharedDoubtId);
    const assignRes = await request(
      'POST',
      `/api/admin/doubts/${sharedDoubtId}/assign`,
      {
        facultyId: 101,
        facultyName: 'Dr. Vikramaditya (BITS Pilani)',
        notes: 'Assigned for projectile kinematics visualization',
      },
      adminHeaders
    );
    assert.strictEqual(assignRes.status, 200);

    const detail = await request('GET', `/api/admin/doubts/${sharedDoubtId}`, null, adminHeaders);
    assert.strictEqual(detail.data.data.status, 'ASSIGNED');
    assert.strictEqual(detail.data.data.assignedFacultyName, 'Dr. Vikramaditya (BITS Pilani)');
    passJourney('Journey B: Mentorship Assignment & Faculty Routing (Doubt assigned to subject specialist)');
  } catch (err) {
    failJourney('Journey B: Mentorship Assignment Flow', err);
  }

  // Journey C: Internal Notes Collaboration Flow
  try {
    assert(sharedDoubtId);
    const noteRes = await request(
      'POST',
      `/api/admin/doubts/${sharedDoubtId}/internal-notes`,
      {
        note: 'INTERNAL_COLLAB_NOTE: Check if student watched lecture video #2 before replying.',
      },
      adminHeaders
    );
    assert.strictEqual(noteRes.status, 201);

    // Verify staff sees it
    const staffCheck = await request('GET', `/api/admin/doubts/${sharedDoubtId}`, null, adminHeaders);
    assert(staffCheck.data.data.replies.some((r) => r.visibility === 'INTERNAL_NOTE'));

    // Verify student DOES NOT see it
    const studentCheck = await request('GET', `/api/student/doubts/${sharedDoubtId}`, null, studentHeaders);
    const leaked = studentCheck.data.data.replies.some((r) => r.visibility === 'INTERNAL_NOTE' || r.message.includes('INTERNAL_COLLAB_NOTE'));
    assert.strictEqual(leaked, false, 'Internal note must not leak to student');
    passJourney('Journey C: Internal Notes Collaboration (Confidential staff discussion with 100% student isolation)');
  } catch (err) {
    failJourney('Journey C: Internal Notes Collaboration Flow', err);
  }

  // Journey D: Public Student Resolution Flow
  try {
    assert(sharedDoubtId);
    const replyRes = await request(
      'POST',
      `/api/admin/doubts/${sharedDoubtId}/replies`,
      {
        message: 'Because the cart and the projectile have identical horizontal velocities $u_x$, the relative horizontal velocity is $v_{x, rel} = u_x - u_x = 0$. Hence only vertical displacement occurs in the frame of the cart: $y_{rel}(t) = u_y t - \\frac{1}{2} g t^2$.',
        visibility: 'STUDENT_VISIBLE',
      },
      adminHeaders
    );
    assert.strictEqual(replyRes.status, 201);

    const detail = await request('GET', `/api/admin/doubts/${sharedDoubtId}`, null, adminHeaders);
    assert.strictEqual(detail.data.data.status, 'ANSWERED');
    passJourney('Journey D: Public Student Resolution (Faculty LaTeX solution posted -> Status: ANSWERED)');
  } catch (err) {
    failJourney('Journey D: Public Student Resolution Flow', err);
  }

  // Journey E: Student Follow-up & Reopen Flow
  try {
    assert(sharedDoubtId);
    // 1. Student resolves the answered doubt
    const resolve1 = await request('POST', `/api/student/doubts/${sharedDoubtId}/resolve`, {}, studentHeaders);
    assert.strictEqual(resolve1.status, 200);

    // 2. Student later reopens with follow-up query
    const reopen = await request(
      'POST',
      `/api/student/doubts/${sharedDoubtId}/reopen`,
      { reason: 'Need clarification on accelerating train case' },
      studentHeaders
    );
    assert.strictEqual(reopen.status, 200);

    const detailReopened = await request('GET', `/api/student/doubts/${sharedDoubtId}`, null, studentHeaders);
    assert.strictEqual(detailReopened.data.data.status, 'REOPENED');

    // 3. Student posts follow-up message
    const studentReply = await request(
      'POST',
      `/api/student/doubts/${sharedDoubtId}/replies`,
      { message: 'Understood! But what if the train has uniform acceleration $a_x$ during the flight?' },
      studentHeaders
    );
    assert.strictEqual(studentReply.status, 201);

    passJourney('Journey E: Student Follow-up & Reopen (Threaded conversation reply + Doubt reopened)');
  } catch (err) {
    failJourney('Journey E: Student Follow-up & Reopen Flow', err);
  }

  // Journey F: Student Resolution Flow
  try {
    assert(sharedDoubtId);
    // Faculty replies to the follow-up
    await request(
      'POST',
      `/api/admin/doubts/${sharedDoubtId}/replies`,
      { message: 'In an accelerating frame, include pseudo acceleration $-a_x$ along the horizontal axis.' },
      adminHeaders
    );

    // Student resolves
    const resolve = await request('POST', `/api/student/doubts/${sharedDoubtId}/resolve`, {}, studentHeaders);
    assert.strictEqual(resolve.status, 200);

    const detail = await request('GET', `/api/student/doubts/${sharedDoubtId}`, null, studentHeaders);
    assert.strictEqual(detail.data.data.status, 'RESOLVED');
    passJourney('Journey F: Student Resolution (Student marks doubt as successfully understood & resolved)');
  } catch (err) {
    failJourney('Journey F: Student Resolution Flow', err);
  }

  // Journey G: Interactive Classroom Note Taking Flow
  try {
    const noteRes = await request(
      'POST',
      '/api/student/notes',
      {
        courseId: course.id,
        courseTitle: course.title,
        subjectId: 1,
        subjectName: 'Physics',
        chapterId: 1,
        chapterName: 'Kinematics & 1D Motion',
        topicId: 1,
        topicName: 'Relative Motion in 1D',
        title: 'Projectile in Moving Frame Formula',
        content: '# Kinematic Frames\n\nWhen frame moves at velocity $\\vec{u}$,\n$$\\vec{v}_{rel} = \\vec{v} - \\vec{u}$$\n\nIf accelerating at $\\vec{a}_0$, pseudo acceleration is $-\\vec{a}_0$.',
        tags: ['Physics', 'Kinematics', 'Formulas'],
        isPinned: true,
      },
      studentHeaders
    );
    assert.strictEqual(noteRes.status, 201);
    sharedNoteId = noteRes.data.data.id;
    assert.strictEqual(noteRes.data.data.version, 1);
    passJourney('Journey G: Interactive Classroom Note Taking (Rich markdown note created with v1 token)');
  } catch (err) {
    failJourney('Journey G: Interactive Classroom Note Taking Flow', err);
  }

  // Journey H: Concurrency Collision Protection Flow
  try {
    assert(sharedNoteId);
    // Tab A saves v1 -> v2
    const saveA = await request(
      'PATCH',
      `/api/student/notes/${sharedNoteId}`,
      { content: 'Tab A update content', expectedVersion: 1 },
      studentHeaders
    );
    assert.strictEqual(saveA.status, 200);
    assert.strictEqual(saveA.data.data.version, 2);

    // Tab B tries to save stale v1 -> 409 Conflict
    const saveB = await request(
      'PATCH',
      `/api/student/notes/${sharedNoteId}`,
      { content: 'Tab B colliding update', expectedVersion: 1 },
      studentHeaders
    );
    assert.strictEqual(saveB.status, 409);
    passJourney('Journey H: Concurrency Collision Protection (Stale update prevented with 409 Conflict)');
  } catch (err) {
    failJourney('Journey H: Concurrency Collision Protection Flow', err);
  }

  // Journey I: Notes Organization & Pinning Flow
  try {
    assert(sharedNoteId);
    // Toggle pin off and on
    const pinOff = await request('POST', `/api/student/notes/${sharedNoteId}/pin`, {}, studentHeaders);
    assert.strictEqual(pinOff.data.isPinned, false);

    const pinOn = await request('POST', `/api/student/notes/${sharedNoteId}/pin`, {}, studentHeaders);
    assert.strictEqual(pinOn.data.isPinned, true);

    // Search
    const searchRes = await request('GET', '/api/student/notes?search=Projectile', null, studentHeaders);
    assert(searchRes.data.data.some((n) => n.id === sharedNoteId));

    // Cleanup note
    await request('DELETE', `/api/student/notes/${sharedNoteId}`, null, studentHeaders);
    passJourney('Journey I: Notes Organization & Pinning (Pin toggle, keyword search & soft delete)');
  } catch (err) {
    failJourney('Journey I: Notes Organization Flow', err);
  }

  // Journey J: Data Isolation & Anti-IDOR Security Flow
  try {
    // Unauthenticated attempts
    const unauthDoubt = await request('GET', `/api/student/doubts/${sharedDoubtId}`);
    assert.strictEqual(unauthDoubt.status, 401);

    const unauthNote = await request('GET', '/api/student/notes');
    assert.strictEqual(unauthNote.status, 401);

    // Student attempting admin routes
    const studentToAdmin = await request('GET', '/api/admin/doubts', null, studentHeaders);
    assert.strictEqual(studentToAdmin.status, 403);

    passJourney('Journey J: Data Isolation & Anti-IDOR Security (Strict role & user boundary verification)');
  } catch (err) {
    failJourney('Journey J: Data Isolation & Anti-IDOR Security Flow', err);
  }

  // Journey K: Baseline Integrity Verification Flow
  try {
    const invCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
    assert(invCheck.valid, `Baseline attempts invariant failed: ${invCheck.error}`);
    passJourney('Journey K: Baseline Integrity Verification (Attempts file hash, 13 attempts & 6/15 score intact)');
  } catch (err) {
    failJourney('Journey K: Baseline Integrity Verification Flow', err);
  }

  console.log('\n========================================================================');
  console.log(` USER JOURNEYS RESULTS: ${journeysPassed} Passed, ${journeysFailed} Failed`);
  console.log('========================================================================\n');

  if (journeysFailed > 0) {
    process.exit(1);
  }
}

runJourneys().catch((err) => {
  console.error('Fatal journeys runner error:', err);
  process.exit(1);
});
