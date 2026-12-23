#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Test Series final (BITSAT / JEE Main / VITEEE): built-in configurations, marking,
// exam engines, Excel import analysis and full-mock publish rules, against the REAL modules in a
// throw-away DATA_STORE_DIR (never the repository data, never production).
//
//   node scripts/test-ts-final-offline.js
//
// Groups: A configurations · B marking · C BITSAT · D JEE Main · E VITEEE · F Excel import · R regression
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-ts-final-'));
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.DATA_STORE_DIR = ROOT;
process.env.NODE_ENV = 'test';

let offset = 0;
const realNow = Date.now;
Date.now = () => realNow() + offset;
const advance = (min) => { offset += min * 60_000; };

const w = (f, rows) => fs.writeFileSync(path.join(DATA, f), JSON.stringify(rows, null, 2));
const r = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const T = new Date().toISOString();
// Same subject names as production (no Biology, no separate English / Logical Reasoning subject).
const SUBJECTS = [[1, 'Physics'], [2, 'Chemistry'], [3, 'Mathematics'], [4, 'LR & English'], [5, 'Aptitude']];
w('subjects.json', SUBJECTS.map(([id, subjectName]) => ({ id, subjectName, isActive: true })));
w('chapters.json', SUBJECTS.map(([id, n]) => ({ id: id * 10, chapterName: `${n} Basics`, subjectId: id, courseId: null })));
w('topics.json', [{ id: 101, topicName: 'Units', chapterId: 10 }]);
w('courses.json', [{ id: 1, title: 'Course', slug: 'c', isActive: true }]);
w('course-subjects.json', []);
w('test-attempts.json', []);
w('test-series.json', [
  { id: 1, title: 'BITSAT Series', examTag: 'BITSAT', patternId: 9101, targetYear: 2027, description: '', durationMinutes: 180, totalQuestions: 0, totalMarks: 0, price: 0, status: 'Published', version: 1, questionIds: [], createdAt: T, updatedAt: T },
  { id: 2, title: 'JEE Series', examTag: 'JEE Main', patternId: 9111, targetYear: 2027, description: '', durationMinutes: 180, totalQuestions: 0, totalMarks: 0, price: 0, status: 'Published', version: 1, questionIds: [], createdAt: T, updatedAt: T },
  { id: 3, title: 'VITEEE Series', examTag: 'VITEEE', patternId: 9121, targetYear: 2027, description: '', durationMinutes: 120, totalQuestions: 0, totalMarks: 0, price: 0, status: 'Published', version: 1, questionIds: [], createdAt: T, updatedAt: T },
  { id: 4, title: 'COMEDK Series', examTag: 'COMEDK', targetYear: 2026, description: '', durationMinutes: 180, totalQuestions: 0, totalMarks: 0, price: 0, status: 'Published', version: 1, questionIds: [], createdAt: T, updatedAt: T },
]);
// Question bank: generated per subject / type.
let qid = 0;
const bank = [];
const mk = (subjectId, type, n) => Array.from({ length: n }, () => {
  const id = ++qid;
  const base = { id, questionType: type, subjectId, chapterId: subjectId * 10, questionContent: `<p>Generated question ${id}</p>`, difficulty: 'Medium', isActive: true, explanation: `Solution ${id}`, createdAt: T, updatedAt: T };
  bank.push(type === 'numerical' ? { ...base, rangeFrom: String(id), rangeTo: String(id) } : { ...base, optionA: `a${id}`, optionB: `b${id}`, optionC: `c${id}`, optionD: `d${id}`, correctOption: 'A' });
  return id;
});
const Q = {
  bPHY: mk(1, 'objective', 30), bCHE: mk(2, 'objective', 30), bENG: mk(4, 'objective', 10), bLR: mk(4, 'objective', 20), bMAT: mk(3, 'objective', 40),
  bxPHY: mk(1, 'objective', 3), bxCHE: mk(2, 'objective', 3), bxMAT: mk(3, 'objective', 3), bxLR: mk(4, 'objective', 3), bxENG: mk(4, 'objective', 1),
  jMA: mk(3, 'objective', 20), jMB: mk(3, 'numerical', 5), jPA: mk(1, 'objective', 20), jPB: mk(1, 'numerical', 5), jCA: mk(2, 'objective', 20), jCB: mk(2, 'numerical', 5),
  vMAT: mk(3, 'objective', 40), vPHY: mk(1, 'objective', 25), vCHE: mk(2, 'objective', 25), vAPT: mk(5, 'objective', 5), vENG: mk(4, 'objective', 5),
};
w('questions.json', bank);

require('./lib/ts-require');
const CAN = require('../frontend/lib/testseries/canonical.ts');
const L = require('../frontend/lib/testseries/library.ts');
const C = require('../frontend/lib/testseries/categories.ts');
const P = require('../frontend/lib/testseries/papers.ts');
const E = require('../frontend/lib/testseries/engine.ts');
const M = require('../frontend/lib/testseries/marking.ts');
const A = require('../frontend/lib/db/test-attempts.ts');
const IMP = require('../frontend/lib/testseries/question-import.ts');

