#!/usr/bin/env node
// Test Series exam categories (simplified admin): pure rules plus the store write, against the REAL
// module in a throw-away DATA_STORE_DIR (never the repository data).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-ts-categories-'));
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
process.env.DATA_STORE_DIR = ROOT;
process.env.NODE_ENV = 'test';
require('./lib/ts-require');
const C = require('../frontend/lib/testseries/categories.ts');

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log(`PASS ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); } };

const pattern = (o) => ({ id: 1, name: 'P', version: 1, status: 'Draft', durationMinutes: 180, totalMarks: 390, navigation: { mode: 'FREE' }, sections: [{ key: 'PHY', name: 'Physics', subjectId: null, questionCount: 30, questionTypes: ['objective'] }], bonus: { enabled: true, questionCount: 12, separateTimer: false, unlockRule: 'ALL_MAIN_ANSWERED' }, submission: {}, verification: { status: 'UNVERIFIED' }, ...o });

(async () => {
  await t('C1 built-in categories: BITSAT, JEE Main, VITEEE Active with built-in configurations; COMEDK kept but Hidden', () => {
    const cats = C.listCategories([]);
    assert.deepStrictEqual(cats.map((c) => [c.key, c.name, c.status, c.defaultPatternId]), [['BITSAT', 'BITSAT', 'Active', 9101], ['JEE_MAIN', 'JEE Main', 'Active', 9111], ['VITEEE', 'VITEEE', 'Active', 9121], ['COMEDK', 'COMEDK', 'Hidden', null]]);
  });
  await t('C2 tag match is exact after trim/case fold; "JEE" and "BITSAT NEW 2028" are NOT matched', () => {
    const cats = C.listCategories([]);
    assert.strictEqual(C.categoryForTag('  bitsat ', cats).key, 'BITSAT');
    assert.strictEqual(C.categoryForTag('JEE MAIN', cats).key, 'JEE_MAIN');
    assert.strictEqual(C.categoryForTag('COMEDK', cats).key, 'COMEDK');
    assert.strictEqual(C.categoryForTag('JEE', cats), null);
    assert.strictEqual(C.categoryForTag('BITSAT NEW 2028', cats), null);
    assert.strictEqual(C.categoryForTag('', cats), null);
    assert.strictEqual(C.categoryForTag(undefined, cats), null);
  });
  await t('C3 groupSeries never re-tags: unmatched series are listed as uncategorised', () => {
    const cats = C.listCategories([]);
    const { groups, uncategorised } = C.groupSeries([{ id: 1, examTag: 'BITSAT' }, { id: 2, examTag: 'JEE Main' }, { id: 3, examTag: 'COMEDK' }, { id: 4, examTag: 'JEE' }, { id: 5 }], cats);
    assert.deepStrictEqual([groups.get('BITSAT'), groups.get('JEE_MAIN'), groups.get('COMEDK'), uncategorised], [[1], [2], [3], [4, 5]]);
  });
  await t('C4 configuration states: NOT_CONFIGURED, MISSING, ARCHIVED, UNVERIFIED, VERIFIED', () => {
    const base = { ...C.listCategories([])[0], defaultPatternId: null };
    assert.strictEqual(C.configurationOf(base, []).state, 'NOT_CONFIGURED');
    assert.strictEqual(C.configurationOf({ ...base, defaultPatternId: 9 }, [pattern()]).state, 'MISSING');
    assert.strictEqual(C.configurationOf({ ...base, defaultPatternId: 1 }, [pattern({ status: 'Archived' })]).state, 'ARCHIVED');
    const u = C.configurationOf({ ...base, defaultPatternId: 1 }, [pattern()]);
    assert.strictEqual(u.state, 'UNVERIFIED');
    const { enabled, questionCount, separateTimer, unlockRule } = u.pattern.bonus;
    assert.deepStrictEqual({ enabled, questionCount, separateTimer, unlockRule }, { enabled: true, questionCount: 12, separateTimer: false, unlockRule: 'ALL_MAIN_ANSWERED' });
    assert.strictEqual(C.configurationOf({ ...base, defaultPatternId: 1 }, [pattern({ verification: { status: 'VERIFIED', source: '' } })]).state, 'UNVERIFIED', 'VERIFIED without a recorded source is not shown as verified');
    assert.strictEqual(C.configurationOf({ ...base, defaultPatternId: 1 }, [pattern({ verification: { status: 'VERIFIED', source: 'Official brochure p.4' } })]).state, 'VERIFIED');
  });
  const ctx = { patterns: [pattern(), pattern({ id: 2, status: 'Archived' })], examIds: new Set([7]) };
  await t('C5 input validation: key format, duplicate key, tag clash, archived/missing pattern, unknown exam', () => {
    const all = C.listCategories([]);
    assert.match(C.normCategoryInput({ key: 'x', name: 'X', examTags: ['X'] }, null, all, ctx).error, /Key must be/);
    assert.match(C.normCategoryInput({ key: 'BITSAT', name: 'B', examTags: ['B2'] }, null, all, ctx).error, /already exists/);
    assert.match(C.normCategoryInput({ key: 'MET', name: 'MET', examTags: ['bitsat'] }, null, all, ctx).error, /already belongs/);
    assert.match(C.normCategoryInput({ key: 'MET', name: 'MET', examTags: ['MET'], defaultPatternId: 2 }, null, all, ctx).error, /archived/);
    assert.match(C.normCategoryInput({ key: 'MET', name: 'MET', examTags: ['MET'], defaultPatternId: 5 }, null, all, ctx).error, /does not exist/);
    assert.match(C.normCategoryInput({ key: 'MET', name: 'MET', examTags: ['MET'], examId: 8 }, null, all, ctx).error, /Exam Master/);
    assert.match(C.normCategoryInput({ key: 'MET', name: 'MET', examTags: [] }, null, all, ctx).error, /1–5 exam tags/);
    assert.strictEqual(C.normCategoryInput({ key: 'met', name: 'MET', examTags: ['MET'], examId: 7 }, null, all, ctx).error, null);
  });
  await t('C6 built-in exam tags cannot be changed (existing series are matched by them)', () => {
    const all = C.listCategories([]);
    assert.match(C.normCategoryInput({ examTags: ['BITSAT', 'BITS'] }, all[0], all, ctx).error, /cannot be changed/);
    assert.strictEqual(C.normCategoryInput({ name: 'BITSAT Online', status: 'Hidden', displayOrder: 4 }, all[0], all, ctx).error, null);
    assert.match(C.normCategoryInput({ status: 'Deleted' }, all[0], all, ctx).error, /Active or Hidden/);
  });
  await t('C7 saveCategory writes only exam-categories.json; built-in edit persists, new category appended', async () => {
    const before = fs.readdirSync(path.join(ROOT, 'data')).sort();
    const r1 = await C.saveCategory('COMEDK', { name: 'COMEDK UGET' }, 'tester', { examIds: new Set() });
    assert.ok(r1.ok, r1.error);
    const r2 = await C.saveCategory(null, { key: 'MET', name: 'MET', examTags: ['MET'] }, 'tester', { examIds: new Set() });
    assert.ok(r2.ok, r2.error);
    const r3 = await C.saveCategory('NOPE', { name: 'x' }, 'tester', { examIds: new Set() });
    assert.strictEqual(r3.ok, false); assert.strictEqual(r3.status, 404);
    const after = fs.readdirSync(path.join(ROOT, 'data')).filter((f) => !before.includes(f) && !f.startsWith('.'));
    assert.deepStrictEqual(after.filter((f) => f.endsWith('.json')), ['exam-categories.json']);
    const stored = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'exam-categories.json'), 'utf8'));
    assert.deepStrictEqual(stored.map((c) => c.key).sort(), ['COMEDK', 'MET']);
    assert.ok(stored.every((c) => !('builtIn' in c)), 'builtIn flag is not persisted');
    const cats = C.listCategories();
    const ck = cats.find((c) => c.key === 'COMEDK');
    assert.ok(cats.some((c) => c.key === 'MET') && cats.some((c) => c.key === 'VITEEE'));
    assert.strictEqual(ck.name, 'COMEDK UGET');
    assert.strictEqual(ck.status, 'Hidden', 'a rename does not un-hide COMEDK');
    assert.deepStrictEqual(ck.examTags, ['COMEDK'], 'built-in tags kept');
  });

  await t('C8 hidden category: series matched by exact tag only; kept for students who already use it (purchase / course / earlier attempt), never for discovery', async () => {
    const cats = C.listCategories([{ key: 'COMEDK', name: 'COMEDK', examTags: ['COMEDK'], defaultPatternId: null, examId: null, displayOrder: 3, status: 'Hidden' }]);
    assert.strictEqual(C.isInHiddenCategory({ examTag: ' comedk ' }, cats), true);
    assert.strictEqual(C.isInHiddenCategory({ examTag: 'COMEDK UGET' }, cats), false, 'no partial match');
    assert.strictEqual(C.isInHiddenCategory({ examTag: 'BITSAT' }, cats), false, 'active category');
    assert.strictEqual(C.isInHiddenCategory({ examTag: '' }, cats), false);
    assert.strictEqual(C.isInHiddenCategory(null, cats), false);
    const can = { canStart: true }, cannot = { canStart: false };
    assert.strictEqual(C.keepHiddenForStudent({ group: 'PURCHASED', access: can }, false), true);
    assert.strictEqual(C.keepHiddenForStudent({ group: 'COURSE', access: can }, false), true);
    assert.strictEqual(C.keepHiddenForStudent({ group: 'FREE', access: can }, true), true, 'free series already attempted');
    assert.strictEqual(C.keepHiddenForStudent({ group: 'FREE', access: can }, false), false, 'free series never used = discovery');
    assert.strictEqual(C.keepHiddenForStudent({ group: 'AVAILABLE', access: cannot }, true), false, 'no access: not listed');
    assert.strictEqual(C.keepHiddenForStudent({ group: 'PREVIEW', access: can }, false), false, 'staff preview: not listed');
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})();
