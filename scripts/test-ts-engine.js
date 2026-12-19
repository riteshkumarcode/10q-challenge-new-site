#!/usr/bin/env node
// Test Series platform — library + test builder + engine v2 + analytics + PDF, against the REAL
// modules in a throw-away DATA_STORE_DIR (never the repository data). The clock is controlled by
// shifting Date.now so timer cases are exact.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-ts-engine-'));
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.DATA_STORE_DIR = ROOT;
process.env.NODE_ENV = 'test';

let offset = 0;
const realNow = Date.now;
Date.now = () => realNow() + offset;
const advance = (min) => { offset += min * 60_000; };

const w = (f, rows) => fs.writeFileSync(path.join(DATA, f), JSON.stringify(rows, null, 2));
const T = new Date().toISOString();
w('subjects.json', [{ id: 1, subjectName: 'Physics', isActive: true }, { id: 2, subjectName: 'Chemistry', isActive: true }]);
w('chapters.json', [{ id: 11, chapterName: 'Kinematics', subjectId: 1, courseId: 1 }, { id: 21, chapterName: 'Atomic Structure', subjectId: 2, courseId: 1 }]);
w('topics.json', [{ id: 111, topicName: 'Projectile', chapterId: 11 }, { id: 211, topicName: 'Bohr model', chapterId: 21 }]);
const q = (id, subjectId, chapterId, topicId, type, extra = {}) => ({ id, questionType: type, subjectId, chapterId, topicId, questionContent: `<p>Question ${id}</p>`, optionA: 'a', optionB: 'b', optionC: 'c', optionD: 'd', difficulty: 'Medium', isActive: true, explanation: `Because ${id}`, createdAt: T, updatedAt: T, ...extra });
w('questions.json', [
  q(1, 1, 11, 111, 'objective', { correctOption: 'A' }),
  q(2, 1, 11, 111, 'objective', { correctOption: 'B' }),
  q(3, 1, 11, 111, 'numerical', { rangeFrom: 5, rangeTo: 5 }),
  q(4, 2, 21, 211, 'objective', { correctOption: 'C' }),
  q(5, 2, 21, 211, 'objective', { correctOption: 'D' }),
  q(6, 1, 11, 111, 'objective', { correctOption: 'A' }), // bonus
  q(7, 2, 21, 211, 'objective', { correctOption: 'B' }), // bonus
  q(8, 1, 11, 111, 'objective', { correctOption: 'A', isActive: false }),
]);
w('test-series.json', [{ id: 1, title: 'Series One', examTag: 'BITSAT', targetYear: 2027, description: '', durationMinutes: 60, totalQuestions: 0, totalMarks: 0, price: 0, status: 'Published', version: 1, questionIds: [], createdAt: T, updatedAt: T }]);
w('test-attempts.json', []);
w('courses.json', [{ id: 1, title: 'Course', slug: 'c', isActive: true }]);

require('./lib/ts-require');
const L = require('../frontend/lib/testseries/library.ts');
const P = require('../frontend/lib/testseries/papers.ts');
const E = require('../frontend/lib/testseries/engine.ts');
const A = require('../frontend/lib/db/test-attempts.ts');
const AN = require('../frontend/lib/testseries/analytics.ts');
const PDF = require('../frontend/lib/testseries/report-pdf.ts');

let pass = 0, fail = 0;
const results = [];
async function t(name, fn) {
  try { await fn(); pass++; console.log(`PASS ${name}`); results.push({ name, ok: true }); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); results.push({ name, ok: false, error: e.message }); }
}
const ok = (r) => { if (!r.ok) throw new Error(`${r.status} ${r.code || ''} ${r.error}`); return r.value; };

