#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Course 1 seed (owner-approved 2026-12-04): present but INACTIVE in fresh environments
//   * a fresh persistent store seeded from data/courses.json (or frontend/data/courses.json) keeps
//     Course 1 archived: not public, not purchasable; Course 2 unaffected
//   * Course 1 archived in the current catalogue; identity (id, slug, title, exam, prices) unchanged versus
//     the pre-archive baseline fabf0e7 (last release with Course 1 active); record not deleted
//   * historical references to Course 1 in seed data are not removed; the development commerce
//     database (read from a disposable byte copy) still holds its Course 1 orders / payments
//   * legacy SQL seed inserts Course 1 with isActive = false
// Repository data folders and the development database are hashed before and after.
// ==============================================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const repoRoot = path.resolve(__dirname, '..');
const frontendDir = path.join(repoRoot, 'frontend');

function hashTree(dir) {
  const h = crypto.createHash('sha256');
  if (!fs.existsSync(dir)) return 'missing';
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else { h.update(path.relative(dir, p)); h.update(fs.readFileSync(p)); }
    }
  })(dir);
  return h.digest('hex');
}

let passed = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        -> ${e.message}`); } };
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

if (process.argv[2] === '--probe') {
  // Child: fresh, empty persistent store; seed comes from cwd/data or cwd/frontend/data.
  (async () => {
    const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
    const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true });
    const courses = await jiti.import(path.join(frontendDir, 'lib', 'db', 'courses.ts'));
    const { PricingEngine } = await jiti.import(path.join(frontendDir, 'lib', 'commerce', 'pricing.ts'));
    const all = courses.readCoursesFromDb();
    const c1 = all.find((c) => Number(c.id) === 1);
    const c2 = all.find((c) => Number(c.id) === 2);
    const pub = courses.getPublicCourses();
    console.log(JSON.stringify({
      count: all.length, c1: c1 && { id: c1.id, slug: c1.slug, isActive: c1.isActive, archivedAt: c1.archivedAt || null },
      c2Active: c2 ? c2.isActive !== false : null,
      publicIds: (Array.isArray(pub) ? pub : pub.courses || pub.data || []).map((c) => Number(c.id)),
      publicBySlug: !!courses.getCourseBySlugOrId(c1 && c1.slug),
      purchasable: c1 ? PricingEngine.isPurchasable(c1).purchasable : null,
      persisted: fs.existsSync(path.join(process.env.DATA_STORE_DIR, 'data', 'courses.json')) || fs.existsSync(path.join(process.env.DATA_STORE_DIR, 'courses.json')),
    }));
  })().catch((e) => { console.error(e); process.exit(1); });
  return;
}

(async () => {
  const watched = [path.join(repoRoot, 'data'), path.join(frontendDir, 'data'), path.join(repoRoot, 'database', 'pg_commerce_dev')];
  const before = watched.map(hashTree);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '10q-seed-'));
  // Phase 3.1E: a fresh persistent store is never seeded implicitly from the application folder; it is
  // initialised explicitly with scripts/init-content-store.js (the owner step used for deployments).
  const initStore = require(path.join(repoRoot, 'scripts', 'init-content-store.js'));
  const probe = (cwd, sourceDir) => {
    const store = fs.mkdtempSync(path.join(tmp, 'store-'));
    initStore.apply(initStore.plan({ source: sourceDir, target: store }), 'test-course1-seed-phase2');
    const r = spawnSync(process.execPath, [__filename, '--probe'], { cwd, encoding: 'utf8', env: { ...process.env, DATA_STORE_DIR: store, NODE_ENV: 'test', DATABASE_URL: '' } });
    const line = (r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
    if (!line) throw new Error(`probe failed: ${r.status} ${(r.stderr || '').slice(0, 300)}`);
    return JSON.parse(line);
  };

  console.log('\nCourse 1 seed');
  for (const [label, rel] of [['data/courses.json', 'data'], ['frontend/data/courses.json', path.join('frontend', 'data')]]) {
    await test(`fresh store initialised from ${label}: Course 1 present but inactive (archived), not public, not purchasable; Course 2 active`, () => {
      const cwd = path.join(tmp, `cwd-${rel.replace(/[\\/]/g, '_')}`);
      fs.mkdirSync(path.join(cwd, rel), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, rel, 'courses.json'), path.join(cwd, rel, 'courses.json'));
      const p = probe(cwd, path.join(cwd, rel));
      assert(p.persisted && p.c1 && p.c1.id === 1 && p.c1.isActive === false && p.c1.archivedAt, JSON.stringify(p));
      assert(!p.publicIds.includes(1) && p.publicIds.includes(2) && p.c2Active, JSON.stringify(p.publicIds));
      assert(p.publicBySlug === false && p.purchasable === false, JSON.stringify(p));
    });
  }
  await test('data/courses.json and frontend/data/courses.json are identical', () => {
    assert(fs.readFileSync(path.join(repoRoot, 'data', 'courses.json')).equals(fs.readFileSync(path.join(frontendDir, 'data', 'courses.json'))));
  });
  // The archive is committed (bd9a29bb), so HEAD already holds the archived record. Identity is checked
  // against the last release commit in which Course 1 was still ACTIVE (fabf0e7, Phase 4.8 release).
  const PRE_ARCHIVE_BASELINE = 'fabf0e7c5d89dba91edbf67076cf3e6744d20a50';
  await test('Course 1 archived in the current catalogue (isActive false, archivedAt and archiveReason set)', () => {
    for (const rel of [path.join('data', 'courses.json'), path.join('frontend', 'data', 'courses.json')]) {
      const c1 = JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8')).find((c) => Number(c.id) === 1);
      assert(c1 && c1.isActive === false && c1.archivedAt && !Number.isNaN(Date.parse(c1.archivedAt)) && c1.archiveReason, `${rel}: ${JSON.stringify(c1 && { isActive: c1.isActive, archivedAt: c1.archivedAt })}`);
    }
  });
  await test('Course 1 identity unchanged versus the pre-archive baseline fabf0e7 (id, slug, title, exam, prices); only state fields and earlier copy edits differ', () => {
    const head = JSON.parse(execFileSync('git', ['show', `${PRE_ARCHIVE_BASELINE}:data/courses.json`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 << 20 }));
    const wt = JSON.parse(fs.readFileSync(path.join(repoRoot, 'data', 'courses.json'), 'utf8'));
    const h = head.find((c) => Number(c.id) === 1), w = wt.find((c) => Number(c.id) === 1);
    assert(h && h.isActive !== false && !h.archivedAt, 'baseline is not a pre-archive commit (Course 1 already inactive there)');
    for (const k of ['id', 'slug', 'title', 'exam', 'examId', 'price', 'discountedPrice', 'originalPrice']) assert(JSON.stringify(h[k]) === JSON.stringify(w[k]), `${k} changed`);
    const changed = Object.keys({ ...h, ...w }).filter((k) => JSON.stringify(h[k]) !== JSON.stringify(w[k])).sort();
    const allowed = ['isActive', 'archivedAt', 'archiveReason', 'updatedAt', 'shortDescription', 'additionalDetails', 'metaDescription'];
    assert(changed.every((k) => allowed.includes(k)) && changed.includes('isActive'), JSON.stringify(changed));
    assert(head.length === wt.length, 'a course record was removed');
    console.log(`        (changed keys: ${changed.join(', ')})`);
  });
  await test('historical references to Course 1 in seed data files are not removed (counts versus HEAD)', () => {
    const files = execFileSync('git', ['ls-files', 'data'], { cwd: repoRoot, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.json'));
    const re = /"course_?[iI]d"\s*:\s*"?1"?\s*[,}\n]/g;
    const lost = [];
    for (const f of files) {
      const headTxt = execFileSync('git', ['show', `HEAD:${f}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 << 20 });
      const wtTxt = fs.existsSync(path.join(repoRoot, f)) ? fs.readFileSync(path.join(repoRoot, f), 'utf8') : '';
      const a = (headTxt.match(re) || []).length, b = (wtTxt.match(re) || []).length;
      if (b < a) lost.push(`${f}: ${a}->${b}`);
    }
    assert(lost.length === 0, lost.join('; '));
  });
  await test('development commerce database (disposable byte copy) still holds its Course 1 orders and payments', async () => {
    const copy = path.join(tmp, 'devcopy');
    fs.cpSync(path.join(repoRoot, 'database', 'pg_commerce_dev'), copy, { recursive: true });
    const { PGlite } = await import(require('url').pathToFileURL(require.resolve('@electric-sql/pglite', { paths: [frontendDir] })).href);
    const db = new PGlite(copy); await db.waitReady;
    const o = (await db.query(`SELECT COUNT(*)::int n FROM commerce.orders WHERE course_id = '1'`)).rows[0].n;
    const p = (await db.query(`SELECT COUNT(*)::int n FROM commerce.payments p JOIN commerce.orders o ON o.id = p.order_id WHERE o.course_id = '1'`)).rows[0].n;
    await db.close();
    assert(o >= 1 && p >= 1, `orders=${o} payments=${p}`);
    console.log(`        (Course 1 orders=${o}, payments=${p})`);
  });
  await test('legacy SQL seed inserts Course 1 with isActive = false (Course 2 unchanged true)', () => {
    const sql = fs.readFileSync(path.join(repoRoot, 'database', '10QChallenge_PostgreSql_DataSeed.sql'), 'utf8');
    const v1 = sql.split('\n').find((l) => l.startsWith('VALUES (1, 1,'));
    const v2 = sql.split('\n').find((l) => l.startsWith('VALUES (2, 3,'));
    assert(/'\/course-detail\/bitsat-2026-master-crash-course', true, false, false, true,/.test(v1), 'course 1 isActive');
    assert(/'\/course-detail\/jee-main-2026-rank-booster-batch', true, true,/.test(v2), 'course 2 changed');
  });
  await test('repository data folders and the development database are byte-identical after the run', () => {
    assert(watched.map(hashTree).every((h, i) => h === before[i]), 'changed');
  });
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
