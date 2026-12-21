#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — homepage hero course carousel: which courses appear, in what order, with which
// overrides, against the REAL modules in a throw-away DATA_STORE_DIR seeded from a COPY of the
// repository course data (never the repository files themselves, never production).
//
//   node scripts/test-hero-courses-offline.js
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const REPO = path.resolve(__dirname, '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-hero-courses-'));
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
for (const f of fs.readdirSync(path.join(REPO, 'frontend', 'data'))) {
  if (f.endsWith('.json')) fs.copyFileSync(path.join(REPO, 'frontend', 'data', f), path.join(DATA, f));
}
// Two extra courses in the COPY only: one public with a servable image, one deactivated.
const COURSES = path.join(DATA, 'courses.json');
const raw = JSON.parse(fs.readFileSync(COURSES, 'utf8'));
const list = Array.isArray(raw) ? raw : raw.courses;
const template = list.find((c) => c.id === 2);
assert.ok(template, 'repository course 2 is the template');
list.push({ ...template, id: 501, title: 'QA Hero Public Course', slug: 'qa-hero-public-course', path: undefined, exam: 'BITSAT', image: '/site/assets/img/banner2.png', bannerImage: null, shortDescription: '<p>Plain <b>text</b> summary</p>' });
list.push({ ...template, id: 502, title: 'QA Hero Inactive Course', slug: 'qa-hero-inactive-course', path: undefined, isActive: false });
fs.writeFileSync(COURSES, JSON.stringify(raw, null, 2));
const coursesBytes = fs.readFileSync(COURSES, 'utf8');

process.env.DATA_STORE_DIR = ROOT;
process.env.NODE_ENV = 'test';
require('./lib/ts-require');
const H = require('../frontend/lib/site/homepage-content.ts');
const HC = require('../frontend/lib/site/hero-courses.ts');
const P = require('../frontend/lib/site/public-data.ts');

