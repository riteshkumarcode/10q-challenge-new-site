#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — UPLOAD & FILE-SERVING SECURITY TESTS (Group B / Phase 2)
//
// Calls the REAL handlers via jiti: POST /api/upload and GET /uploads/courses/[filename].
// Isolation: TEST_DATABASE_MODE=isolated, disposable SQLite + DATA_STORE_DIR inside a fresh
// OS temp directory. No repository files are written.
// Usage: node scripts/test-upload-security-phase2.js
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const frontendDir = path.resolve(__dirname, '..', 'frontend');

if (!process.argv.includes('--main')) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10q-upload-'));
  const r = spawnSync(process.execPath, [__filename, '--main'], { stdio: 'inherit', env: { ...process.env, UPLOAD_TEST_ROOT: root } });
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  process.exit(r.status ?? 1);
}
const root = process.env.UPLOAD_TEST_ROOT;
if (!root || !path.resolve(root).startsWith(path.resolve(os.tmpdir()))) { console.error('[UPLOAD TEST GUARD] temp root required'); process.exit(2); }
process.env.TEST_DATABASE_MODE = 'isolated';
process.env.TEST_ENV_ROOT = root;
process.env.TEST_SQLITE_PATH = path.join(root, 'auth.db');
process.env.DATA_STORE_DIR = path.join(root, 'store');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'upload-test-' + crypto.randomBytes(24).toString('hex');
delete process.env.DATABASE_URL;

