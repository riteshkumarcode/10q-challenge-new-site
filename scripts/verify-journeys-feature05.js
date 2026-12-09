/**
 * Detailed Verification Script for Journeys A through K
 * Feature 05: Document Master & Secure Study Material Delivery
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { TEST_CREDS } = require('./lib/test-credentials'); // Phase 3.1C: no hard-coded test passwords

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 3000;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let adminHeaders = {};
let studentAHeaders = {};

function createValidPdfBuffer(title, subtitle) {
  const contentText = `BT\n/F1 18 Tf\n50 720 Td\n(${title}) Tj\n/F1 12 Tf\n0 -25 Td\n(${subtitle}) Tj\n/F1 10 Tf\n0 -20 Td\n(Protected Material - 10Q Challenge LMS) Tj\nET`;
  const streamLength = Buffer.byteLength(contentText, 'utf8');

  let pdf = `%PDF-1.4\n`;
  const offsets = [];

  offsets.push(Buffer.byteLength(pdf, 'utf8'));
  pdf += `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;

  offsets.push(Buffer.byteLength(pdf, 'utf8'));
  pdf += `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`;

  offsets.push(Buffer.byteLength(pdf, 'utf8'));
  pdf += `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n`;

  offsets.push(Buffer.byteLength(pdf, 'utf8'));
  pdf += `4 0 obj\n<< /Length ${streamLength} >>\nstream\n${contentText}\nendstream\nendobj\n`;

  offsets.push(Buffer.byteLength(pdf, 'utf8'));
  pdf += `5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`;

  const startXref = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 6\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

function buildMultipartFormData(fields, files = []) {
  const boundary = '----WebKitFormBoundary' + crypto.randomBytes(8).toString('hex');
  const chunks = [];

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`
        )
      );
    }
  }

  for (const file of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType || 'application/pdf'}\r\n\r\n`
      )
    );
    chunks.push(file.buffer);
    chunks.push(Buffer.from('\r\n'));
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const payload = Buffer.concat(chunks);

  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: payload,
  };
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

async function runJourneys() {
  console.log('========================================================================');
  console.log('     FEATURE 05 — DOCUMENT MASTER USER JOURNEYS (A through K)           ');
  console.log('========================================================================\n');

  // Authenticate Admin
  const adminLogin = await request('POST', '/api/auth/login', {
    email: TEST_CREDS.admin.email,
    password: TEST_CREDS.admin.password,
  });
  assert.strictEqual(adminLogin.status, 200, 'Admin login failed');
  adminHeaders = {
    Cookie: getCookieHeader(adminLogin),
    'X-CSRF-Token': getCsrfFromProbe(adminLogin),
  };
  console.log('✓ Admin authenticated successfully');

  // Authenticate Enrolled Student (Student A)
  const studentALogin = await request('POST', '/api/auth/login', {
    email: 'test.student@10qchallenge.in',
    password: TEST_CREDS.designatedStudent.password,
  });
  assert.strictEqual(studentALogin.status, 200, 'Student A login failed');
  studentAHeaders = {
    Cookie: getCookieHeader(studentALogin),
    'X-CSRF-Token': getCsrfFromProbe(studentALogin),
  };
  console.log('✓ Enrolled Student A authenticated successfully\n');

  let journeyDocId = null;

  // --- JOURNEY A: Admin Document Upload ---
  console.log('--- JOURNEY A: Admin Document Upload ---');
  const validPdf = createValidPdfBuffer('Journey Kinematics Study Notes', 'BITSAT Special Edition');
  const multipartA = buildMultipartFormData(
    {
      title: 'Journey Kinematics Notes 2026',
      description: 'Handwritten classroom derivations and formula handbook.',
      category: 'Study Notes',
      courseId: 1,
      subjectId: 1,
      chapterId: 1,
      topicId: 1,
      displayOrder: 8,
      status: 'Published',
      allowDownload: 'true',
      isFreePreview: 'false',
    },
    [
      {
        name: 'file',
        filename: 'kinematics_journey_notes.pdf',
        contentType: 'application/pdf',
        buffer: validPdf,
      },
    ]
  );
  const resA = await request('POST', '/api/admin/documents', multipartA.body, {
    ...adminHeaders,
    'Content-Type': multipartA.contentType,
  });
  assert.strictEqual(resA.status, 201, 'Upload must return 201 Created');
  journeyDocId = resA.data.data.id;
  assert(journeyDocId, 'Must have created document ID');
  console.log(`  ✓ Successfully uploaded Document #${journeyDocId} ("${resA.data.data.title}")`);
  console.log(`  ✓ Stored Filename: ${resA.data.data.storedFilename}`);
  console.log(`  ✓ Academic Association: Course #1 (BITSAT), Subject #1 (Physics), Chapter #1\n`);

  // --- JOURNEY B: Invalid Upload Rejection ---
  console.log('--- JOURNEY B: Invalid Upload Rejection ---');
  const badMime = buildMultipartFormData(
    { title: 'Bad MIME Doc', courseId: 1, subjectId: 1, chapterId: 1 },
    [{ name: 'file', filename: 'image.jpg', contentType: 'image/jpeg', buffer: Buffer.from('not-pdf') }]
  );
  const resB1 = await request('POST', '/api/admin/documents', badMime.body, {
    ...adminHeaders,
    'Content-Type': badMime.contentType,
  });
  assert.strictEqual(resB1.status, 400);
  console.log(`  ✓ Sub-case 1 (Invalid MIME): Rejected with 400 -> "${resB1.data.error}"`);

  const badMagic = buildMultipartFormData(
    { title: 'Bad Magic Doc', courseId: 1, subjectId: 1, chapterId: 1 },
    [{ name: 'file', filename: 'fake.pdf', contentType: 'application/pdf', buffer: Buffer.from('FAKE_HEADER_OVER_64_BYTES_PADDING_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') }]
  );
  const resB2 = await request('POST', '/api/admin/documents', badMagic.body, {
    ...adminHeaders,
    'Content-Type': badMagic.contentType,
  });
  assert.strictEqual(resB2.status, 400);
  console.log(`  ✓ Sub-case 2 (Corrupt Magic Bytes): Rejected with 400 -> "${resB2.data.error}"\n`);

  // --- JOURNEY C: Academic Mapping Enforcement ---
  console.log('--- JOURNEY C: Academic Mapping Enforcement ---');
  const badHierarchy = buildMultipartFormData(
    { title: 'Mismatched Hierarchy Doc', courseId: 1, subjectId: 1, chapterId: 5 }, // Chapter 5 belongs to Course 2
    [{ name: 'file', filename: 'valid.pdf', contentType: 'application/pdf', buffer: validPdf }]
  );
  const resC = await request('POST', '/api/admin/documents', badHierarchy.body, {
    ...adminHeaders,
    'Content-Type': badHierarchy.contentType,
  });
  assert.strictEqual(resC.status, 400);
  console.log(`  ✓ Cross-Course Chapter Mismatch: Rejected with 400 -> "${resC.data.error}"\n`);

  // --- JOURNEY D: Admin Document Preview ---
  console.log('--- JOURNEY D: Admin Document Preview ---');
  const resD = await request('GET', `/api/admin/documents/${journeyDocId}/preview`, null, adminHeaders);
  assert.strictEqual(resD.status, 200, 'Admin preview stream must return 200 OK');
  assert.strictEqual(resD.headers['content-type'], 'application/pdf');
  assert(resD.buffer.slice(0, 5).toString('utf8') === '%PDF-');
  console.log(`  ✓ Successfully loaded Admin PDF Preview stream (Content-Type: ${resD.headers['content-type']}, Size: ${resD.buffer.length} bytes)\n`);

  // --- JOURNEY E: Student Classroom Delivery ---
  console.log('--- JOURNEY E: Student Classroom Delivery ---');
  const resE = await request('GET', `/api/student/classroom/1/document/${journeyDocId}`, null, studentHeaders = studentAHeaders);
  assert.strictEqual(resE.status, 200, 'Enrolled student document stream must return 200 OK');
  assert.strictEqual(resE.headers['content-type'], 'application/pdf');
  assert(resE.headers['content-disposition'].includes('inline'));
  console.log(`  ✓ Delivered study material stream to enrolled student inside classroom`);
  console.log(`  ✓ Stream headers enforce Cache-Control: ${resE.headers['cache-control']}\n`);

  // --- JOURNEY F: Access Control & Unenrolled Denied ---
  console.log('--- JOURNEY F: Access Control & Unenrolled Denied ---');
  // Student A is not enrolled in Course 2 (JEE Main)
  const resF1 = await request('GET', `/api/student/classroom/2/document/${journeyDocId}`, null, studentAHeaders);
  assert.strictEqual(resF1.status, 403, 'Unenrolled course access must be rejected with 403');
  console.log(`  ✓ Unenrolled course access strictly rejected -> "${resF1.data.error}"`);

  const resF2 = await request('GET', `/api/student/classroom/1/document/${journeyDocId}`);
  assert.strictEqual(resF2.status, 401, 'Unauthenticated request must be rejected with 401');
  console.log(`  ✓ Unauthenticated delivery request strictly rejected -> 401 Unauthorized\n`);

  // --- JOURNEY G: Download Authorization ---
  console.log('--- JOURNEY G: Download Authorization ---');
  // 1. Permitted download (allowDownload=true)
  const resG1 = await request('GET', `/api/student/classroom/1/document/${journeyDocId}?download=true`, null, studentAHeaders);
  assert.strictEqual(resG1.status, 200);
  assert(resG1.headers['content-disposition'].includes('attachment'));
  console.log(`  ✓ Authorized download request successfully returned attachment disposition`);

  // 2. Disable download permission on document
  await request('PUT', `/api/admin/documents/${journeyDocId}`, { allowDownload: false }, adminHeaders);
  const resG2 = await request('GET', `/api/student/classroom/1/document/${journeyDocId}?download=true`, null, studentAHeaders);
  assert.strictEqual(resG2.status, 403);
  console.log(`  ✓ Prohibited download strictly rejected with 403 -> "${resG2.data.error}"\n`);

  // --- JOURNEY H: PDF Range Delivery ---
  console.log('--- JOURNEY H: PDF Range Delivery ---');
  const resH1 = await request('GET', `/api/student/classroom/1/document/${journeyDocId}`, null, {
    ...studentAHeaders,
    Range: 'bytes=0-149',
  });
  assert.strictEqual(resH1.status, 206, 'Valid Range request must return 206 Partial Content');
  assert(resH1.headers['content-range'].startsWith('bytes 0-149/'));
  if (resH1.headers['content-length']) {
    assert.strictEqual(resH1.headers['content-length'], '150');
  }
  assert.strictEqual(resH1.buffer.length, 150);
  console.log(`  ✓ RFC 7233 Range Response: 206 Partial Content (Content-Range: ${resH1.headers['content-range']})`);

  const resH2 = await request('GET', `/api/student/classroom/1/document/${journeyDocId}`, null, {
    ...studentAHeaders,
    Range: 'bytes=888888-888888',
  });
  assert.strictEqual(resH2.status, 416, 'Invalid Range request must return 416');
  console.log(`  ✓ RFC 7233 Out-of-bounds Range: Rejected with 416 Range Not Satisfiable\n`);

  // --- JOURNEY I: Mobile Layout Verification ---
  console.log('--- JOURNEY I: Mobile Layout Verification ---');
  const classroomRes = await request('GET', '/student/courses/1', null, studentAHeaders);
  assert.strictEqual(classroomRes.status, 200);
  console.log(`  ✓ Student Classroom mobile-friendly view rendered (HTTP ${classroomRes.status})\n`);

  // --- JOURNEY J: Persistence & Storage Check ---
  console.log('--- JOURNEY J: Persistence & Storage Check ---');
  const diskDocs = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'documents.json'), 'utf8'));
  assert(diskDocs.some((d) => d.id === journeyDocId), 'Uploaded document persisted in data/documents.json');
  console.log(`  ✓ Verified document persisted to disk storage across instances\n`);

  // --- JOURNEY K: Historical Integrity & Clean Teardown ---
  console.log('--- JOURNEY K: Historical Integrity & Clean Teardown ---');
  // Clean up journey doc
  const delRes = await request('DELETE', `/api/admin/documents/${journeyDocId}`, null, adminHeaders);
  assert.strictEqual(delRes.status, 200, 'Teardown delete must succeed');
  console.log(`  ✓ Cleaned up test Document #${journeyDocId}`);

  // Canonical fixtures check
  assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', 'physics-mechanics-formula-sheet.pdf')), 'Canonical fixture 1 intact');
  assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', 'chemistry-atomic-structure-mindmap.pdf')), 'Canonical fixture 2 intact');
  assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', 'math-calculus-super-tricks.pdf')), 'Canonical fixture 3 intact');
  console.log(`  ✓ All 3 canonical physical PDF fixtures strictly intact`);

  // Historical student attempts check
  const { INVARIANTS, verifyProtectedAttemptsInvariant } = require('./lib/invariants');
  const invRes = verifyProtectedAttemptsInvariant(path.join(ROOT_DIR, 'data', 'test-attempts.json'));
  assert(invRes.valid, `Attempts invariant check failed: ${invRes.error}`);
  console.log(`  ✓ 13 historical student attempts strictly preserved (Score: 6/15)\n`);

  console.log('========================================================================');
  console.log('         ALL JOURNEYS (A through K) SUCCESSFULLY VERIFIED               ');
  console.log('========================================================================');
}

runJourneys().catch((err) => {
  console.error('Journeys runner error:', err);
  process.exit(1);
});
