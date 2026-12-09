#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Phase 3.1E test suite: persistent content storage & application data paths.
//
// Everything written here goes to fresh OS-temp directories. The repository data/ folders, the
// real login databases, frontend/src/data/blogs.js and the isolated acceptance environment are only
// READ (fingerprinted before and after; the suite fails if any of them changes).
//   node scripts/test-content-storage-phase3-1e.js
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const repo = path.resolve(__dirname, '..');
const frontendDir = path.join(repo, 'frontend');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const CHILD = process.argv[2] === '--child' ? process.argv[3] : null;

function dirDigest(dir) {
  if (!fs.existsSync(dir)) return null;
  const parts = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.isFile()) parts.push(`${path.relative(dir, p)}:${sha(p)}`);
    }
  })(dir);
  return sha256(parts.join('\n'));
}
const PROTECTED_FILES = [path.join(repo, 'database', '10q_auth_dev.db'), path.join(repo, 'frontend', 'database', '10q_auth_dev.db'), path.join(frontendDir, 'src', 'data', 'blogs.js')].filter((p) => fs.existsSync(p));
const PROTECTED_DIRS = [path.join(repo, 'data'), path.join(repo, 'frontend', 'data'), path.join(repo, 'storage'),
  path.join(repo, 'isolated_acceptance_env', 'data'), path.join(repo, 'isolated_acceptance_env', 'database'), path.join(repo, 'isolated_acceptance_env', 'storage')];
const before = CHILD ? null : { files: PROTECTED_FILES.map(sha), dirs: PROTECTED_DIRS.map(dirDigest) };

// ---- isolated environment ----------------------------------------------------------------------
const T = CHILD ? process.env.P31E_T : fs.mkdtempSync(path.join(os.tmpdir(), 'p31e-suite-'));
const STORE = path.join(T, 'store');
fs.mkdirSync(path.join(STORE, 'data'), { recursive: true });
for (const k of Object.keys(process.env)) if (/^(DATABASE_URL|CONTENT_DATA_STORE_DIR)$/.test(k)) delete process.env[k];
Object.assign(process.env, {
  TEST_DATABASE_MODE: 'isolated', TEST_ENV_ROOT: T, TEST_SQLITE_PATH: path.join(T, 'auth.db'), TEST_PGLITE_DIR: path.join(T, 'pg'),
  DATA_STORE_DIR: STORE, NODE_ENV: 'test', JWT_SECRET: 'p31e-' + crypto.randomBytes(24).toString('hex'),
});

{ // one module instance per .ts file (same shim as the other suites)
  const Module = require('module');
  const slots = new Map();
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.') && e.name !== 'dist') walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(e.name)) continue;
      for (const k of [p, p.split(path.sep).join('/')]) Object.defineProperty(Module._cache, k, { configurable: true, enumerable: true, get() { return slots.get(p); }, set(v) { slots.set(p, v); } });
    }
  })(path.join(frontendDir, 'lib'));
}
const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true, moduleCache: true });
const load = (rel) => jiti.import(path.join(frontendDir, rel));

const quiet = {};
for (const m of ['log', 'info', 'warn', 'error', 'debug']) quiet[m] = console[m];
const out = (s) => process.stdout.write(s + '\n');
function silence() { for (const m of Object.keys(quiet)) console[m] = () => {}; }
function unsilence() { Object.assign(console, quiet); }

let passed = 0, failed = 0;
const failures = [];
async function test(name, fn) {
  silence();
  try { await fn(); unsilence(); passed++; out(`  PASS ${name}`); }
  catch (e) { unsilence(); failed++; failures.push(`${name}: ${e.message}`); out(`  FAIL ${name}\n       ${String(e.message).split('\n')[0].slice(0, 300)}`); }
}
function assert(c, m = 'assertion failed') { if (!c) throw new Error(m); }
function throwsLike(fn, re) { try { fn(); } catch (e) { assert(re.test(e.message), `wrong error: ${e.message}`); return; } throw new Error(`expected an error matching ${re}`); }
async function rejectsLike(fn, re) { try { await fn(); } catch (e) { assert(re.test(e.message), `wrong error: ${e.message}`); return; } throw new Error(`expected an error matching ${re}`); }
function withEnv(env, fn) {
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  const restore = () => { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
  try { const r = fn(); if (r && typeof r.then === 'function') return r.finally(restore); restore(); return r; } catch (e) { restore(); throw e; }
}
const mkStore = (name) => { const d = path.join(T, name); fs.mkdirSync(d, { recursive: true }); return d; };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2)); };
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const REQUIRED = ['courses.json', 'subjects.json', 'course-subjects.json', 'chapters.json', 'topics.json', 'exams.json', 'test-series.json', 'questions.json', 'videos.json', 'documents.json'];

