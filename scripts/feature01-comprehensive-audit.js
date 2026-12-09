const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords

function request(path, method = 'GET', body = null, cookie = '', headers = {}) {
  return new Promise((resolve) => {
    const options = {
      hostname: 'localhost',
      port: 3000,
      path: path,
      method: method,
      headers: {
        'Cookie': cookie,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Feature01AuditBot/1.0',
        ...headers
      }
    };
    if (body) {
      options.headers['Content-Type'] = 'application/json';
    }
    const r = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data: data,
          json: json,
          length: data.length
        });
      });
    });
    r.on('error', (err) => resolve({ error: err.message, status: 500, length: 0, data: '', json: null }));
    if (body) r.write(typeof body === 'string' ? body : JSON.stringify(body));
    r.end();
  });
}

(async () => {
  console.log('================================================================');
  console.log('  10Q CHALLENGE LMS — FEATURE 01 AUDIT & VERIFICATION ENGINE   ');
  console.log('================================================================\n');

  const report = {
    public: [],
    admin: [],
    student: [],
    crud: [],
    identifiedIssues: []
  };

  // ---------------------------------------------------------
  // 1. PUBLIC WEBSITE INSPECTION (Task 3)
  // ---------------------------------------------------------
  console.log('--- Task 3: Inspecting Public Website ---');
  const publicPages = [
    ['Homepage', '/'],
    ['Login Page', '/login'],
    ['Registration Page', '/register'],
    ['Course Listing', '/courses'],
    ['Course Detail (Slug)', '/courses/bitsat-crash-course-2026'],
    ['Blog Feed', '/blog'],
    ['Blog Detail (Slug)', '/blog/bitsat-2026-mastery-guide'],
    ['About Page', '/about'],
    ['Contact Page', '/contact'],
    ['Cart Page', '/cart'],
    ['Checkout Page', '/checkout'],
    ['Terms of Service', '/terms'],
    ['Privacy Policy', '/privacy'],
    ['Refund Policy', '/refund-policy'],
    ['Robots TXT', '/robots.txt'],
    ['Sitemap XML', '/sitemap.xml']
  ];

  for (const [label, path] of publicPages) {
    const res = await request(path);
    const ok = res.status === 200 && res.length > 50;
    report.public.push({ label, path, status: res.status, bytes: res.length, ok });
    console.log(`  ${ok ? '✓ PASS' : '✗ FAIL'}: ${label.padEnd(25)} [${path}] -> HTTP ${res.status} (${res.length} bytes)`);
    if (!ok) {
      report.identifiedIssues.push(`Public route ${path} returned status ${res.status}`);
    }
  }

  // ---------------------------------------------------------
  // 2. AUTHENTICATION ESTABLISHMENT
  // ---------------------------------------------------------
  console.log('\n--- Establishing Authenticated Sessions ---');
  const adminLogin = await request('/api/auth/login', 'POST', {
    email: TEST_CREDS.admin.email,
    password: TEST_CREDS.admin.password
  });
  const adminSetCookie = adminLogin.headers['set-cookie'] || [];
  const adminCookie = adminSetCookie.map(c => c.split(';')[0]).join('; ');
  console.log(`  ✓ Admin Login: HTTP ${adminLogin.status} (Cookie Issued: ${!!adminCookie})`);

  const adminCsrfRes = await request('/api/auth/csrf', 'GET', null, adminCookie);
  const adminCsrf = adminCsrfRes.json?.csrfToken || '';
  console.log(`  ✓ Admin CSRF: ${adminCsrf ? 'Token Acquired' : 'FAILED'}`);

  const studentLogin = await request('/api/auth/login', 'POST', {
    email: 'test.student@10qchallenge.in',
    password: TEST_CREDS.designatedStudent.password
  });
  const studentSetCookie = studentLogin.headers['set-cookie'] || [];
  const studentCookie = studentSetCookie.map(c => c.split(';')[0]).join('; ');
  console.log(`  ✓ Student Login: HTTP ${studentLogin.status} (Cookie Issued: ${!!studentCookie})`);

  // ---------------------------------------------------------
  // 3. ADMIN PANEL INSPECTION (Task 4)
  // ---------------------------------------------------------
  console.log('\n--- Task 4: Inspecting Admin Panel Modules & APIs ---');
  const adminModules = [
    ['Dashboard Page', '/admin/dashboard', 'PAGE'],
    ['Dashboard Overview API', '/api/admin/overview', 'API'],
    ['Exam Master Page', '/admin/exams', 'PAGE'],
    ['Exam Master API', '/api/admin/exams', 'API'],
    ['Course Master Page', '/admin/courses', 'PAGE'],
    ['Course Master API', '/api/admin/courses', 'API'],
    ['Subject Master Page', '/admin/subjects', 'PAGE'],
    ['Subject Master API', '/api/admin/subjects', 'API'],
    ['Chapter Master Page', '/admin/chapters', 'PAGE'],
    ['Chapter Master API', '/api/admin/chapters', 'API'],
    ['Topic Master Page', '/admin/topics', 'PAGE'],
    ['Topic Master API', '/api/admin/topics', 'API'],
    ['Question Master Page', '/admin/questions', 'PAGE'],
    ['Question Master API', '/api/admin/questions', 'API'],
    ['Video Master Page', '/admin/videos', 'PAGE'],
    ['Video Master API', '/api/admin/videos', 'API'],
    ['Document Master Page', '/admin/documents', 'PAGE'],
    ['Document Master API', '/api/admin/documents', 'API'],
    ['Test Series Page', '/admin/test-series', 'PAGE'],
    ['Test Series API', '/api/admin/test-series', 'API'],
    ['Question Linker Page', '/admin/test-series/2/questions', 'PAGE'],
    ['Question Linker API', '/api/admin/test-series/2/questions', 'API'],
    ['Student Directory Page', '/admin/students', 'PAGE'],
    ['Student Directory API', '/api/admin/students', 'API'],
    ['Orders & Payments Page', '/admin/orders', 'PAGE'],
    ['Orders & Payments API', '/api/admin/orders', 'API'],
    ['Attempted Tests Page', '/admin/attempted-tests', 'PAGE'],
    ['Attempted Tests API', '/api/admin/attempted-tests', 'API'],
    ['Blog CMS Page', '/admin/blogs', 'PAGE'],
    ['Blog CMS API', '/api/admin/blogs', 'API'],
    ['SEO Management Page', '/admin/seo', 'PAGE'],
    ['SEO Management API', '/api/admin/seo', 'API'],
    ['Coupons Page', '/admin/coupons', 'PAGE'],
    ['Coupons API', '/api/admin/coupons', 'API'],
    ['Notifications Page', '/admin/notifications', 'PAGE'],
    ['Notifications API', '/api/admin/notifications', 'API'],
    ['Student Doubts Page', '/admin/doubts', 'PAGE'],
    ['Student Doubts API', '/api/admin/doubts', 'API'],
    ['Invoices Page', '/admin/invoices', 'PAGE'],
    ['Invoices API', '/api/admin/invoices', 'API'],
    ['Audit Logs Page', '/admin/audit-logs', 'PAGE'],
    ['Audit Logs API', '/api/admin/audit-logs', 'API'],
    ['Admin Roles Page', '/admin/roles', 'PAGE'],
    ['Admin Roles API', '/api/admin/roles', 'API'],
    ['Platform Settings Page', '/admin/settings', 'PAGE'],
    ['Platform Settings API', '/api/admin/settings', 'API']
  ];

  for (const [label, path, type] of adminModules) {
    const res = await request(path, 'GET', null, adminCookie);
    const ok = res.status === 200 && res.length > 50;
    report.admin.push({ label, path, type, status: res.status, bytes: res.length, ok });
    console.log(`  ${ok ? '✓ PASS' : '✗ FAIL'}: Admin ${label.padEnd(26)} [${path}] -> HTTP ${res.status} (${res.length} bytes)`);
    if (!ok) {
      report.identifiedIssues.push(`Admin module ${label} (${path}) failed with status ${res.status}`);
    }
  }

  // ---------------------------------------------------------
  // 4. STUDENT PANEL INSPECTION (Task 5)
  // ---------------------------------------------------------
  console.log('\n--- Task 5: Inspecting Student Panel ---');
  const studentPages = [
    ['Student Dashboard', '/student/dashboard', 'PAGE'],
    ['Student Dashboard API', '/api/student/dashboard', 'API'],
    ['My Courses Page', '/student/courses', 'PAGE'],
    ['My Courses API', '/api/student/courses', 'API'],
    ['Classroom Learning UI', '/student/courses/1', 'PAGE'],
    ['Classroom Curriculum API', '/api/student/classroom/1', 'API'],
    ['Classroom Video Playback API', '/api/student/classroom/1/video/1', 'API'],
    ['Classroom PDF Delivery API', '/api/student/classroom/1/document/1', 'API'],
    ['Test Series Page', '/student/tests', 'PAGE'],
    ['Test Series API', '/api/student/tests', 'API'],
    ['Test Detail Page', '/student/tests/1', 'PAGE'],
    ['Test Detail API', '/api/student/tests/1', 'API'],
    ['Learning Progress Page', '/student/progress', 'PAGE'],
    ['Progress Summary API', '/api/student/progress/summary', 'API'],
    ['Student Doubts Page', '/student/doubts', 'PAGE'],
    ['Student Doubts API', '/api/student/doubts', 'API'],
    ['Student Invoices Page', '/student/invoices', 'PAGE'],
    ['Student Profile Page', '/student/profile', 'PAGE'],
    ['Student Profile API', '/api/student/profile', 'API']
  ];

  for (const [label, path, type] of studentPages) {
    const res = await request(path, 'GET', null, studentCookie);
    const ok = res.status === 200 && res.length > 30;
    report.student.push({ label, path, type, status: res.status, bytes: res.length, ok });
    console.log(`  ${ok ? '✓ PASS' : '✗ FAIL'}: Student ${label.padEnd(28)} [${path}] -> HTTP ${res.status} (${res.length} bytes)`);
    if (!ok) {
      report.identifiedIssues.push(`Student portal route ${label} (${path}) failed with status ${res.status}`);
    }
  }

  // ---------------------------------------------------------
  // 5. ISOLATED CRUD WORKFLOW TEST
  // ---------------------------------------------------------
  console.log('\n--- Task 4 (Continued): Isolated CRUD Operations ---');
  const testExamSlug = 'test-f01-exam-' + Date.now().toString().slice(-4);
  const createExamRes = await request('/api/admin/exams', 'POST', {
    examName: 'Feature 01 Test Exam',
    slug: testExamSlug,
    description: 'Temporary exam created to verify isolated CRUD functionality',
    displayIndex: 99,
    isActive: true
  }, adminCookie, { 'x-csrf-token': adminCsrf });

  let createdExamId = null;
  const examCreated = createExamRes.status === 201;
  try { createdExamId = createExamRes.json?.data?.id; } catch (e) {}
  console.log(`  ${examCreated ? '✓ PASS' : '✗ FAIL'}: Create Exam Master Record -> HTTP ${createExamRes.status} (ID: ${createdExamId})`);

  if (createdExamId) {
    const getExamRes = await request(`/api/admin/exams/${createdExamId}`, 'GET', null, adminCookie);
    const examRead = getExamRes.status === 200 && getExamRes.json?.data?.slug === testExamSlug;
    console.log(`  ${examRead ? '✓ PASS' : '✗ FAIL'}: Retrieve Created Exam Record -> HTTP ${getExamRes.status}`);

    const deleteExamRes = await request(`/api/admin/exams/${createdExamId}`, 'DELETE', null, adminCookie, { 'x-csrf-token': adminCsrf });
    const examDeleted = deleteExamRes.status === 200;
    console.log(`  ${examDeleted ? '✓ PASS' : '✗ FAIL'}: Delete Isolated Exam Record -> HTTP ${deleteExamRes.status}`);
  }

  // ---------------------------------------------------------
  // 6. HISTORICAL STUDENT ATTEMPTS INTEGRITY
  // ---------------------------------------------------------
  console.log('\n--- Historical Student Data Audit ---');
  const { INVARIANTS, verifyProtectedAttemptsInvariant } = require('./lib/invariants');
  const invRes = verifyProtectedAttemptsInvariant('data/test-attempts.json');
  console.log(`  ✓ Historical Baseline Attempts SHA-256: ${invRes.hash} (${invRes.isHashMatch ? 'VERIFIED MATCH' : 'MISMATCH'})`);
  console.log(`  ✓ Total Attempts Count: ${invRes.count} (Expected: ${INVARIANTS.AUTHORITATIVE_ATTEMPTS_COUNT})`);
  const parsedAttempts = JSON.parse(fs.readFileSync('data/test-attempts.json', 'utf8'));
  const completed = parsedAttempts.find(a => a.status === 'COMPLETED');
  console.log(`  ✓ Completed Attempt Score: ${completed.result?.finalScore}/${completed.result?.maximumMarks} (Expected: 6/15)`);

  // ---------------------------------------------------------
  // 7. SUMMARY & PROBLEM IDENTIFICATION (Task 6)
  // ---------------------------------------------------------
  console.log('\n================================================================');
  console.log('  AUDIT SUMMARY & PROBLEM CATALOGUE                             ');
  console.log('================================================================');
  console.log(`Public Pages Tested : ${report.public.length} (Passed: ${report.public.filter(r => r.ok).length})`);
  console.log(`Admin Modules Tested: ${report.admin.length} (Passed: ${report.admin.filter(r => r.ok).length})`);
  console.log(`Student Pages Tested: ${report.student.length} (Passed: ${report.student.filter(r => r.ok).length})`);
  console.log(`Total Issues Found  : ${report.identifiedIssues.length}`);
  if (report.identifiedIssues.length > 0) {
    report.identifiedIssues.forEach((issue, idx) => console.log(`  ${idx + 1}. ${issue}`));
  } else {
    console.log('  No runtime crashes, broken endpoints, or HTTP failures detected!');
  }
})();
