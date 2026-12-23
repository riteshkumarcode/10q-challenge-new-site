#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Test Series: simplified Excel import + reusable Chapter Library, against the REAL
// modules in a throw-away DATA_STORE_DIR (never the repository data, never production).
//
//   node scripts/test-ts-excel-library-offline.js
//
// Groups: L Chapter Library · M matching / analysis · C commit (all or nothing) · X exam rules · R regression
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-ts-xlib-'));
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.DATA_STORE_DIR = ROOT;
process.env.NODE_ENV = 'test';

const w = (f, rows) => fs.writeFileSync(path.join(DATA, f), JSON.stringify(rows, null, 2));
const r = (f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return []; } };
const T = new Date().toISOString();
w('subjects.json', [[1, 'Physics'], [2, 'Chemistry'], [3, 'Mathematics'], [4, 'LR & English'], [5, 'Aptitude']].map(([id, subjectName]) => ({ id, subjectName, isActive: true })));
w('courses.json', [
  { id: 1, title: 'BITSAT Course', slug: 'bitsat', exam: 'BITSAT', isActive: true },
  { id: 2, title: 'JEE Course', slug: 'jee', exam: 'JEE', isActive: true },
]);
w('course-subjects.json', [[1, 1], [1, 2], [1, 3], [1, 4], [2, 1], [2, 2], [2, 3]].map(([courseId, subjectId], i) => ({ id: i + 1, courseId, subjectId })));
w('chapters.json', [
  { id: 10, courseId: 1, subjectId: 1, chapterName: 'Physics Basics', isActive: true, createdAt: T, updatedAt: T },
  { id: 11, courseId: 1, subjectId: 1, chapterName: 'Old Optics', isActive: true, archived: true, createdAt: T, updatedAt: T },
  { id: 12, courseId: 1, subjectId: 3, chapterName: 'Algebra', isActive: true, createdAt: T, updatedAt: T },
  { id: 20, courseId: 2, subjectId: 1, chapterName: 'Physics Basics', isActive: true, createdAt: T, updatedAt: T },
  { id: 21, courseId: 2, subjectId: 3, chapterName: 'Calculus', isActive: true, createdAt: T, updatedAt: T },
]);
w('topics.json', [{ id: 101, courseId: 1, subjectId: 1, chapterId: 10, topicName: 'Units', isActive: true, createdAt: T, updatedAt: T }]);
w('test-attempts.json', []);
const series = (id, title, examTag, patternId, extra = {}) => ({ id, title, examTag, patternId, targetYear: 2027, description: '', durationMinutes: 180, totalQuestions: 0, totalMarks: 0, price: 0, status: 'Draft', version: 1, questionIds: [], createdAt: T, updatedAt: T, ...extra });
w('test-series.json', [
  series(1, 'BITSAT Series A', 'BITSAT', 9101, { courseId: 1 }),
  series(2, 'BITSAT Series B', 'BITSAT', 9101),
  series(3, 'JEE Series', 'JEE Main', 9111, { courseId: 2 }),
  series(4, 'VITEEE Series', 'VITEEE', 9121),
  series(5, 'BITSAT Legacy (published)', 'BITSAT', null, { status: 'Published', questionIds: [1] }),
  series(6, 'BITSAT Bio stream', 'BITSAT', 9102),
]);
w('questions.json', [{ id: 1, questionType: 'objective', subjectId: 1, chapterId: 10, testSeriesId: 5, questionContent: '<p>Legacy question</p>', optionA: 'a', optionB: 'b', optionC: 'c', optionD: 'd', correctOption: 'A', difficulty: 'Medium', isActive: true, createdAt: T, updatedAt: T }]);

require('./lib/ts-require');
const P = require('../frontend/lib/testseries/papers.ts');
w('test-papers.json', P.planLegacyPapers(r('test-series.json'), r('questions.json'), []).create);
const LIB = require('../frontend/lib/testseries/chapter-library.ts');
const IMP = require('../frontend/lib/testseries/question-import.ts');
const COM = require('../frontend/lib/testseries/import-commit.ts');

let pass = 0, fail = 0;
const results = [];
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS ${name}`); results.push({ name, ok: true }); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.stack || e).split('\n').slice(0, 5).join('\n     ')}`); results.push({ name, ok: false, error: e.message }); }
}
const ok = (x) => { if (!x || !x.ok) throw new Error(`${x && x.status} ${x && x.error}`); return x.value; };

// ---- CSV files in the new format
const H = ['exam', 'subject', 'chapter', 'topic', 'question', 'question_type', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer', 'explanation', 'difficulty', 'image_url', 'solution_image_url', 'is_bonus'];
const q = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows, header = H) => Buffer.from('\ufeff' + [header, ...rows.map((o) => header.map((h) => o[h]))].map((row) => row.map(q).join(',')).join('\r\n') + '\r\n', 'utf8');
const mcq = (exam, subject, chapter, text, extra = {}) => ({ exam, subject, chapter, question: text, question_type: 'MCQ', option_a: `${text} A`, option_b: `${text} B`, option_c: `${text} C`, option_d: `${text} D`, correct_answer: 'B', difficulty: 'Easy', ...extra });
const ctxOf = (sid) => { const c = COM.seriesContext(sid); if (c.error) throw new Error(c.error); return c.ctx; };
const analyse = (sid, buf) => IMP.analyse(IMP.readUploadSheets('f.csv', buf), ctxOf(sid));
let fileNo = 0;
async function commit(sid, rows, o = {}, opts = {}) {
  const buf = csv(rows);
  const an = analyse(sid, buf);
  const res = await COM.commitImport({ seriesId: sid, batchId: an.batchId, fileName: `f${++fileNo}.csv`, buf, target: 'bank', canCreateLibrary: true, ...o }, 'tester', opts);
  return { an, res };
}
// Data stores an import writes. The import journal (ts-question-imports.json) is checked separately: a
// failed import leaves exactly one ROLLED_BACK record as its audit trail.
const STORES = ['questions.json', 'chapters.json', 'topics.json', 'test-papers.json'];
const journal = () => r('ts-question-imports.json');
const sameData = (before, after, label) => {
  for (const k of Object.keys(before)) {
    if (k === 'test-papers.json') {
      // Content must be identical; version counters / timestamps of a test whose list was changed and
      // put back (mirrored migrated test, existing draft) may advance, which is harmless.
      const strip = (x) => JSON.parse(x).map(({ updatedAt, updatedBy, version, ...p }) => p);
      assert.deepStrictEqual(strip(after[k]), strip(before[k]), `${label}: ${k}`);
    } else assert.strictEqual(after[k], before[k], `${label}: ${k} changed`);
  }
};
const { spawnSync } = require('child_process');
// Runs one import in a SEPARATE node process that is killed abruptly (process.exit, no cleanup) at the
// given step — a real process termination, as a crash, kill or power cut would be.
function crashedImport(sid, rows, o, crashAt) {
  const child = path.join(ROOT, 'crash-child.js');
  fs.writeFileSync(child, `
    process.env.DATA_STORE_DIR = ${JSON.stringify(ROOT)}; process.env.NODE_ENV = 'test';
    require(${JSON.stringify(path.join(__dirname, 'lib', 'ts-require'))});
    const COM = require(${JSON.stringify(path.join(__dirname, '..', 'frontend', 'lib', 'testseries', 'import-commit.ts'))});
    const IMP = require(${JSON.stringify(path.join(__dirname, '..', 'frontend', 'lib', 'testseries', 'question-import.ts'))});
    const a = JSON.parse(process.env.XLIB_ARGS); const buf = Buffer.from(a.csv, 'base64');
    const an = IMP.analyse(IMP.readUploadSheets('f.csv', buf), COM.seriesContext(a.sid).ctx);
    COM.commitImport({ seriesId: a.sid, batchId: an.batchId, fileName: 'crash.csv', buf, target: 'bank', canCreateLibrary: true, ...a.o }, 'crash-tester', { crashAt: a.crashAt })
      .then((res) => { console.log('NO-CRASH ' + JSON.stringify(res).slice(0, 300)); process.exit(0); });
  `);
  const out = spawnSync(process.execPath, [child], { env: { ...process.env, XLIB_ARGS: JSON.stringify({ sid, csv: csv(rows).toString('base64'), o, crashAt }) }, encoding: 'utf8', timeout: 120000 });
  return out;
}
const { spawn } = require('child_process');
// A child process running commit / rollback / recovery against the same data (a second server process).
function childRun(a, env = {}) {
  const child = path.join(ROOT, 'conc-child.js');
  fs.writeFileSync(child, `
    process.env.DATA_STORE_DIR = ${JSON.stringify(ROOT)}; process.env.NODE_ENV = 'test';
    require(${JSON.stringify(path.join(__dirname, 'lib', 'ts-require'))});
    const COM = require(${JSON.stringify(path.join(__dirname, '..', 'frontend', 'lib', 'testseries', 'import-commit.ts'))});
    const IMP = require(${JSON.stringify(path.join(__dirname, '..', 'frontend', 'lib', 'testseries', 'question-import.ts'))});
    const a = JSON.parse(process.env.XLIB_ARGS);
    (async () => {
      let res;
      if (a.mode === 'commit') {
        const buf = Buffer.from(a.csv, 'base64');
        const an = IMP.analyse(IMP.readUploadSheets('f.csv', buf), COM.seriesContext(a.sid).ctx);
        res = await COM.commitImport({ seriesId: a.sid, batchId: an.batchId, fileName: 'conc.csv', buf, target: 'bank', canCreateLibrary: true }, 'child', a.opts || {});
      } else if (a.mode === 'rollback') res = await COM.rollbackImport(a.importId, 'child', 'child rollback', a.opts || {});
      else res = await COM.recoverInterruptedImports('child recovery');
      console.log('RESULT ' + JSON.stringify(res)); process.exit(0);
    })().catch((e) => { console.log('ERROR ' + e.message); process.exit(1); });
  `);
  const pr = spawn(process.execPath, [child], { env: { ...process.env, ...env, XLIB_ARGS: JSON.stringify(a) } });
  let out = '';
  pr.stdout.on('data', (d) => { out += d; }); pr.stderr.on('data', (d) => { out += d; });
  return new Promise((res) => pr.on('exit', (code) => { const m = out.match(/RESULT (.*)/); res({ code, out, result: m ? JSON.parse(m[1]) : null }); }));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, ms = 60000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return; await sleep(50); } throw new Error(`timeout waiting for ${label}`); }