// ---- child mode: separate processes share only DATA_STORE_DIR ----------------------------------
async function child(mode) {
  const courses = await load('lib/db/courses.ts');
  const questions = await load('lib/db/questions.ts');
  if (mode === 'write') {
    silence();
    const r = await courses.createCourse({ title: 'P31E Restart Course', exam: 'BITSAT', examTag: 'BITSAT', originalPrice: 1000, discountedPrice: 900, isActive: true }, 'p31e-suite');
    const list = questions.readQuestionsFromDb();
    list.push({ id: 990001, questionType: 'objective', questionContent: 'P31E restart question', optionA: '1', optionB: '2', optionC: '3', optionD: '4', correctOption: 'A', marks: 4, negativeMarks: 1, difficulty: 'Low', status: 'Active' });
    questions.writeQuestionsToDb(list);
    unsilence();
    process.stdout.write('CHILD ' + JSON.stringify({ ok: r.success, id: r.course && r.course.id, pid: process.pid }) + '\n');
  } else {
    const c = courses.readCoursesFromDb().find((x) => x.title === 'P31E Restart Course');
    const q = questions.readQuestionsFromDb().find((x) => x.id === 990001);
    process.stdout.write('CHILD ' + JSON.stringify({ course: c ? c.id : null, question: !!q, pid: process.pid }) + '\n');
  }
}

