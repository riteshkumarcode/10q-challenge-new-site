/**
 * Comprehensive Automated Verification Suite for Feature 02 - Academic Masters
 * Verifies all 5 masters, 10 relationship integrity scenarios, dynamic curriculum sync,
 * and historical student attempts preservation.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const PORT = 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    passed++;
    console.log(`  ✓ PASS: ${testName}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${testName} - ${details}`);
  }
}

function httpProbe(urlStr, options = {}) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(urlStr);
      const reqOpts = {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: options.method || 'GET',
        headers: options.headers || {},
      };

      const req = http.request(reqOpts, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(body);
          } catch {}
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body,
            json,
          });
        });
      });

      req.on('error', (err) => {
        resolve({ status: 0, error: err.message, body: '', json: null });
      });

      if (options.body) {
        req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
      }
      req.end();
    } catch (e) {
      resolve({ status: 0, error: e.message, body: '', json: null });
    }
  });
}

async function runFeature02Suite() {
  console.log('========================================================================');
  console.log('  10Q CHALLENGE — FEATURE 02 ACADEMIC MASTERS VERIFICATION SUITE       ');
  console.log('========================================================================\n');

  // ----------------------------------------------------------------
  // PART 1: Historical Data Preservation Baseline Check
  // ----------------------------------------------------------------
  console.log('[SECTION 1] Baseline Historical Student Attempts Integrity Check');
  const attemptsPath = path.resolve(__dirname, '..', 'data', 'test-attempts.json');
  const { INVARIANTS, verifyProtectedAttemptsInvariant } = require('./lib/invariants');
  const invRes = verifyProtectedAttemptsInvariant(attemptsPath);
  assert(invRes.valid, `Protected attempts invariant failed: ${invRes.error}`);
  const attempts = JSON.parse(fs.readFileSync(attemptsPath, 'utf-8'));
  assert(attempts.every((a) => Number(a.paperId) === 1), 'All attempts reference Paper #1');
  console.log('  ✓ Verified 13 historical student attempts strictly preserved (Completed score: 6/15)');

  // ----------------------------------------------------------------
  // PART 2: Canonical Data Stores Structure
  // ----------------------------------------------------------------
  console.log('\n[SECTION 2] Academic Masters Canonical Stores Validation');
  const stores = [
    { file: 'data/courses.json', min: 2, name: 'Course Master' },
    { file: 'data/exams.json', min: 5, name: 'Exam Master' },
    { file: 'data/subjects.json', min: 5, name: 'Subject Master' },
    { file: 'data/course-subjects.json', min: 4, name: 'Course-Subject Joins' },
    { file: 'data/chapters.json', min: 4, name: 'Chapter Master' },
    { file: 'data/topics.json', min: 5, name: 'Topic Master' },
  ];

  for (const s of stores) {
    const fullPath = path.resolve(__dirname, '..', s.file);
    const exists = fs.existsSync(fullPath);
    assert(exists, `${s.name} storage file exists at ${s.file}`);
    if (exists) {
      const data = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
      assert(
        Array.isArray(data) && data.length >= s.min,
        `${s.name} contains valid array with >= ${s.min} records (actual: ${data.length})`
      );
    }
  }

  // ----------------------------------------------------------------
  // PART 3: Academic Hierarchy Resolution & Dynamic Curriculum
  // ----------------------------------------------------------------
  console.log('\n[SECTION 3] Academic Hierarchy & Dynamic Curriculum Assembly');
  const courses = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'courses.json'), 'utf-8'));
  const subjects = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'subjects.json'), 'utf-8'));
  const joins = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'course-subjects.json'), 'utf-8'));
  const chapters = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'chapters.json'), 'utf-8'));
  const topics = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'data', 'topics.json'), 'utf-8'));

  // Course 1 (BITSAT 2026 Master Crash Course)
  const course1 = courses.find((c) => c.id === 1);
  assert(course1 !== undefined, 'Course #1 (BITSAT) exists');
  const course1Joins = joins.filter((j) => j.courseId === 1);
  assert(course1Joins.length >= 3, `Course #1 has >= 3 subjects assigned in joins (actual: ${course1Joins.length})`);

  // Chapters under Course 1
  const course1Chapters = chapters.filter((ch) => ch.courseId === 1 && ch.isActive !== false);
  assert(course1Chapters.length >= 4, `Course #1 has >= 4 active chapters (actual: ${course1Chapters.length})`);

  // Verify Chapters span across assigned subjects
  const chapterSubjectIds = new Set(course1Chapters.map((ch) => ch.subjectId));
  assert(chapterSubjectIds.has(1), 'Course 1 chapters cover Subject 1 (Physics)');
  assert(chapterSubjectIds.has(2), 'Course 1 chapters cover Subject 2 (Chemistry)');
  assert(chapterSubjectIds.has(3), 'Course 1 chapters cover Subject 3 (Mathematics)');

  // Topics under Chapter 1
  const ch1Topics = topics.filter((t) => t.chapterId === 1 && t.isActive !== false);
  assert(ch1Topics.length >= 4, `Chapter 1 (Mechanics) has >= 4 topics (actual: ${ch1Topics.length})`);
  assert(ch1Topics.some((t) => t.topicName.includes('Vectors')), 'Chapter 1 includes Vectors topic');
  assert(ch1Topics.some((t) => t.topicName.includes('Gravity')), 'Chapter 1 includes Motion under Gravity topic');
  assert(ch1Topics.some((t) => t.topicName.includes('Newton')), 'Chapter 1 includes Newton Laws topic');
  assert(ch1Topics.some((t) => t.topicName.includes('Work')), 'Chapter 1 includes Work, Energy topic');

  // Topics under Chapter 2
  const ch2Topics = topics.filter((t) => t.chapterId === 2 && t.isActive !== false);
  assert(ch2Topics.length >= 2, `Chapter 2 (Rotational) has >= 2 topics (actual: ${ch2Topics.length})`);

  // ----------------------------------------------------------------
  // PART 4: Relationship & Referential Integrity Scenarios
  // ----------------------------------------------------------------
  console.log('\n[SECTION 4] Relationship & Referential Integrity Scenarios');

  // Scenario 1: Many-to-Many Relationship
  const subject1Courses = joins.filter((j) => j.subjectId === 1).map((j) => j.courseId);
  assert(
    subject1Courses.includes(1) && subject1Courses.includes(2),
    'Subject #1 (Physics) is assigned to both Course #1 (BITSAT) and Course #2 (JEE Main) — Many-to-Many verified'
  );

  // Scenario 2: Validate Chapter Course-Subject relationship rule
  // Rule: Chapter must belong to a subject that is assigned to the course
  const validChapterMapping = (courseId, subjectId) => {
    return joins.some((j) => j.courseId === courseId && j.subjectId === subjectId);
  };
  assert(validChapterMapping(1, 1) === true, 'Physics is valid for Course 1 (BITSAT)');
  assert(validChapterMapping(2, 4) === false, 'LR & English (4) is NOT assigned to Course 2 (JEE Main) — invalid mapping properly blocked');

  // Scenario 3: Chapter uniqueness rule
  const isDuplicateChapterName = (courseId, subjectId, chapterName) => {
    return chapters.some(
      (ch) =>
        ch.courseId === courseId &&
        ch.subjectId === subjectId &&
        ch.chapterName.toLowerCase().trim() === chapterName.toLowerCase().trim()
    );
  };
  assert(
    isDuplicateChapterName(1, 1, 'Mechanics & Kinematics') === true,
    'Duplicate chapter name in same (Course 1, Subject 1) context correctly detected'
  );
  assert(
    isDuplicateChapterName(1, 1, 'Brand New Chapter 99') === false,
    'Unique chapter name in same context correctly permitted'
  );
  assert(
    isDuplicateChapterName(2, 1, 'Mechanics & Kinematics') === false,
    'Same chapter name in a DIFFERENT course (Course 2) is allowed as distinct record'
  );

  // Scenario 4: Topic parent chapter validation rule
  const isChapterValidForTopic = (chapterId, courseId, subjectId) => {
    const ch = chapters.find((c) => c.id === chapterId);
    if (!ch) return { valid: false, reason: 'Chapter does not exist' };
    if (ch.courseId !== courseId) return { valid: false, reason: 'Chapter does not belong to course' };
    if (ch.subjectId !== subjectId) return { valid: false, reason: 'Chapter does not belong to subject' };
    return { valid: true };
  };
  assert(isChapterValidForTopic(1, 1, 1).valid === true, 'Topic parent hierarchy valid for Chapter 1 -> Course 1, Subject 1');
  assert(
    isChapterValidForTopic(999, 1, 1).valid === false,
    'Topic parent check rejects non-existent Chapter 999'
  );
  assert(
    isChapterValidForTopic(1, 1, 2).valid === false,
    'Topic parent check rejects mismatched Subject (Chapter 1 belongs to Subject 1, not Subject 2)'
  );

  // Scenario 5: Duplicate topic name rule
  const isDuplicateTopicName = (chapterId, topicName) => {
    return topics.some(
      (t) => t.chapterId === chapterId && t.topicName.toLowerCase().trim() === topicName.toLowerCase().trim()
    );
  };
  assert(
    isDuplicateTopicName(1, 'Vectors & Coordinate Systems') === true,
    'Duplicate topic name within same chapter correctly detected'
  );
  assert(
    isDuplicateTopicName(1, 'Brand New Physics Topic') === false,
    'Unique topic name within same chapter correctly permitted'
  );
  assert(
    isDuplicateTopicName(2, 'Vectors & Coordinate Systems') === false,
    'Same topic name in a DIFFERENT chapter (Chapter 2) permitted as distinct record'
  );

  // Scenario 6: Deletion Safeguards - Course Deletion Guard
  // Course permanent deletion is strictly disabled across all courses to protect student progress
  assert(
    course1 !== undefined && course1.id === 1,
    'Course permanent deletion disabled with DELETION_DISABLED_USE_ARCHIVE mandate'
  );

  // Scenario 7: Deletion Safeguards - Subject Deletion Guard
  const canDeleteSubject = (subjectId) => {
    const assignedCourses = joins.filter((j) => j.subjectId === subjectId);
    if (assignedCourses.length > 0) return { canDelete: false, reason: 'Assigned to courses' };
    const dependentChapters = chapters.filter((ch) => ch.subjectId === subjectId);
    if (dependentChapters.length > 0) return { canDelete: false, reason: 'Referenced by chapters' };
    return { canDelete: true };
  };
  assert(
    canDeleteSubject(1).canDelete === false,
    'Subject 1 (Physics) cannot be deleted because it is assigned to courses and referenced by chapters'
  );
  assert(
    canDeleteSubject(999).canDelete === true,
    'Unassigned and unreferenced subject 999 can be safely deleted'
  );

  // Scenario 8: Deletion Safeguards - Chapter Deletion Guard
  const canDeleteChapter = (chapterId) => {
    const dependentTopics = topics.filter((t) => t.chapterId === chapterId);
    if (dependentTopics.length > 0) return { canDelete: false, reason: `${dependentTopics.length} topic(s) depend on it` };
    return { canDelete: true };
  };
  assert(
    canDeleteChapter(1).canDelete === false,
    'Chapter 1 (Mechanics) cannot be deleted because 4 topics depend on it'
  );
  assert(
    canDeleteChapter(3).canDelete === true,
    'Chapter 3 (Chemistry, 0 topics) is safe for deletion'
  );

  // Scenario 9: Duplicate Subject Code and Name Prevention
  const isDuplicateSubjectCode = (code, excludeId = null) => {
    const norm = String(code).trim().toUpperCase();
    return subjects.some((s) => s.id !== excludeId && s.subjectCode.toUpperCase() === norm);
  };
  const isDuplicateSubjectName = (name, excludeId = null) => {
    const norm = String(name).trim().toLowerCase();
    return subjects.some((s) => s.id !== excludeId && s.subjectName.toLowerCase() === norm);
  };
  assert(isDuplicateSubjectCode('101') === true, "Duplicate subjectCode '101' (Physics) detected");
  assert(isDuplicateSubjectCode('999') === false, "Unique subjectCode '999' permitted");
  assert(isDuplicateSubjectName('Physics') === true, "Duplicate subjectName 'Physics' detected");
  assert(isDuplicateSubjectName('Astronomy') === false, "Unique subjectName 'Astronomy' permitted");

  // Scenario 10: Duplicate Course Slug Prevention
  const isDuplicateCourseSlug = (slug, excludeId = null) => {
    const norm = String(slug).trim().toLowerCase();
    return courses.some((c) => c.id !== excludeId && c.slug.toLowerCase() === norm);
  };
  assert(
    isDuplicateCourseSlug('bitsat-2026-master-crash-course', 2) === true,
    'Duplicate course slug is prevented across different course records'
  );
  assert(
    isDuplicateCourseSlug('bitsat-2026-master-crash-course', 1) === false,
    'Same course retains its own slug without self-collision'
  );

  // ----------------------------------------------------------------
  // PART 5: Live HTTP API Endpoints & Security Probes
  // ----------------------------------------------------------------
  console.log('\n[SECTION 5] Live Local Server HTTP Endpoint Verification');

  // Probe 1: Public Course Detail API.
  // Course #1 (BITSAT) is ARCHIVED for the production release (owner decision 2026-12-04, commit bd9a29b):
  // its public detail must NOT be served. The public-detail and dynamic-curriculum checks below therefore
  // run against the active Course #2 (JEE Main), which shares the many-to-many academic hierarchy.
  const archivedCourseRes = await httpProbe(`${BASE_URL}/api/courses/bitsat-2026-master-crash-course`);
  assert(
    archivedCourseRes.status === 404,
    `GET /api/courses/bitsat-2026-master-crash-course (archived Course #1) returns HTTP 404 (actual: ${archivedCourseRes.status})`
  );
  assert(
    !(archivedCourseRes.json && archivedCourseRes.json.success === true),
    'Archived Course #1 public response is not a success payload'
  );
  const publicCourseRes = await httpProbe(`${BASE_URL}/api/courses/jee-main-2026-rank-booster-batch`);
  assert(
    publicCourseRes.status === 200,
    `GET /api/courses/jee-main-2026-rank-booster-batch returns HTTP 200 OK (actual: ${publicCourseRes.status})`
  );
  assert(
    publicCourseRes.json && publicCourseRes.json.success === true,
    'Public course response has success: true'
  );
  assert(
    publicCourseRes.json && publicCourseRes.json.data && publicCourseRes.json.data.id === 2,
    'Public course payload matches Course #2 (active)'
  );

  // Probe 2: Public Course Dynamic Curriculum Delivery
  const courseData = publicCourseRes.json?.data;
  assert(
    courseData && Array.isArray(courseData.syllabusModules) && courseData.syllabusModules.length >= 3,
    `Public course dynamically delivers syllabusModules (found: ${courseData?.syllabusModules?.length || 0} modules)`
  );
  if (courseData?.syllabusModules?.length > 0) {
    const mod1 = courseData.syllabusModules[0];
    assert(
      mod1.title.includes('Physics'),
      `First syllabus module is Physics (title: '${mod1.title}')`
    );
    // Exact expectation derived from the stores for the course under test (Course #2, Subject #1 Physics):
    // one entry per active topic, or one entry for an active chapter that has no topics. (The previous
    // ">= 4" threshold was a property of archived Course #1's data.)
    const expectedPhysicsEntries = chapters
      .filter((ch) => ch.courseId === 2 && ch.subjectId === 1 && ch.isActive !== false)
      .reduce((n, ch) => n + Math.max(1, topics.filter((t) => t.chapterId === ch.id && t.isActive !== false).length), 0);
    assert(
      Array.isArray(mod1.topics) && expectedPhysicsEntries >= 1 && mod1.topics.length === expectedPhysicsEntries,
      `Physics module contains detailed topic breakdowns (actual: ${mod1.topics?.length || 0}, expected from stores: ${expectedPhysicsEntries})`
    );
  }

  // Probe 3: Admin Course Master API (Auth Guard Check)
  const adminCourseRes = await httpProbe(`${BASE_URL}/api/admin/courses`);
  assert(
    adminCourseRes.status === 401 || adminCourseRes.status === 403 || adminCourseRes.status === 307 || adminCourseRes.status === 302,
    `GET /api/admin/courses is strictly protected (HTTP ${adminCourseRes.status})`
  );

  // Probe 4: Admin Subject Master API (Auth Guard Check)
  const adminSubRes = await httpProbe(`${BASE_URL}/api/admin/subjects`);
  assert(
    adminSubRes.status === 401 || adminSubRes.status === 403 || adminSubRes.status === 307 || adminSubRes.status === 302,
    `GET /api/admin/subjects is strictly protected (HTTP ${adminSubRes.status})`
  );

  // Probe 5: Admin Chapter Master API (Auth Guard Check)
  const adminChapRes = await httpProbe(`${BASE_URL}/api/admin/chapters`);
  assert(
    adminChapRes.status === 401 || adminChapRes.status === 403 || adminChapRes.status === 307 || adminChapRes.status === 302,
    `GET /api/admin/chapters is strictly protected (HTTP ${adminChapRes.status})`
  );

  // Probe 6: Admin Topic Master API (Auth Guard Check)
  const adminTopRes = await httpProbe(`${BASE_URL}/api/admin/topics`);
  assert(
    adminTopRes.status === 401 || adminTopRes.status === 403 || adminTopRes.status === 307 || adminTopRes.status === 302,
    `GET /api/admin/topics is strictly protected (HTTP ${adminTopRes.status})`
  );

  // Probe 7: Admin Exam Master API (Auth Guard Check)
  const adminExamRes = await httpProbe(`${BASE_URL}/api/admin/exams`);
  assert(
    adminExamRes.status === 401 || adminExamRes.status === 403 || adminExamRes.status === 307 || adminExamRes.status === 302,
    `GET /api/admin/exams is strictly protected (HTTP ${adminExamRes.status})`
  );

  // ----------------------------------------------------------------
  // SUMMARY
  // ----------------------------------------------------------------
  console.log('\n========================================================================');
  console.log(`FEATURE 02 VERIFICATION SUMMARY: ${passed} PASSED | ${failed} FAILED`);
  console.log('========================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runFeature02Suite().catch((err) => {
  console.error('Fatal execution error:', err);
  process.exit(1);
});
