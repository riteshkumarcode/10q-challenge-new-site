#!/usr/bin/env node
// Test Series series-update allowlist + score display helpers (pure; no data directory is touched).
require('./lib/ts-require');
const assert = require('assert');
const U = require('../frontend/lib/testseries/series-update-input.ts');
const D = require('../frontend/lib/testseries/score-display.ts');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`PASS ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); } };
const P = U.parseSeriesUpdate;

// What the classic series editor (app/admin/test-series/page.tsx) sends on save.
const classic = { courseId: null, showOnPublicSite: true, isFree: false, instructions: ['Read carefully'], title: 'BITSAT Series', examTag: 'BITSAT', targetYear: 2027, description: 'x', durationMinutes: 180, totalQuestions: 130, totalMarks: 390, price: 499, status: 'Draft' };

t('U1 classic editor payload (13 fields) and the workspace payload are accepted unchanged', () => {
  const r = P(classic);
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(Object.keys(r.value).sort(), Object.keys(classic).sort());
  const w = P({ title: ' New name ', description: '', thumbnailUrl: null, targetYear: 2028 });
  assert.ok(w.ok, w.error); assert.strictEqual(w.value.title, 'New name');
  assert.ok(P({ status: 'Published' }).ok);
});
t('U2 unknown and server-owned fields refused, naming them; nothing passes through', () => {
  for (const k of ['id', 'version', 'versions', 'createdAt', 'createdBy', 'updatedAt', 'examId', 'patternId', 'startDate', '__proto__x', 'role', 'isAdmin']) {
    const r = P({ title: 'ok', [k]: 1 });
    assert.strictEqual(r.ok, false, k); assert.deepStrictEqual(r.fields, [k]);
  }
  const proto = P(JSON.parse('{"title":"ok","__proto__":{"polluted":1}}'));
  assert.strictEqual(proto.ok, false, '__proto__ key refused');
  assert.strictEqual({}.polluted, undefined);
});
t('U3 fields owned by other workflows refused with a pointer to the right screen', () => {
  assert.match(P({ questionIds: [1] }).error, /Question Management/);
  assert.match(P({ independentSale: { enabled: true } }).error, /Sales & access/);
  assert.match(P({ markingScheme: { positiveMarks: 99 } }).error, /exam configuration/);
  assert.match(P({ sections: [] }).error, /test builder/);
});
t('U4 type and range checks', () => {
  const bad = [
    { title: '' }, { title: 'a\nb' }, { title: 5 }, { title: 'x'.repeat(201) }, { examTag: '' }, { examTag: 'BITSAT\u0000' },
    { targetYear: '2027' }, { targetYear: 1999 }, { durationMinutes: 0 }, { durationMinutes: 601 }, { durationMinutes: 1.5 },
    { price: -1 }, { price: '499' }, { price: 1e7 }, { isFree: 'true' }, { showOnPublicSite: 1 }, { status: 'Deleted' },
    { courseId: 'abc' }, { courseId: -2 }, { courseId: 1.5 }, { instructions: [1] }, { instructions: { a: 1 } }, { thumbnailUrl: 5 },
    { totalQuestions: -1 }, { totalMarks: 'x' },
  ];
  for (const b of bad) assert.strictEqual(P(b).ok, false, JSON.stringify(b));
  for (const b of [null, [], 'x', 3, {}]) assert.strictEqual(P(b).ok, false, JSON.stringify(b));
});
t('U5 courseId normalisation: "" / null / 0 → none; "12" → 12', () => {
  assert.strictEqual(P({ courseId: '' }).value.courseId, null);
  assert.strictEqual(P({ courseId: 0 }).value.courseId, null);
  assert.strictEqual(P({ courseId: '12' }).value.courseId, 12);
  assert.strictEqual(P({ courseId: 7 }).value.courseId, 7);
});
t('D1 display maximum = main + bonus; legacy results unchanged; stored values never modified', () => {
  assert.strictEqual(D.displayMaxMarks(390, 36), 426);
  assert.strictEqual(D.displayMaxMarks(300, null), 300);
  assert.strictEqual(D.displayMaxMarks(300, -5), 300);
  const v2 = Object.freeze({ finalScore: 414, maximumMarks: 390, v2: Object.freeze({ bonusMaxMarks: 36 }) });
  assert.strictEqual(D.resultDisplayMax(v2), 426); assert.strictEqual(D.resultBonusMax(v2), 36);
  assert.strictEqual(v2.maximumMarks, 390);
  assert.strictEqual(D.resultDisplayMax({ finalScore: 120, maximumMarks: 390 }), 390, 'v1 result');
  assert.strictEqual(D.resultDisplayMax(null), 0);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