const results = [];
async function step(id, name, fn) {
  try { await fn(); results.push({ id, name, ok: true }); console.log(`PASS ${id} ${name}`); }
  catch (e) { results.push({ id, name, ok: false, error: e.message }); console.log(`FAIL ${id} ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); }
}
const rejects = async (p, re) => { try { await p; } catch (e) { assert.match(e.message, re); return e; } throw new Error('expected a rejection'); };
const ids = () => HC.listHeroCourses().map((c) => c.id);

(async () => {
  const publicIds = P.listPublicCourses().map((c) => c.id);

  await step('H01', 'nothing featured: the hero falls back to the homepage course list; inactive courses never appear', async () => {
    assert.ok(publicIds.includes(2) && publicIds.includes(501), `public: ${publicIds}`);
    assert.ok(!publicIds.includes(502) && !publicIds.includes(1), 'deactivated courses are not public');
    const shown = ids();
    const idx = P.listPublicCourses({ showInIndex: true }).map((c) => c.id);
    assert.deepStrictEqual(shown, (idx.length ? idx : publicIds).slice(0, HC.HERO_FALLBACK_LIMIT));
    assert.ok(!shown.includes(502) && !shown.includes(1));
  });

  await step('H02', 'card data comes from the course record: title, plain-text description, exam, servable image, course URL', async () => {
    const card = HC.listHeroCourses().find((c) => c.id === 501) || (await (async () => {
      const r = await H.createHomepageRecord({ kind: 'heroCourse', courseId: 501 }, 'QA');
      const c = HC.listHeroCourses().find((x) => x.id === 501); await H.deleteHomepageRecord(r.id); return c;
    })());
    assert.strictEqual(card.heading, 'QA Hero Public Course');
    assert.strictEqual(card.courseTitle, 'QA Hero Public Course');
    assert.strictEqual(card.description, 'Plain text summary', 'HTML stripped from the short description');
    assert.strictEqual(card.exam, 'BITSAT');
    assert.strictEqual(card.image, '/site/assets/img/banner2.png');
    assert.match(card.href, /^\/courses\/qa-hero-public-course$/);
    const two = HC.listHeroCourses().find((c) => c.id === 2);
    assert.strictEqual(two.image, null, 'a missing upload is never handed to the browser (branded fallback instead)');
  });

  await step('H03', 'validation: unknown course 404, invalid id 400, duplicate 409; text overrides cleaned and capped', async () => {
    let e = await rejects(H.createHomepageRecord({ kind: 'heroCourse', courseId: 987654 }, 'QA'), /does not exist/);
    assert.strictEqual(e.status, 404);
    e = await rejects(H.createHomepageRecord({ kind: 'heroCourse', courseId: 'abc' }, 'QA'), /Choose a course/);
    assert.strictEqual(e.status, 400);
    const a = await H.createHomepageRecord({ kind: 'heroCourse', courseId: 501, headline: `  <i>BITSAT</i> ${'x'.repeat(200)}`, description: '   ' }, 'QA');
    assert.ok(a.headline.length <= 90 && !a.headline.includes('<'), a.headline);
    assert.strictEqual(a.description, null, 'blank override = use the course description');
    assert.strictEqual(a.active, true);
    e = await rejects(H.createHomepageRecord({ kind: 'heroCourse', courseId: 501 }, 'QA'), /already/i);
    assert.strictEqual(e.status, 409);
    await H.updateHomepageRecord(a.id, { headline: 'Crack BITSAT 2028', description: 'Short override description.' }, 'QA');
  });

  await step('H04', 'featured courses replace the fallback, in saved order, with headline / description overrides', async () => {
    await H.createHomepageRecord({ kind: 'heroCourse', courseId: 2 }, 'QA');
    assert.deepStrictEqual(ids(), [501, 2]);
    const [first] = HC.listHeroCourses();
    assert.strictEqual(first.heading, 'Crack BITSAT 2028');
    assert.strictEqual(first.courseTitle, 'QA Hero Public Course', 'course title kept for the accessible CTA name');
    assert.strictEqual(first.description, 'Short override description.');
    const rec = H.listHomepageRecords().filter((r) => r.kind === 'heroCourse').map((r) => r.id);
    await H.reorderHomepageRecords('heroCourse', [...rec].reverse(), 'QA');
    assert.deepStrictEqual(ids(), [2, 501]);
    await rejects(H.reorderHomepageRecords('heroCourse', rec.slice(1), 'QA'), /every record/);
  });

  await step('H05', 'a featured course that is not public, or an inactive hero entry, is skipped', async () => {
    const off = await H.createHomepageRecord({ kind: 'heroCourse', courseId: 502, headline: 'Should never show' }, 'QA');
    assert.deepStrictEqual(ids(), [2, 501], 'deactivated course not shown even though it is featured');
    const r2 = H.listHomepageRecords().find((r) => r.kind === 'heroCourse' && r.courseId === 2);
    await H.updateHomepageRecord(r2.id, { active: false }, 'QA');
    assert.deepStrictEqual(ids(), [501]);
    void off;
  });

  await step('H06', 'every featured entry inactive or hidden: the hero falls back again instead of going empty', async () => {
    const r501 = H.listHomepageRecords().find((r) => r.kind === 'heroCourse' && r.courseId === 501);
    await H.updateHomepageRecord(r501.id, { active: false }, 'QA');
    const idx = P.listPublicCourses({ showInIndex: true }).map((c) => c.id);
    assert.deepStrictEqual(ids(), (idx.length ? idx : publicIds).slice(0, HC.HERO_FALLBACK_LIMIT));
  });

  await step('H07', 'hero entries only reference courses: removing them never changes a course record', async () => {
    for (const r of H.listHomepageRecords().filter((x) => x.kind === 'heroCourse')) await H.deleteHomepageRecord(r.id);
    assert.strictEqual(H.listHomepageRecords().filter((x) => x.kind === 'heroCourse').length, 0);
    assert.strictEqual(fs.readFileSync(COURSES, 'utf8'), coursesBytes, 'courses.json byte-identical');
    assert.deepStrictEqual(P.listPublicCourses().map((c) => c.id), publicIds);
  });

  await step('H08', 'a corrupted homepage store never breaks the hero: it falls back to the course list', async () => {
    const store = path.join(DATA, 'homepage-content.json');
    fs.writeFileSync(store, '{ not json');
    const idx = P.listPublicCourses({ showInIndex: true }).map((c) => c.id);
    assert.deepStrictEqual(ids(), (idx.length ? idx : publicIds).slice(0, HC.HERO_FALLBACK_LIMIT));
    assert.strictEqual(fs.readFileSync(store, 'utf8'), '{ not json', 'left untouched');
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  fs.writeFileSync(path.join(__dirname, 'test-hero-courses-offline-results.json'), JSON.stringify({ when: new Date().toISOString(), results }, null, 2));
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
})();
