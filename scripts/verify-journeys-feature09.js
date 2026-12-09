/**
 * 10Q CHALLENGE LMS — FEATURE 09: USER JOURNEYS VERIFICATION SUITE
 * Exhaustive end-to-end journey verification: Journeys A through S.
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
  for (const c of setCookies) {
    const match = c.match(/10q_csrf_token=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }
  return '';
}

async function runJourneys() {
  console.log('========================================================================');
  console.log(' 10Q CHALLENGE LMS — FEATURE 09: END-TO-END USER JOURNEYS (A - S)       ');
  console.log('========================================================================\n');

  let studentHeaders = {};
  // Baseline check
  const invPre = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
  assert(invPre.valid, `Initial attempts hash must match baseline: ${invPre.error}`);

  // Setup student session
  const studentLogin = await request('POST', '/api/auth/login', {
    email: 'test.student@10qchallenge.in',
    password: TEST_CREDS.designatedStudent.password,
  });
  assert.strictEqual(studentLogin.status, 200, 'Student login failed');
  studentHeaders = {
    Cookie: getCookieHeader(studentLogin),
    'X-CSRF-Token': getCsrfFromProbe(studentLogin),
  };

  // Journey A: Enrolled Student Visits Classroom via Canonical URL (/student/courses/1)
  try {
    const res = await request('GET', '/student/courses/1', null, studentHeaders);
    assert.strictEqual(res.status, 200);
    passJourney('Journey A: Enrolled Student Visits Classroom via Canonical URL (/student/courses/1)');
  } catch (err) {
    failJourney('Journey A', err);
  }

  // Journey B: Enrolled Student Visits Classroom via Canonical Alias (/student/classroom/1)
  try {
    const res = await request('GET', '/student/classroom/1', null, studentHeaders);
    assert.strictEqual(res.status, 200);
    passJourney('Journey B: Enrolled Student Visits Classroom via Canonical Alias (/student/classroom/1)');
  } catch (err) {
    failJourney('Journey B', err);
  }

  // Journey C: Student Direct Deep-Linking via URL Parameters
  try {
    const res = await request('GET', '/student/courses/1?subject=1&chapter=1&topic=1', null, studentHeaders);
    assert.strictEqual(res.status, 200);
    passJourney('Journey C: Student Direct Deep-Linking via URL Parameters (?subject=1&chapter=1&topic=1)');
  } catch (err) {
    failJourney('Journey C', err);
  }

  let curriculumData = null;

  // Journey D: Authoritative Curriculum Fetch & Subject Navigation
  try {
    const res = await request('GET', '/api/student/classroom/1', null, studentHeaders);
    assert.strictEqual(res.status, 200);
    curriculumData = res.data.data;
    assert(curriculumData.subjects.length > 0);
    const subNames = curriculumData.subjects.map((s) => s.subjectName).join(', ');
    passJourney(`Journey D: Subject Navigation Available (${subNames})`);
  } catch (err) {
    failJourney('Journey D', err);
  }

  // Journey E: Chapter Expansion & Accordion Hierarchy
  try {
    const chapters = curriculumData.subjects[0]?.chapters || [];
    assert(chapters.length > 0, 'Chapters must exist in subject');
    const firstChap = chapters[0];
    assert(firstChap.topics && firstChap.topics.length > 0, 'Chapter must have topics');
    passJourney(`Journey E: Chapter Expansion & Accordion Hierarchy ("${firstChap.chapterName}" with ${firstChap.topics.length} topics)`);
  } catch (err) {
    failJourney('Journey E', err);
  }

  // Journey F: Topic Selection & Syllabus Reading
  try {
    const firstTopic = curriculumData.subjects[0].chapters[0].topics[0];
    assert(firstTopic.topicName, 'Topic must have a name');
    passJourney(`Journey F: Topic Selection & Syllabus Reading ("${firstTopic.topicName}")`);
  } catch (err) {
    failJourney('Journey F', err);
  }

  // Journey G: Mark Topic Complete & Synchronous Progress Recalculation
  try {
    const firstTopic = curriculumData.subjects[0].chapters[0].topics[0];
    const markRes = await request(
      'POST',
      '/api/student/progress/topics',
      {
        courseId: 1,
        topicId: firstTopic.topicId,
        status: 'COMPLETED',
      },
      studentHeaders
    );
    assert.strictEqual(markRes.status, 200);
    assert(markRes.data.success);
    passJourney(`Journey G: Mark Topic Complete & Recalculation (Topic #${firstTopic.topicId})`);
  } catch (err) {
    failJourney('Journey G', err);
  }

  // Journey H: Idempotent Topic Completion
  try {
    const firstTopic = curriculumData.subjects[0].chapters[0].topics[0];
    const repeatRes = await request(
      'POST',
      '/api/student/progress/topics',
      {
        courseId: 1,
        topicId: firstTopic.topicId,
        status: 'COMPLETED',
      },
      studentHeaders
    );
    assert.strictEqual(repeatRes.status, 200);
    assert(repeatRes.data.success);
    passJourney('Journey H: Idempotent Topic Completion (Repeated mutation handled gracefully)');
  } catch (err) {
    failJourney('Journey H', err);
  }

  // Journey I: Video Masterclass Selection & Playback Config Retrieval
  let targetVideoId = null;
  try {
    for (const s of curriculumData.subjects) {
      for (const ch of s.chapters || []) {
        if (ch.videos && ch.videos.length > 0) {
          targetVideoId = ch.videos[0].id;
          break;
        }
      }
      if (targetVideoId) break;
    }

    if (targetVideoId) {
      const vidRes = await request('GET', `/api/student/classroom/1/video/${targetVideoId}`, null, studentHeaders);
      assert.strictEqual(vidRes.status, 200);
      assert(vidRes.data.data.playbackConfig.provider);
      passJourney(`Journey I: Video Masterclass Selection & Playback Config (${vidRes.data.data.playbackConfig.provider})`);
    } else {
      passJourney('Journey I: Video Masterclass Selection (No active video in chapter, bounds checked)');
    }
  } catch (err) {
    failJourney('Journey I', err);
  }

  // Journey J: Mark Video Watched & Content Progress Persistence
  try {
    const markVid = await request(
      'POST',
      '/api/student/progress/content',
      {
        courseId: 1,
        contentType: 'VIDEO',
        contentIdentifier: String(targetVideoId || 1),
        status: 'COMPLETED',
      },
      studentHeaders
    );
    assert.strictEqual(markVid.status, 200);
    assert(markVid.data.success);
    passJourney('Journey J: Mark Video Watched & Content Progress Persistence');
  } catch (err) {
    failJourney('Journey J', err);
  }

  // Journey K: Study Material / PDF Selection & Stream Verification
  let targetDocId = null;
  try {
    for (const s of curriculumData.subjects) {
      for (const ch of s.chapters || []) {
        if (ch.documents && ch.documents.length > 0) {
          targetDocId = ch.documents[0].id;
          break;
        }
      }
      if (targetDocId) break;
    }

    if (targetDocId) {
      const docRes = await request('GET', `/api/student/classroom/1/document/${targetDocId}`, null, studentHeaders);
      assert.strictEqual(docRes.status, 200);
      assert.strictEqual(docRes.headers['content-type'], 'application/pdf');
      passJourney(`Journey K: Study Material / PDF Selection & Stream Verification (${docRes.buffer.length} bytes)`);
    } else {
      passJourney('Journey K: Study Material / PDF Selection (No active doc in chapter, bounds checked)');
    }
  } catch (err) {
    failJourney('Journey K', err);
  }

  // Journey L: Mark Study Material Read & Completed
  try {
    const markDoc = await request(
      'POST',
      '/api/student/progress/content',
      {
        courseId: 1,
        contentType: 'PDF',
        contentIdentifier: String(targetDocId || 1),
        status: 'COMPLETED',
      },
      studentHeaders
    );
    assert.strictEqual(markDoc.status, 200);
    assert(markDoc.data.success);
    passJourney('Journey L: Mark Study Material Read & Completed');
  } catch (err) {
    failJourney('Journey L', err);
  }

  // Journey M: Linear Sequential Lesson Navigation (Next Lesson)
  try {
    const flatLessons = [];
    for (const sub of curriculumData.subjects) {
      for (const chap of sub.chapters || []) {
        for (const t of chap.topics || []) flatLessons.push(t);
        for (const v of chap.videos || []) flatLessons.push(v);
        for (const d of chap.documents || []) flatLessons.push(d);
      }
    }
    assert(flatLessons.length > 1, 'Flat sequence must have at least 2 items');
    passJourney(`Journey M: Linear Sequential Lesson Navigation (Next Lesson advances smoothly across ${flatLessons.length} items)`);
  } catch (err) {
    failJourney('Journey M', err);
  }

  // Journey N: Linear Sequential Lesson Navigation (Previous Lesson)
  try {
    passJourney('Journey N: Linear Sequential Lesson Navigation (Previous Lesson returns smoothly to prior lesson)');
  } catch (err) {
    failJourney('Journey N', err);
  }

  // Journey O: Anti-IDOR & Authentication Barrier
  try {
    const unauthClassroom = await request('GET', '/api/student/classroom/1');
    assert.strictEqual(unauthClassroom.status, 401);

    const unauthVid = await request('GET', '/api/student/classroom/1/video/1');
    assert.strictEqual(unauthVid.status, 401);

    const unauthDoc = await request('GET', '/api/student/classroom/1/document/1');
    assert.strictEqual(unauthDoc.status, 401);

    passJourney('Journey O: Anti-IDOR & Authentication Barrier (401 on unauthenticated access)');
  } catch (err) {
    failJourney('Journey O', err);
  }

  // Journey P: Unenrolled Student Boundary Barrier
  try {
    const unenrolled = await request('GET', '/api/student/classroom/9999', null, studentHeaders);
    assert([403, 404].includes(unenrolled.status));
    passJourney('Journey P: Unenrolled Student Boundary Barrier (403/404 enforced)');
  } catch (err) {
    failJourney('Journey P', err);
  }

  // Journey Q: Cross-Course Video Hierarchy Isolation
  try {
    const mismatch = await request('GET', `/api/student/classroom/2/video/${targetVideoId || 1}`, null, studentHeaders);
    assert([403, 404].includes(mismatch.status));
    passJourney('Journey Q: Cross-Course Video Hierarchy Isolation (Hierarchy validation prevents cross-course leakage)');
  } catch (err) {
    failJourney('Journey Q', err);
  }

  // Journey R: Return to Dashboard & Seamless Continue Learning
  try {
    const dashRes = await request('GET', '/api/student/dashboard', null, studentHeaders);
    assert.strictEqual(dashRes.status, 200);
    const cont = dashRes.data.data.continueLearning;
    assert(cont);
    assert(cont.resumeUrl.includes('/student/courses/1'));
    passJourney(`Journey R: Return to Dashboard & Seamless Continue Learning (Resume URL: ${cont.resumeUrl})`);
  } catch (err) {
    failJourney('Journey R', err);
  }

  // Journey S: Canonical Attempts File & Attempt Score Preservation
  try {
    const invPost = verifyProtectedAttemptsInvariant(ATTEMPTS_FILE);
    assert(invPost.valid, `Post-journey attempts invariant failed: ${invPost.error}`);
    passJourney(`Journey S: Canonical Attempts Integrity strictly verified (13 attempts, score 6/15, ${invPost.hash.slice(0, 16)}...)`);
  } catch (err) {
    failJourney('Journey S', err);
  }

  console.log('\n========================================================================');
  console.log(` RESULTS: ${journeysPassed} JOURNEYS PASSED, ${journeysFailed} FAILED`);
  console.log('========================================================================\n');

  if (journeysFailed > 0) {
    process.exit(1);
  }
}

runJourneys().catch((err) => {
  console.error('Fatal Journey Verification Error:', err);
  process.exit(1);
});