async function main() {
  const rs = await load('lib/storage/runtime-store.ts');
  const courses = await load('lib/db/courses.ts');
  const chapters = await load('lib/db/chapters.ts');
  const questions = await load('lib/db/questions.ts');
  const blogs = await load('lib/db/blogs.ts');
  const settings = await load('lib/db/settings.ts');
  const doubts = await load('lib/db/doubts.ts');
  const testSeries = await load('lib/db/test-series.ts');

  out('\n1. Store resolution (layouts, conflicts, no application-folder fallback)');
  await test('canonical layout <root>/data/<file> is used', () => {
    const r = mkStore('r-canonical'); writeJson(path.join(r, 'data', 'courses.json'), [{ id: 1 }]);
    withEnv({ DATA_STORE_DIR: r }, () => {
      assert(rs.inspectPersistentStore(r, 'courses.json').state === 'canonical');
      const p = rs.storeFilePaths('courses.json', () => { throw new Error('legacy resolver must not be called'); });
      assert(p.length === 1 && p[0] === path.join(r, 'data', 'courses.json'), p.join());
    });
  });
  await test('legacy layout <root>/<file> is honoured (no second copy created)', () => {
    const r = mkStore('r-legacy'); writeJson(path.join(r, 'courses.json'), [{ id: 1 }]);
    withEnv({ DATA_STORE_DIR: r }, () => {
      const p = rs.storeFilePaths('courses.json', () => []);
      assert(p.length === 1 && p[0] === path.join(r, 'courses.json'));
      assert(!fs.existsSync(path.join(r, 'data')), 'data/ must not be created');
    });
  });
  await test('both layouts with equal content (CRLF vs LF formatting) -> both kept in sync, not a conflict', () => {
    const r = mkStore('r-both'); const v = [{ id: 1, title: 'x' }];
    fs.mkdirSync(path.join(r, 'data'));
    fs.writeFileSync(path.join(r, 'data', 'blogs.json'), JSON.stringify(v, null, 2).replace(/\n/g, '\r\n'));
    fs.writeFileSync(path.join(r, 'blogs.json'), JSON.stringify(v));
    assert(rs.inspectPersistentStore(r, 'blogs.json').state === 'both-equal');
    withEnv({ DATA_STORE_DIR: r }, () => assert(rs.storeFilePaths('blogs.json', () => []).length === 2));
  });
  await test('both layouts with DIFFERENT content -> RuntimeStoreConflictError; neither file touched', () => {
    const r = mkStore('r-conflict');
    writeJson(path.join(r, 'data', 'courses.json'), [{ id: 1, title: 'A' }]); writeJson(path.join(r, 'courses.json'), [{ id: 1, title: 'B' }]);
    const h = [sha(path.join(r, 'data', 'courses.json')), sha(path.join(r, 'courses.json'))];
    withEnv({ DATA_STORE_DIR: r }, () => {
      throwsLike(() => rs.storeFilePaths('courses.json', () => []), /STORE CONFLICT/);
      throwsLike(() => courses.readCoursesFromDb(), /STORE CONFLICT/);
    });
    assert(sha(path.join(r, 'data', 'courses.json')) === h[0] && sha(path.join(r, 'courses.json')) === h[1], 'conflicting files changed');
  });
  await test('missing store -> canonical target inside DATA_STORE_DIR (never the application folder)', () => {
    const r = mkStore('r-missing');
    withEnv({ DATA_STORE_DIR: r }, () => {
      const p = rs.storeFilePaths('videos.json', () => { throw new Error('legacy resolver must not be called'); });
      assert(p.length === 1 && p[0] === path.join(r, 'data', 'videos.json'));
    });
  });
  await test('development without DATA_STORE_DIR -> documented local folders (legacy behaviour)', () => {
    withEnv({ DATA_STORE_DIR: undefined, NODE_ENV: 'development' }, () => {
      assert(rs.mutableStoreRoot('x') === null);
      assert(rs.storeFilePaths('courses.json', () => ['LEGACY'])[0] === 'LEGACY');
    });
  });
  await test('production: DATA_STORE_DIR missing / nonexistent / inside build output / overlapping the app -> refused', () => {
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: undefined }, () => throwsLike(() => rs.storeFilePaths('courses.json', () => ['LEGACY']), /DATA_STORE_DIR is not configured/));
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: path.join(T, 'nope') }, () => throwsLike(() => rs.mutableStoreRoot('x'), /does not exist/));
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: path.join(T, '.next', 'standalone') }, () => throwsLike(() => rs.mutableStoreRoot('x'), /inside build output/));
    fs.mkdirSync(path.join(T, 'app', 'inner'), { recursive: true });
    const cwd = process.cwd();
    try {
      process.chdir(path.join(T, 'app'));
      withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: path.join(T, 'app', 'inner') }, () => throwsLike(() => rs.mutableStoreRoot('x'), /overlaps the application directory/));
      withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: T }, () => throwsLike(() => rs.mutableStoreRoot('x'), /overlaps the application directory/));
    } finally { process.chdir(cwd); }
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: STORE }, () => assert(rs.mutableStoreRoot('x') === path.resolve(STORE)));
  });

  out('\n2. Production startup check (productionStorageProblems)');
  const fullStore = mkStore('r-full');
  for (const f of REQUIRED) writeJson(path.join(fullStore, 'data', f), []);
  const appDir = mkStore('fake-app');
  const inApp = (fn) => { const cwd = process.cwd(); process.chdir(appDir); try { return fn(); } finally { process.chdir(cwd); } };
  await test('valid store -> no problems; write probe removed', () => inApp(() => withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: fullStore }, () => {
    const p = rs.productionStorageProblems(); assert(p.length === 0, p.join(' | '));
    assert(!fs.readdirSync(fullStore).some((f) => f.startsWith('.write-probe')), 'probe left behind');
  })));
  await test('unset / missing directory -> refused', () => inApp(() => {
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: undefined }, () => assert(/not set/.test(rs.productionStorageProblems()[0])));
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: path.join(T, 'nope') }, () => assert(/does not exist/.test(rs.productionStorageProblems()[0])));
  }));
  await test('required content stores missing -> refused (explicit init required, nothing seeded)', () => inApp(() => {
    const r = mkStore('r-empty');
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: r }, () => assert(rs.productionStorageProblems().some((p) => /required content stores missing/.test(p) && /init-content-store/.test(p))));
    assert(fs.readdirSync(r).length === 0, 'the check must not create files');
  }));
  await test('conflicting store copies -> refused', () => inApp(() => {
    const r = mkStore('r-full-conflict'); for (const f of REQUIRED) writeJson(path.join(r, 'data', f), []);
    writeJson(path.join(r, 'blogs.json'), [{ id: 1 }]); writeJson(path.join(r, 'data', 'blogs.json'), [{ id: 2 }]);
    withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: r }, () => assert(rs.productionStorageProblems().some((p) => /blogs\.json: both/.test(p))));
  }));
  await test('CONTENT_DATA_STORE_DIR different from DATA_STORE_DIR -> refused (one storage root)', () => inApp(() => withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: fullStore, CONTENT_DATA_STORE_DIR: path.join(T, 'other') }, () => assert(rs.productionStorageProblems().some((p) => /CONTENT_DATA_STORE_DIR/.test(p))))));
  await test('store that looks like an application / overlaps the app -> refused, and NO probe file is written there', () => {
    const r = mkStore('r-applike'); for (const f of REQUIRED) writeJson(path.join(r, 'data', f), []);
    fs.writeFileSync(path.join(r, 'package.json'), '{}');
    inApp(() => withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: r }, () => assert(rs.productionStorageProblems().some((p) => /looks like an application/.test(p)))));
    const cwd = process.cwd();
    try { process.chdir(fullStore); withEnv({ NODE_ENV: 'production', DATA_STORE_DIR: fullStore }, () => assert(rs.productionStorageProblems().some((p) => /overlaps/.test(p)))); } finally { process.chdir(cwd); }
    assert(!fs.readdirSync(r).some((f) => f.startsWith('.write-probe')) && !fs.readdirSync(fullStore).some((f) => f.startsWith('.write-probe')));
  });
  await test('instrumentation: startup gate is wired for the Node.js runtime only and exits 78', () => {
    const a = fs.readFileSync(path.join(frontendDir, 'instrumentation.ts'), 'utf8');
    const b = fs.readFileSync(path.join(frontendDir, 'instrumentation-node.ts'), 'utf8');
    assert(/NEXT_RUNTIME === 'nodejs'[\s\S]*import\('\.\/instrumentation-node'\)/.test(a));
    assert(/productionStorageProblems/.test(b) && /process\.exit\(78\)/.test(b) && /phase-production-build/.test(b));
  });

  out('\n3. Content stores: persistent store authoritative, never seeded / reset / overwritten');
  await test('empty persistent store: reads return [] and NOTHING is seeded from the application folder', () => {
    assert(courses.readCoursesFromDb().length === 0);
    assert(chapters.readChaptersFromDb().length === 0);
    assert(questions.readQuestionsFromDb().length === 0);
    assert(blogs.readBlogsFromDb().length === 0);
    assert(testSeries.readTestSeriesFromDb().length === 0);
    assert(doubts.readDoubtsFromDb().length === 0, 'demo doubts must never be written into student data');
    assert(fs.readdirSync(path.join(STORE, 'data')).length === 0, `files created: ${fs.readdirSync(path.join(STORE, 'data')).join(',')}`);
  });
  await test('admin course create writes ONLY to DATA_STORE_DIR (canonical layout)', async () => {
    const r = await courses.createCourse({ title: 'P31E Suite Course', exam: 'BITSAT', examTag: 'BITSAT', originalPrice: 3000, discountedPrice: 2500, isActive: true }, 'p31e-suite');
    assert(r.success, r.error);
    const stored = readJson(path.join(STORE, 'data', 'courses.json'));
    assert(stored.some((c) => c.title === 'P31E Suite Course'));
  });
  await test('legacy-layout store: writes go to <root>/<file>, no data/ copy is created', async () => {
    const r = mkStore('r-legacy-write'); writeJson(path.join(r, 'courses.json'), []);
    await withEnv({ DATA_STORE_DIR: r }, async () => {
      const res = await courses.createCourse({ title: 'P31E Legacy Layout', exam: 'BITSAT', examTag: 'BITSAT', originalPrice: 10, discountedPrice: 10, isActive: true }, 'p31e');
      assert(res.success, res.error);
    });
    assert(readJson(path.join(r, 'courses.json')).length === 1 && !fs.existsSync(path.join(r, 'data', 'courses.json')));
  });
  await test('an emptied store stays empty (no resurrection of demo chapters / questions)', () => {
    writeJson(path.join(STORE, 'data', 'chapters.json'), []);
    assert(chapters.readChaptersFromDb().length === 0);
    assert(readJson(path.join(STORE, 'data', 'chapters.json')).length === 0);
  });
  await test('corrupted persistent store -> DATA_INTEGRITY_ERROR, file left byte-identical (courses, questions, blogs, settings, snapshots)', () => {
    const cases = [['questions.json', () => questions.readQuestionsFromDb()], ['blogs.json', () => blogs.readBlogsFromDb()], ['platform-settings.json', () => settings.readPlatformSettings()], ['test-series.json', () => testSeries.readTestSeriesFromDb()]];
    for (const [f, fn] of cases) {
      const p = path.join(STORE, 'data', f); fs.writeFileSync(p, '{"broken": [');
      const h = sha(p);
      throwsLike(fn, /DATA_INTEGRITY_ERROR/);
      assert(sha(p) === h, `${f} was modified`);
      fs.rmSync(p);
    }
    const snap = path.join(STORE, 'data', 'compatibility-snapshots.json'); fs.writeFileSync(snap, 'not json'); const hs = sha(snap);
    throwsLike(() => testSeries.saveCompatibilitySnapshot(1, 1, { a: 1 }), /DATA_INTEGRITY_ERROR/);
    assert(sha(snap) === hs, 'snapshot store overwritten'); fs.rmSync(snap);
    const cp = path.join(STORE, 'data', 'courses.json'); const good = fs.readFileSync(cp);
    fs.writeFileSync(cp, '[{"id": 1,'); const hc = sha(cp);
    throwsLike(() => courses.readCoursesFromDb(), /DATA_INTEGRITY_ERROR/);
    assert(sha(cp) === hc); fs.writeFileSync(cp, good);
  });
  await test('missing settings -> defaults in memory only (no file written)', () => {
    const s = settings.readPlatformSettings();
    assert(s && typeof s === 'object' && !fs.existsSync(path.join(STORE, 'data', 'platform-settings.json')));
  });
  await test('blog create/edit persists in the store; frontend/src/data/blogs.js (application source) untouched', async () => {
    const js = path.join(frontendDir, 'src', 'data', 'blogs.js'); const h = fs.existsSync(js) ? sha(js) : null;
    const r = await blogs.createBlog({ title: 'P31E Suite Blog', content: '<p>x</p>', excerpt: 'e', status: 'Draft', category: 'General' }, 'p31e');
    assert(r.success, r.error);
    const u = await blogs.updateBlog(r.blog.id, { ...r.blog, title: 'P31E Suite Blog Edited' }, 'p31e');
    assert(u.success, u.error);
    assert(readJson(path.join(STORE, 'data', 'blogs.json')).some((b) => b.title === 'P31E Suite Blog Edited'));
    assert((fs.existsSync(js) ? sha(js) : null) === h, 'blogs.js rewritten');
  });
  await test('uploads / recycle bin / content PGlite resolve inside DATA_STORE_DIR', async () => {
    const rb = await load('lib/admin/recycle-bin.ts');
    const dir = typeof rb.recycleBinDir === 'function' ? rb.recycleBinDir() : null;
    if (dir) assert(dir === path.join(path.resolve(STORE), 'recycle-bin'), dir);
    const src = fs.readFileSync(path.join(frontendDir, 'app', 'api', 'upload', 'route.ts'), 'utf8');
    assert(/mutableStoreRoot\('course uploads'\)/.test(src) && /UPLOAD_STORAGE_NOT_CONFIGURED/.test(src));
    const cdb = fs.readFileSync(path.join(frontendDir, 'lib', 'content', 'db.ts'), 'utf8');
    assert(/mutableStoreRoot\('content \(PGlite\)'\)/.test(cdb));
  });

  out('\n4. Restart persistence across separate processes');
  await test('process A writes a course + question; process B (fresh) reads both from DATA_STORE_DIR', () => {
    const env = { ...process.env, P31E_T: T };
    const a = spawnSync(process.execPath, [__filename, '--child', 'write'], { env, encoding: 'utf8' });
    const la = (a.stdout || '').split('\n').find((l) => l.startsWith('CHILD ')); assert(la, `child A failed: ${(a.stderr || '').slice(0, 300)}`);
    const ra = JSON.parse(la.slice(6)); assert(ra.ok && ra.id, la);
    const b = spawnSync(process.execPath, [__filename, '--child', 'read'], { env, encoding: 'utf8' });
    const lb = (b.stdout || '').split('\n').find((l) => l.startsWith('CHILD ')); assert(lb, `child B failed: ${(b.stderr || '').slice(0, 300)}`);
    const rb = JSON.parse(lb.slice(6));
    assert(rb.course === ra.id && rb.question === true && rb.pid !== ra.pid, lb);
  });

  out('\n5. Explicit store initialisation (scripts/init-content-store.js)');
  const init = require(path.join(repo, 'scripts', 'init-content-store.js'));
  const src = mkStore('init-src'); const src2 = mkStore('init-src2');
  writeJson(path.join(src, 'courses.json'), [{ id: 1, title: 'C' }]); writeJson(path.join(src, 'questions.json'), [{ id: 1 }]);
  writeJson(path.join(src, 'test-attempts.json'), [{ id: 1, studentId: 1 }]); writeJson(path.join(src, 'doubts.json'), [{ id: 1 }]);
  fs.writeFileSync(path.join(src2, 'courses.json'), JSON.stringify([{ id: 1, title: 'C' }]).replace(/,/g, ', ')); // formatting-only difference
  await test('dry run writes nothing', () => {
    const tgt = mkStore('init-t1');
    const p = init.plan({ source: src, target: tgt, compareSource: src2 });
    assert(p.conflicts.length === 0 && p.entries.filter((e) => e.action === 'COPY').length === 2);
    assert(fs.readdirSync(tgt).length === 0);
  });
  await test('apply: copies content, EXCLUDES student data, verifies SHA-256, writes a manifest', () => {
    const tgt = mkStore('init-t2');
    const r = init.apply(init.plan({ source: src, target: tgt }), 'p31e-suite');
    assert(r.copied === 2 && fs.existsSync(r.manifestPath));
    assert(sha(path.join(tgt, 'data', 'courses.json')) === sha(path.join(src, 'courses.json')));
    assert(!fs.existsSync(path.join(tgt, 'data', 'test-attempts.json')) && !fs.existsSync(path.join(tgt, 'data', 'doubts.json')));
  });
  await test('existing store files (either layout) are SKIPPED, never overwritten', () => {
    const tgt = mkStore('init-t3'); writeJson(path.join(tgt, 'courses.json'), [{ id: 9, title: 'live data' }]); const h = sha(path.join(tgt, 'courses.json'));
    const p = init.plan({ source: src, target: tgt });
    assert(p.entries.find((e) => e.file === 'courses.json').action === 'SKIP_EXISTS');
    init.apply(p, 'p31e-suite');
    assert(sha(path.join(tgt, 'courses.json')) === h && !fs.existsSync(path.join(tgt, 'data', 'courses.json')));
  });
  await test('conflicting sources -> refused (never guesses which copy is authoritative)', () => {
    const s3 = mkStore('init-src3'); writeJson(path.join(s3, 'courses.json'), [{ id: 1, title: 'DIFFERENT' }]);
    const tgt = mkStore('init-t4');
    const p = init.plan({ source: src, target: tgt, compareSource: s3 });
    assert(p.conflicts.length === 1);
    throwsLike(() => init.apply(p, 'p31e-suite'), /conflicts/);
    assert(fs.readdirSync(tgt).length === 0);
  });
  await test('unsafe targets refused: inside the repository, missing, application-like; operator required', () => {
    throwsLike(() => init.plan({ source: src, target: path.join(repo, 'data') }), /outside the repository/);
    throwsLike(() => init.plan({ source: src, target: path.join(T, 'missing-target') }), /does not exist/);
    const app = mkStore('init-app'); fs.writeFileSync(path.join(app, 'package.json'), '{}');
    throwsLike(() => init.plan({ source: src, target: app }), /application directory/);
    throwsLike(() => init.apply(init.plan({ source: src, target: mkStore('init-t5') }), ''), /operator/);
  });

  out('\n6. Build exclusion and source hygiene');
  await test('no stale compiled .js twin shadows a .ts module under frontend/lib (storage.js defect)', () => {
    const twins = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (/\.js$/.test(e.name) && fs.existsSync(p.replace(/\.js$/, '.ts'))) twins.push(path.relative(frontendDir, p)); } })(path.join(frontendDir, 'lib'));
    assert(twins.length === 0, twins.join(', '));
  });
  await test('next.config tracing excludes contain no substring-ambiguous "data/**" pattern (would drop next/dist/lib/metadata)', () => {
    const cfg = fs.readFileSync(path.join(frontendDir, 'next.config.ts'), 'utf8');
    assert(!/^\s*"data\/\*\*/m.test(cfg) && !/^\s*"storage\/\*\*/m.test(cfg));
  });
  await test('sync-build: scripts/ and frontend/ copies identical; strips standalone data/ and storage/', () => {
    const a = fs.readFileSync(path.join(repo, 'scripts', 'sync-build.js')); const b = fs.readFileSync(path.join(frontendDir, 'sync-build.js'));
    assert(a.equals(b), 'sync-build copies differ');
    assert(/base === 'data' \|\| base === 'storage'/.test(a.toString()));
  });
  const standaloneRoots = [path.join(frontendDir, '.next', 'standalone'), path.join(repo, '.next', 'standalone'), path.join(repo, 'standalone')].filter((p) => fs.existsSync(p));
  await test(`build output (${standaloneRoots.length} standalone tree(s)) contains no DB, no content/student records, no private uploads`, () => {
    if (standaloneRoots.length === 0) return;
    const bad = [];
    for (const root of standaloneRoots) {
      for (const sub of ['data', 'database', 'storage', path.join('frontend', 'data'), path.join('frontend', 'database'), path.join('frontend', 'storage')]) if (fs.existsSync(path.join(root, sub))) bad.push(path.join(root, sub));
      (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
        if (/\.(db|db-wal|db-shm|sqlite3?)$/i.test(e.name) || ['test-attempts.json', 'doubts.json', 'courses.json', 'questions.json', 'test-series.json', 'blogs.json'].includes(e.name)) bad.push(p); } })(root);
      assert(fs.existsSync(path.join(root, 'node_modules', 'next', 'dist', 'lib', 'metadata', 'get-metadata-route.js')), `${root}: server bundle incomplete`);
    }
    assert(bad.length === 0, bad.slice(0, 5).join(', '));
  });

  // ---- protected stores unchanged --------------------------------------------------------------
  out('\n7. Protected real stores');
  await test('real login DBs, repository data/ + storage/, blogs.js source and the acceptance environment are unchanged', () => {
    const after = { files: PROTECTED_FILES.map(sha), dirs: PROTECTED_DIRS.map(dirDigest) };
    assert(JSON.stringify(after) === JSON.stringify(before), 'a protected store changed');
  });
}

(async () => {
  if (CHILD) { await child(CHILD); return; }
  try { await main(); } catch (e) { failed++; failures.push(`suite error: ${e.stack || e.message}`); out(`SUITE ERROR ${e.stack || e.message}`); }
  out(`\nPhase 3.1E content storage: ${passed} passed, ${failed} failed`);
  if (failures.length) out(failures.map((f) => ' - ' + f).join('\n'));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
  process.exit(failed ? 1 : 0);
})();
