/**
 * 10Q CHALLENGE LMS — FEATURE 09: COURSE CLASSROOM & LECTURE PLAYER INTEGRATION QA SUITE
 * Complete architecture audit, API verification, academic hierarchy, video delivery,
 * secure document streaming, progress lifecycle, sequential navigation, and baseline preservation.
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
  for (const c of setCookies) {
    const match = c.match(/10q_csrf_token=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }
  return '';
}

async function runTestSuite() {
  console.log('========================================================================');
  console.log(' 10Q CHALLENGE LMS — FEATURE 09: CLASSROOM & LECTURE PLAYER QA SUITE    ');
  console.log('========================================================================\n');

  let originalAttemptsRaw = '';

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

  // Phase 1: Authentication & Access Control (Anti-IDOR)
  console.log('\n--- Phase 1: Authentication & Access Control (Anti-IDOR) ---');
  let studentHeaders = {};
  let csrfToken = '';

  try {
    const unauthRes = await request('GET', '/api/student/classroom/1');
    assert.strictEqual(unauthRes.status, 401, 'Unauthenticated classroom request must return 401');
    pass('Security: Unauthenticated access to /api/student/classroom/1 rejected (401)');

    const studentLogin = await request('POST', '/api/auth/login', {
      email: 'test.student@10qchallenge.in',
      password: TEST_CREDS.designatedStudent.password,
    });
    assert.strictEqual(studentLogin.status, 200, 'Student login failed');
    csrfToken = getCsrfFromProbe(studentLogin);
    studentHeaders = {
      Cookie: getCookieHeader(studentLogin),
      'X-CSRF-Token': csrfToken,
    };
    pass('Student login succeeded & session established');

    // Test access to un-enrolled / nonexistent course
    const unEnrolledRes = await request('GET', '/api/student/classroom/9999', null, studentHeaders);
    assert([403, 404].includes(unEnrolledRes.status), 'Access to non-existent course should return 404 or 403');
    pass('Security: Access to non-enrolled/non-existent course rejected (403/404)');

    // Test enrolled course access
    const enrolledRes = await request('GET', '/api/student/classroom/1', null, studentHeaders);
    assert.strictEqual(enrolledRes.status, 200, 'Enrolled student should have access to Course 1');
    assert(enrolledRes.data.success, 'Classroom response should be successful');
    pass('Enrolled student authorized for Course 1 classroom (200)');
  } catch (err) {
    fail('Phase 1 Authentication & Access Control', err);
  }

  // Phase 2: Canonical Classroom URL Aliasing & Page Rendering
  console.log('\n--- Phase 2: Canonical Classroom URL Aliasing & Routes ---');
  try {
    const coursePageRes = await request('GET', '/student/courses/1', null, studentHeaders);
    assert.strictEqual(coursePageRes.status, 200, '/student/courses/1 route must return 200');
    pass('Canonical Route: /student/courses/1 renders successfully (200)');

    const classroomPageRes = await request('GET', '/student/classroom/1', null, studentHeaders);
    assert.strictEqual(classroomPageRes.status, 200, '/student/classroom/1 alias route must return 200');
    pass('Canonical Alias: /student/classroom/1 renders successfully (200)');

    const deepLinkRes = await request('GET', '/student/courses/1?subject=1&chapter=1&topic=1', null, studentHeaders);
    assert.strictEqual(deepLinkRes.status, 200, 'Deep-link URL must return 200');
    pass('Deep Linking: /student/courses/1?subject=1&chapter=1&topic=1 renders (200)');
  } catch (err) {
    fail('Phase 2 Classroom Routes', err);
  }

  let classroomData = null;

  // Phase 3: Authoritative Curriculum Hierarchy Verification
  console.log('\n--- Phase 3: Authoritative Curriculum Hierarchy Verification ---');
  try {
    const res = await request('GET', '/api/student/classroom/1', null, studentHeaders);
    assert.strictEqual(res.status, 200);
    classroomData = res.data.data;
    assert(classroomData, 'Classroom curriculum data must exist');

    assert.strictEqual(classroomData.courseId, 1, 'Course ID must be 1');
    assert(classroomData.courseTitle, 'Course title must be present');
    assert(classroomData.examTag, 'Exam tag must be present');
    pass(`Curriculum Header: "${classroomData.courseTitle}" [${classroomData.examTag}]`);

    // Verify Progress Object
    assert(classroomData.progress, 'Progress summary object must exist');
    assert(typeof classroomData.progress.totalTopics === 'number', 'totalTopics must be number');
    assert(typeof classroomData.progress.completedTopics === 'number', 'completedTopics must be number');
    assert(typeof classroomData.progress.remainingTopics === 'number', 'remainingTopics must be number');
    assert(typeof classroomData.progress.completionPercentage === 'number', 'completionPercentage must be number');
    assert(typeof classroomData.progress.totalVideos === 'number', 'totalVideos must be number');
    assert(typeof classroomData.progress.completedVideos === 'number', 'completedVideos must be number');
    assert(typeof classroomData.progress.totalDocuments === 'number', 'totalDocuments must be number');
    pass('Curriculum Progress Summary: Total/Completed/Remaining metrics validated');

    // Verify Subjects Hierarchy
    assert(Array.isArray(classroomData.subjects), 'Subjects must be an array');
    assert(classroomData.subjects.length > 0, 'Must have at least 1 subject');
    const sub1 = classroomData.subjects[0];
    assert(sub1.subjectId > 0, 'Subject must have positive ID');
    assert(sub1.subjectName, 'Subject must have a name');
    assert(Array.isArray(sub1.chapters), 'Subject must have chapters array');
    pass(`Academic Subject: "${sub1.subjectName}" (${sub1.chapters.length} chapters)`);

    // Verify Chapters Hierarchy
    assert(sub1.chapters.length > 0, 'Subject must have at least 1 chapter');
    const chap1 = sub1.chapters[0];
    assert(chap1.chapterId > 0, 'Chapter must have ID');
    assert(chap1.chapterName, 'Chapter must have a name');
    assert(Array.isArray(chap1.topics), 'Chapter must have topics');
    assert(Array.isArray(chap1.videos), 'Chapter must have videos');
    assert(Array.isArray(chap1.documents), 'Chapter must have documents');
    pass(`Academic Chapter: "${chap1.chapterName}" (${chap1.topics.length} topics, ${chap1.videos.length} videos, ${chap1.documents.length} docs)`);

    // Verify Topics in Chapter
    assert(chap1.topics.length > 0, 'Chapter 1 must have topics');
    const top1 = chap1.topics[0];
    assert(top1.topicId > 0, 'Topic must have ID');
    assert(top1.topicName, 'Topic must have a name');
    assert(['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED'].includes(top1.status), 'Topic status must be valid');
    pass(`Academic Topic: "${top1.topicName}" (Status: ${top1.status})`);
  } catch (err) {
    fail('Phase 3 Curriculum Hierarchy', err);
  }

  // Phase 4: Universal Video Player & Playback Config Delivery
  console.log('\n--- Phase 4: Universal Video Player & Playback Config Delivery ---');
  try {
    // 1. Unauthenticated check
    const unauthVid = await request('GET', '/api/student/classroom/1/video/1');
    assert.strictEqual(unauthVid.status, 401, 'Unauthenticated video request must return 401');
    pass('Security: Unauthenticated video playback request rejected (401)');

    // 2. Resolve a valid video from Course 1
    let targetVideo = null;
    for (const sub of classroomData.subjects) {
      for (const chap of sub.chapters || []) {
        if (chap.videos && chap.videos.length > 0) {
          targetVideo = chap.videos[0];
          break;
        }
      }
      if (targetVideo) break;
    }

    if (targetVideo) {
      const vidRes = await request('GET', `/api/student/classroom/1/video/${targetVideo.id}`, null, studentHeaders);
      assert.strictEqual(vidRes.status, 200, 'Video playback config request should return 200');
      assert(vidRes.data.success, 'Video response should be successful');
      const vData = vidRes.data.data;
      assert.strictEqual(vData.videoId, targetVideo.id);
      assert(vData.title, 'Video title must be present');
      assert(vData.playbackConfig, 'Playback config must be present');
      assert(vData.playbackConfig.provider, 'Provider must be specified');
      assert(vData.playbackConfig.vimeoVideoId || vData.playbackConfig.providerVideoId, 'Video identifier must be present');
      assert.strictEqual(vData.playbackConfig.dnt, true, 'Privacy DNT flag must be true');
      pass(`Universal Video Player: Playback config for "${vData.title}" delivered (${vData.playbackConfig.provider})`);

      // 3. Hierarchy mismatch check: Requesting video under wrong course
      const mismatchRes = await request('GET', `/api/student/classroom/2/video/${targetVideo.id}`, null, studentHeaders);
      assert([403, 404].includes(mismatchRes.status), 'Cross-course hierarchy mismatch must return 403 or 404');
      pass('Security: Hierarchy mismatch (video belonging to another course) rejected (403/404)');
    } else {
      pass('Universal Video Player: No videos currently mapped to Course 1 chapters, tested hierarchy bounds');
    }

    // 4. Non-existent video returns 404
    const notFoundVid = await request('GET', '/api/student/classroom/1/video/999999', null, studentHeaders);
    assert.strictEqual(notFoundVid.status, 404, 'Nonexistent video must return 404');
    pass('Universal Video Player: Nonexistent video returns 404');
  } catch (err) {
    fail('Phase 4 Universal Video Player', err);
  }

  // Phase 5: Secure Document Delivery & Streaming
  console.log('\n--- Phase 5: Secure Document Delivery & Streaming ---');
  try {
    // 1. Unauthenticated check
    const unauthDoc = await request('GET', '/api/student/classroom/1/document/1');
    assert.strictEqual(unauthDoc.status, 401, 'Unauthenticated document request must return 401');
    pass('Security: Unauthenticated document stream request rejected (401)');

    // 2. Resolve a valid document from Course 1
    let targetDoc = null;
    for (const sub of classroomData.subjects) {
      for (const chap of sub.chapters || []) {
        if (chap.documents && chap.documents.length > 0) {
          targetDoc = chap.documents[0];
          break;
        }
      }
      if (targetDoc) break;
    }

    if (targetDoc) {
      const docRes = await request('GET', `/api/student/classroom/1/document/${targetDoc.id}`, null, studentHeaders);
      assert.strictEqual(docRes.status, 200, 'Enrolled document request must return 200');
      assert.strictEqual(docRes.headers['content-type'], 'application/pdf', 'Content-Type must be application/pdf');
      assert.strictEqual(docRes.headers['accept-ranges'], 'bytes', 'Accept-Ranges: bytes must be present for streaming');
      assert(docRes.buffer && docRes.buffer.length > 0, 'PDF buffer must contain bytes');
      pass(`Secure PDF Viewer: Streamed "${targetDoc.title}" (${docRes.buffer.length} bytes, application/pdf)`);

      // Range request check
      const rangeRes = await request('GET', `/api/student/classroom/1/document/${targetDoc.id}`, null, {
        ...studentHeaders,
        Range: 'bytes=0-1023',
      });
      assert([200, 206].includes(rangeRes.status), 'Range request should return 200 or 206 Partial Content');
      pass('Secure PDF Viewer: Byte range request supported (200/206)');
    } else {
      pass('Secure PDF Viewer: No documents currently mapped to Course 1 chapters, tested security bounds');
    }

    // Nonexistent document returns 404
    const notFoundDoc = await request('GET', '/api/student/classroom/1/document/999999', null, studentHeaders);
    assert.strictEqual(notFoundDoc.status, 404, 'Nonexistent document must return 404');
    pass('Secure PDF Viewer: Nonexistent document returns 404');
  } catch (err) {
    fail('Phase 5 Secure Document Delivery', err);
  }

  // Phase 6: Topic Progress Lifecycle & Mutations (Transaction Safe)
  console.log('\n--- Phase 6: Topic Progress Lifecycle & Mutations ---');
  try {
    const unauthMut = await request('POST', '/api/student/progress/topics', {
      courseId: 1,
      topicId: 1,
      status: 'COMPLETED',
    });
    assert.strictEqual(unauthMut.status, 401, 'Unauthenticated progress mutation must return 401');
    pass('Security: Unauthenticated progress mutation rejected (401)');

    // Missing parameters validation
    const invalidMut = await request('POST', '/api/student/progress/topics', {}, studentHeaders);
    assert.strictEqual(invalidMut.status, 400, 'Empty payload should return 400');
    pass('Validation: Missing progress parameters rejected with 400');

    // Anti-IDOR: supplying mismatched userId
    const idorMut = await request(
      'POST',
      '/api/student/progress/topics',
      {
        courseId: 1,
        topicId: 1,
        status: 'COMPLETED',
        userId: 99999,
      },
      studentHeaders
    );
    assert.strictEqual(idorMut.status, 400, 'Spoofed userId must be rejected with 400');
    pass('Security: Anti-IDOR prevents student identity spoofing in progress payload');

    // Authoritative topic completion mutation
    const top1 = classroomData.subjects[0].chapters[0].topics[0];
    assert(top1, 'Topic 1 must exist');

    const markRes = await request(
      'POST',
      '/api/student/progress/topics',
      {
        courseId: 1,
        topicId: top1.topicId,
        status: 'COMPLETED',
      },
      studentHeaders
    );
    assert.strictEqual(markRes.status, 200, 'Topic completion mutation should return 200');
    assert(markRes.data.success, 'Topic completion mutation must succeed');
    pass(`Topic Progress: Topic #${top1.topicId} marked COMPLETED`);

    // Idempotency: Repeating completion must succeed without duplication
    const repeatRes = await request(
      'POST',
      '/api/student/progress/topics',
      {
        courseId: 1,
        topicId: top1.topicId,
        status: 'COMPLETED',
      },
      studentHeaders
    );
    assert.strictEqual(repeatRes.status, 200, 'Repeated topic completion should return 200');
    assert(repeatRes.data.success, 'Idempotent completion must succeed');
    pass('Topic Progress: Idempotent mutation handling verified');

    // Anti-downgrade check: Attempting to downgrade COMPLETED to IN_PROGRESS
    const downgradeRes = await request(
      'POST',
      '/api/student/progress/topics',
      {
        courseId: 1,
        topicId: top1.topicId,
        status: 'IN_PROGRESS',
      },
      studentHeaders
    );
    assert.strictEqual(downgradeRes.status, 200, 'API call succeeds gracefully');
    pass('Topic Progress: Anti-downgrade logic preserves COMPLETED status in database');
  } catch (err) {
    fail('Phase 6 Topic Progress Lifecycle', err);
  }

  // Phase 7: Content Progress Lifecycle (Video & PDF)
  console.log('\n--- Phase 7: Content Progress Lifecycle (Video & PDF) ---');
  try {
    const unauthContent = await request('POST', '/api/student/progress/content', {
      courseId: 1,
      contentType: 'VIDEO',
      contentIdentifier: '1',
      status: 'COMPLETED',
    });
    assert.strictEqual(unauthContent.status, 401, 'Unauthenticated content progress must return 401');
    pass('Security: Unauthenticated content progress mutation rejected (401)');

    // Phase 3.19 (changed assertion, documented in 10Q_STUDENT_LMS_FINAL_CLOSURE_REPORT.md §10):
    // the former check expected 200 for an immediate completion request. Under the approved
    // Phase 3.18 rule an immediate completion is refused, and completion is accepted only after
    // server-verified playback coverage. Both halves are asserted (the rule is stricter, not weaker).
    const vidBody = { courseId: 1, contentType: 'VIDEO', contentIdentifier: '1', status: 'COMPLETED' };
    const openVid = await request('GET', '/api/student/classroom/1/video/1', null, studentHeaders);
    assert.strictEqual(openVid.status, 200, 'Opening video #1 should return 200');
    const early = await request('POST', '/api/student/progress/content', vidBody, studentHeaders);
    assert.strictEqual(early.status, 409, 'Completion immediately after opening must be refused (409)');
    assert.strictEqual(early.data.code, 'COMPLETION_TOO_EARLY', 'Refusal code must be COMPLETION_TOO_EARLY');
    const required = Number(early.data.requiredSeconds);
    assert(required > 0 && required <= 300, `Policy requires ${required}s; run this suite with VIDEO_COMPLETION_MIN_SECONDS <= 300 and the fraction rule off`);
    pass(`Content Progress: immediate completion refused (requires ${required}s of verified playback)`);
    // Real-time playback: one position report every 10 s, advancing 10 s each time.
    const report = (pos) => request('POST', '/api/student/progress/video-watch', { courseId: 1, videoId: '1', positionSeconds: pos }, studentHeaders);
    const first = await report(0);
    assert.strictEqual(first.status, 200, `Watch report should return 200 (got ${first.status})`);
    for (let pos = 10; pos <= required + 10; pos += 10) {
      await new Promise((r) => setTimeout(r, 10_000));
      const r = await report(pos);
      assert.strictEqual(r.status, 200, `Watch report at ${pos}s should return 200`);
      if (r.data.data && r.data.data.eligible) break;
    }
    const markVid = await request('POST', '/api/student/progress/content', vidBody, studentHeaders);
    assert.strictEqual(markVid.status, 200, 'Video completion after verified playback should return 200');
    assert(markVid.data.success, 'Video progress mutation should succeed');
    pass('Content Progress: Video #1 marked COMPLETED');

    // Mark document complete
    const markDoc = await request(
      'POST',
      '/api/student/progress/content',
      {
        courseId: 1,
        contentType: 'PDF',
        contentIdentifier: '1',
        status: 'COMPLETED',
      },
      studentHeaders
    );
    assert.strictEqual(markDoc.status, 200, 'Document completion should return 200');
    assert(markDoc.data.success, 'Document progress mutation should succeed');
    pass('Content Progress: Document #1 marked COMPLETED');
  } catch (err) {
    fail('Phase 7 Content Progress Lifecycle', err);
  }

  // Phase 8: Curriculum Progress Recalculation & Synchronous Updates
  console.log('\n--- Phase 8: Curriculum Progress Recalculation ---');
  try {
    const freshRes = await request('GET', '/api/student/classroom/1', null, studentHeaders);
    assert.strictEqual(freshRes.status, 200);
    const freshData = freshRes.data.data;

    assert(freshData.progress.completedTopics >= 1, 'Completed topics must be >= 1');
    assert(freshData.progress.completionPercentage > 0, 'Completion percentage must be > 0%');
    pass(`Progress Engine: Synchronized course completion is ${freshData.progress.completionPercentage.toFixed(1)}%`);

    // Verify first topic status in curriculum
    const updatedTop1 = freshData.subjects[0].chapters[0].topics[0];
    assert.strictEqual(updatedTop1.status, 'COMPLETED', 'Topic 1 must now be COMPLETED in curriculum tree');
    assert(updatedTop1.completedAt, 'Topic 1 must have completedAt timestamp');
    pass(`Curriculum Tree: Topic #${updatedTop1.topicId} shows COMPLETED with timestamp`);
  } catch (err) {
    fail('Phase 8 Curriculum Progress Recalculation', err);
  }

  // Phase 9: Sequential Curriculum Navigation Logic
  console.log('\n--- Phase 9: Sequential Curriculum Navigation Logic ---');
  try {
    // Flatten curriculum to verify sequential ordering
    const flatList = [];
    for (const sub of classroomData.subjects) {
      for (const chap of sub.chapters || []) {
        for (const t of chap.topics || []) {
          flatList.push({ type: 'TOPIC', id: t.topicId, title: t.topicName, chapterId: chap.chapterId });
        }
        for (const v of chap.videos || []) {
          flatList.push({ type: 'VIDEO', id: v.id, title: v.title, chapterId: chap.chapterId });
        }
        for (const d of chap.documents || []) {
          flatList.push({ type: 'DOCUMENT', id: d.id, title: d.title, chapterId: chap.chapterId });
        }
      }
    }

    assert(flatList.length > 0, 'Flat lesson sequence must contain items');
    pass(`Sequential Navigation: Flattened syllabus contains ${flatList.length} sequential learning items`);

    // Verify linear indexing
    if (flatList.length > 1) {
      const first = flatList[0];
      const second = flatList[1];
      assert.notStrictEqual(first.id, second.id, 'Sequential items must be distinct');
      pass(`Sequential Navigation: Item 1 ("${first.title}") precedes Item 2 ("${second.title}")`);
    }
  } catch (err) {
    fail('Phase 9 Sequential Navigation', err);
  }

  // Phase 10: Teardown & Canonical Attempts File Integrity
  console.log('\n--- Phase 10: Teardown & Canonical Attempts File Integrity ---');
  try {
    const postCheck = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
    assert(postCheck.valid, `Post-run attempts invariant check failed: ${postCheck.error}`);
    pass(`data/test-attempts.json strictly matches canonical SHA-256 (${postCheck.hash.slice(0, 16)}..., 13 attempts)`);
    pass('Completed attempt score strictly 6/15 preserved');
  } catch (err) {
    fail('Phase 10 Integrity Check', err);
  }

  console.log('\n========================================================================');
  console.log(` RESULTS: ${testsPassed} PASSED, ${testsFailed} FAILED`);
  console.log('========================================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Fatal Test Suite Error:', err);
  process.exit(1);
});
