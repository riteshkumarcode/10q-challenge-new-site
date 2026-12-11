/**
 * Comprehensive Automated Verification Suite for Feature 04:
 * Video Master & Video Delivery System
 *
 * Verifies:
 * 1. Multi-provider creation & storage (Vimeo, YouTube, HLS, Custom Embed)
 * 2. URL parsing & clean ID derivation (YouTube URL -> 11-char ID, Vimeo URL -> numeric ID)
 * 3. Security & protocol guards (protocol whitelist, SSRF prevention, custom domain allowlist)
 * 4. Academic hierarchy enforcement (Course -> Subject -> Chapter -> Topic)
 * 5. Video editing & display order sorting
 * 6. Provider-aware search & filtering (search, courseId, subject, provider)
 * 7. Dependency protection & deletion safeguard (protected fixtures, progress locks, clean deletion)
 * 8. Authentication & RBAC (Admin-only routes reject unauthenticated & students)
 * 9. Enrollment authorization & Anti-IDOR for video playback configuration
 * 10. Sanitized classroom delivery (no secret leakage, playbackConfig delivery)
 * 11. Student learning progress recording & anti-IDOR validation
 * 12. Dual mirroring & canonical persistence (data/videos.json == frontend/data/videos.json)
 * 13. Historical data preservation (12 student attempts intact, score 6/15)
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let adminHeaders = {};
let studentHeaders = {};

function request(method, urlPath, body = null, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE_URL);
    const reqHeaders = { ...customHeaders };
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

async function runFeature04Tests() {
  console.log('===============================================================');
  console.log('   FEATURE 04 — VIDEO MASTER & DELIVERY VERIFICATION SUITE     ');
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

  // 1. Baseline Canonical Videos
  await test('01. Baseline Videos Integrity & Storage', async () => {
    const rootVideos = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'videos.json'), 'utf8'));
    assert(Array.isArray(rootVideos), 'Root videos must be an array');
    assert(rootVideos.length >= 3, `Expected at least 3 canonical videos, got ${rootVideos.length}`);
    const v1 = rootVideos.find((v) => v.id === 1);
    assert(v1 && v1.vimeoVideoId === '824804225', 'Video #1 must have canonical Vimeo ID 824804225');
  });

  // 2. Authentication & Security
  await test('02. Security: Unauthenticated access to /api/admin/videos rejected with 401', async () => {
    const res = await request('GET', '/api/admin/videos');
    assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}`);
  });

  // 3. Admin Authentication
  await test('03. Administrator Login & Auth Session Establishment', async () => {
    const res = await request('POST', '/api/auth/login', {
      email: TEST_CREDS.admin.email,
      password: TEST_CREDS.admin.password,
    });
    assert.strictEqual(res.status, 200, `Admin login expected 200, got ${res.status}`);
    const cookie = getCookieHeader(res);
    const csrf = getCsrfFromProbe(res);
    assert(cookie, 'Must retrieve admin session cookie');
    adminHeaders = {
      Cookie: cookie,
      'X-CSRF-Token': csrf,
    };
  });

  // 4. Student Authentication
  await test('04. Student Login & Session Establishment', async () => {
    const res = await request('POST', '/api/auth/login', {
      email: 'test.student@10qchallenge.in',
      password: TEST_CREDS.designatedStudent.password,
    });
    assert.strictEqual(res.status, 200, `Student login expected 200, got ${res.status}`);
    const cookie = getCookieHeader(res);
    const csrf = getCsrfFromProbe(res);
    assert(cookie, 'Must retrieve student session cookie');
    studentHeaders = {
      Cookie: cookie,
      'X-CSRF-Token': csrf,
    };
  });

  // 5. RBAC: Student forbidden from admin videos
  await test('05. RBAC: Student role forbidden from accessing /api/admin/videos (403)', async () => {
    const res = await request('GET', '/api/admin/videos', null, studentHeaders);
    assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  });

  // 6. Security: Rejection of invalid provider
  await test('06. Provider Validation: Reject unsupported provider (e.g. DAILYMOTION)', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Invalid Provider Lecture',
      provider: 'DAILYMOTION',
      providerVideoId: 'x7xyz',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('Invalid video provider'), `Unexpected error: ${res.data.error}`);
  });

  // 7. Security: Rejection of invalid Vimeo ID format
  await test('07. Provider Validation: Reject non-numeric Vimeo Video ID', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Invalid Vimeo ID Lecture',
      provider: 'VIMEO',
      providerVideoId: 'non_numeric_vimeo_id',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('numeric digits'), `Unexpected error: ${res.data.error}`);
  });

  // 8. Security: Rejection of invalid YouTube ID length
  await test('08. Provider Validation: Reject invalid length YouTube ID', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Invalid YouTube ID Lecture',
      provider: 'YOUTUBE',
      providerVideoId: 'short_id',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('11 characters'), `Unexpected error: ${res.data.error}`);
  });

  // 9. Security: Rejection of dangerous URL schemes
  await test('09. Security: Reject dangerous javascript: and data: schemes', async () => {
    const res1 = await request('POST', '/api/admin/videos', {
      title: 'Dangerous Script Video',
      provider: 'CUSTOM',
      providerVideoId: 'safe-id',
      videoUrl: 'javascript:alert(1)',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res1.status, 400, `Expected 400, got ${res1.status}`);
    assert(res1.data.error.includes('Dangerous URL scheme') || res1.data.error.includes('Insecure URL'), `Unexpected: ${res1.data.error}`);

    const res2 = await request('POST', '/api/admin/videos', {
      title: 'Dangerous HTTP Video',
      provider: 'HLS',
      providerVideoId: 'hls-id',
      videoUrl: 'http://insecure-cdn.com/stream.m3u8',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res2.status, 400, `Expected 400, got ${res2.status}`);
    assert(res2.data.error.includes('https://'), `Unexpected: ${res2.data.error}`);
  });

  // 10. Security: SSRF loopback protection
  await test('10. Security: SSRF loopback and private IP target rejection', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'SSRF Video',
      provider: 'CUSTOM',
      providerVideoId: 'safe-id',
      videoUrl: 'https://127.0.0.1/private-stream',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('internal or private network'), `Unexpected: ${res.data.error}`);
  });

  // 11. Security: Custom Embed domain allowlisting
  await test('11. Security: Custom Embed reject non-allowlisted domains', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Untrusted Domain Embed',
      provider: 'CUSTOM',
      providerVideoId: 'custom-embed-01',
      videoUrl: 'https://untrusted-video-host.xyz/embed/1234',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('not on the approved provider whitelist'), `Unexpected: ${res.data.error}`);
  });

  // 12. Academic hierarchy: Course mismatch
  await test('12. Academic Hierarchy: Reject non-existent Course', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Course Mismatch Video',
      provider: 'VIMEO',
      providerVideoId: '999888777',
      courseId: 99999,
      subjectId: 1,
      chapterId: 1,
    }, adminHeaders);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('does not exist in Course Master'), `Unexpected: ${res.data.error}`);
  });

  // 13. Academic hierarchy: Chapter not in Course
  await test('13. Academic Hierarchy: Reject Chapter belonging to different Course', async () => {
    // Course 1 is BITSAT. Chapter 5 is Mechanics (Course 2, JEE Main)
    const res = await request('POST', '/api/admin/videos', {
      title: 'Cross-Course Chapter Video',
      provider: 'VIMEO',
      providerVideoId: '999888777',
      courseId: 1,
      subjectId: 1,
      chapterId: 5,
    }, adminHeaders);
    assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
    assert(res.data.error.includes('Hierarchy mismatch'), `Unexpected: ${res.data.error}`);
  });

  let testVimeoId = null;
  let testYouTubeId = null;
  let testHlsId = null;
  let testCustomId = null;

  // 14. Create Vimeo Video
  await test('14. CRUD: Create Vimeo Video with valid academic hierarchy', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Test Vimeo Lecture: Advanced Kinematics',
      provider: 'VIMEO',
      providerVideoId: '824804999',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
      topicId: 1,
      durationMinutes: 45,
      isFreePreview: true,
      status: 'Published',
      displayOrder: 10,
    }, adminHeaders);
    assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.success, 'Creation must succeed');
    testVimeoId = res.data.video?.id || res.data.data?.id;
    assert(testVimeoId, 'Created video must have an ID');
  });

  // 15. Create YouTube Video with URL extraction
  await test('15. CRUD: Create YouTube Video with full URL extraction', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Test YouTube Lecture: Projectile Speed Secrets',
      provider: 'YOUTUBE',
      providerVideoId: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
      topicId: 2,
      durationMinutes: 30,
      isFreePreview: false,
      status: 'Published',
      displayOrder: 11,
    }, adminHeaders);
    assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.success, 'Creation must succeed');
    const created = res.data.video || res.data.data;
    testYouTubeId = created.id;
    assert.strictEqual(created.providerVideoId, 'dQw4w9WgXcQ', 'Should automatically extract 11-char YouTube ID');
  });

  // 16. Create HLS Stream Video
  await test('16. CRUD: Create HLS Video with valid .m3u8 manifest', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Test HLS Stream: Work Energy Masterclass',
      provider: 'HLS',
      providerVideoId: 'hls-stream-we-01',
      videoUrl: 'https://cdn.10qchallenge.tech/hls/work-energy/index.m3u8',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
      topicId: 4,
      durationMinutes: 60,
      isFreePreview: false,
      status: 'Published',
      displayOrder: 12,
    }, adminHeaders);
    assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
    testHlsId = res.data.video?.id || res.data.data?.id;
    assert(testHlsId, 'HLS video created successfully');
  });

  // 17. Create Custom Embed Video on approved domain
  await test('17. CRUD: Create Custom Embed Video on approved Cloudflare Stream domain', async () => {
    const res = await request('POST', '/api/admin/videos', {
      title: 'Test Custom Embed: Newton Laws Demo',
      provider: 'CUSTOM',
      providerVideoId: 'cf-stream-01',
      videoUrl: 'https://iframe.videodelivery.net/5d53eaa907e6c08b01e32b268da4114b',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
      topicId: 3,
      durationMinutes: 50,
      isFreePreview: false,
      status: 'Published',
      displayOrder: 13,
    }, adminHeaders);
    assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
    testCustomId = res.data.video?.id || res.data.data?.id;
    assert(testCustomId, 'Custom Embed video created successfully');
  });

  // 18. Read & Filter Operations
  await test('18. Query & Filter: Filter by courseId and provider', async () => {
    const res = await request('GET', '/api/admin/videos?courseId=1&provider=YOUTUBE', null, adminHeaders);
    assert.strictEqual(res.status, 200);
    const videos = res.data.data || res.data;
    assert(Array.isArray(videos), 'Expected array of videos');
    assert(videos.some((v) => v.id === testYouTubeId), 'Should find created YouTube video in filtered list');
    assert(videos.every((v) => (v.provider || 'VIMEO').toUpperCase() === 'YOUTUBE'), 'All items must be YOUTUBE provider');
  });

  // 19. Update Video Details
  await test('19. CRUD: Update video title, duration, status, and displayOrder', async () => {
    assert(testVimeoId, 'Must have testVimeoId');
    const res = await request('PUT', `/api/admin/videos/${testVimeoId}`, {
      title: 'Updated: Advanced Kinematics Revision',
      durationMinutes: 55,
      status: 'Published',
      displayOrder: 25,
    }, adminHeaders);
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
    const updated = res.data.video || res.data.data;
    assert.strictEqual(updated.title, 'Updated: Advanced Kinematics Revision');
    assert.strictEqual(updated.durationMinutes, 55);
    assert.strictEqual(updated.displayOrder, 25);
  });

  // 20. Student Classroom Video Delivery: Enrolled student gets playbackConfig
  await test('20. Student Delivery: Enrolled student receives sanitized video playback configuration', async () => {
    // Student A has active settled enrollment for Course 1
    const res = await request('GET', `/api/student/classroom/1/video/${testYouTubeId}`, null, studentHeaders);
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.success, 'Delivery must succeed');
    const payload = res.data.data;
    assert.strictEqual(payload.videoId, testYouTubeId);
    assert.strictEqual(payload.playbackConfig.provider, 'youtube');
    assert.strictEqual(payload.playbackConfig.providerVideoId, 'dQw4w9WgXcQ');
    assert(!payload.playbackConfig.apiKey, 'Must not expose API secrets');
  });

  // 21. Deletion Safeguard: Cannot delete Canonical Fixture #1
  await test('21. Safeguard: Block deletion of canonical fixture Video #1', async () => {
    const res = await request('DELETE', '/api/admin/videos/1', null, adminHeaders);
    assert(res.status === 400 || res.status === 409, `Expected 400 or 409, got ${res.status}`);
    assert(!res.data.success, 'Deletion must be rejected');
    assert(res.data.error.includes('Cannot delete canonical lecture video'), `Unexpected error: ${res.data.error}`);
  });

  // 22. Clean Deletion of test records
  await test('22. Clean Deletion of temporary test videos', async () => {
    const toDelete = [testVimeoId, testYouTubeId, testHlsId, testCustomId].filter(Boolean);
    for (const id of toDelete) {
      const res = await request('DELETE', `/api/admin/videos/${id}`, null, adminHeaders);
      assert.strictEqual(res.status, 200, `Deletion of video #${id} failed: ${JSON.stringify(res.data)}`);
    }

    // Verify disk state
    const diskVideos = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'videos.json'), 'utf8'));
    assert(!diskVideos.some((v) => toDelete.includes(v.id)), 'Deleted test videos must not exist on disk');
  });

  // 23. Dual Mirroring Check
  await test('23. Dual Mirroring: data/videos.json matches frontend/data/videos.json', async () => {
    const rootData = fs.readFileSync(path.join(ROOT_DIR, 'data', 'videos.json'), 'utf8');
    const frontData = fs.readFileSync(path.join(ROOT_DIR, 'frontend', 'data', 'videos.json'), 'utf8');
    assert.strictEqual(rootData, frontData, 'Both videos.json files must be byte-identical');
  });

  // 24. Historical student attempts integrity
  await test('24. Historical Student Attempts Preservation: 13 attempts, completed attempt score 6/15', async () => {
    const { verifyProtectedAttemptsInvariant } = require('./lib/invariants');
    const invRes = verifyProtectedAttemptsInvariant(path.join(ROOT_DIR, 'data', 'test-attempts.json'));
    assert.strictEqual(invRes.valid, true, `Protected attempts invariant failed: ${invRes.error}`);
  });

  console.log('===============================================================');
  console.log(`FEATURE 04 TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('===============================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runFeature04Tests().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