(async () => {
  let mcq, bonusScheme, free, seq;
  const student = { studentId: 501, studentName: 'Test Student', studentEmail: 'student@example.test' };
  const series = { id: 1, title: 'Series One', examTag: 'BITSAT', targetYear: 2027 };

  await t('E1 Schemes: create, duplicate name refused, rule deletion blocked once used', async () => {
    mcq = ok(await L.createScheme({ name: 'MCQ +4/-1 Num +4/0', rules: [{ questionType: 'objective', correct: 4, incorrect: -1, unanswered: 0 }, { questionType: 'numerical', correct: 4, incorrect: 0, unanswered: 0 }] }, 'admin'));
    bonusScheme = ok(await L.createScheme({ name: 'Bonus +3/-1', rules: [{ questionType: 'any', correct: 3, incorrect: -1, unanswered: 0 }] }, 'admin'));
    const dup = await L.createScheme({ name: 'mcq +4/-1 num +4/0', rules: [{ questionType: 'any', correct: 1, incorrect: 0, unanswered: 0 }] }, 'admin');
    assert.strictEqual(dup.status, 409);
    const bad = await L.createScheme({ name: 'Bad', rules: [{ questionType: 'objective', correct: 4, incorrect: 2, unanswered: 0 }] }, 'admin');
    assert.strictEqual(bad.status, 400);
  });

  await t('E2 Pattern: draft saved, publish refused until verified, published pattern immutable, new version', async () => {
    const pat = ok(await L.createPattern({ name: 'Mini BITSAT', examId: 1, durationMinutes: 60, defaultMarkingSchemeId: mcq.id, sections: [{ key: 'PHY', name: 'Physics', questionCount: 3, questionTypes: ['objective', 'numerical'] }, { key: 'CHE', name: 'Chemistry', questionCount: 2, questionTypes: ['objective'] }], bonus: { enabled: true, questionCount: 2, distribution: [{ label: 'Physics', count: 1 }, { label: 'Chemistry', count: 1 }], markingSchemeId: bonusScheme.id } }, 'admin'));
    const p1 = await L.publishPattern(pat.id, 'admin');
    assert.strictEqual(p1.status, 400); assert.ok(/brochure/.test(p1.error));
    ok(await L.updatePattern(pat.id, { ...pat, verification: { status: 'VERIFIED', source: 'test fixture' } }, null, 'admin'));
    const pub = ok(await L.publishPattern(pat.id, 'admin'));
    assert.strictEqual(pub.status, 'Published');
    const edit = await L.updatePattern(pat.id, { ...pub, durationMinutes: 90 }, null, 'admin');
    assert.strictEqual(edit.status, 409);
    const v2 = ok(await L.newPatternVersion(pat.id, 'admin'));
    assert.strictEqual(v2.version, 2); assert.strictEqual(v2.status, 'Draft'); assert.strictEqual(v2.patternKey, pub.patternKey);
    assert.strictEqual(v2.verification.status, 'UNVERIFIED');
    L._pat = pub;
  });

  await t('E3 Test from pattern: sections + bonus copied; wrong type refused; inactive refused; publish validation; snapshot', async () => {
    free = ok(await P.createPaper({ seriesId: 1, title: 'Mock 1', testType: 'FULL_MOCK', patternId: L._pat.id }, 'admin'));
    assert.deepStrictEqual(free.sections.map((s) => s.key), ['PHY', 'CHE', 'BONUS']);
    assert.ok(free.id > 1, 'new test id is above every series id');
    const wrongType = await P.setSectionQuestions(free.id, 'CHE', [3], free.version, 'admin');
    assert.strictEqual(wrongType.status, 400);
    const inactive = await P.setSectionQuestions(free.id, 'PHY', [8], null, 'admin');
    assert.strictEqual(inactive.status, 400);
    let cur = ok(await P.setSectionQuestions(free.id, 'PHY', [1, 2, 3], null, 'admin'));
    const early = await P.publishPaper(free.id, 'admin');
    assert.strictEqual(early.status, 400, 'full mock with missing questions cannot publish');
    cur = ok(await P.setSectionQuestions(free.id, 'CHE', [4, 5], null, 'admin'));
    const dupe = await P.setSectionQuestions(free.id, 'BONUS', [5, 6], null, 'admin');
    assert.strictEqual(dupe.status, 409, 'a question cannot be in two sections');
    ok(await P.setSectionQuestions(free.id, 'BONUS', [6, 7], null, 'admin'));
    const stale = await P.updatePaper(free.id, { ...cur, title: 'x' }, 1, 'admin');
    assert.strictEqual(stale.status, 409, 'version conflict detected');
    free = ok(await P.publishPaper(free.id, 'admin'));
    assert.strictEqual(free.published.version, 1);
    assert.strictEqual(free.published.maxMarks, 20); // 5 x 4
    assert.ok(free.published.schemes[String(mcq.id)] && free.published.schemes[String(bonusScheme.id)], 'schemes frozen in snapshot');
  });

  let att;
  await t('E4 Start: idempotent; questions snapshotted; inactive excluded; no answer keys in client state', async () => {
    const r1 = ok(await E.startAttemptV2({ ...student, test: free, series }));
    const r2 = ok(await E.startAttemptV2({ ...student, test: free, series }));
    assert.strictEqual(r1.attempt.id, r2.attempt.id); assert.ok(r2.isExisting);
    att = r1.attempt;
    assert.strictEqual(att.totalQuestions, 5);
    const st = E.clientState(att);
    assert.strictEqual(JSON.stringify(st).includes('correctOption'), false);
    assert.strictEqual(st.bonus.canUnlock, false);
  });

  await t('E5 Scheme edited after publish never changes the attempt snapshot', async () => {
    ok(await L.updateScheme(mcq.id, { ...mcq, rules: [{ questionType: 'objective', correct: 10, incorrect: -5, unanswered: 0 }, { questionType: 'numerical', correct: 10, incorrect: 0, unanswered: 0 }] }, null, 'admin'));
    const fresh = A.getAttemptById(att.id);
    assert.strictEqual(fresh.v2.snapshot.schemes[String(mcq.id)].rules[0].correct, 4);
  });

  const S = { studentId: 501 };
  await t('E6 Answers: bad shape refused; bonus locked; cross-student refused; answer changes counted', async () => {
    assert.strictEqual((await E.saveAnswerV2(S, att.id, { questionId: 1, selectedOption: 'E' })).status, 400);
    assert.strictEqual((await E.saveAnswerV2(S, att.id, { questionId: 3, numericalValue: '1e3' })).status, 400);
    assert.strictEqual((await E.saveAnswerV2(S, att.id, { questionId: 6, selectedOption: 'A' })).code, 'BONUS_LOCKED');
    assert.strictEqual((await E.saveAnswerV2({ studentId: 999 }, att.id, { questionId: 1, selectedOption: 'A' })).status, 403);
    assert.strictEqual((await E.saveAnswerV2(S, att.id, { questionId: 99, selectedOption: 'A' })).status, 404);
    await E.navigateV2(S, att.id, 1); advance(1);
    ok(await E.saveAnswerV2(S, att.id, { questionId: 1, selectedOption: 'B' }));
    ok(await E.saveAnswerV2(S, att.id, { questionId: 1, selectedOption: 'A' })); // change
    await E.navigateV2(S, att.id, 2); advance(2);
    ok(await E.saveAnswerV2(S, att.id, { questionId: 2, selectedOption: 'C', isMarkedForReview: true })); // wrong
    await E.navigateV2(S, att.id, 3); advance(0.5);
    ok(await E.saveAnswerV2(S, att.id, { questionId: 3, numericalValue: '5' }));
    await E.navigateV2(S, att.id, 4); advance(0.5);
    ok(await E.saveAnswerV2(S, att.id, { questionId: 4, selectedOption: 'C' }));
    const a = A.getAttemptById(att.id);
    assert.strictEqual(a.v2.activity['1'].answerChanges, 1);
    assert.strictEqual(Math.round(a.v2.activity['1'].timeMs / 1000), 60, 'server-measured time on Q1 = 60 s');
    assert.strictEqual(Math.round(a.v2.activity['2'].timeMs / 1000), 120);
  });

  await t('E7 Bonus unlock refused until all main answered; then main locked, bonus answerable', async () => {
    const r = await E.unlockBonusV2(S, att.id);
    assert.strictEqual(r.code, 'BONUS_CONDITION'); assert.ok(/4 of 5/.test(r.error));
    await E.navigateV2(S, att.id, 5);
    ok(await E.saveAnswerV2(S, att.id, { questionId: 5, selectedOption: 'A' })); // wrong
    ok(await E.unlockBonusV2(S, att.id));
    assert.strictEqual((await E.saveAnswerV2(S, att.id, { questionId: 5, selectedOption: 'D' })).code, 'MAIN_LOCKED');
    ok(await E.saveAnswerV2(S, att.id, { questionId: 6, selectedOption: 'A' })); // bonus +3
    ok(await E.saveAnswerV2(S, att.id, { questionId: 7, selectedOption: 'C' })); // bonus -1
  });

  await t('E8 Submit: score from frozen snapshot = 4-1+4+4-1 = 10 main, bonus 3-1 = 2, total 12; idempotent', async () => {
    const r = await A.submitTestAttempt({ attemptId: att.id, studentId: 501, submissionReason: 'MANUAL' });
    assert.ok(r.success, r.error);
    assert.strictEqual(r.result.finalScore, 12);
    assert.strictEqual(r.result.maximumMarks, 20);
    assert.strictEqual(r.result.v2.mainScore, 10); assert.strictEqual(r.result.v2.bonusScore, 2);
    assert.strictEqual(r.result.evaluatorVersion, '2.0.0');
    const again = await A.submitTestAttempt({ attemptId: att.id, studentId: 501, submissionReason: 'MANUAL' });
    assert.ok(again.isExisting); assert.strictEqual(again.result.finalScore, 12);
    assert.strictEqual((await E.saveAnswerV2(S, att.id, { questionId: 1, selectedOption: 'B' })).code, 'NOT_IN_PROGRESS', 'submitted answers cannot change');
    const other = await A.submitTestAttempt({ attemptId: att.id, studentId: 777 });
    assert.strictEqual(other.status, 403);
  });

  await t('E9 Sequential sections with timers: auto-advance at deadline, completed section locked, early finish', async () => {
    seq = ok(await P.createPaper({ seriesId: 1, title: 'Sectional', testType: 'CUSTOM', durationMinutes: 30, defaultMarkingSchemeId: bonusScheme.id, navigation: { mode: 'SEQUENTIAL', allowSectionSwitch: false, allowReturnToCompletedSections: false, allowEarlySectionSubmit: true }, sections: [{ key: 'A', name: 'Part A', durationMinutes: 10, questionIds: [1, 2] }, { key: 'B', name: 'Part B', durationMinutes: 10, questionIds: [4] }, { key: 'C', name: 'Part C', durationMinutes: 10, questionIds: [5] }] }, 'admin'));
    seq = ok(await P.publishPaper(seq.id, 'admin'));
    const a = ok(await E.startAttemptV2({ ...student, test: seq, series })).attempt;
    assert.strictEqual((await E.saveAnswerV2(S, a.id, { questionId: 4, selectedOption: 'C' })).code, 'SECTION_LOCKED', 'future section not answerable');
    ok(await E.saveAnswerV2(S, a.id, { questionId: 1, selectedOption: 'A' }));
    advance(10.5); // Part A deadline passes
    const r = await E.saveAnswerV2(S, a.id, { questionId: 2, selectedOption: 'B' });
    assert.strictEqual(r.code, 'SECTION_LOCKED', 'Part A closed at its deadline');
    assert.strictEqual(r.state.currentSectionKey, 'B');
    const rem = r.state.sections.find((s) => s.key === 'B').remainingSeconds;
    assert.ok(rem >= 568 && rem <= 570, `Part B started at Part A deadline (10 min) -> 9.5 min left, got ${rem}s`);
    assert.strictEqual((await E.navigateV2(S, a.id, 1)).code, 'SECTION_COMPLETED');
    ok(await E.saveAnswerV2(S, a.id, { questionId: 4, selectedOption: 'C' }));
    const fin = ok(await E.finishSectionV2(S, a.id, 'B'));
    assert.strictEqual(fin.next, 'C');
    assert.strictEqual((await E.saveAnswerV2(S, a.id, { questionId: 4, selectedOption: 'D' })).code, 'SECTION_LOCKED');
    advance(31); // overall expiry
    assert.strictEqual((await E.saveAnswerV2(S, a.id, { questionId: 5, selectedOption: 'D' })).code, 'EXPIRED');
    const fresh = await A.checkAndAutoFinalizeAttempt(a.id, 501);
    assert.strictEqual(fresh.status, 'COMPLETED'); assert.strictEqual(fresh.submissionReason, 'TIMEOUT');
    assert.strictEqual(fresh.result.finalScore, 6, '+3 (Q1) +3 (Q4) = 6; Q2 never answered; Q5 not answered');
  });

  await t('E10 Attempt limit enforced; unpublished test cannot start', async () => {
    ok(await P.updatePaper(seq.id, { ...P.getPaper(seq.id), attemptLimit: 1 }, null, 'admin'));
    const lim = ok(await P.publishPaper(seq.id, 'admin'));
    const limR = await E.startAttemptV2({ ...student, test: lim, series });
    assert.strictEqual(limR.code, 'ATTEMPT_LIMIT', JSON.stringify(limR).slice(0, 300));
    const draft = ok(await P.createPaper({ seriesId: 1, title: 'Draft', durationMinutes: 10, defaultMarkingSchemeId: mcq.id }, 'admin'));
    assert.strictEqual((await E.startAttemptV2({ ...student, test: draft, series })).code, 'NOT_PUBLISHED');
  });

  await t('E11 Manual submit blocked before minimum time; allowed after', async () => {
    let p = ok(await P.createPaper({ seriesId: 1, title: 'Min time', durationMinutes: 20, defaultMarkingSchemeId: mcq.id, submission: { allowEarlySubmit: true, minMinutesBeforeSubmit: 5 }, sections: [{ key: 'M', name: 'M', questionIds: [1] }] }, 'admin'));
    p = ok(await P.publishPaper(p.id, 'admin'));
    const a = ok(await E.startAttemptV2({ ...student, studentId: 502, test: p, series })).attempt;
    const r = await A.submitTestAttempt({ attemptId: a.id, studentId: 502 });
    assert.strictEqual(r.status, 403);
    advance(6);
    assert.ok((await A.submitTestAttempt({ attemptId: a.id, studentId: 502 })).success);
  });

  let report;
  await t('E12 Analytics: counts, accuracy, attempt rate, topic mastery, marks lost — hand-checked', async () => {
    const a = A.getAttemptById(att.id);
    report = AN.buildReport(a, { showSolutions: true });
    const qk = report.quick;
    // main+bonus counted: Q1 C, Q2 I, Q3 C, Q4 C, Q5 I, Q6 C, Q7 I => correct 4, incorrect 3, attempted 7
    assert.strictEqual(qk.correct, 4); assert.strictEqual(qk.incorrect, 3); assert.strictEqual(qk.attempted, 7);
    assert.strictEqual(qk.accuracy, 57.14); // 4/7
    assert.strictEqual(qk.attemptRate, 100);
    assert.strictEqual(qk.marksLost, 3); // -1 -1 -1
    assert.strictEqual(qk.notVisited, 0, 'answered questions are never counted as not visited');
    const topic = report.topics.find((x) => x.name === 'Projectile'); // Q1 +4, Q2 -1, Q3 +4, Q6 +3 = 10 of 15
    assert.strictEqual(topic.marks, 10); assert.strictEqual(topic.maxMarks, 15); assert.strictEqual(topic.mastery, 66.67); assert.strictEqual(topic.class, 'AVERAGE');
    const bohr = report.topics.find((x) => x.name === 'Bohr model'); // Q4 +4, Q5 -1, Q7 -1 = 2 of 11
    assert.strictEqual(bohr.marks, 2); assert.strictEqual(bohr.mastery, 18.18); assert.strictEqual(bohr.class, 'CRITICAL');
    assert.strictEqual(report.questions.find((x) => x.questionId === 1).timeSec, 60);
    assert.strictEqual(report.review.length, 1, 'Q2 marked for review');
  });

  await t('E13 PDF: valid structure, page numbers, no unescaped parentheses breakage', async () => {
    const buf = PDF.renderReportPdf(report);
    const s = buf.toString('latin1');
    assert.ok(s.startsWith('%PDF-1.4')); assert.ok(s.trimEnd().endsWith('%%EOF'));
    const pages = (s.match(/\/Type \/Page /g) || []).length;
    assert.ok(pages >= 5, `pages ${pages}`);
    assert.ok(s.includes(`Page ${pages} of ${pages}`));
    fs.writeFileSync(path.join(ROOT, 'sample-report.pdf'), buf);
    console.log(`     sample PDF: ${path.join(ROOT, 'sample-report.pdf')} (${pages} pages, ${buf.length} bytes)`);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.writeFileSync(path.join(ROOT, 'results.json'), JSON.stringify(results, null, 2));
  process.exit(fail ? 1 : 0);
})();