const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e.message}`); } }
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(64)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML = Buffer.from('<!doctype html><script>alert(document.cookie)</script>');

(async () => {
  const session = await load('lib/auth/session.ts');
  const { AuthDb } = await load('lib/auth/database.ts');
  const { hashPassword } = await load('lib/auth/password.ts');
  const { NextRequest } = await load('node_modules/next/server.js');
  const upload = await load('app/api/upload/route.ts');
  const serve = await load('app/uploads/courses/[filename]/route.ts');

  const hash = await hashPassword('Upload-Test-2026');
  const mk = (n, role, adminRole) => AuthDb.createUser({ fullName: n, email: `${n}-${Date.now()}@test.invalid`, passwordHash: hash, role, adminRole, isActive: true });
  const tok = {
    academic: (await session.createAuthSession(mk('acad', 'ADMIN', 'ACADEMIC_MANAGER'), '127.0.0.1', 't')).token,
    finance: (await session.createAuthSession(mk('fin', 'ADMIN', 'FINANCE_MANAGER'), '127.0.0.1', 't')).token,
    student: (await session.createAuthSession(mk('stu', 'STUDENT', null), '127.0.0.1', 't')).token,
  };
  const post = async (token, buf, name, type) => {
    const fd = new FormData();
    if (buf) fd.append('file', new File([buf], name, { type }));
    const h = new Headers();
    if (token) h.set('authorization', `Bearer ${token}`);
    const res = await upload.POST(new NextRequest('http://localhost:3000/api/upload', { method: 'POST', headers: h, body: fd }));
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const dir = path.join(process.env.DATA_STORE_DIR, 'uploads', 'courses');
  const stored = () => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

  console.log('\n1. Authorisation');
  await test('anonymous -> 401', async () => { assert((await post(null, PNG, 'a.png', 'image/png')).status === 401); });
  await test('student -> 403', async () => { assert((await post(tok.student, PNG, 'a.png', 'image/png')).status === 403); });
  await test('admin without UPLOADS permission (Finance) -> 403', async () => { assert((await post(tok.finance, PNG, 'a.png', 'image/png')).status === 403); });

  console.log('\n2. Content validation (magic bytes, not browser MIME / filename)');
  await test('valid PNG -> 200, stored in DATA_STORE_DIR with .png and identical bytes', async () => {
    const r = await post(tok.academic, PNG, 'Course Thumb.png', 'image/png');
    assert(r.status === 200 && r.body.success && /\.png$/.test(r.body.fileName) && r.body.mimeType === 'image/png', JSON.stringify(r.body));
    assert(fs.readFileSync(path.join(dir, r.body.fileName)).equals(PNG));
  });
  await test('PNG content named evil.html is stored as .png (extension follows content)', async () => {
    const r = await post(tok.academic, PNG, 'evil.html', 'text/html');
    assert(r.status === 200 && /\.png$/.test(r.body.fileName) && !/html/.test(r.body.fileName));
  });
  await test('HTML content claiming image/png is rejected (400)', async () => { assert((await post(tok.academic, HTML, 'x.png', 'image/png')).status === 400); });
  await test('SVG is rejected (400)', async () => { assert((await post(tok.academic, SVG, 'logo.svg', 'image/svg+xml')).status === 400); });
  await test('JPEG and PDF accepted with .jpg / .pdf', async () => {
    const a = await post(tok.academic, JPG, 'photo.jpeg', 'image/jpeg');
    const b = await post(tok.academic, PDF, 'roadmap.pdf', 'application/pdf');
    assert(a.status === 200 && /\.jpg$/.test(a.body.fileName) && b.status === 200 && /\.pdf$/.test(b.body.fileName));
  });
  await test('empty file and missing file -> 400', async () => {
    assert((await post(tok.academic, Buffer.alloc(0), 'e.png', 'image/png')).status === 400);
    assert((await post(tok.academic, null)).status === 400);
  });
  await test('image over 5MB -> 400 (nothing stored)', async () => {
    const before = stored().length;
    assert((await post(tok.academic, Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), 'big.png', 'image/png')).status === 400);
    assert(stored().length === before);
  });
  await test('no temporary .part files are left behind', async () => { assert(!stored().some((f) => f.includes('.part-'))); });

  console.log('\n3. Persistent storage is mandatory in production');
  await test('production without DATA_STORE_DIR -> 503, generic message, nothing written', async () => {
    const keep = process.env.DATA_STORE_DIR;
    process.env.NODE_ENV = 'production';
    delete process.env.DATA_STORE_DIR;
    try {
      const r = await post(tok.academic, PNG, 'p.png', 'image/png');
      assert(r.status === 503, `status ${r.status}`);
      assert(!/DATA_STORE_DIR|[A-Z]:\\|\/tmp|\/home/i.test(JSON.stringify(r.body)), 'no internal details');
      assert(!fs.existsSync(path.join(frontendDir, 'public', 'uploads', 'courses', 'p.png')));
    } finally { process.env.NODE_ENV = 'test'; process.env.DATA_STORE_DIR = keep; }
  });
  await test('error responses never contain internal paths', async () => {
    const r = await post(tok.academic, SVG, 's.svg', 'image/svg+xml');
    assert(!/[A-Z]:\\|\/tmp|node_modules|stack/i.test(JSON.stringify(r.body)));
  });

  console.log('\n4. File serving');
  const get = async (name) => serve.GET(new NextRequest(`http://localhost:3000/uploads/courses/${encodeURIComponent(name)}`), { params: Promise.resolve({ filename: name }) });
  await test('stored PNG served with correct type, nosniff and sandbox CSP', async () => {
    const name = stored().find((f) => f.endsWith('.png'));
    const res = await get(name);
    assert(res.status === 200 && res.headers.get('content-type') === 'image/png' && res.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(res.headers.get('content-security-policy') || ''));
  });
  await test('PDF served with nosniff (viewer-compatible, no sandbox CSP)', async () => {
    const res = await get(stored().find((f) => f.endsWith('.pdf')));
    assert(res.status === 200 && res.headers.get('content-type') === 'application/pdf' && res.headers.get('x-content-type-options') === 'nosniff');
  });
  await test('a legacy .svg file is not served (404)', async () => {
    fs.writeFileSync(path.join(dir, 'legacy.svg'), SVG);
    assert((await get('legacy.svg')).status === 404);
  });
  await test('path traversal and odd names are rejected', async () => {
    assert((await get('../auth.db')).status === 400);
    assert((await get('..%2Fauth.db')).status === 400);
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