let pass = 0, fail = 0;
const results = [];
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS ${name}`); results.push({ name, ok: true }); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.stack || e).split('\n').slice(0, 4).join('\n     ')}`); results.push({ name, ok: false, error: e.message }); }
}
const ok = (x) => { if (!x || !x.ok) throw new Error(`${x && x.status} ${x && x.code || ''} ${x && x.error} ${JSON.stringify(x && x.details || '')}`); return x.value; };
const pat = (id) => L.readPatterns().find((p) => p.id === id);
const student = (n) => ({ studentId: 600 + n, studentName: `Student ${n}`, studentEmail: `s${n}@example.test` });
const leaks = (o) => /correctOption|correctOptions|rangeFrom|rangeTo|"explanation"/.test(JSON.stringify(o));

// ---- Excel-like workbook writer (deflate + shared strings + numeric cells), independent of the module's writer
function xlsx(sheets) {
  const strings = [], idx = new Map();
  const sid = (s) => { if (!idx.has(s)) { idx.set(s, strings.length); strings.push(s); } return idx.get(s); };
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const col = (c) => { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const sheetXml = sheets.map((sh) => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sh.rows.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => v === '' || v === null || v === undefined ? '' : typeof v === 'number' ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${sid(String(v))}</v></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`);
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['xl/workbook.xml', `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...sheetXml.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
  ];
  files.push(['xl/sharedStrings.xml', `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`]);
  const locals = [], centrals = []; let off = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text, 'utf8'), data = zlib.deflateRawSync(raw), nb = Buffer.from(name);
    const crc = zlib.crc32 ? zlib.crc32(raw) : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, data); centrals.push(ch, nb); off += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
