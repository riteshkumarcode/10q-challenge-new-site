#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — homepage content (announcement ticker + student video testimonials) against the
// REAL module in a throw-away DATA_STORE_DIR (never the repository data, never production).
//
//   node scripts/test-homepage-content-offline.js
// ==============================================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tenq-homepage-'));
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
process.env.DATA_STORE_DIR = ROOT;
process.env.NODE_ENV = 'test';
const STORE = path.join(ROOT, 'data', 'homepage-content.json');

require('./lib/ts-require');
const H = require('../frontend/lib/site/homepage-content.ts');

const results = [];
async function step(id, name, fn) {
  try { await fn(); results.push({ id, name, ok: true }); console.log(`PASS ${id} ${name}`); }
  catch (e) { results.push({ id, name, ok: false, error: e.message }); console.log(`FAIL ${id} ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); }
}
const rejects = async (p, re) => { try { await p; } catch (e) { assert.match(e.message, re); return e; } throw new Error('expected a rejection'); };

(async () => {
  await step('T01', 'missing store: ticker shows the built-in defaults, no testimonials are invented', async () => {
    assert.ok(!fs.existsSync(STORE));
    const a = H.listPublicAnnouncements();
    assert.strictEqual(a.length, H.DEFAULT_ANNOUNCEMENTS.length);
    assert.strictEqual(a[0].text, 'BITSAT 2028 Preparation — Start Your Journey.');
    assert.deepStrictEqual(H.listPublicVideoTestimonials(), []);
    assert.ok(!fs.existsSync(STORE), 'public reads never create the store');
  });

  await step('T02', 'video URL recognition: Vimeo (incl. unlisted hash), YouTube variants, mp4; others rejected', async () => {
    assert.deepStrictEqual(H.resolveVideoSource('https://vimeo.com/76979871'), { provider: 'vimeo', id: '76979871', hash: null });
    assert.strictEqual(H.resolveVideoSource('https://vimeo.com/123456789/abcdef1234').hash, 'abcdef1234');
    for (const u of ['https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'https://youtu.be/aqz-KE-bpKQ', 'https://youtube.com/shorts/aqz-KE-bpKQ', 'https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ']) {
      assert.deepStrictEqual(H.resolveVideoSource(u), { provider: 'youtube', id: 'aqz-KE-bpKQ' }, u);
    }
    assert.deepStrictEqual(H.resolveVideoSource('/uploads/videos/review.mp4'), { provider: 'file', src: '/uploads/videos/review.mp4' });
    assert.strictEqual(H.resolveVideoSource('https://cdn.example.com/a.mp4').provider, 'file');
    for (const bad of ['', 'javascript:alert(1)', 'http://cdn.example.com/a.mp4', 'https://example.com/page', '//evil.com/a.mp4', 'https://youtube.com/watch?v=short']) {
      assert.strictEqual(H.resolveVideoSource(bad), null, bad);
    }
  });

  await step('T03', 'link validation: site paths and https only; scripts, protocol-relative and http refused', async () => {
    assert.strictEqual(H.normaliseLink('/test-series?exam=bitsat', 'x'), '/test-series?exam=bitsat');
    assert.strictEqual(H.normaliseLink('https://10qchallenge.tech/blog', 'x'), 'https://10qchallenge.tech/blog');
    assert.strictEqual(H.normaliseLink('', 'x'), null);
    for (const bad of ['javascript:alert(1)', '//evil.com', 'http://x.com', '/\\evil.com', 'data:text/html,hi', 'https://user:pw@x.com']) {
      assert.throws(() => H.normaliseLink(bad, 'x'), /must|credentials/, bad);
    }
  });

  await step('T04', 'announcement create / edit / deactivate; saved list replaces the defaults; HTML stripped', async () => {
    const a = await H.createHomepageRecord({ kind: 'announcement', text: '  <b>New</b> mock tests released  ', href: '/test-series', icon: 'timer' }, 'QA');
    assert.strictEqual(a.text, 'b New /b mock tests released');
    assert.strictEqual(a.active, true);
    let pub = H.listPublicAnnouncements();
    assert.deepStrictEqual(pub.map((x) => x.text), [a.text], 'defaults no longer shown once one is saved');
    await H.updateHomepageRecord(a.id, { active: false }, 'QA');
    assert.deepStrictEqual(H.listPublicAnnouncements(), [], 'all inactive: ticker hidden');
    const { after } = await H.updateHomepageRecord(a.id, { text: 'Edited text', active: true, icon: 'not-an-icon' }, 'QA');
    assert.strictEqual(after.text, 'Edited text');
    assert.strictEqual(after.icon, 'none');
    assert.strictEqual(after.href, '/test-series', 'unspecified fields keep their value');
    await rejects(H.createHomepageRecord({ kind: 'announcement', text: 'ok text', href: 'javascript:alert(1)' }, 'QA'), /Destination link/);
    await rejects(H.createHomepageRecord({ kind: 'announcement', text: 'x' }, 'QA'), /required/);
    await rejects(H.createHomepageRecord({ kind: 'banner', text: 'xyz' }, 'QA'), /kind/);
  });

  await step('T05', 'copying the defaults works once, only while no announcement is saved', async () => {
    const e = await rejects(H.adoptDefaultAnnouncements('QA'), /already saved/);
    assert.strictEqual(e.status, 409);
  });

  await step('T06', 'testimonials: only APPROVED + ACTIVE are public; internal fields never leave the server', async () => {
    const base = { kind: 'video', studentName: 'Student A', exam: 'BITSAT', title: 'My BITSAT Preparation Journey', videoUrl: 'https://youtu.be/aqz-KE-bpKQ' };
    const pending = await H.createHomepageRecord({ ...base, active: true }, 'QA');
    assert.strictEqual(pending.approval, 'PENDING', 'new testimonials default to pending');
    const inactive = await H.createHomepageRecord({ ...base, title: 'Inactive one', approval: 'APPROVED', active: false }, 'QA');
    const rejected = await H.createHomepageRecord({ ...base, title: 'Rejected one', approval: 'REJECTED', active: true }, 'QA');
    assert.deepStrictEqual(H.listPublicVideoTestimonials(), []);
    const ok = await H.createHomepageRecord({ ...base, title: 'Approved one', approval: 'APPROVED', active: true, verifiedStudent: true }, 'Approver');
    assert.strictEqual(ok.approvedBy, 'Approver');
    const pub = H.listPublicVideoTestimonials();
    assert.deepStrictEqual(pub.map((x) => x.title), ['Approved one']);
    assert.deepStrictEqual(Object.keys(pub[0]).sort(), ['description', 'exam', 'id', 'source', 'studentName', 'thumbnailUrl', 'title', 'verifiedStudent']);
    assert.strictEqual(pub[0].thumbnailUrl, 'https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg');
    // un-approving hides it again and clears the approval stamp
    const { after } = await H.updateHomepageRecord(ok.id, { approval: 'PENDING' }, 'QA');
    assert.strictEqual(after.approvedBy, null);
    assert.deepStrictEqual(H.listPublicVideoTestimonials(), []);
    await H.updateHomepageRecord(ok.id, { approval: 'APPROVED' }, 'QA');
    void inactive; void rejected;
  });

  await step('T07', 'testimonial validation: unsupported video, missing fields, bad thumbnail refused', async () => {
    const base = { kind: 'video', studentName: 'Student B', exam: 'JEE Main', title: 'Preparing for JEE Main', videoUrl: 'https://vimeo.com/76979871' };
    await rejects(H.createHomepageRecord({ ...base, videoUrl: 'https://example.com/video' }, 'QA'), /Video URL/);
    await rejects(H.createHomepageRecord({ ...base, studentName: '' }, 'QA'), /Student name/);
    await rejects(H.createHomepageRecord({ ...base, thumbnailUrl: 'javascript:alert(1)' }, 'QA'), /Thumbnail/);
    const v = await H.createHomepageRecord({ ...base, approval: 'APPROVED', active: true }, 'QA');
    const pub = H.listPublicVideoTestimonials().find((x) => x.id === v.id);
    assert.deepStrictEqual(pub.source, { provider: 'vimeo', id: '76979871', hash: null });
    assert.strictEqual(pub.thumbnailUrl, null, 'no invented thumbnail for Vimeo without one');
  });

  await step('T08', 'reorder: must list every record of the kind exactly once; order is applied publicly', async () => {
    const vids = H.listHomepageRecords().filter((r) => r.kind === 'video');
    const ids = vids.map((v) => v.id).reverse();
    await H.reorderHomepageRecords('video', ids, 'QA');
    const pubIds = H.listPublicVideoTestimonials().map((x) => x.id);
    const expected = ids.filter((id) => pubIds.includes(id));
    assert.deepStrictEqual(pubIds, expected);
    await rejects(H.reorderHomepageRecords('video', ids.slice(1), 'QA'), /every record/);
    await rejects(H.reorderHomepageRecords('video', [...ids, ids[0]], 'QA'), /every record/);
    await rejects(H.reorderHomepageRecords('video', 'x', 'QA'), /ids/);
  });

  await step('T09', 'delete removes exactly one record; unknown ids are 404', async () => {
    const before = H.listHomepageRecords().length;
    const victim = H.listHomepageRecords().find((r) => r.kind === 'video' && r.approval === 'REJECTED');
    await H.deleteHomepageRecord(victim.id);
    assert.strictEqual(H.listHomepageRecords().length, before - 1);
    const e = await rejects(H.deleteHomepageRecord(99999), /not found/);
    assert.strictEqual(e.status, 404);
  });

  await step('T10', 'a corrupted store degrades public readers safely and is never overwritten', async () => {
    const good = fs.readFileSync(STORE, 'utf8');
    fs.writeFileSync(STORE, '{ not json');
    assert.deepStrictEqual(H.listPublicVideoTestimonials(), []);
    assert.strictEqual(H.listPublicAnnouncements().length, H.DEFAULT_ANNOUNCEMENTS.length);
    assert.throws(() => H.listHomepageRecords(), /DATA_INTEGRITY_ERROR|Corrupted/);
    await rejects(H.createHomepageRecord({ kind: 'announcement', text: 'Should not save' }, 'QA'), /DATA_INTEGRITY_ERROR|Corrupted/);
    assert.strictEqual(fs.readFileSync(STORE, 'utf8'), '{ not json', 'corrupted file left untouched');
    fs.writeFileSync(STORE, good);
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  fs.writeFileSync(path.join(__dirname, 'test-homepage-content-offline-results.json'), JSON.stringify({ when: new Date().toISOString(), results }, null, 2));
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
})();
