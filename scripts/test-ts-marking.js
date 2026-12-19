#!/usr/bin/env node
// Test Series platform — marking engine (pure). Every expected value is calculated by hand in the comment.
require('./lib/ts-require');
const assert = require('assert');
const M = require('../frontend/lib/testseries/marking.ts');
const S = require('../frontend/lib/testseries/score.ts');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`PASS ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); } };

const rule = (o) => ({ id: 'r', questionType: 'any', correct: 4, incorrect: -1, unanswered: 0, ...o });
const mcq = { id: 1, questionType: 'objective', correctOption: 'B' };
const num = { id: 2, questionType: 'numerical', rangeFrom: 9.8, rangeTo: 9.8, tolerance: null };
const multi = { id: 3, questionType: 'multiple', correctOptions: ['A', 'C', 'D'] };

t('M1 MCQ +4/-1/0: correct=+4, wrong=-1, blank=0', () => {
  const r = rule({ questionType: 'objective' });
  assert.deepStrictEqual(M.evaluateQuestion(mcq, { selectedOption: 'B' }, r), { status: 'CORRECT', marks: 4 });
  assert.deepStrictEqual(M.evaluateQuestion(mcq, { selectedOption: 'a' }, r), { status: 'INCORRECT', marks: -1 });
  assert.deepStrictEqual(M.evaluateQuestion(mcq, { selectedOption: '' }, r), { status: 'UNATTEMPTED', marks: 0 });
  assert.deepStrictEqual(M.evaluateQuestion(mcq, null, r), { status: 'UNATTEMPTED', marks: 0 });
});

t('M2 Numerical +4/0/0 (JEE numerical): 9.8 correct=+4, 9.7 wrong=0', () => {
  const r = rule({ questionType: 'numerical', incorrect: 0 });
  assert.deepStrictEqual(M.evaluateQuestion(num, { numericalValue: '9.8' }, r), { status: 'CORRECT', marks: 4 });
  assert.deepStrictEqual(M.evaluateQuestion(num, { numericalValue: '9.7' }, r), { status: 'INCORRECT', marks: 0 });
  assert.deepStrictEqual(M.evaluateQuestion(num, { numericalValue: '  ' }, r), { status: 'UNATTEMPTED', marks: 0 });
  assert.deepStrictEqual(M.evaluateQuestion(num, { numericalValue: '1e1' }, r).status, 'INCORRECT', 'exponent notation refused');
});

t('M3 Absolute tolerance 0.05: 9.84 in [9.75,9.85] correct; 9.86 wrong', () => {
  const r = rule({ questionType: 'numerical', incorrect: 0, numerical: { tolerance: 0.05, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'NONE', integerOnly: false } });
  assert.strictEqual(M.evaluateQuestion(num, { numericalValue: '9.84' }, r).status, 'CORRECT');
  assert.strictEqual(M.evaluateQuestion(num, { numericalValue: '9.86' }, r).status, 'INCORRECT');
});

t('M4 Percent tolerance 1% of 9.8 = 0.098: 9.89 correct, 9.9 wrong', () => {
  const r = rule({ questionType: 'numerical', numerical: { tolerance: 1, toleranceMode: 'PERCENT', precision: null, rounding: 'NONE', integerOnly: false } });
  assert.strictEqual(M.evaluateQuestion(num, { numericalValue: '9.89' }, r).status, 'CORRECT');
  assert.strictEqual(M.evaluateQuestion(num, { numericalValue: '9.9' }, r).status, 'INCORRECT');
});

t('M5 Question tolerance (0.2) wins over rule tolerance (0): 9.95 correct', () => {
  const r = rule({ questionType: 'numerical' });
  assert.strictEqual(M.evaluateQuestion({ ...num, tolerance: 0.2 }, { numericalValue: '9.95' }, r).status, 'CORRECT');
});

t('M6 Precision 1 dp: ROUND 9.76->9.8 correct; TRUNCATE 9.79->9.7 wrong', () => {
  const round = rule({ questionType: 'numerical', numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: 1, rounding: 'ROUND', integerOnly: false } });
  const trunc = rule({ questionType: 'numerical', numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: 1, rounding: 'TRUNCATE', integerOnly: false } });
  assert.strictEqual(M.evaluateQuestion(num, { numericalValue: '9.76' }, round).status, 'CORRECT');
  assert.strictEqual(M.evaluateQuestion(num, { numericalValue: '9.79' }, trunc).status, 'INCORRECT');
  assert.strictEqual(M.evaluateQuestion(num, { numericalValue: '9.81' }, trunc).status, 'CORRECT');
});

t('M7 Integer only: 12 correct, 12.0 accepted as integer, 12.5 wrong', () => {
  const q = { id: 9, questionType: 'numerical', rangeFrom: 12, rangeTo: 12 };
  const r = rule({ questionType: 'numerical', numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'NONE', integerOnly: true } });
  assert.strictEqual(M.evaluateQuestion(q, { numericalValue: '12' }, r).status, 'CORRECT');
  assert.strictEqual(M.evaluateQuestion(q, { numericalValue: '12.0' }, r).status, 'CORRECT');
  assert.strictEqual(M.evaluateQuestion(q, { numericalValue: '12.5' }, r).status, 'INCORRECT');
});

t('M8 Range answer [2,3]: 2.5 correct, 3.01 wrong', () => {
  const q = { id: 10, questionType: 'numerical', rangeFrom: 2, rangeTo: 3 };
  assert.strictEqual(M.evaluateQuestion(q, { numericalValue: '2.5' }, rule({})).status, 'CORRECT');
  assert.strictEqual(M.evaluateQuestion(q, { numericalValue: '3.01' }, rule({})).status, 'INCORRECT');
});

t('M9 Multiple correct {A,C,D}, partial +1/option, +4/-2: ACD=+4, AC=+2 partial, AB=-2, A=+1', () => {
  const r = rule({ questionType: 'multiple', incorrect: -2, partial: { mode: 'PER_CORRECT_OPTION', marksPerOption: 1 } });
  assert.deepStrictEqual(M.evaluateQuestion(multi, { selectedOptions: ['D', 'A', 'C'] }, r), { status: 'CORRECT', marks: 4 });
  assert.deepStrictEqual(M.evaluateQuestion(multi, { selectedOptions: ['A', 'C'] }, r), { status: 'PARTIAL', marks: 2 });
  assert.deepStrictEqual(M.evaluateQuestion(multi, { selectedOptions: ['A', 'B'] }, r), { status: 'INCORRECT', marks: -2 });
  assert.deepStrictEqual(M.evaluateQuestion(multi, { selectedOptions: ['A'] }, r), { status: 'PARTIAL', marks: 1 });
  assert.deepStrictEqual(M.evaluateQuestion(multi, { selectedOptions: [] }, r), { status: 'UNATTEMPTED', marks: 0 });
});

t('M10 Multiple correct without partial: AC (subset) = incorrect -2', () => {
  const r = rule({ questionType: 'multiple', incorrect: -2 });
  assert.deepStrictEqual(M.evaluateQuestion(multi, { selectedOptions: ['A', 'C'] }, r), { status: 'INCORRECT', marks: -2 });
});

t('M11 Validation catches conflicting and invalid rules', () => {
  const errs = M.validateScheme({ name: 'x', rules: [rule({ questionType: 'objective' }), rule({ questionType: 'objective', incorrect: 1 })], caps: { sectionMax: null, overallMax: 0, minimumTotal: null } });
  assert.ok(errs.some((e) => /conflict/.test(e)), 'duplicate type conflict');
  assert.ok(errs.some((e) => /0 or negative/.test(e)), 'positive penalty refused');
  assert.ok(errs.some((e) => /overallMax/.test(e)), 'zero cap refused');
  assert.deepStrictEqual(M.validateScheme({ name: 'ok', rules: [rule({})], caps: { sectionMax: null, overallMax: null, minimumTotal: 0 } }), []);
  assert.ok(M.validateScheme({ name: 'p', rules: [rule({ questionType: 'objective', partial: { mode: 'PER_CORRECT_OPTION', marksPerOption: 1 } })], caps: {} }).some((e) => /only to multiple/.test(e)));
  assert.ok(M.validateScheme({ name: 'n', rules: [rule({ questionType: 'numerical', numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'ROUND', integerOnly: false } })], caps: {} }).some((e) => /precision/.test(e)));
});

// ---------------------------------------------------------------- whole-attempt scoring
const scheme = (id, rules, caps = {}) => ({ id, name: `S${id}`, status: 'Active', rules, caps: { sectionMax: null, overallMax: null, minimumTotal: null, ...caps }, version: 1, createdAt: '', updatedAt: '' });
const JEE_MCQ = scheme(1, [{ id: 'a', questionType: 'objective', correct: 4, incorrect: -1, unanswered: 0 }, { id: 'b', questionType: 'numerical', correct: 4, incorrect: 0, unanswered: 0 }]);
const BONUS = scheme(2, [{ id: 'c', questionType: 'any', correct: 3, incorrect: -1, unanswered: 0 }]);
const snap = (over = {}) => ({
  version: 1, publishedAt: '', publishedBy: '', durationMinutes: 180,
  sections: [
    { key: 'PHY', name: 'Physics', subjectId: 1, durationMinutes: null, markingSchemeId: null, questionIds: [101, 102, 103] },
    { key: 'CHE', name: 'Chemistry', subjectId: 2, durationMinutes: null, markingSchemeId: null, questionIds: [201, 202] },
    { key: 'BONUS', name: 'Bonus', subjectId: null, durationMinutes: null, markingSchemeId: null, isBonus: true, questionIds: [301, 302] },
  ],
  navigation: { mode: 'FREE', allowSectionSwitch: true, allowReturnToCompletedSections: true, allowEarlySectionSubmit: true },
  bonus: { enabled: true, questionCount: 2, distribution: [], unlockRule: 'ALL_MAIN_ANSWERED', locksMainAnswers: true, canReturnToMain: true, separateTimer: false, durationMinutes: null, markingSchemeId: 2, maxBonusScore: null },
  submission: { allowEarlySubmit: true, minMinutesBeforeSubmit: 0 },
  schemes: { 1: JEE_MCQ, 2: BONUS }, defaultSchemeKey: '1', questionOverrides: {}, pattern: null, maxMarks: 0, ...over,
});
const Q = new Map([
  [101, { id: 101, questionType: 'objective', correctOption: 'A' }],
  [102, { id: 102, questionType: 'objective', correctOption: 'B' }],
  [103, { id: 103, questionType: 'numerical', rangeFrom: 5, rangeTo: 5 }],
  [201, { id: 201, questionType: 'objective', correctOption: 'C' }],
  [202, { id: 202, questionType: 'numerical', rangeFrom: 1, rangeTo: 1 }],
  [301, { id: 301, questionType: 'objective', correctOption: 'D' }],
  [302, { id: 302, questionType: 'objective', correctOption: 'A' }],
]);
// 101 A correct +4 | 102 C wrong -1 | 103 7 wrong 0 | 201 C correct +4 | 202 blank 0 | 301 D +3 | 302 B -1
const RESP = { 101: { selectedOption: 'A' }, 102: { selectedOption: 'C' }, 103: { numericalValue: '7' }, 201: { selectedOption: 'C' }, 301: { selectedOption: 'D' }, 302: { selectedOption: 'B' } };

t('S1 Bonus locked: main = 4-1+0+4+0 = 7; bonus excluded; max = 5x4 = 20, bonus max = 2x3 = 6', () => {
  const r = S.scoreAttempt(snap(), Q, RESP, { bonusUnlocked: false });
  assert.strictEqual(r.mainScore, 7); assert.strictEqual(r.bonusScore, 0); assert.strictEqual(r.total, 7);
  assert.strictEqual(r.maxMarks, 20); assert.strictEqual(r.bonusMaxMarks, 6);
  assert.strictEqual(r.sections.find((s) => s.key === 'BONUS').locked, 2);
  assert.deepStrictEqual(r.missingRules, []);
});

t('S2 Bonus unlocked with bonus scheme +3/-1: bonus = 3-1 = 2; total = 9', () => {
  const r = S.scoreAttempt(snap(), Q, RESP, { bonusUnlocked: true });
  assert.strictEqual(r.bonusScore, 2); assert.strictEqual(r.total, 9);
});

t('S3 maxBonusScore 1 caps bonus 2 -> 1; total 8', () => {
  const s = snap(); s.bonus.maxBonusScore = 1;
  const r = S.scoreAttempt(s, Q, { ...RESP, 302: { selectedOption: 'A' } }, { bonusUnlocked: true }); // bonus raw 6 -> 1
  assert.strictEqual(r.bonusScore, 1); assert.strictEqual(r.total, 8);
});

t('S4 Section scheme beats default: Chemistry +3/-1 -> CHE 201 correct = +3; total main 6', () => {
  const CHE3 = scheme(5, [{ id: 'd', questionType: 'any', correct: 3, incorrect: -1, unanswered: 0 }]);
  const s = snap({ schemes: { 1: JEE_MCQ, 2: BONUS, 5: CHE3 } }); s.sections[1].markingSchemeId = 5;
  const r = S.scoreAttempt(s, Q, RESP, { bonusUnlocked: false });
  assert.strictEqual(r.sections.find((x) => x.key === 'CHE').score, 3);
  assert.strictEqual(r.mainScore, 6);
  assert.strictEqual(r.maxMarks, 3 * 4 + 2 * 3); // 18
});

t('S5 Question override beats section: 102 override +5/-2 -> PHY = 4-2+0 = 2', () => {
  const s = snap({ questionOverrides: { 102: { correct: 5, incorrect: -2, unanswered: 0 } } });
  const r = S.scoreAttempt(s, Q, RESP, { bonusUnlocked: false });
  assert.strictEqual(r.sections.find((x) => x.key === 'PHY').score, 2);
  assert.strictEqual(r.questions.find((q) => q.questionId === 102).ruleSource, 'OVERRIDE');
});

t('S6 Section cap 3 (scheme caps.sectionMax): PHY all correct raw 12 -> 3', () => {
  const CAP = scheme(6, JEE_MCQ.rules, { sectionMax: 3 });
  const s = snap({ schemes: { 1: JEE_MCQ, 2: BONUS, 6: CAP } }); s.sections[0].markingSchemeId = 6;
  const r = S.scoreAttempt(s, Q, { 101: { selectedOption: 'A' }, 102: { selectedOption: 'B' }, 103: { numericalValue: '5' } }, { bonusUnlocked: false });
  const phy = r.sections.find((x) => x.key === 'PHY');
  assert.strictEqual(phy.raw, 12); assert.strictEqual(phy.score, 3); assert.ok(phy.capped);
});

t('S7 Overall cap 10 and floor 0: all-correct main 20 -> 10; all-wrong -> 0 not negative', () => {
  const D = scheme(1, JEE_MCQ.rules, { overallMax: 10, minimumTotal: 0 });
  const all = { 101: { selectedOption: 'A' }, 102: { selectedOption: 'B' }, 103: { numericalValue: '5' }, 201: { selectedOption: 'C' }, 202: { numericalValue: '1' } };
  const r1 = S.scoreAttempt(snap({ schemes: { 1: D, 2: BONUS } }), Q, all, { bonusUnlocked: false });
  assert.strictEqual(r1.total, 10); assert.ok(r1.overallCapped);
  const wrong = { 101: { selectedOption: 'B' }, 102: { selectedOption: 'A' }, 201: { selectedOption: 'A' } }; // -3
  const r2 = S.scoreAttempt(snap({ schemes: { 1: D, 2: BONUS } }), Q, wrong, { bonusUnlocked: false });
  assert.strictEqual(r2.total, 0); assert.ok(r2.floored);
  const r3 = S.scoreAttempt(snap(), Q, wrong, { bonusUnlocked: false });
  assert.strictEqual(r3.total, -3, 'negative totals allowed without a floor');
});

t('S8 Missing rule is reported, never silently scored', () => {
  const ONLY_MCQ = scheme(1, [{ id: 'a', questionType: 'objective', correct: 4, incorrect: -1, unanswered: 0 }]);
  const r = S.scoreAttempt(snap({ schemes: { 1: ONLY_MCQ, 2: BONUS } }), Q, RESP, { bonusUnlocked: false });
  assert.deepStrictEqual(r.missingRules.sort(), [103, 202]);
});

t('S9 BITSAT reference +3/-1 x 130 = 390 max', () => {
  const B = scheme(1, [{ id: 'a', questionType: 'any', correct: 3, incorrect: -1, unanswered: 0 }]);
  const ids = Array.from({ length: 130 }, (_, i) => 1000 + i);
  const qs = new Map(ids.map((id) => [id, { id, questionType: 'objective', correctOption: 'A' }]));
  const s = snap({ schemes: { 1: B }, sections: [{ key: 'ALL', name: 'All', subjectId: null, durationMinutes: null, markingSchemeId: null, questionIds: ids }] });
  const r = S.scoreAttempt(s, qs, Object.fromEntries(ids.map((id, i) => [id, { selectedOption: i < 100 ? 'A' : 'B' }])), { bonusUnlocked: false });
  assert.strictEqual(r.maxMarks, 390); assert.strictEqual(r.total, 100 * 3 - 30); // 270
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
