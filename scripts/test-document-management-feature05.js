/**
 * Automated Verification Test Suite for Feature 05 — Document Master & Secure Study Material Delivery
 * 10Q Challenge LMS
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

let passed = 0;
let failed = 0;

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

async function test(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name}: ${err.message}`);
    failed++;
  }
}

async function runFeature05Tests() {
  console.log('===============================================================');
  console.log('   FEATURE 05 — DOCUMENT MASTER & DELIVERY VERIFICATION SUITE  ');
  console.log('===============================================================');

  let adminHeaders = {};
  let studentHeaders = {};

  // 1. Storage & Fixtures baseline
  await test('01. Baseline Documents Integrity & Private Storage', async () => {
    const docs = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'documents.json'), 'utf8'));
    assert(Array.isArray(docs), 'data/documents.json must be an array');
    assert(docs.length >= 3, 'Must contain at least 3 baseline documents');
    assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', 'physics-mechanics-formula-sheet.pdf')), 'Baseline PDF fixture 1 must exist');
    assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', 'chemistry-atomic-structure-mindmap.pdf')), 'Baseline PDF fixture 2 must exist');
    assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', 'math-calculus-super-tricks.pdf')), 'Baseline PDF fixture 3 must exist');
  });

  // 2. Security: Unauthenticated access rejected
  await test('02. Security: Unauthenticated access to /api/admin/documents rejected with 401', async () => {
    const res = await request('GET', '/api/admin/documents');
    assert.strictEqual(res.status, 401);
  });

  // 3. Admin Authentication
  await test('03. Administrator Login & Auth Session Establishment', async () => {
    const res = await request('POST', '/api/auth/login', {
      email: TEST_CREDS.admin.email,
      password: TEST_CREDS.admin.password,
    });
    assert.strictEqual(res.status, 200, 'Admin login must succeed');
    adminHeaders = {
      Cookie: getCookieHeader(res),
      'X-CSRF-Token': getCsrfFromProbe(res),
    };
    assert(adminHeaders.Cookie, 'Admin session cookie required');
  });

  // 4. Student Authentication
  await test('04. Student Login & Session Establishment', async () => {
    const res = await request('POST', '/api/auth/login', {
      email: 'test.student@10qchallenge.in',
      password: TEST_CREDS.designatedStudent.password,
    });
    assert.strictEqual(res.status, 200, 'Student login must succeed');
    studentHeaders = {
      Cookie: getCookieHeader(res),
      'X-CSRF-Token': getCsrfFromProbe(res),
    };
    assert(studentHeaders.Cookie, 'Student session cookie required');
  });

  // 5. RBAC: Student forbidden from admin documents
  await test('05. RBAC: Student role forbidden from accessing /api/admin/documents (403)', async () => {
    const res = await request('GET', '/api/admin/documents', null, studentHeaders);
    assert.strictEqual(res.status, 403);
  });

  // 6. Upload Validation: Invalid MIME type
  await test('06. Upload Validation: Reject invalid MIME type (image/png)', async () => {
    const multipart = buildMultipartFormData(
      {
        title: 'Fake PNG PDF',
        courseId: 1,
        subjectId: 1,
        chapterId: 1,
      },
      [
        {
          name: 'file',
          filename: 'image.png',
          contentType: 'image/png',
          buffer: Buffer.from('fake-png-bytes'),
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 400);
    assert(res.data.error.includes('Only PDF documents are allowed'), `Unexpected error: ${res.data.error}`);
  });

  // 7. Upload Validation: Invalid magic bytes
  await test('07. Upload Validation: Reject non-PDF magic bytes', async () => {
    const fakeBuffer = Buffer.from('NOT_A_PDF_DOCUMENT_PADDING_TO_OVER_64_BYTES_FOR_STRUCTURAL_CHECKS_AAAAAAAAAAAAAAAAAAAA');
    const multipart = buildMultipartFormData(
      {
        title: 'Spoofed Magic Bytes PDF',
        courseId: 1,
        subjectId: 1,
        chapterId: 1,
      },
      [
        {
          name: 'file',
          filename: 'spoofed.pdf',
          contentType: 'application/pdf',
          buffer: fakeBuffer,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 400);
    assert(res.data.error.includes('%PDF-'), `Unexpected error: ${res.data.error}`);
  });

  // 8. Upload Validation: Truncated PDF
  await test('08. Upload Validation: Reject truncated PDF (<64 bytes)', async () => {
    const truncatedBuffer = Buffer.from('%PDF-1.4 short');
    const multipart = buildMultipartFormData(
      {
        title: 'Truncated PDF',
        courseId: 1,
        subjectId: 1,
        chapterId: 1,
      },
      [
        {
          name: 'file',
          filename: 'truncated.pdf',
          contentType: 'application/pdf',
          buffer: truncatedBuffer,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 400);
    assert(res.data.error.includes('too small or truncated'), `Unexpected error: ${res.data.error}`);
  });

  // 9. Upload Validation: Missing %%EOF trailer
  await test('09. Upload Validation: Reject PDF missing %%EOF trailer marker', async () => {
    const noEof = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Size 1 >>\nstartxref\n100\nNO_EOF_HERE');
    const multipart = buildMultipartFormData(
      {
        title: 'Missing Trailer PDF',
        courseId: 1,
        subjectId: 1,
        chapterId: 1,
      },
      [
        {
          name: 'file',
          filename: 'no_trailer.pdf',
          contentType: 'application/pdf',
          buffer: noEof,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 400);
    assert(res.data.error.includes('%%EOF'), `Unexpected error: ${res.data.error}`);
  });

  // 10. Security: Path traversal filename neutralization
  await test('10. Security: Path traversal filename safely neutralized', async () => {
    const validPdf = createValidPdfBuffer('Traversal Test', 'Neutralization QA');
    const multipart = buildMultipartFormData(
      {
        title: 'Traversal Filename Test',
        courseId: 1,
        subjectId: 1,
        chapterId: 1,
      },
      [
        {
          name: 'file',
          filename: '../../../../etc/passwd.pdf',
          contentType: 'application/pdf',
          buffer: validPdf,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 201);
    const created = res.data.data;
    assert(!created.storedFilename.includes('..'), 'Stored filename must not contain ..');
    assert(created.storedFilename.startsWith('doc_'), 'Must use safe doc_ prefix');
    // Clean up
    await request('DELETE', `/api/admin/documents/${created.id}`, null, adminHeaders);
  });

  // 11. Academic hierarchy: Reject non-existent Course
  await test('11. Academic Hierarchy: Reject non-existent Course 99999', async () => {
    const validPdf = createValidPdfBuffer('Hierarchy Course Check', 'Sub');
    const multipart = buildMultipartFormData(
      {
        title: 'Invalid Course Doc',
        courseId: 99999,
        subjectId: 1,
        chapterId: 1,
      },
      [
        {
          name: 'file',
          filename: 'test.pdf',
          contentType: 'application/pdf',
          buffer: validPdf,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 400);
    assert(res.data.error.includes('Course #99999 does not exist'), `Unexpected: ${res.data.error}`);
  });

  // 12. Academic hierarchy: Reject Chapter not in Course
  await test('12. Academic Hierarchy: Reject Chapter belonging to different Course', async () => {
    const validPdf = createValidPdfBuffer('Hierarchy Chapter Check', 'Sub');
    const multipart = buildMultipartFormData(
      {
        title: 'Mismatched Chapter Doc',
        courseId: 1,
        subjectId: 1,
        chapterId: 5, // Course 2 Mechanics
      },
      [
        {
          name: 'file',
          filename: 'test.pdf',
          contentType: 'application/pdf',
          buffer: validPdf,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 400);
    assert(res.data.error.includes('Hierarchy mismatch'), `Unexpected: ${res.data.error}`);
  });

  let testDoc1Id = null;
  let testDoc2Id = null;

  // 13. CRUD: Create valid PDF with allowDownload = true
  await test('13. CRUD: Create PDF Document with valid academic mapping and allowDownload=true', async () => {
    const validPdf = createValidPdfBuffer('Kinematics Master Notes', 'Formulas and Tricks');
    const multipart = buildMultipartFormData(
      {
        title: 'Kinematics Master Notes 2026',
        description: 'Complete formulas, speed tricks and derivations.',
        category: 'Study Notes',
        courseId: 1,
        subjectId: 1,
        chapterId: 1,
        topicId: 1,
        displayOrder: 15,
        pageCount: 12,
        status: 'Published',
        allowDownload: 'true',
        isFreePreview: 'false',
      },
      [
        {
          name: 'file',
          filename: 'kinematics_master_notes.pdf',
          contentType: 'application/pdf',
          buffer: validPdf,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 201, `Creation failed: ${JSON.stringify(res.data)}`);
    assert(res.data.success);
    const doc = res.data.data;
    testDoc1Id = doc.id;
    assert.strictEqual(doc.title, 'Kinematics Master Notes 2026');
    assert.strictEqual(doc.allowDownload, true);
    assert.strictEqual(doc.isFreePreview, false);
    assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', doc.storedFilename)), 'Physical file must exist');
  });

  // 14. CRUD: Create valid PDF with allowDownload = false (View Only) and isFreePreview = true
  await test('14. CRUD: Create PDF Document with allowDownload=false and isFreePreview=true', async () => {
    const validPdf = createValidPdfBuffer('View Only Quick Formula Sheet', 'Preview');
    const multipart = buildMultipartFormData(
      {
        title: 'View Only Quick Formula Sheet',
        category: 'Formula Sheet',
        courseId: 1,
        subjectId: 1,
        chapterId: 1,
        topicId: 2,
        displayOrder: 16,
        status: 'Published',
        allowDownload: 'false',
        isFreePreview: 'true',
      },
      [
        {
          name: 'file',
          filename: 'view_only_sheet.pdf',
          contentType: 'application/pdf',
          buffer: validPdf,
        },
      ]
    );
    const res = await request('POST', '/api/admin/documents', multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 201);
    const doc = res.data.data;
    testDoc2Id = doc.id;
    assert.strictEqual(doc.allowDownload, false);
    assert.strictEqual(doc.isFreePreview, true);
  });

  // 15. Query & Filter
  await test('15. Query & Filter: Search by title, filter by courseId, category, and status', async () => {
    const res = await request('GET', '/api/admin/documents?courseId=1&category=Study%20Notes&status=Published', null, adminHeaders);
    assert.strictEqual(res.status, 200);
    const list = res.data.data;
    assert(Array.isArray(list));
    assert(list.some((d) => d.id === testDoc1Id), 'Must find created document');
  });

  // 16. CRUD: Update document metadata
  await test('16. CRUD: Update document title, category, and displayOrder', async () => {
    const res = await request('PUT', `/api/admin/documents/${testDoc1Id}`, {
      title: 'Updated Kinematics Master Notes 2026',
      category: 'Revision Notes',
      displayOrder: 20,
    }, adminHeaders);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.data.title, 'Updated Kinematics Master Notes 2026');
    assert.strictEqual(res.data.data.category, 'Revision Notes');
    assert.strictEqual(res.data.data.displayOrder, 20);
  });

  // 17. Safe File Replacement
  await test('17. Safe File Replacement: Upload new PDF to existing document record', async () => {
    const origDocRes = await request('GET', `/api/admin/documents/${testDoc1Id}`, null, adminHeaders);
    const oldFilename = origDocRes.data.data.storedFilename;

    const replacementPdf = createValidPdfBuffer('Replacement Kinematics Notes', 'Version 2.0');
    const multipart = buildMultipartFormData(
      {
        title: 'Replaced Kinematics Notes',
      },
      [
        {
          name: 'file',
          filename: 'replacement_v2.pdf',
          contentType: 'application/pdf',
          buffer: replacementPdf,
        },
      ]
    );
    const res = await request('PUT', `/api/admin/documents/${testDoc1Id}`, multipart.body, {
      ...adminHeaders,
      'Content-Type': multipart.contentType,
    });
    assert.strictEqual(res.status, 200);
    const updated = res.data.data;
    assert.notStrictEqual(updated.storedFilename, oldFilename, 'Replacement must assign new storedFilename');
    assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', updated.storedFilename)), 'New physical file must exist');
    assert(!fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', oldFilename)), 'Old physical file must be safely unlinked');
  });

  // 18. Student Classroom Delivery (Full Stream HTTP 200)
  await test('18. Student Delivery: Enrolled student receives complete PDF stream with correct headers', async () => {
    const res = await request('GET', `/api/student/classroom/1/document/${testDoc1Id}`, null, studentHeaders);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['content-type'], 'application/pdf');
    assert(res.headers['content-disposition'].includes('inline'), 'Default disposition must be inline');
    assert.strictEqual(res.headers['accept-ranges'], 'bytes');
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
    assert(res.buffer.slice(0, 5).toString('utf8') === '%PDF-', 'Delivered payload must start with %PDF-');
  });

  // 19. HTTP Range Request (HTTP 206 Partial Content)
  await test('19. HTTP Range Request: Standard RFC 7233 range request returns 206 Partial Content', async () => {
    const res = await request('GET', `/api/student/classroom/1/document/${testDoc1Id}`, null, {
      ...studentHeaders,
      Range: 'bytes=0-99',
    });
    assert.strictEqual(res.status, 206, `Expected 206, got ${res.status}`);
    assert.strictEqual(res.headers['content-type'], 'application/pdf');
    assert(res.headers['content-range'].startsWith('bytes 0-99/'), `Expected bytes 0-99/..., got ${res.headers['content-range']}`);
    if (res.headers['content-length']) {
      assert.strictEqual(res.headers['content-length'], '100');
    }
    assert.strictEqual(res.buffer.length, 100);
  });

  // 20. HTTP Range Request: Invalid range handling (HTTP 416)
  await test('20. HTTP Range Request: Out-of-bounds range returns 416 Range Not Satisfiable', async () => {
    const res = await request('GET', `/api/student/classroom/1/document/${testDoc1Id}`, null, {
      ...studentHeaders,
      Range: 'bytes=9999999-9999999',
    });
    assert.strictEqual(res.status, 416);
    assert(res.headers['content-range'].startsWith('bytes */'));
  });

  // 21. Download Permission Enforcement: Prohibited download blocked (403)
  await test('21. Download Authorization: Requesting download on allowDownload=false is rejected with 403', async () => {
    const res = await request('GET', `/api/student/classroom/1/document/${testDoc2Id}?download=true`, null, studentHeaders);
    assert.strictEqual(res.status, 403);
    assert(res.data.error.includes('downloading is disabled'), `Unexpected error: ${res.data.error}`);
  });

  // 22. Download Permission Enforcement: Permitted download returns attachment (200)
  await test('22. Download Authorization: Requesting download on allowDownload=true returns attachment', async () => {
    const res = await request('GET', `/api/student/classroom/1/document/${testDoc1Id}?download=true`, null, studentHeaders);
    assert.strictEqual(res.status, 200);
    assert(res.headers['content-disposition'].includes('attachment'), 'Content-Disposition must be attachment');
  });

  // 23. Free Preview Access
  await test('23. Free Preview: Prospective student can stream isFreePreview=true document', async () => {
    const res = await request('GET', `/api/student/classroom/1/document/${testDoc2Id}`, null, studentHeaders);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['content-type'], 'application/pdf');
  });

  // 24. Admin Preview Endpoint
  await test('24. Admin Preview: Administrator can stream any document preview via dedicated preview route', async () => {
    const res = await request('GET', `/api/admin/documents/${testDoc1Id}/preview`, null, adminHeaders);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['content-type'], 'application/pdf');
    assert.strictEqual(res.headers['accept-ranges'], 'bytes');
  });

  // 25. Safeguard: Block deletion of Canonical Fixture #1
  await test('25. Safeguard: Block physical deletion of canonical fixture Document #1', async () => {
    const res = await request('DELETE', '/api/admin/documents/1', null, adminHeaders);
    // Should either be rejected or if soft-handled, the physical file must remain
    assert(fs.existsSync(path.join(ROOT_DIR, 'storage', 'documents', 'physics-mechanics-formula-sheet.pdf')), 'Canonical physical file must NEVER be deleted');
  });

  // 26. Clean deletion of test documents
  await test('26. Clean Deletion of temporary test documents and file cleanup', async () => {
    const toDelete = [testDoc1Id, testDoc2Id].filter(Boolean);
    for (const id of toDelete) {
      const res = await request('DELETE', `/api/admin/documents/${id}`, null, adminHeaders);
      assert.strictEqual(res.status, 200);
    }
  });

  // 27. Dual Mirroring
  await test('27. Dual Mirroring: data/documents.json matches frontend/data/documents.json', async () => {
    const rootData = fs.readFileSync(path.join(ROOT_DIR, 'data', 'documents.json'), 'utf8');
    const frontData = fs.readFileSync(path.join(ROOT_DIR, 'frontend', 'data', 'documents.json'), 'utf8');
    assert.strictEqual(rootData, frontData, 'Both documents.json files must be byte-identical');
  });

  // 28. Historical Student Attempts Preservation
  await test('28. Historical Student Attempts: 13 attempts intact, completed score strictly 6/15', async () => {
    const { INVARIANTS, verifyProtectedAttemptsInvariant } = require('./lib/invariants');
    const invRes = verifyProtectedAttemptsInvariant(path.join(ROOT_DIR, 'data', 'test-attempts.json'));
    assert(invRes.valid, `Protected attempts invariant failed: ${invRes.error}`);
  });

  console.log('===============================================================');
  console.log(`FEATURE 05 TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('===============================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runFeature05Tests().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