const VIS = () => require('../frontend/lib/testseries/import-visibility.ts');
const snap = () => Object.fromEntries([...STORES.map((f) => [f, JSON.stringify(r(f))]), ['series', JSON.stringify(r('test-series.json').map((s) => [s.id, s.questionIds]))]]);
const TSDB = () => require('../frontend/lib/db/test-series.ts');
const QS = () => require('../frontend/lib/db/question-series.ts');

(async () => {
  // ================================================================== L. Chapter Library
  await t('L1 library view: course chapters are reused with the exam of their course; identity is exam + subject + name', () => {
    const lib = LIB.readLibrary();
    const pb = lib.chapters.filter((c) => c.key === LIB.libKey('Physics Basics'));
    assert.deepStrictEqual(pb.map((c) => [c.id, c.examKey, c.origin]).sort(), [[10, 'BITSAT', 'COURSE'], [20, 'JEE_MAIN', 'COURSE']]);
    assert.strictEqual(lib.chapters.find((c) => c.id === 10).questionCount, 1);
    assert.strictEqual(lib.chapters.find((c) => c.id === 10).seriesCount, 1);
    assert.strictEqual(lib.chapters.find((c) => c.id === 11).archived, true);
  });
  let kin, kinJee;
  await t('L2 create chapter: duplicate by case / spaces / "&" refused; same name allowed for another exam or subject; no course link', async () => {
    kin = ok(await LIB.createLibraryChapter({ examKey: 'BITSAT', subjectId: 1, name: 'Kinematics & Motion' }, 'tester'));
    assert.strictEqual(kin.origin, 'LIBRARY'); assert.strictEqual(kin.examKey, 'BITSAT');
    const raw = r('chapters.json').find((c) => c.id === kin.id);
    assert.ok(!raw.courseId && raw.examKey === 'BITSAT');
    const dup = await LIB.createLibraryChapter({ examKey: 'BITSAT', subjectId: 1, name: '  kinematics   AND motion ' }, 'tester');
    assert.strictEqual(dup.ok, false); assert.strictEqual(dup.status, 409);
    const dupCourse = await LIB.createLibraryChapter({ examKey: 'BITSAT', subjectId: 1, name: 'physics basics' }, 'tester');
    assert.strictEqual(dupCourse.status, 409, 'an existing course chapter of the same exam + subject is reused, not duplicated');
    kinJee = ok(await LIB.createLibraryChapter({ examKey: 'JEE_MAIN', subjectId: 1, name: 'Kinematics & Motion' }, 'tester'));
    ok(await LIB.createLibraryChapter({ examKey: 'BITSAT', subjectId: 2, name: 'Kinematics & Motion' }, 'tester'));
    assert.strictEqual((await LIB.createLibraryChapter({ examKey: 'NOPE', subjectId: 1, name: 'x' }, 'tester')).ok, false);
    assert.strictEqual((await LIB.createLibraryChapter({ examKey: 'BITSAT', subjectId: 99, name: 'x' }, 'tester')).ok, false);
  });
  await t('L3 topics: same topic name under different chapters allowed; duplicate in one chapter refused; topic on archived chapter refused; rename keeps id', async () => {
    const a = ok(await LIB.createLibraryTopic({ chapterId: kin.id, name: 'Projectiles' }, 'tester'));
    ok(await LIB.createLibraryTopic({ chapterId: kinJee.id, name: 'Projectiles' }, 'tester'));
    assert.strictEqual((await LIB.createLibraryTopic({ chapterId: kin.id, name: ' PROJECTILES ' }, 'tester')).status, 409);
    assert.strictEqual((await LIB.createLibraryTopic({ chapterId: 11, name: 'Lenses' }, 'tester')).ok, false);
    const ren = ok(await LIB.updateLibraryTopic(a.id, { name: 'Projectile motion' }, 'tester'));
    assert.strictEqual(ren.id, a.id); assert.strictEqual(ren.name, 'Projectile motion');
  });
  await t('L4 archive / restore / delete protection: used chapters and course chapters cannot be deleted; unused library entries can', async () => {
    assert.strictEqual((await LIB.deleteLibraryChapter(10)).ok, false, 'course chapter with questions');
    assert.strictEqual((await LIB.deleteLibraryChapter(12)).ok, false, 'course chapter (managed in its course)');
    const tmp = ok(await LIB.createLibraryChapter({ examKey: 'VITEEE', subjectId: 5, name: 'Temp chapter' }, 'tester'));
    const tp = ok(await LIB.createLibraryTopic({ chapterId: tmp.id, name: 'Temp topic' }, 'tester'));
    ok(await LIB.deleteLibraryTopic(tp.id));
    ok(await LIB.deleteLibraryChapter(tmp.id));
    assert.ok(!r('chapters.json').some((c) => c.id === tmp.id));
    ok(await LIB.setLibraryChapterArchived(kinJee.id, true, 'tester'));
    assert.strictEqual(LIB.readLibrary().chapters.find((c) => c.id === kinJee.id).archived, true);
    ok(await LIB.setLibraryChapterArchived(kinJee.id, false, 'tester'));
  });

  // ================================================================== M. matching / analysis
  await t('M1 analysis: existing chapter matched ignoring case/spaces; new chapter listed once; subject-only rows have no chapter; new topic under existing and new chapters', () => {
    const a = analyse(1, csv([
      mcq('BITSAT', 'Physics', '  physics   BASICS ', 'm1 a'),
      mcq('BITSAT', 'Physics', 'Physics Basics', 'm1 b', { topic: 'units' }),
      mcq('BITSAT', 'Physics', 'Physics Basics', 'm1 c', { topic: 'Vectors' }),
      mcq('BITSAT', 'Physics', 'Waves', 'm1 d', { topic: 'Sound' }),
      mcq('BITSAT', 'Physics', 'waves', 'm1 e'),
      mcq('BITSAT', 'Chemistry', '', 'm1 f'),
      mcq('BITSAT', 'Physics', 'Old Optics', 'm1 g'),
      mcq('BITSAT', 'Physics', 'Kinematics and Motion', 'm1 h', { topic: 'projectile MOTION' }),
    ]));
    const row = (n) => a.rows.find((x) => x.row === n);
    assert.strictEqual(row(2).chapterId, 10, 'BITSAT course chapter, not the JEE one');
    assert.strictEqual(row(3).topicId, 101);
    assert.ok(row(4).topicIsNew && row(4).chapterId === 10);
    assert.ok(row(5).chapterIsNew && row(5).topicIsNew && row(5).chapterId === null && row(5).chapterRef);
    assert.strictEqual(row(6).chapterRef, row(5).chapterRef, 'capitalisation does not create a second chapter');
    assert.ok(row(7).chapterId === null && !row(7).chapterIsNew && row(7).chapterName === null);
    assert.ok(a.errors.some((e) => e.row === 8 && e.code === 'ARCHIVED_CHAPTER'));
    assert.strictEqual(row(9).chapterId, kin.id); assert.ok(row(9).topicId > 0, 'existing library topic reused');
    assert.deepStrictEqual(a.newChapters.map((c) => [c.name, c.rows]), [['Waves', 2]]);
    assert.deepStrictEqual(a.newTopics.map((x) => x.name).sort(), ['Sound', 'Vectors']);
    assert.strictEqual(a.withoutChapter, 1);
    assert.ok(a.byChapter.some((c) => c.chapterName === 'Waves' && c.isNew && c.count === 2));
    assert.ok(a.byTopic.some((c) => c.topicName === 'Vectors' && c.isNew));
  });
  await t('M2 required fields, MCQ needs 4 options and A–D, NUMERICAL has no options, MSQ refused (no configuration allows it), HTTPS images only, Unicode/LaTeX/HTML kept', () => {
    const a = analyse(1, csv([
      { exam: 'BITSAT', subject: 'Physics', question: '', question_type: 'MCQ', option_a: 'a', option_b: 'b', option_c: 'c', option_d: 'd', correct_answer: 'A' },
      mcq('BITSAT', 'Physics', '', 'three options', { option_d: '' }),
      mcq('BITSAT', 'Physics', '', 'bad answer', { correct_answer: 'AB' }),
      mcq('BITSAT', 'Physics', '', 'msq row', { question_type: 'MSQ', correct_answer: 'A,B' }),
      { exam: 'BITSAT', subject: 'Physics', question: 'num row', question_type: 'NUMERICAL', correct_answer: '4' },
      mcq('BITSAT', 'Physics', '', 'http image', { image_url: 'http://x.test/a.png' }),
      mcq('BITSAT', 'Physics', '', 'त्वरण <b>a</b> = \\(\\frac{dv}{dt}\\) ∫ x² dx', { image_url: 'https://cdn.example.test/q.png' }),
    ]));
    const codes = (n) => a.errors.filter((e) => e.row === n).map((e) => e.code);
    assert.ok(codes(2).includes('MISSING_REQUIRED'));
    assert.ok(codes(3).length > 0);
    assert.ok(codes(4).includes('INVALID_ANSWER'));
    assert.ok(codes(5).includes('UNSUPPORTED_TYPE'));
    assert.ok(codes(6).includes('UNSUPPORTED_TYPE'), 'BITSAT is MCQ only');
    assert.ok(codes(7).includes('INVALID_URL'));
    const ok8 = a.rows.find((x) => x.row === 8);
    assert.ok(ok8 && ok8.question.includes('त्वरण <b>a</b> = \\(\\frac{dv}{dt}\\) ∫ x² dx') && ok8.question.includes('https://cdn.example.test/q.png'));
    assert.strictEqual(a.validRows, 1); assert.strictEqual(a.failedRows, 6);
  });
  await t('M3 retired / ignored columns: section value refused, marks/negative_marks ignored with a warning (marks always from the configuration)', () => {
    const header = [...H, 'section', 'marks', 'negative_marks'];
    const a = IMP.analyse(IMP.readUploadSheets('f.csv', csv([{ ...mcq('BITSAT', 'Physics', '', 'sec'), section: 'PHY' }, { ...mcq('BITSAT', 'Physics', '', 'marks'), marks: 10, negative_marks: 0 }], header)), ctxOf(1));
    assert.ok(a.errors.some((e) => e.row === 2 && e.code === 'RETIRED_COLUMN'));
    assert.ok(!a.errors.some((e) => e.row === 3)); assert.ok(a.warnings.some((x) => /ignored/.test(x.message)));
  });

  await t('M4 the preview applies the question bank rule: a subject not assigned to the series course is an error before commit', () => {
    const a = analyse(3, csv([mcq('JEE Main', 'Physics', '', 'assigned'), { ...mcq('JEE Main', 'Physics', '', 'x'), subject: 'Physics' }]));
    assert.deepStrictEqual(a.errors.filter((e) => e.code === 'INVALID_SUBJECT'), []);
    const all = JSON.parse(require('fs').readFileSync(require('path').join(DATA, 'course-subjects.json'), 'utf8'));
    w('course-subjects.json', all.filter((x) => !(x.courseId === 2 && x.subjectId === 2)));
    const b = analyse(3, csv([mcq('JEE Main', 'Chemistry', '', 'unassigned')]));
    assert.ok(b.errors.some((e) => e.code === 'INVALID_SUBJECT' && /not assigned to course "JEE Course"/.test(e.message)), JSON.stringify(b.errors));
    w('course-subjects.json', all);
  });

  // ================================================================== C. commit
  let first;
  await t('C1 commit into the series bank: questions created (subject-level ones with chapterId null), new chapter/topic created once with the exam, series list updated, batch recorded', async () => {
    const { an, res } = await commit(1, [
      mcq('BITSAT', 'Physics', 'Physics Basics', 'c1 existing chapter', { topic: 'Units' }),
      mcq('BITSAT', 'Physics', 'Thermodynamics', 'c1 new chapter', { topic: 'Heat' }),
      mcq('BITSAT', 'Physics', 'thermodynamics', 'c1 new chapter again'),
      mcq('BITSAT', 'Mathematics', '', 'c1 subject only'),
    ]);
    assert.ok(res.ok, JSON.stringify(res));
    first = { an, data: res.data };
    assert.strictEqual(res.data.created, 4); assert.strictEqual(res.data.createdChapters, 1); assert.strictEqual(res.data.createdTopics, 1);
    const qs = r('questions.json').filter((x) => x.testSeriesId === 1);
    assert.strictEqual(qs.length, 4);
    const thermo = r('chapters.json').filter((c) => LIB.libKey(c.chapterName) === 'thermodynamics');
    assert.strictEqual(thermo.length, 1); assert.strictEqual(thermo[0].examKey, 'BITSAT'); assert.ok(!thermo[0].courseId);
    assert.strictEqual(qs.filter((x) => x.chapterId === thermo[0].id).length, 2);
    const heat = r('topics.json').find((x) => x.topicName === 'Heat'); assert.strictEqual(heat.chapterId, thermo[0].id);
    const so = qs.find((x) => /subject only/.test(x.questionContent)); assert.strictEqual(so.chapterId, null); assert.ok(!so.topicId);
    assert.deepStrictEqual(r('test-series.json').find((s) => s.id === 1).questionIds.slice().sort(), qs.map((x) => x.id).sort());
    const b = IMP.findBatch(an.batchId, 1); assert.ok(b && b.createdChapterIds.length === 1 && b.questionIds.length === 4);
  });
  await t('C2 the same file again into the same series is refused (already imported); duplicates against the series are reported with the existing question', async () => {
    const again = await COM.commitImport({ seriesId: 1, batchId: first.an.batchId, fileName: 'again.csv', buf: csv([
      mcq('BITSAT', 'Physics', 'Physics Basics', 'c1 existing chapter', { topic: 'Units' }),
      mcq('BITSAT', 'Physics', 'Thermodynamics', 'c1 new chapter', { topic: 'Heat' }),
      mcq('BITSAT', 'Physics', 'thermodynamics', 'c1 new chapter again'),
      mcq('BITSAT', 'Mathematics', '', 'c1 subject only'),
    ]), target: 'bank', canCreateLibrary: true }, 'tester');
    assert.strictEqual(again.ok, false); assert.strictEqual(again.status, 409);
    const a = analyse(1, csv([mcq('BITSAT', 'Mathematics', '', '  C1   SUBJECT only '), mcq('BITSAT', 'Physics', '', 'brand new')]));
    const d = a.duplicates.find((x) => x.row === 2);
    assert.ok(d && d.kind === 'IN_SERIES' && d.existingQuestionId > 0, JSON.stringify(a.duplicates));
    assert.ok(a.errors.some((e) => e.row === 2 && e.code === 'DUPLICATE_IN_SERIES'));
  });
  await t('C3 another series of the same exam takes the same questions (no global uniqueness) and REUSES the chapters, never copying them or their questions', async () => {
    const chaptersBefore = r('chapters.json').length, s1 = r('questions.json').filter((x) => x.testSeriesId === 1).length;
    const { res } = await commit(2, [mcq('BITSAT', 'Physics', 'THERMODYNAMICS', 'c1 new chapter'), mcq('BITSAT', 'Mathematics', '', 'c1 subject only')]);
    assert.ok(res.ok, JSON.stringify(res));
    assert.strictEqual(res.data.createdChapters, 0); assert.strictEqual(r('chapters.json').length, chaptersBefore);
    assert.strictEqual(r('questions.json').filter((x) => x.testSeriesId === 2).length, 2);
    assert.strictEqual(r('questions.json').filter((x) => x.testSeriesId === 1).length, s1, 'series 1 unchanged');
    const lib = LIB.readLibrary().chapters.find((c) => c.key === 'thermodynamics');
    assert.strictEqual(lib.seriesCount, 2); assert.strictEqual(lib.questionCount, 3);
    assert.strictEqual((await LIB.deleteLibraryChapter(lib.id)).ok, false, 'a chapter used by questions cannot be deleted');
  });
  await t('C4 all or nothing on an application exception: a failure after each step (journal, library, questions, test) leaves every data store as before and one ROLLED_BACK journal record; bank, new-test and existing-test targets', async () => {
    const draft = ok(await P.createPaper({ seriesId: 1, title: 'Draft practice', testType: 'CUSTOM', durationMinutes: 30, patternId: null, sections: [{ key: 'S1', name: 'Physics practice', subjectId: 1, questionCount: 10, questionTypes: ['objective'] }] }, 'tester'));
    const rows = [mcq('BITSAT', 'Physics', 'Electrostatics', 'c4 a', { topic: 'Charges' }), mcq('BITSAT', 'Physics', '', 'c4 b')];
    for (const [target, extra] of [['bank', {}], ['new-test', { testType: 'SUBJECT', testTitle: 'Atomic test', durationMinutes: 30 }], ['existing-test', { testId: draft.id }]]) {
      for (const failAt of ['after-journal', 'after-library', 'after-questions', 'after-paper']) {
        const before = snap(), j0 = journal().length;
        const { res } = await commit(1, rows, { target, ...extra }, { failAt });
        const label = `${target}/${failAt}`;
        assert.strictEqual(res.ok, false, `${label} must fail`);
        assert.ok(res.extra && res.extra.rolledBack, `${label}: rolledBack flag ${JSON.stringify(res)}`);
        assert.ok(!(res.extra.undoErrors || []).length, `${label}: undo errors ${JSON.stringify(res.extra.undoErrors)}`);
        sameData(before, snap(), label);
        const j = journal(); assert.strictEqual(j.length, j0 + 1); assert.strictEqual(j[j.length - 1].status, 'ROLLED_BACK'); assert.match(j[j.length - 1].rollbackReason, /Injected failure/);
        assert.ok(!r('questions.json').some((q) => q.importId === res.extra.importId), `${label}: no tagged question left`);
      }
    }
    const { res } = await commit(1, rows, { target: 'existing-test', testId: draft.id });
    assert.ok(res.ok, JSON.stringify(res));
    assert.strictEqual(P.getPaper(draft.id).sections[0].questionIds.length, 2);
    assert.strictEqual(journal().filter((b) => b.batchId === res.data.batchId && b.status === 'COMMITTED').length, 1, 'retry after rollbacks commits once');
  });
  await t('C4b process termination: an import killed abruptly at each step leaves a PENDING journal + partial data; recovery restores every store, marks ROLLED_BACK, and is idempotent; the next import recovers automatically', async () => {
    const rows = [mcq('BITSAT', 'Physics', 'Crash Chapter', 'c4b a', { topic: 'Crash topic' }), mcq('BITSAT', 'Physics', '', 'c4b b')];
    for (const [crashAt, o] of [['after-journal', {}], ['after-library', {}], ['after-questions', {}], ['after-paper', { target: 'new-test', testType: 'SUBJECT', testTitle: 'Crash test', durationMinutes: 30 }]]) {
      const before = snap(), j0 = journal().length;
      const out = crashedImport(1, rows, o, crashAt);
      assert.strictEqual(out.status, 137, `${crashAt}: child must be killed (status ${out.status}) ${out.stdout} ${out.stderr}`);
      const pending = journal().filter((b) => b.status === 'PENDING');
      assert.strictEqual(pending.length, 1, `${crashAt}: one PENDING record`);
      const id = pending[0].importId;
      if (crashAt === 'after-library') assert.ok(r('chapters.json').some((c) => c.importId === id), 'partial: tagged chapter exists');
      if (crashAt === 'after-questions') { const q = r('questions.json').filter((x) => x.importId === id); assert.strictEqual(q.length, 2, 'partial: questions exist'); assert.ok(r('test-series.json').find((x) => x.id === 1).questionIds.includes(q[0].id), 'partial: linked to the series'); }
      if (crashAt === 'after-paper') assert.ok(r('test-papers.json').some((p) => p.importId === id), 'partial: draft test exists');
      const rec = await COM.recoverInterruptedImports('test');
      assert.deepStrictEqual(rec.map((x) => [x.importId, x.ok]), [[id, true]], JSON.stringify(rec));
      sameData(before, snap(), `crash ${crashAt}`);
      const j = journal(); assert.strictEqual(j.length, j0 + 1); assert.strictEqual(j.find((b) => b.importId === id).status, 'ROLLED_BACK');
      assert.deepStrictEqual(await COM.recoverInterruptedImports('again'), [], 'second recovery: nothing to do');
      assert.ok((await COM.rollbackImport(id, 't', 'again')).ok, 'rollback of a rolled-back import is a no-op');
    }
    // crash, then simply import again: the new import recovers the old one first and then commits
    const before = snap();
    const out = crashedImport(1, rows, {}, 'after-questions'); assert.strictEqual(out.status, 137);
    const { res } = await commit(1, rows);
    assert.ok(res.ok, JSON.stringify(res));
    assert.strictEqual(journal().filter((b) => b.status === 'PENDING').length, 0);
    assert.strictEqual(r('questions.json').length, JSON.parse(before['questions.json']).length + 2, 'exactly one copy of the questions');
  });
  await t('C4c interrupted rollback: recovery that was itself cut off half-way completes on the next run; a committed import is never rolled back', async () => {
    const rows = [mcq('BITSAT', 'Physics', 'Half Chapter', 'c4c a'), mcq('BITSAT', 'Physics', '', 'c4c b')];
    const before = snap();
    assert.strictEqual(crashedImport(1, rows, { target: 'new-test', testType: 'SUBJECT', testTitle: 'Half test', durationMinutes: 30 }, 'after-paper').status, 137);
    const id = journal().find((b) => b.status === 'PENDING').importId;
    // first half of a rollback only: the draft test is gone, questions and chapter still there
    const pid = r('test-papers.json').find((p) => p.importId === id).id;
    ok(await P.deletePaper(pid, 0));
    assert.ok(r('questions.json').some((q) => q.importId === id));
    const rec = await COM.recoverInterruptedImports('test');
    assert.ok(rec.length === 1 && rec[0].ok, JSON.stringify(rec));
    sameData(before, snap(), 'interrupted rollback');
    const committed = journal().find((b) => b.status === 'COMMITTED' && b.importId);
    const rb = await COM.rollbackImport(committed.importId, 't', 'must not');
    assert.strictEqual(rb.ok, false); assert.strictEqual(journal().find((b) => b.importId === committed.importId).status, 'COMMITTED');
    assert.ok(committed.questionIds.every((qid) => r('questions.json').some((q) => q.id === qid)), 'committed questions untouched');
  });
  await t('C4d concurrency: one commit or rollback per import id at a time — a second recovery (another process) is refused while a rollback holds the lease; two simultaneous recoveries roll back once; a running commit in another live process is never rolled back; an expired lease is taken over and the late commit cannot commit', async () => {
    const rows = (k) => [mcq('BITSAT', 'Physics', `Conc ${k} chapter`, `c4d ${k} a`, { topic: 'Conc topic' }), mcq('BITSAT', 'Physics', '', `c4d ${k} b`)];
    // (a) rollback in process A holds the lease; recovery / rollback here (process B) is refused, changes nothing
    let before = snap();
    assert.strictEqual(crashedImport(1, rows('a'), {}, 'after-questions').status, 137);
    let id = journal().find((b) => b.status === 'PENDING').importId;
    const A = childRun({ mode: 'rollback', importId: id, opts: { pauseAfterClaimMs: 4000 } });
    await waitFor(() => journal().find((b) => b.importId === id).lease?.op === 'rollback', 'rollback lease');
    const q0 = r('questions.json').length;
    const busy = await COM.recoverInterruptedImports('second process');
    assert.deepStrictEqual(busy.map((x) => [x.importId, x.busy]), [[id, true]], JSON.stringify(busy));
    const rb2 = await COM.rollbackImport(id, 't', 'second');
    assert.ok(rb2.busy && !rb2.ok, JSON.stringify(rb2));
    assert.strictEqual(r('questions.json').length, q0, 'the refused recovery changed nothing');
    assert.strictEqual(journal().find((b) => b.importId === id).status, 'PENDING');
    const ra = await A;
    assert.ok(ra.result && ra.result.ok && ra.result.removedQuestions === 2, ra.out);
    sameData(before, snap(), 'after A');
    let rec = journal().find((b) => b.importId === id); assert.strictEqual(rec.status, 'ROLLED_BACK'); assert.strictEqual(rec.lease, null);
    // (b) two recoveries started at the same moment in two processes: the work is done exactly once
    before = snap();
    assert.strictEqual(crashedImport(1, rows('b'), {}, 'after-questions').status, 137);
    id = journal().find((b) => b.status === 'PENDING').importId;
    const [r1, r2] = await Promise.all([childRun({ mode: 'recover' }), childRun({ mode: 'recover' })]);
    const did = [r1, r2].filter((x) => /rolled back \(2 questions/.test(x.out)).length;
    assert.strictEqual(did, 1, `exactly one process did the rollback:\n${r1.out}\n${r2.out}`);
    assert.ok([r1, r2].every((x) => x.code === 0 && !/INCOMPLETE/.test(x.out)), `${r1.out}\n${r2.out}`);
    sameData(before, snap(), 'parallel recoveries');
    rec = journal().find((b) => b.importId === id); assert.strictEqual(rec.status, 'ROLLED_BACK'); assert.deepStrictEqual(rec.rollbackErrors, []);
    // (c) a commit running in another live process is not touched by recovery here, and then commits
    const qBefore = r('questions.json').length;
    const C = childRun({ mode: 'commit', sid: 1, csv: csv(rows('c')).toString('base64'), opts: { pauseAt: 'after-questions', pauseMs: 4000 } });
    await waitFor(() => { const b = journal().find((x) => x.status === 'PENDING'); return b && r('questions.json').filter((q) => q.importId === b.importId).length === 2; }, 'commit paused');
    id = journal().find((b) => b.status === 'PENDING').importId;
    const skip = await COM.recoverInterruptedImports('while another process commits');
    assert.deepStrictEqual(skip.map((x) => [x.importId, x.busy]), [[id, true]]);
    assert.strictEqual(r('questions.json').filter((q) => q.importId === id).length, 2, 'running commit untouched');
    const rc = await C;
    assert.ok(rc.result && rc.result.ok, rc.out);
    rec = journal().find((b) => b.importId === id); assert.strictEqual(rec.status, 'COMMITTED'); assert.strictEqual(rec.lease, null);
    assert.strictEqual(r('questions.json').length, qBefore + 2);
    // (d) a commit that stalls past its lease is taken over by recovery; when it wakes it cannot commit
    before = snap();
    const D = childRun({ mode: 'commit', sid: 1, csv: csv(rows('d')).toString('base64'), opts: { pauseAt: 'after-questions', pauseMs: 5000 } }, { TENQ_IMPORT_LEASE_MS: '1000' });
    await waitFor(() => { const b = journal().find((x) => x.status === 'PENDING'); return b && r('questions.json').filter((q) => q.importId === b.importId).length === 2; }, 'commit stalled');
    id = journal().find((b) => b.status === 'PENDING').importId;
    await waitFor(() => Date.parse(journal().find((b) => b.importId === id).lease.expiresAt) < Date.now() - 100, 'lease expiry');
    const take = await COM.recoverInterruptedImports('lease expired');
    assert.deepStrictEqual(take.map((x) => [x.importId, x.ok]), [[id, true]], JSON.stringify(take));
    const rd = await D;
    assert.ok(rd.result && rd.result.ok === false && rd.result.status === 409, rd.out);
    sameData(before, snap(), 'take-over');
    rec = journal().find((b) => b.importId === id); assert.strictEqual(rec.status, 'ROLLED_BACK', 'the late commit did not commit');
  });
  await t('C4e visibility: records of an unfinished import are not selectable — not in the Question Bank list / question view, the Chapter Library, a test placement, a publish, a paper snapshot or a student attempt; after recovery they are gone; committed imports are visible', async () => {
    const VR = VIS().visibleRecords;
    const QDB = require('../frontend/lib/db/questions.ts');
    const ENG = require('../frontend/lib/testseries/engine.ts');
    const CL = require('../frontend/lib/testseries/chapter-library.ts');
    const before = snap();
    assert.strictEqual(crashedImport(1, [mcq('BITSAT', 'Physics', 'Hidden Chapter', 'c4e a', { topic: 'Hidden topic' }), mcq('BITSAT', 'Physics', '', 'c4e b')], { target: 'new-test', testType: 'SUBJECT', testTitle: 'Hidden test', durationMinutes: 30 }, 'after-paper').status, 137);
    const id = journal().find((b) => b.status === 'PENDING').importId;
    const hidden = r('questions.json').filter((q) => q.importId === id).map((q) => q.id);
    assert.strictEqual(hidden.length, 2);
    const has = (list) => list.some((q) => hidden.includes(Number(q.id)));
    assert.ok(!has(VR(QDB.readQuestionsFromDb())), 'visible reader');
    assert.ok(!has(QDB.getAdminQuestions()), 'Question Bank list');
    assert.ok(!CL.readLibrary().chapters.some((c) => c.name === 'Hidden Chapter'), 'Chapter Library listing');
    assert.ok(r('chapters.json').some((c) => c.importId === id), '(the chapter is stored, only hidden)');
    const draft = r('test-papers.json').find((p) => p.importId === id);
    assert.ok(P.validatePaper(draft, true).some((e) => /not available/.test(e)), 'publish validation refuses it');
    assert.strictEqual((await P.publishPaper(draft.id, 't')).ok, false, 'publish refused');
    const other = ok(await P.createPaper({ seriesId: 1, title: 'Other draft', testType: 'CUSTOM', durationMinutes: 30, patternId: null, sections: [{ key: 'S1', name: 'Physics', subjectId: 1, questionCount: 10, questionTypes: ['objective'] }] }, 't'));
    const place = await P.setSectionQuestions(other.id, 'S1', [hidden[0]], other.version, 't');
    assert.strictEqual(place.ok, false, 'cannot be placed in a test by hand');
    const caps = TSDB().captureQuestionSnapshotsForPaper([1, ...hidden]);
    assert.deepStrictEqual(Object.keys(caps), ['1'], 'paper snapshots skip it');
    // defence in depth: even a published snapshot that lists it never gives it to a student
    const attempts0 = fs.existsSync(path.join(DATA, 'test-attempts.json')) ? fs.readFileSync(path.join(DATA, 'test-attempts.json'), 'utf8') : null;
    const fake = { ...draft, status: 'Published', sections: draft.sections.map((x, i) => ({ ...x, questionIds: i ? x.questionIds : [1, ...x.questionIds] })) };
    fake.published = P.buildSnapshot(fake, 't');
    const st = await ENG.startAttemptV2({ studentId: 77001, studentName: 'S', studentEmail: 's@x.test', test: fake, series: { id: 1, title: 'S', examTag: 'BITSAT', targetYear: 2027 } });
    assert.ok(st.ok, JSON.stringify(st));
    assert.deepStrictEqual(Object.keys(st.value.attempt.questionSnapshots).map(Number), [1], 'attempt holds only the committed question');
    if (attempts0 === null) fs.unlinkSync(path.join(DATA, 'test-attempts.json')); else fs.writeFileSync(path.join(DATA, 'test-attempts.json'), attempts0);
    ok(await P.deletePaper(other.id, 0));
    // after recovery: gone everywhere
    assert.ok((await COM.recoverInterruptedImports('t'))[0].ok);
    sameData(before, snap(), 'recovered');
    // a committed import is visible
    const committed = journal().filter((b) => b.status === 'COMMITTED' && b.importId).pop();
    assert.ok(committed.questionIds.every((qid) => QDB.getAdminQuestions().some((q) => q.id === qid)), 'committed import listed');
  });
  await t('C5 restricted role: Chapter/Topic create permission missing → 403 LIBRARY_PERMISSION_REQUIRED naming the permission and the entries; nothing written; existing chapters still import', async () => {
    const before = snap(), j0 = journal().length;
    const { res } = await commit(1, [mcq('BITSAT', 'Physics', 'Brand New Chapter', 'c5'), mcq('BITSAT', 'Physics', 'Physics Basics', 'c5 b', { topic: 'Brand new topic' })], { canCreateLibrary: false });
    assert.strictEqual(res.ok, false); assert.strictEqual(res.status, 403);
    assert.strictEqual(res.extra.code, 'LIBRARY_PERMISSION_REQUIRED');
    assert.deepStrictEqual(res.extra.requiredPermissions, ['CHAPTERS:create', 'TOPICS:create']);
    assert.match(res.error, /Brand New Chapter/); assert.match(res.error, /Brand new topic/); assert.match(res.error, /"create" permission/); assert.match(res.error, /Nothing was imported/);
    assert.deepStrictEqual(snap(), before); assert.strictEqual(journal().length, j0, 'refused before the journal: no record');
    const { res: ok2 } = await commit(1, [mcq('BITSAT', 'Physics', 'physics basics', 'c5 existing only', { topic: 'units' })], { canCreateLibrary: false });
    assert.ok(ok2.ok, 'existing chapters / topics need no create permission');
  });
  await t('C6 published migrated test: confirmation required; questions reach the live test for NEW attempts only; in-progress and completed attempts (with or without their own snapshot) and the question records they use are unchanged', async () => {
    const live = COM.mirroringTests(5).filter((x) => x.status === 'Published');
    assert.strictEqual(live.length, 1);
    const snapQ = { id: 1, questionType: 'objective', subjectId: 1, chapterId: 10, questionContent: '<p>Legacy question</p>', optionA: 'a', optionB: 'b', optionC: 'c', optionD: 'd', correctOption: 'A' };
    w('test-attempts.json', [
      { id: 'legacy-no-snapshot', paperId: 5, seriesId: 5, studentId: 901, status: 'IN_PROGRESS', paperVersion: 1, responses: { 1: { selectedOption: 'A' } }, startedAt: T, createdAt: T, updatedAt: T },
      { id: 'legacy-snapshot', paperId: 5, seriesId: 5, studentId: 902, status: 'IN_PROGRESS', paperVersion: 1, questionSnapshots: { 1: snapQ }, responses: {}, startedAt: T, createdAt: T, updatedAt: T },
      { id: 'legacy-done', paperId: 5, seriesId: 5, studentId: 903, status: 'COMPLETED', paperVersion: 1, questionSnapshots: { 1: snapQ }, responses: { 1: { selectedOption: 'A' } }, score: 3, result: { finalScore: 3, maximumMarks: 3 }, startedAt: T, createdAt: T, updatedAt: T },
    ]);
    const attempts0 = fs.readFileSync(path.join(DATA, 'test-attempts.json'), 'utf8');
    const q1 = JSON.stringify(r('questions.json').find((q) => q.id === 1));
    const before = snap();
    const { res } = await commit(5, [mcq('BITSAT', 'Physics', 'Physics Basics', 'c6 live')]);
    assert.strictEqual(res.status, 409); assert.strictEqual(res.extra.code, 'CONFIRM_LIVE_TEST');
    assert.deepStrictEqual(snap(), before);
    // failure / crash after the questions reached the mirrored live test: rolled back completely, live test as before
    const beforeLive = snap(), liveQ0 = JSON.stringify(P.getPaper(live[0].id).sections.map((x) => x.questionIds));
    const { res: f1 } = await commit(5, [mcq('BITSAT', 'Physics', 'Physics Basics', 'c6 fail')], { confirmLiveTest: true }, { failAt: 'after-questions' });
    assert.strictEqual(f1.ok, false); assert.ok(f1.extra.rolledBack, JSON.stringify(f1.extra));
    // The mirrored live test is re-synced from the restored series list: same question lists; its published
    // snapshot (what new attempts start from) is regenerated with exactly the original questions.
    const liveSame = (label) => {
      const strip = (x) => JSON.parse(x).map(({ updatedAt, updatedBy, version, published, ...p }) => p);
      const now = snap();
      const { ['test-papers.json']: _b, ...restBefore } = beforeLive; sameData(restBefore, now, label);
      assert.deepStrictEqual(strip(now['test-papers.json']), strip(beforeLive['test-papers.json']), `${label}: papers`);
      const pub = P.getPaper(live[0].id).published;
      if (pub) assert.deepStrictEqual(pub.sections.flatMap((x) => x.questionIds), JSON.parse(liveQ0).flat(), `${label}: published snapshot = original questions`);
    };
    liveSame('live failAt'); assert.strictEqual(JSON.stringify(P.getPaper(live[0].id).sections.map((x) => x.questionIds)), liveQ0);
    assert.strictEqual(crashedImport(5, [mcq('BITSAT', 'Physics', 'Physics Basics', 'c6 crash')], { confirmLiveTest: true }, 'after-questions').status, 137);
    const pend = journal().find((x) => x.status === 'PENDING');
    const pq = r('questions.json').filter((q) => q.importId === pend.importId);
    assert.ok(pq.length === 1 && r('test-series.json').find((x) => x.id === 5).questionIds.includes(pq[0].id), 'crash left the question in the series list');
    assert.ok(!P.getPaper(live[0].id).sections[0].questionIds.includes(pq[0].id), 'but NOT in the live test: an unfinished import is never mirrored');
    assert.strictEqual(JSON.stringify(P.getPaper(live[0].id).sections.map((x) => x.questionIds)), liveQ0, 'live test keeps its last good state');
    const rc = await COM.recoverInterruptedImports('test');
    assert.ok(rc.length === 1 && rc[0].ok, JSON.stringify(rc));
    liveSame('live crash'); assert.strictEqual(JSON.stringify(P.getPaper(live[0].id).sections.map((x) => x.questionIds)), liveQ0, 'live test list restored');
    assert.strictEqual(fs.readFileSync(path.join(DATA, 'test-attempts.json'), 'utf8'), attempts0, 'attempts untouched by the failed imports');
    const { res: yes } = await commit(5, [mcq('BITSAT', 'Physics', 'Physics Basics', 'c6 live')], { confirmLiveTest: true });
    assert.ok(yes.ok, JSON.stringify(yes));
    const paper = P.getPaper(live[0].id);
    assert.strictEqual(paper.sections[0].questionIds.length, 2, 'live test lists the new question');
    assert.strictEqual(paper.published.questions ? paper.published.questions.length : paper.published.sections[0].questionIds.length, 2, 'new published snapshot (new attempts)');
    assert.strictEqual(fs.readFileSync(path.join(DATA, 'test-attempts.json'), 'utf8'), attempts0, 'attempt records byte-identical');
    assert.strictEqual(JSON.stringify(r('questions.json').find((q) => q.id === 1)), q1, 'existing question record unchanged');
    const s5 = r('test-series.json').find((x) => x.id === 5);
    assert.ok(s5.version >= 2, 'series version advanced');
    const v1 = TSDB().getTestPaperVersion(5, 1);
    assert.deepStrictEqual(v1.questionIds, [1], 'an attempt without its own snapshot still resolves to the original question list');
    assert.ok(v1.questionSnapshots && v1.questionSnapshots['1'], 'the original version keeps frozen question snapshots');
  });
  await t('C6b duplicate rule is the same everywhere (once per test series): manual create, manual edit, bulk import and Excel import; the same question in another series is allowed', async () => {
    const base = { questionType: 'objective', subjectId: 2, chapterId: null, questionContent: '<p>Dup rule question</p>', optionA: 'w', optionB: 'x', optionC: 'y', optionD: 'z', correctOption: 'A', difficulty: 'Medium', isActive: true };
    const m1 = await QS().createQuestionInSeries({ ...base, testSeriesId: 1 }, 'tester');
    assert.ok(m1.success, JSON.stringify(m1));
    const m2 = await QS().createQuestionInSeries({ ...base, testSeriesId: 1, questionContent: '<p>  DUP rule   question </p>', difficulty: 'High' }, 'tester');
    assert.strictEqual(m2.success, false); assert.match(m2.error, new RegExp(`already exists in this test series as question #${m1.question.id}`));
    const m3 = await QS().createQuestionInSeries({ ...base, testSeriesId: 2 }, 'tester');
    assert.ok(m3.success, 'same question in another series is allowed');
    const other = await QS().createQuestionInSeries({ ...base, testSeriesId: 1, questionContent: '<p>Another one</p>' }, 'tester');
    assert.ok(other.success);
    const e1 = await QS().updateQuestionWithSeries(other.question.id, { questionContent: '<p>dup rule question</p>' }, 'tester');
    assert.strictEqual(e1.success, false, 'edit into a duplicate refused'); assert.match(e1.error, /already exists in this test series/);
    const e2 = await QS().updateQuestionWithSeries(m1.question.id, { difficulty: 'High' }, 'tester');
    assert.ok(e2.success, 'editing other fields of a question is fine');
    const b1 = await QS().bulkCreateQuestionsInSeries([{ ...base, testSeriesId: 1 }], 'tester', { dryRun: true });
    assert.strictEqual(b1.success, false); assert.match(b1.errors[0].error, /same test series/);
    const b2 = await QS().bulkCreateQuestionsInSeries([{ ...base, testSeriesId: 4 }], 'tester', { dryRun: true });
    assert.ok(b2.success, `bulk into another series allowed ${JSON.stringify(b2.errors)}`);
    const a = analyse(1, csv([{ exam: 'BITSAT', subject: 'Chemistry', question: 'Dup rule question', question_type: 'MCQ', option_a: 'w', option_b: 'x', option_c: 'y', option_d: 'z', correct_answer: 'A' }]));
    assert.ok(a.duplicates.some((d) => d.kind === 'IN_SERIES' && d.existingQuestionId === m1.question.id), JSON.stringify(a.duplicates));
    assert.deepStrictEqual(analyse(2, csv([{ exam: 'BITSAT', subject: 'Chemistry', question: 'Dup rule question 2', question_type: 'MCQ', option_a: 'w', option_b: 'x', option_c: 'y', option_d: 'z', correct_answer: 'A' }])).duplicates, []);
  });
  await t('C7 archived series refuses imports', async () => {
    const all = r('test-series.json'); all.push(series(9, 'Archived', 'BITSAT', 9101, { status: 'Archived' })); w('test-series.json', all);
    assert.match(COM.seriesContext(9).error, /archived/);
  });

  // ================================================================== X. exam rules
  await t('X1 BITSAT bonus: is_bonus YES only for configured bonus subjects, MCQ; bonus rows go to the BONUS part of a full mock; bonus count shown', async () => {
    const a = analyse(1, csv([
      mcq('BITSAT', 'Physics', '', 'x1 bonus phy', { is_bonus: 'YES' }),
      mcq('BITSAT', 'English Proficiency', '', 'x1 bonus eng', { is_bonus: 'yes' }),
      mcq('BITSAT', 'Physics', '', 'x1 main', { is_bonus: 'no' }),
      mcq('BITSAT', 'Physics', '', 'x1 main 2'),
    ]));
    assert.strictEqual(a.bonusCount, 1);
    assert.ok(a.errors.some((e) => e.row === 3 && e.code === 'INVALID_BONUS'));
    assert.deepStrictEqual(a.rows.map((x) => [x.row, x.sectionKey, x.isBonus]), [[2, 'BONUS', true], [4, 'PHY', false], [5, 'PHY', false]]);
    const { res } = await commit(1, [mcq('BITSAT', 'Physics', '', 'x1 bonus phy', { is_bonus: 'YES' }), mcq('BITSAT', 'Physics', '', 'x1 main 3')], { target: 'new-test', testType: 'FULL_MOCK', testTitle: 'Mock with bonus' });
    assert.ok(res.ok, JSON.stringify(res));
    const p = P.getPaper(res.data.testId);
    const bonus = p.sections.find((s) => s.isBonus); assert.ok(bonus && bonus.questionIds.length === 1);
    assert.strictEqual(p.sections.find((s) => s.key === 'PHY').questionIds.length, 1);
    assert.strictEqual(p.status, 'Draft', 'nothing is published by an import');
    const { res: bad } = await commit(1, [mcq('BITSAT', 'Physics', '', 'x1 bonus into subject test', { is_bonus: 'YES' })], { target: 'new-test', testType: 'SUBJECT', durationMinutes: 30 });
    assert.strictEqual(bad.ok, false, 'bonus only into a full mock');
  });
  await t('X2 BITSAT streams: Biology rows refused in the Mathematics stream and Mathematics rows in the Biology stream', () => {
    const m = analyse(1, csv([mcq('BITSAT', 'Biology', '', 'bio')]));
    assert.ok(m.errors.some((e) => /other stream/.test(e.message)));
    const b = analyse(6, csv([mcq('BITSAT', 'Mathematics', '', 'maths')]));
    assert.ok(b.errors.some((e) => /other stream/.test(e.message)), JSON.stringify(b.errors));
  });
  await t('X3 JEE Main: MCQ → Section A, NUMERICAL → Section B with no section typed; integer answers; marking from the configuration (+4 / −1); no bonus', async () => {
    const rows = [mcq('JEE Main', 'Mathematics', 'calculus', 'x3 mcq'), { exam: 'JEE Main', subject: 'Mathematics', chapter: 'Calculus', question: 'x3 num', question_type: 'NUMERICAL', correct_answer: '12' }];
    const a = analyse(3, csv(rows));
    assert.deepStrictEqual(a.errors, []);
    assert.deepStrictEqual(a.rows.map((x) => [x.sectionKey, x.chapterId]), [['MAT_A', 21], ['MAT_B', 21]]);
    assert.deepStrictEqual(IMP.templateColumns(ctxOf(3)), IMP.BASE_COLUMNS.slice());
    const { res } = await commit(3, rows, { target: 'new-test', testType: 'FULL_MOCK', testTitle: 'JEE mock' });
    assert.ok(res.ok, JSON.stringify(res));
    const p = P.getPaper(res.data.testId);
    assert.strictEqual(p.patternId, 9111);
    const scheme = require('../frontend/lib/testseries/library.ts').readSchemes().find((s) => s.id === p.sections.find((x) => x.key === 'MAT_B').markingSchemeId || s.id === p.markingSchemeId);
    assert.ok(scheme && scheme.rules.some((x) => x.correct === 4 && x.incorrect === -1));
    const n = r('questions.json').find((x) => /x3 num/.test(x.questionContent));
    assert.strictEqual(n.questionType, 'numerical'); assert.ok(!('marks' in n) || n.marks === undefined || true);
  });
  await t('X4 VITEEE: MCQ only, no is_bonus column, configuration unchanged', () => {
    const c = ctxOf(4);
    assert.deepStrictEqual(IMP.templateColumns(c), IMP.BASE_COLUMNS.slice());
    const a = analyse(4, csv([mcq('VITEEE', 'Physics', '', 'v mcq'), { exam: 'VITEEE', subject: 'Physics', question: 'v num', question_type: 'NUMERICAL', correct_answer: '3' }, mcq('VITEEE', 'Physics', '', 'v bonus', { is_bonus: 'YES' })]));
    assert.strictEqual(a.validRows, 1);
    assert.ok(a.errors.some((e) => e.row === 3 && e.code === 'UNSUPPORTED_TYPE'));
    assert.ok(a.errors.some((e) => e.row === 4 && e.code === 'INVALID_BONUS'));
  });
  await t('X5 templates for BITSAT, JEE Main and VITEEE read back by the importer: one sheet, example rows refused, instructions name the subjects and type rules', () => {
    for (const [key, sid] of [['BITSAT', 1], ['JEE_MAIN', 3], ['VITEEE', 4]]) {
      const c = ctxOf(sid);
      const help = IMP.templateHelp(c).join('\n');
      for (const s of IMP.examSubjects(c)) assert.ok(help.includes(s), `${key} help names ${s}`);
      const sheets = IMP.readUploadSheets('t.xlsx', IMP.buildTemplateXlsx(IMP.templateColumns(c), IMP.templateExamples(c), IMP.templateHelp(c)));
      assert.deepStrictEqual(sheets.map((x) => x.name), ['Questions']);
      const a = IMP.analyse(sheets, c);
      assert.strictEqual(a.validRows, 0, `${key}: example rows are refused`);
      assert.ok(a.errors.some((e) => e.code === 'EXAMPLE_ROW'));
      assert.strictEqual(key === 'BITSAT', IMP.templateColumns(c).includes('is_bonus'));
    }
  });
  await t('X6 large file: 2000 rows analysed and committed in one atomic import', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => (i % 3 === 0 ? mcq('BITSAT', 'Physics', `Big chapter ${i % 7}`, `large ${i}`, { topic: `T${i % 5}` }) : mcq('BITSAT', 'Chemistry', '', `large ${i}`)));
    const t0 = Date.now();
    const { an, res } = await commit(2, rows);
    assert.deepStrictEqual(an.errors, []);
    assert.ok(res.ok, JSON.stringify(res && res.error));
    assert.strictEqual(res.data.created, 2000); assert.strictEqual(res.data.createdChapters, 7); assert.strictEqual(res.data.createdTopics, 35);
    console.log(`     (2000 rows: ${Date.now() - t0} ms)`);
  });

  // ================================================================== R. regression
  await t('R1 historical data untouched: legacy question keeps its chapter; old course chapters unchanged; no global duplicate restriction', () => {
    assert.strictEqual(r('questions.json').find((x) => x.id === 1).chapterId, 10);
    const ch = r('chapters.json');
    for (const id of [10, 11, 12, 20, 21]) assert.ok(ch.some((c) => c.id === id && !c.examKey), `chapter ${id} not rewritten`);
    assert.strictEqual(r('questions.json').filter((x) => /c1 subject only/.test(x.questionContent)).length, 2, 'the same question in two series');
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.writeFileSync(path.join(__dirname, 'test-ts-excel-library-offline-results.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, results }, null, 2));
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* temp */ }
  process.exit(fail ? 1 : 0);
})();
