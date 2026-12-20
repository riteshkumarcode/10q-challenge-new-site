#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — test-series-upgrade id validation (regression for the production preview of
// rel-19614548a742: text attempt ids "att_…" were converted to numbers and reported as duplicates).
//
//   node scripts/test-ts-upgrade-ids.js [<source content dir with the 7 original stores>]
//
// Unit checks of idIssues(), then end-to-end runs of the tool against TEMPORARY copies (os.tmpdir(),
// never the repository's data directory): inventory + dry run with realistic text attempt ids,
// refusal of a genuine duplicate, and an apply that leaves the attempts store byte-identical.
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const TOOL = path.join(__dirname, 'test-series-upgrade.js');
const { idIssues } = require(TOOL);

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`PASS ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); } };

// ------------------------------------------------------------------ unit
const A1 = 'att_1797719444543_e60199', A2 = 'att_1797719446047_3df265';
t('two unique text attempt ids: no duplicate, nothing missing', () => {
  assert.deepStrictEqual(idIssues([{ id: A1 }, { id: A2 }]), { duplicates: [], missingAt: [] });
});
t('genuine duplicate text attempt id is detected (as the original text)', () => {
  assert.deepStrictEqual(idIssues([{ id: A1 }, { id: A2 }, { id: A1 }]).duplicates, [A1]);
});
t('text ids are compared exactly (case and suffix matter, never converted)', () => {
  assert.deepStrictEqual(idIssues([{ id: 'att_1_a' }, { id: 'att_1_A' }, { id: 'att_1_a ' }]).duplicates, []);
  assert.deepStrictEqual(idIssues([{ id: 'att_x' }, { id: 'att_y' }, { id: 'att_z' }]).duplicates, []);
});
t('numeric ids: unique pass, repeated detected', () => {
  assert.deepStrictEqual(idIssues([{ id: 1 }, { id: 2 }, { id: 3 }]).duplicates, []);
  assert.deepStrictEqual(idIssues([{ id: 1 }, { id: 2 }, { id: 2 }]).duplicates, [2]);
});
t('numeric id and its digit-string form are the same record (the app resolves ids with Number())', () => {
  assert.deepStrictEqual(idIssues([{ id: 7 }, { id: '7' }]).duplicates, ['7']);
});
t('a text id that merely contains digits is not merged with a number', () => {
  assert.deepStrictEqual(idIssues([{ id: 1797 }, { id: 'att_1797' }]).duplicates, []);
});
t('rows without a usable id are reported by position, not as duplicates', () => {
  assert.deepStrictEqual(idIssues([{ id: A1 }, {}, { id: null }, { id: '' }, { id: NaN }, null]), { duplicates: [], missingAt: [1, 2, 3, 4, 5] });
});

// ------------------------------------------------------------------ end to end (temporary copies)
const SRC = process.argv[2] || 'D:/10q_ts_prodcopy/data';
const ORIGINAL = ['test-series.json', 'questions.json', 'exams.json', 'courses.json', 'subjects.json', 'chapters.json', 'topics.json'];
const haveSrc = ORIGINAL.every((f) => fs.existsSync(path.join(SRC, f)));
const attempt = (id, paperId, startedAt) => ({
  id, studentId: 900001, studentName: 'Synthetic Student', studentEmail: 'synthetic@example.invalid', paperId, paperTitle: 'Synthetic legacy attempt',
  examTag: 'BITSAT', targetYear: 2026, durationMinutes: 180, totalQuestions: 1, totalMarks: 3, status: 'IN_PROGRESS', startedAt,
  expiresAt: new Date(Date.parse(startedAt) + 3 * 3600e3).toISOString(), responses: {}, createdAt: startedAt, updatedAt: startedAt,
});
function env(attempts) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-upgrade-ids-'));
  const rel = path.relative(REPO, root);
  assert.ok(rel.startsWith('..') || path.isAbsolute(rel), 'temporary copy must be outside the repository');
  fs.mkdirSync(path.join(root, 'data'));
  for (const f of ORIGINAL) fs.copyFileSync(path.join(SRC, f), path.join(root, 'data', f));
  fs.writeFileSync(path.join(root, 'data', 'test-attempts.json'), JSON.stringify(attempts, null, 2));
  return root;
}
// Isolated copies have no database: say so explicitly (--without-database), as the tool requires.
const run = (root, ...a) => runRaw(root, ...a, '--without-database');
const runRaw = (root, ...a) => {
  const r = spawnSync(process.execPath, [TOOL, ...a], { env: { ...process.env, DATA_STORE_DIR: root, DATABASE_URL: '', NODE_ENV: 'production', JITI_FS_CACHE: 'false' }, encoding: 'utf8' });
  let json = null; try { json = JSON.parse(r.stdout); } catch { /* */ }
  return { code: r.status, json, err: (r.stderr || '').slice(0, 300) };
};
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

if (!haveSrc) {
  console.log(`SKIP end-to-end: source stores not found in ${SRC}`);
} else {
  const realistic = [attempt('att_1797440103905_4c1a7e', 12, '2026-12-14T06:55:03.905Z'), attempt('att_1797702227935_b83f10', 12, '2026-12-17T16:23:47.935Z')];
  const ok = env(realistic);
  t('inventory with two realistic text attempt ids: no duplicate / missing ids, status OK', () => {
    const r = run(ok, 'inventory');
    assert.strictEqual(r.code, 0, r.err);
    assert.deepStrictEqual(r.json.duplicateIds, {}); assert.deepStrictEqual(r.json.missingIds, {});
    assert.strictEqual(r.json.counts['test-attempts.json'], 2);
  });
  t('dry run passes (exit 0) with the approved plan: 9 tests, 8 bundles, 0 problems', () => {
    const r = run(ok, 'backfill', '--operator', 'ids-regression');
    assert.strictEqual(r.code, 0, `${r.code} ${JSON.stringify(r.json)} ${r.err}`);
    assert.strictEqual(r.json.status, 'DRY_RUN');
    assert.deepStrictEqual(r.json.plan, { tests: 9, bundles: 8 });
    assert.deepStrictEqual(r.json.problems, []);
    assert.strictEqual(r.json.entitlements.status, 'NOT_CHECKED', 'explicitly not checked on an isolated copy');
  });
  t('apply on the temporary copy: attempts store byte-identical, ids preserved exactly; dry run after apply plans nothing; confirmed re-run NOTHING_TO_DO', () => {
    const f = path.join(ok, 'data', 'test-attempts.json'); const before = sha(f);
    const r = run(ok, 'backfill', '--operator', 'ids-regression', '--confirm');
    assert.strictEqual(r.code, 0, `${r.code} ${JSON.stringify(r.json && r.json.verify)} ${r.err}`);
    assert.strictEqual(r.json.status, 'APPLIED');
    assert.strictEqual(sha(f), before, 'attempts store changed');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).map((x) => x.id), realistic.map((x) => x.id));
    const again = run(ok, 'backfill', '--operator', 'ids-regression');
    assert.strictEqual(again.code, 0); assert.deepStrictEqual(again.json.plan, { tests: 0, bundles: 0 }, 'dry run after apply: nothing left');
    const papers = sha(path.join(ok, 'data', 'test-papers.json'));
    const confirmAgain = run(ok, 'backfill', '--operator', 'ids-regression', '--confirm');
    assert.strictEqual(confirmAgain.json.status, 'NOTHING_TO_DO');
    assert.strictEqual(sha(path.join(ok, 'data', 'test-papers.json')), papers, 'confirmed re-run wrote nothing');
  });
  const nodb = env(realistic);
  t('without DATABASE_URL and without --without-database: inventory and dry run fail explicitly (exit 4, UNAVAILABLE), --confirm refuses, nothing written', () => {
    const inv = runRaw(nodb, 'inventory');
    assert.strictEqual(inv.code, 4, inv.err); assert.strictEqual(inv.json.entitlements.status, 'UNAVAILABLE'); assert.match(inv.json.entitlements.error, /DATABASE_URL not set/);
    assert.ok(!('testSeriesOrderItems' in inv.json.entitlements), 'no count is reported when unavailable');
    const dry = runRaw(nodb, 'backfill', '--operator', 'ids-regression');
    assert.strictEqual(dry.code, 4); assert.strictEqual(dry.json.status, 'DRY_RUN'); assert.strictEqual(dry.json.entitlements.status, 'UNAVAILABLE');
    const conf = runRaw(nodb, 'backfill', '--operator', 'ids-regression', '--confirm');
    assert.strictEqual(conf.code, 4); assert.strictEqual(conf.json.status, 'REFUSED');
    assert.ok(!fs.existsSync(path.join(nodb, 'data', 'test-papers.json')) && !fs.existsSync(path.join(nodb, 'data', 'audit')), 'nothing written');
  });
  const dup = env([...realistic, { ...realistic[0], startedAt: '2026-12-18T10:00:00.000Z' }]);
  t('a genuine duplicate attempt id is reported by inventory and refused by the dry run (exit 2), nothing written', () => {
    const inv = run(dup, 'inventory');
    assert.deepStrictEqual(inv.json.duplicateIds, { 'test-attempts.json': ['att_1797440103905_4c1a7e'] });
    const r = run(dup, 'backfill', '--operator', 'ids-regression');
    assert.strictEqual(r.code, 2); assert.strictEqual(r.json.status, 'REFUSED'); assert.match(r.json.reason, /duplicate ids in test-attempts\.json/);
    assert.ok(!fs.existsSync(path.join(dup, 'data', 'test-papers.json')), 'nothing written');
  });
  const miss = env([realistic[0], { ...realistic[1], id: undefined }]);
  t('an attempt without an id is refused by the dry run (exit 2)', () => {
    const r = run(miss, 'backfill', '--operator', 'ids-regression');
    assert.strictEqual(r.code, 2); assert.match(r.json.reason, /rows without an id in test-attempts\.json/);
  });
  for (const d of [ok, nodb, dup, miss]) fs.rmSync(d, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