// New import format (no section column; is_bonus only where the configuration has bonus questions).
const H = ['exam', 'subject', 'chapter', 'topic', 'question', 'question_type', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer', 'explanation', 'difficulty', 'image_url', 'solution_image_url', 'is_bonus'];
const row = (o) => H.map((h) => (o[h] === undefined ? '' : o[h]));
const mcqRow = (exam, subject, chapter, text, extra = {}) => row({ exam, subject, chapter, question: text, question_type: 'MCQ', option_a: `${text} A`, option_b: `${text} B`, option_c: `${text} C`, option_d: `${text} D`, correct_answer: 'B', difficulty: 'Easy', ...extra });

(async () => {
  // ================================================================== A. configurations
  await t('A1 built-in configurations exist with the exact required values (BITSAT 180/130/390 + 12 bonus/36 = 426; JEE 180/75/300; VITEEE 120/100/400)', () => {
    const b = pat(9101), bb = pat(9102), j = pat(9111), v = pat(9121), vb = pat(9122);
    const cnt = (p) => p.sections.map((s) => `${s.key}:${s.questionCount}`).join(' ');
    assert.strictEqual(b.durationMinutes, 180); assert.strictEqual(b.totalMarks, 390);
    assert.strictEqual(cnt(b), 'PHY:30 CHE:30 ENG:10 LR:20 MAT:40'); assert.strictEqual(cnt(bb), 'PHY:30 CHE:30 ENG:10 LR:20 BIO:40');
    assert.deepStrictEqual(b.bonus.distribution.map((d) => `${d.label}:${d.count}`), ['Physics:3', 'Chemistry:3', 'Mathematics:3', 'Logical Reasoning:3']);
    assert.strictEqual(b.bonus.questionCount, 12); assert.strictEqual(b.bonus.maxBonusScore, 36); assert.strictEqual(b.totalMarks + b.bonus.maxBonusScore, 426);
    assert.strictEqual(b.bonus.unlockRule, 'ALL_MAIN_ANSWERED'); assert.strictEqual(b.bonus.locksMainAnswers, true); assert.strictEqual(b.bonus.canReturnToMain, false); assert.strictEqual(b.bonus.separateTimer, false);
    assert.strictEqual(j.durationMinutes, 180); assert.strictEqual(j.totalMarks, 300); assert.strictEqual(cnt(j), 'MAT_A:20 MAT_B:5 PHY_A:20 PHY_B:5 CHE_A:20 CHE_B:5');
    assert.ok(j.sections.filter((s) => s.key.endsWith('_A')).every((s) => s.questionTypes.join() === 'objective') && j.sections.filter((s) => s.key.endsWith('_B')).every((s) => s.questionTypes.join() === 'numerical'));
    assert.strictEqual(j.bonus.enabled, false);
    assert.strictEqual(v.durationMinutes, 120); assert.strictEqual(v.totalMarks, 400); assert.strictEqual(cnt(v), 'MAT:40 PHY:25 CHE:25 APT:5 ENG:5'); assert.strictEqual(cnt(vb), 'BIO:40 PHY:25 CHE:25 APT:5 ENG:5');
    assert.deepStrictEqual(v.sections.map((s) => s.durationMinutes), [50, 30, 30, 5, 5]); assert.strictEqual(v.navigation.mode, 'SEQUENTIAL');
    for (const p of [b, bb, j, v, vb]) {
      const max = p.sections.reduce((m, s) => m + s.questionCount * (L.readSchemes().find((x) => x.id === s.markingSchemeId).rules[0].correct), 0);
      assert.strictEqual(max, p.totalMarks, `${p.name}: section marks add up to the total`);
    }
  });
  await t('A2 nothing is VERIFIED: BITSAT provisional, JEE Main and VITEEE pending verification; every source field present; reviewers empty', () => {
    for (const p of CAN.canonicalPatterns()) {
      assert.notStrictEqual(p.verification.status, 'VERIFIED');
      assert.ok(['PROVISIONAL', 'PENDING_VERIFICATION'].includes(p.source.lifecycle));
      for (const k of ['lifecycle', 'paperName', 'referenceYear', 'officialUrl', 'sourceDocument', 'sourcePage', 'verifiedAt', 'reviewer', 'secondReviewer']) assert.ok(k in p.source, `${p.name}: source.${k}`);
      assert.strictEqual(p.source.reviewer, null); assert.strictEqual(p.source.secondReviewer, null);
      assert.ok(p.builtIn && p.id >= 9101 && p.id <= 9199 && p.version >= 1 && p.patternKey);
    }
    assert.strictEqual(pat(9101).source.lifecycle, 'PROVISIONAL');
    assert.strictEqual(pat(9111).source.lifecycle, 'PENDING_VERIFICATION');
    assert.strictEqual(pat(9121).source.lifecycle, 'PENDING_VERIFICATION');
  });
  await t('A3 built-in configurations are read-only (update / version / archive / delete refused) and a stored row with a reserved id is ignored', async () => {
    for (const x of [await L.updatePattern(9101, pat(9101), null, 'a'), await L.newPatternVersion(9111, 'a'), await L.setPatternArchived(9121, true, 'a'), await L.deletePattern(9101), await L.updateScheme(9001, L.readSchemes()[0], null, 'a'), await L.deleteScheme(9002)]) {
      assert.strictEqual(x.ok, false); assert.strictEqual(x.status, 409);
    }
    w('exam-patterns.json', [{ ...pat(9101), builtIn: undefined, source: undefined, durationMinutes: 999 }]);
    assert.strictEqual(pat(9101).durationMinutes, 180, 'stored copy with a reserved id cannot override the built-in');
    w('exam-patterns.json', [{ id: 9000, name: 'Custom', patternKey: 'custom', version: 1, status: 'Draft', sections: [], bonus: {}, navigation: {}, submission: {}, verification: { status: 'UNVERIFIED' }, durationMinutes: 60 }]);
    const c = ok(await L.createPattern({ name: 'Practice', durationMinutes: 60, sections: [{ key: 'S1', name: 'S', questionCount: 1, questionTypes: ['objective'] }] }, 'a'));
    assert.strictEqual(c.id, 9200, 'new stored ids skip the reserved range 9001-9199');
    w('exam-patterns.json', []);
  });
  await t('A4 categories: BITSAT, JEE Main, VITEEE active with their configuration; COMEDK hidden, never deleted; subjects resolved by name (no Biology here)', () => {
    const cats = C.listCategories();
    assert.deepStrictEqual(cats.filter((c) => c.status === 'Active').map((c) => c.key), ['BITSAT', 'JEE_MAIN', 'VITEEE']);
    assert.strictEqual(cats.find((c) => c.key === 'COMEDK').status, 'Hidden');
    const cfg = C.configurationOf(cats[0]);
    assert.strictEqual(cfg.state, 'UNVERIFIED'); assert.strictEqual(cfg.pattern.lifecycle, 'PROVISIONAL');
    assert.deepStrictEqual(cfg.pattern.alternatives.map((a) => a.id), [9102]);
    assert.deepStrictEqual(pat(9101).sections.map((s) => s.subjectId), [1, 2, 4, 4, 3], 'English and Logical Reasoning resolve to "LR & English"');
    assert.strictEqual(pat(9102).sections[4].subjectId, null, 'no Biology subject exists: section unlinked, not invented');
    assert.ok(C.isInHiddenCategory({ examTag: 'COMEDK' }) && !C.isInHiddenCategory({ examTag: 'VITEEE' }));
  });

  // ================================================================== B. marking
  await t('B1 marking: BITSAT +3/-1/0, JEE MCQ and numerical +4/-1/0 (integer only), VITEEE +4/-1/0; marked-for-review without answer = 0, with answer = evaluated', () => {
    const rule = (sid, type) => M.ruleFor(L.readSchemes().find((s) => s.id === sid), type);
    const mcq = { id: 1, questionType: 'objective', correctOption: 'A' };
    const num = { id: 2, questionType: 'numerical', rangeFrom: '25', rangeTo: '25' };
    const ev = (q, resp, r) => M.evaluateQuestion(q, resp, r).marks;
    assert.deepStrictEqual([ev(mcq, { selectedOption: 'A' }, rule(9001, 'objective')), ev(mcq, { selectedOption: 'B' }, rule(9001, 'objective')), ev(mcq, null, rule(9001, 'objective'))], [3, -1, 0]);
    assert.deepStrictEqual([ev(mcq, { selectedOption: 'A' }, rule(9002, 'objective')), ev(mcq, { selectedOption: 'C' }, rule(9002, 'objective'))], [4, -1]);
    assert.deepStrictEqual([ev(num, { numericalValue: '25' }, rule(9002, 'numerical')), ev(num, { numericalValue: '24' }, rule(9002, 'numerical')), ev(num, { numericalValue: '25.4' }, rule(9002, 'numerical')), ev(num, { numericalValue: '' }, rule(9002, 'numerical'))], [4, -1, -1, 0]);
    assert.deepStrictEqual([ev(mcq, { selectedOption: 'A' }, rule(9003, 'objective')), ev(mcq, { selectedOption: 'D' }, rule(9003, 'objective'))], [4, -1]);
    assert.strictEqual(ev(mcq, { isMarkedForReview: true }, rule(9003, 'objective')), 0, 'marked for review, no answer = 0');
    assert.strictEqual(ev(mcq, { isMarkedForReview: true, selectedOption: 'A' }, rule(9003, 'objective')), 4, 'marked for review with an answer is evaluated');
    assert.strictEqual(ev(mcq, { isMarkedForReview: true, selectedOption: 'B' }, rule(9003, 'objective')), -1);
  });

  // ================================================================== C. BITSAT
  let bit;
  await t('C1 BITSAT full mock: incomplete refused; wrong subject in a section refused; bonus English refused; complete mock publishes with max 390 (+36 bonus)', async () => {
    bit = ok(await P.createPaper({ seriesId: 1, title: 'BITSAT Mock 1', testType: 'FULL_MOCK', patternId: 9101 }, 'admin'));
    assert.deepStrictEqual(bit.sections.map((s) => s.key), ['PHY', 'CHE', 'ENG', 'LR', 'MAT', 'BONUS']);
    assert.strictEqual(bit.durationMinutes, 180); assert.strictEqual(bit.defaultMarkingSchemeId, 9001);
    for (const [k, ids] of [['PHY', Q.bPHY], ['CHE', Q.bCHE], ['ENG', Q.bENG], ['LR', Q.bLR]]) ok(await P.setSectionQuestions(bit.id, k, ids, null, 'admin'));
    let pub = await P.publishPaper(bit.id, 'admin');
    assert.strictEqual(pub.status, 400); assert.ok(pub.details.some((d) => /Mathematics" needs 40/.test(d)), 'incomplete full mock never publishes');
    ok(await P.setSectionQuestions(bit.id, 'MAT', [...Q.bMAT.slice(0, 39), Q.vPHY[0]], null, 'admin'));
    pub = await P.publishPaper(bit.id, 'admin');
    assert.ok(pub.details.some((d) => /belongs to another subject/.test(d)), 'a Physics question in the Mathematics section is refused');
    ok(await P.setSectionQuestions(bit.id, 'MAT', Q.bMAT, null, 'admin'));
    ok(await P.setSectionQuestions(bit.id, 'BONUS', [...Q.bxPHY, ...Q.bxCHE, ...Q.bxMAT, ...Q.bxLR.slice(0, 2), Q.vPHY[1]], null, 'admin'));
    pub = await P.publishPaper(bit.id, 'admin');
    assert.strictEqual(pub.status, 400, 'bonus distribution checked per subject (4 Physics, 2 LR & English)');
    assert.ok(pub.details.some((d) => /bonus needs 3 Physics/.test(d)), JSON.stringify(pub.details));
    ok(await P.setSectionQuestions(bit.id, 'BONUS', [...Q.bxPHY, ...Q.bxCHE, ...Q.bxMAT, ...Q.bxLR], null, 'admin'));
    const dur = await P.updatePaper(bit.id, { ...P.getPaper(bit.id), durationMinutes: 170 }, null, 'admin');
    assert.ok(dur.ok); assert.ok((await P.publishPaper(bit.id, 'admin')).details.some((d) => /duration must be 180/.test(d)), 'duration must match the configuration');
    ok(await P.updatePaper(bit.id, { ...P.getPaper(bit.id), durationMinutes: 180 }, null, 'admin'));
    bit = ok(await P.publishPaper(bit.id, 'admin'));
    assert.strictEqual(bit.published.maxMarks, 390);
    assert.strictEqual(bit.published.pattern.id, 9101); assert.strictEqual(bit.published.pattern.version, 1);
  });
  await t('C2 BITSAT attempt: bonus locked until all 130 answered; entering it locks main answers and closes main; main and bonus scored separately', async () => {
    const S = student(1);
    const at = ok(await E.startAttemptV2({ ...S, test: bit, series: { id: 1, title: 'BITSAT Series', examTag: 'BITSAT', targetYear: 2027 } })).attempt;
    const st0 = E.clientState(A.getAttemptById(at.id));
    assert.strictEqual(leaks(st0), false, 'no answer key or solution in the client state');
    assert.strictEqual((await E.saveAnswerV2(S, at.id, { questionId: Q.bxPHY[0], selectedOption: 'A' })).code, 'BONUS_LOCKED');
    const main = [...Q.bPHY, ...Q.bCHE, ...Q.bENG, ...Q.bLR, ...Q.bMAT];
    for (let i = 0; i < main.length - 1; i++) ok(await E.saveAnswerV2(S, at.id, { questionId: main[i], selectedOption: i < 100 ? 'A' : 'B' }));
    assert.strictEqual((await E.unlockBonusV2(S, at.id)).code, 'BONUS_CONDITION', '129 of 130 answered: bonus stays locked');
    ok(await E.saveAnswerV2(S, at.id, { questionId: main[129], selectedOption: 'B', isMarkedForReview: true }));
    ok(await E.unlockBonusV2(S, at.id));
    assert.strictEqual((await E.saveAnswerV2(S, at.id, { questionId: main[0], selectedOption: 'C' })).code, 'MAIN_LOCKED');
    assert.strictEqual((await E.navigateV2(S, at.id, main[5])).code, 'MAIN_CLOSED', 'no return to main questions');
    const bonus = [...Q.bxPHY, ...Q.bxCHE, ...Q.bxMAT, ...Q.bxLR];
    for (let i = 0; i < bonus.length; i++) if (i < 10) ok(await E.saveAnswerV2(S, at.id, { questionId: bonus[i], selectedOption: i < 8 ? 'A' : 'C' }));
    const res = await A.submitTestAttempt({ attemptId: at.id, studentId: S.studentId, submissionReason: 'MANUAL' });
    assert.ok(res.success, res.error);
    // main: 100 correct (+300), 30 wrong (-30) = 270; bonus: 8 correct (+24), 2 wrong (-2), 2 blank = 22
    assert.strictEqual(res.result.v2.mainScore, 270); assert.strictEqual(res.result.v2.bonusScore, 22); assert.strictEqual(res.result.finalScore, 292);
    assert.strictEqual(res.result.maximumMarks, 390);
    const again = await A.submitTestAttempt({ attemptId: at.id, studentId: S.studentId, submissionReason: 'MANUAL' });
    assert.ok(again.isExisting); assert.strictEqual(again.result.finalScore, 292, 'idempotent submission');
  });

  // ================================================================== D. JEE Main
  let jee;
  await t('D1 JEE Main: Section A only MCQ, Section B only numerical; 75 questions publish with max 300', async () => {
    jee = ok(await P.createPaper({ seriesId: 2, title: 'JEE Mock 1', testType: 'FULL_MOCK', patternId: 9111 }, 'admin'));
    assert.strictEqual((await P.setSectionQuestions(jee.id, 'MAT_B', Q.jMA.slice(0, 5), null, 'admin')).status, 400, 'MCQ refused in Section B');
    assert.strictEqual((await P.setSectionQuestions(jee.id, 'MAT_A', [...Q.jMA.slice(0, 19), Q.jMB[0]], null, 'admin')).status, 400, 'numerical refused in Section A');
    for (const [k, ids] of [['MAT_A', Q.jMA], ['MAT_B', Q.jMB], ['PHY_A', Q.jPA], ['PHY_B', Q.jPB], ['CHE_A', Q.jCA], ['CHE_B', Q.jCB]]) ok(await P.setSectionQuestions(jee.id, k, ids, null, 'admin'));
    jee = ok(await P.publishPaper(jee.id, 'admin'));
    assert.strictEqual(jee.published.maxMarks, 300);
  });
  await t('D2 JEE attempt: numerical integer answers exact (+4), wrong or non-integer -1, blank 0; auto-submit on timeout uses server time', async () => {
    const S = student(2);
    const at = ok(await E.startAttemptV2({ ...S, test: jee, series: { id: 2, title: 'JEE Series', examTag: 'JEE Main', targetYear: 2027 } })).attempt;
    assert.strictEqual(leaks(E.clientState(A.getAttemptById(at.id))), false);
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.jMB[0], numericalValue: String(Q.jMB[0]) }));     // +4
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.jMB[1], numericalValue: String(Q.jMB[1] + 1) })); // -1
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.jMB[2], numericalValue: `${Q.jMB[2]}.5` }));      // -1 (not an integer)
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.jMA[0], selectedOption: 'A', isMarkedForReview: true })); // +4
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.jMA[1], selectedOption: 'D' }));                  // -1
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.jMA[2], isMarkedForReview: true }));                      // 0 (marked, no answer)
    advance(181);
    assert.strictEqual((await E.saveAnswerV2(S, at.id, { questionId: Q.jPA[0], selectedOption: 'A' })).code, 'EXPIRED');
    const fin = await A.checkAndAutoFinalizeAttempt(at.id, S.studentId);
    assert.strictEqual(fin.status, 'COMPLETED'); assert.strictEqual(fin.submissionReason, 'TIMEOUT');
    assert.strictEqual(fin.result.finalScore, 4 - 1 - 1 + 4 - 1);
    offset = 0;
  });

  // ================================================================== E. VITEEE
  let vit;
  await t('E1 VITEEE: sequential sections 50/30/30/5/5 minutes, 100 MCQ, publishes with max 400', async () => {
    vit = ok(await P.createPaper({ seriesId: 3, title: 'VITEEE Mock 1', testType: 'FULL_MOCK', patternId: 9121 }, 'admin'));
    assert.deepStrictEqual(vit.sections.map((s) => [s.key, s.durationMinutes]), [['MAT', 50], ['PHY', 30], ['CHE', 30], ['APT', 5], ['ENG', 5]]);
    for (const [k, ids] of [['MAT', Q.vMAT], ['PHY', Q.vPHY], ['CHE', Q.vCHE], ['APT', Q.vAPT], ['ENG', Q.vENG]]) ok(await P.setSectionQuestions(vit.id, k, ids, null, 'admin'));
    vit = ok(await P.publishPaper(vit.id, 'admin'));
    assert.strictEqual(vit.published.maxMarks, 400); assert.strictEqual(vit.published.navigation.mode, 'SEQUENTIAL');
  });
  await t('E2 VITEEE attempt: section timer moves on at 50 min; marked-for-review without answer scores 0; +4/-1', async () => {
    const S = student(3);
    const at = ok(await E.startAttemptV2({ ...S, test: vit, series: { id: 3, title: 'VITEEE Series', examTag: 'VITEEE', targetYear: 2027 } })).attempt;
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.vMAT[0], selectedOption: 'A' }));                          // +4
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.vMAT[1], selectedOption: 'C', isMarkedForReview: true }));  // -1 (evaluated)
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.vMAT[2], isMarkedForReview: true }));                       // 0
    assert.strictEqual((await E.saveAnswerV2(S, at.id, { questionId: Q.vPHY[0], selectedOption: 'A' })).code, 'SECTION_LOCKED', 'Physics not open yet');
    advance(50.2);
    const r1 = await E.saveAnswerV2(S, at.id, { questionId: Q.vMAT[3], selectedOption: 'A' });
    assert.strictEqual(r1.code, 'SECTION_LOCKED'); assert.strictEqual(r1.state.currentSectionKey, 'PHY');
    ok(await E.saveAnswerV2(S, at.id, { questionId: Q.vPHY[0], selectedOption: 'A' }));                          // +4
    const fin = ok(await E.finishSectionV2(S, at.id, 'PHY')); assert.strictEqual(fin.next, 'CHE');
    const res = await A.submitTestAttempt({ attemptId: at.id, studentId: S.studentId, submissionReason: 'MANUAL' });
    assert.ok(res.success, res.error);
    assert.strictEqual(res.result.finalScore, 7); assert.strictEqual(res.result.maximumMarks, 400);
    offset = 0;
  });

  // ================================================================== F. Excel import (analysis only; writing is covered by the HTTP suite)
  const ctxB = () => IMP.buildContext('BITSAT', { patternId: 9101 });
  // Chapter Library identity is exam + subject + name: the fixture chapters become BITSAT library chapters, plus one JEE Main chapter.
  w('chapters.json', [...r('chapters.json').map((c) => ({ ...c, examKey: 'BITSAT' })), { id: 300, chapterName: 'Mathematics Basics', subjectId: 3, courseId: null, examKey: 'JEE_MAIN', isActive: true }]);
  await t('F1 template: one Questions sheet + Instructions; header = template columns (is_bonus only for BITSAT); example rows marked and refused; read back by the importer', () => {
    const c = ctxB();
    const cols = IMP.templateColumns(c);
    assert.deepStrictEqual(cols, [...IMP.BASE_COLUMNS, 'is_bonus']);
    assert.ok(!cols.includes('section') && !cols.includes('marks') && !cols.includes('negative_marks'));
    const sheets = IMP.readUploadSheets('t.xlsx', IMP.buildTemplateXlsx(cols, IMP.templateExamples(c), IMP.templateHelp(c)));
    assert.deepStrictEqual(sheets.map((x) => x.name), ['Questions'], 'Instructions sheet skipped');
    assert.deepStrictEqual(sheets[0].rows[0], cols);
    const back = IMP.analyse(sheets, c);
    assert.ok(back.validRows === 0 && back.errors.length > 0 && back.errors.every((e) => e.code === 'EXAMPLE_ROW' || back.errors.some((x) => x.row === e.row && x.code === 'EXAMPLE_ROW')), 'example rows refused until deleted');
    const j = IMP.buildContext('JEE_MAIN', {});
    assert.deepStrictEqual(IMP.templateColumns(j), IMP.BASE_COLUMNS.slice(), 'no is_bonus for JEE Main');
    assert.ok(IMP.buildTemplateCsv(IMP.templateColumns(j), []).startsWith('\ufeffexam,subject,chapter,topic,question'));
  });
  await t('F2 BITSAT workbook (Excel-style shared strings, multiple sheets): sheet name as subject, Unicode + LaTeX kept, images embedded, bonus tagging, counts per section', () => {
    const wb = xlsx([
      { name: 'Physics', rows: [H, mcqRow('BITSAT', '', 'Physics Basics', 'बल का मात्रक \\(F = ma\\)', { image_url: 'https://cdn.example.test/q1.png', solution_image_url: 'https://cdn.example.test/s1.png' }), mcqRow('BITSAT', '', 'Physics Basics', 'Second physics')] },
      { name: 'Logical Reasoning', rows: [H, mcqRow('BITSAT', '', 'LR & English Basics', 'Series 2, 4, 8, ?')] },
      { name: 'Bonus', rows: [H, mcqRow('BITSAT', 'Chemistry', 'Chemistry Basics', 'Bonus chem'), mcqRow('BITSAT', 'Logical Reasoning', 'LR & English Basics', 'Bonus LR')] },
      { name: 'Instructions', rows: [['ignored']] },
    ]);
    const a = IMP.analyse(IMP.readUploadSheets('b.xlsx', wb), ctxB());
    assert.deepStrictEqual(a.errors, []);
    assert.strictEqual(a.validRows, 5);
    assert.deepStrictEqual(a.rows.map((x) => x.sectionKey), ['PHY', 'PHY', 'LR', 'BONUS', 'BONUS']);
    assert.ok(a.rows[0].question.startsWith('बल का मात्रक \\(F = ma\\)') && a.rows[0].question.includes('<img src="https://cdn.example.test/q1.png"'));
    assert.ok(a.rows[0].explanation.includes('s1.png'));
    assert.strictEqual(a.bySection.find((g) => g.sectionKey === 'PHY').imported, 2);
    assert.strictEqual(a.bySection.find((g) => g.name === 'Bonus — Logical Reasoning').imported, 1);
    assert.strictEqual(a.fullMockReady, false);
    assert.strictEqual(a.batchId.length, 32);
    assert.strictEqual(IMP.analyse(IMP.readUploadSheets('b.xlsx', wb), ctxB()).batchId, a.batchId, 'batch id is deterministic');
  });
  await t('F3 validation errors: wrong exam, English bonus, other stream (Biology), new chapter/topic listed, topic without chapter, bad answer, duplicates in file, non-https image, marks columns ignored, retired section column', () => {
    const H2 = [...H, 'marks', 'negative_marks', 'section'];
    const wb = xlsx([{ name: 'Questions', rows: [H2,
      [...mcqRow('JEE Main', 'Physics', 'Physics Basics', 'Wrong exam'), '', '', ''],
      [...mcqRow('BITSAT', 'English Proficiency', 'LR & English Basics', 'English bonus', { is_bonus: 'YES' }), '', '', ''],
      [...mcqRow('BITSAT', 'Biology', 'Physics Basics', 'Bio row'), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', 'No Such Chapter', 'Chapter row'), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', '', 'Topic row', { topic: 'Nope' }), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', 'Physics Basics', 'Answer row', { correct_answer: 'E' }), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', 'Physics Basics', 'Dup row'), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', 'physics  BASICS', 'dup   ROW'), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', 'Physics Basics', 'Section row'), '', '', 'A'],
      [...mcqRow('BITSAT', 'Physics', 'Physics Basics', 'Image row', { image_url: 'http://insecure.test/a.png' }), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', 'Physics Basics', 'Marks row'), 5, -2, ''],
      [...mcqRow('BITSAT', 'LR & English', 'LR & English Basics', 'Ambiguous subject'), '', '', ''],
      [...mcqRow('BITSAT', 'Physics', 'Physics Basics', 'Bad bonus', { is_bonus: 'maybe' }), '', '', ''],
    ] }]);
    const a = IMP.analyse(IMP.readUploadSheets('e.xlsx', wb), ctxB());
    const msg = (row) => a.errors.filter((e) => e.row === row).map((e) => e.message).join(' | ');
    const code = (row) => a.errors.filter((e) => e.row === row).map((e) => e.code);
    assert.match(msg(2), /not BITSAT/);
    assert.match(msg(3), /bonus has no English Proficiency/); assert.ok(code(3).includes('INVALID_BONUS'));
    assert.match(msg(4), /other stream/);
    assert.strictEqual(msg(5), '', 'an unknown chapter is a NEW library chapter, not an error');
    assert.deepStrictEqual(a.newChapters.map((c) => c.name), ['No Such Chapter']);
    assert.ok(code(6).includes('TOPIC_WITHOUT_CHAPTER'));
    assert.ok(code(7).includes('INVALID_ANSWER'), msg(7));
    assert.match(msg(9), /Duplicate of .*row 8/); assert.ok(code(9).includes('DUPLICATE_IN_FILE'), 'case and whitespace do not hide a duplicate');
    assert.ok(code(10).includes('RETIRED_COLUMN'));
    assert.match(msg(11), /https/);
    assert.strictEqual(msg(12), '', 'marks values do not fail the row'); assert.ok(a.warnings.some((x) => x.row === 12 && /ignored/.test(x.message)));
    assert.match(msg(13), /covers several BITSAT subjects/);
    assert.ok(code(14).includes('INVALID_BONUS'));
    assert.strictEqual(a.validRows, 3); assert.strictEqual(a.duplicateRows, 1);
    const rep = IMP.errorReportCsv(a); assert.ok(rep.includes('ERROR') && rep.includes('WARNING'));
  });
  await t('F4 JEE Main: Section A / B derived from type (MCQ → A, NUMERICAL → B), never typed; non-integer numerical refused; is_bonus refused; VITEEE rejects numerical', () => {
    const j = IMP.buildContext('JEE_MAIN', { patternId: 9111 });
    const wb = xlsx([{ name: 'Mathematics', rows: [H,
      mcqRow('JEE Main', '', 'Mathematics Basics', 'jee mcq'),
      row({ exam: 'JEE Main', chapter: 'Mathematics Basics', question: 'jee num', question_type: 'NUMERICAL', correct_answer: 12 }),
      row({ exam: 'JEE Main', chapter: 'Mathematics Basics', question: 'jee num 2', question_type: 'Numerical', correct_answer: '2.5' }),
      row({ exam: 'JEE Main', question: 'jee num 3', question_type: 'NUMERICAL', correct_answer: '7', is_bonus: 'YES' }),
      row({ exam: 'JEE Main', question: 'jee msq', question_type: 'MSQ', option_a: 'p', option_b: 'q', option_c: 'r', option_d: 's', correct_answer: 'A,B' }),
    ] }]);
    const a = IMP.analyse(IMP.readUploadSheets('j.xlsx', wb), j);
    assert.deepStrictEqual(a.rows.map((x) => x.sectionKey), ['MAT_A', 'MAT_B']);
    assert.ok(a.errors.some((e) => e.row === 4 && /whole numbers/.test(e.message)));
    assert.ok(a.errors.some((e) => e.row === 5 && e.code === 'INVALID_BONUS'), 'JEE Main has no bonus questions');
    assert.ok(a.errors.some((e) => e.row === 6 && e.code === 'UNSUPPORTED_TYPE'), 'MSQ is not in the JEE Main configuration');
    assert.strictEqual(a.rows[0].chapterId, 300, 'the JEE Main chapter, not the BITSAT one with the same name'); assert.strictEqual(a.withoutChapter, 0);
    const v = IMP.buildContext('VITEEE', { patternId: 9121 });
    const b = IMP.analyse([{ name: 'CSV', rows: [H, row({ exam: 'VITEEE', subject: 'Physics', chapter: 'Physics Basics', question: 'v num', question_type: 'NUMERICAL', correct_answer: '3' })] }], v);
    assert.ok(b.errors.some((e) => e.code === 'UNSUPPORTED_TYPE' && /not used by the VITEEE configuration/.test(e.message)), JSON.stringify(b.errors));
  });
  await t('F5 file safety: not a workbook, oversized, too many rows, CSV with BOM, missing columns', () => {
    assert.throws(() => IMP.readUploadSheets('x.xlsx', Buffer.from('not a zip at all')), /not a valid/);
    assert.throws(() => IMP.readUploadSheets('x.xls', Buffer.from('a')), /\.xlsx or \.csv/);
    assert.throws(() => IMP.readUploadSheets('x.csv', Buffer.alloc(IMP.MAX_FILE_BYTES + 1, 65)), /larger than/);
    const big = [H, ...Array.from({ length: IMP.MAX_ROWS + 60 }, (_, i) => mcqRow('BITSAT', 'Physics', 'Physics Basics', `r${i}`))];
    assert.throws(() => IMP.readUploadSheets('big.xlsx', xlsx([{ name: 'Physics', rows: big }])), /At most/);
    const csv = '\ufeff' + H.join(',') + '\r\n' + mcqRow('BITSAT', 'Physics', 'Physics Basics', 'csv row').join(',') + '\r\n';
    const a = IMP.analyse(IMP.readUploadSheets('c.csv', Buffer.from(csv, 'utf8')), ctxB());
    assert.deepStrictEqual(a.errors, []); assert.strictEqual(a.validRows, 1);
    const m = IMP.analyse([{ name: 'CSV', rows: [['exam', 'question']] }], ctxB());
    assert.match(m.errors[0].message, /Missing required column/);
  });
  await t('F6 a complete BITSAT file is recognised as a full mock (130 main + 12 bonus with the right distribution)', () => {
    const rows = [H];
    const add = (subject, chapter, n, extra = {}) => { for (let i = 0; i < n; i++) rows.push(mcqRow('BITSAT', subject, chapter, `${subject} ${extra.is_bonus ? 'bonus' : 'main'} ${i}`, extra)); };
    add('Physics', 'Physics Basics', 30); add('Chemistry', 'Chemistry Basics', 30); add('English Proficiency', 'LR & English Basics', 10); add('Logical Reasoning', 'LR & English Basics', 20); add('Mathematics', 'Mathematics Basics', 40);
    for (const [s, c] of [['Physics', 'Physics Basics'], ['Chemistry', 'Chemistry Basics'], ['Mathematics', 'Mathematics Basics'], ['Logical Reasoning', 'LR & English Basics']]) add(s, c, 3, { is_bonus: 'YES' });
    const a = IMP.analyse([{ name: 'Questions', rows }], ctxB());
    assert.deepStrictEqual(a.errors, []); assert.strictEqual(a.validRows, 142); assert.strictEqual(a.fullMockReady, true);
  });

  // ================================================================== R. regression
  await t('R1 historical attempt keeps its frozen configuration; COMEDK series and data untouched', () => {
    const done = r('test-attempts.json').filter((x) => x.status === 'COMPLETED');
    assert.ok(done.length >= 3);
    for (const x of done) assert.ok(x.v2.snapshot.pattern && [9101, 9111, 9121].includes(x.v2.snapshot.pattern.id));
    assert.ok(r('test-series.json').some((s) => s.examTag === 'COMEDK'), 'COMEDK series never deleted');
    assert.strictEqual(fs.existsSync(path.join(DATA, 'exam-categories.json')), false, 'built-in categories need no stored file');
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.writeFileSync(path.join(__dirname, 'test-ts-final-offline-results.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, results }, null, 2));
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* temp */ }
  process.exit(fail ? 1 : 0);
})();
