#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Vimeo link handling (pure functions, no network, no data).
//   node scripts/test-vimeo-urls.js
// Parsing of every supported link form, privacy-hash handling (never from fl / fe, never invented),
// official embed-player URLs, the compatibility layer for previously saved records, and the meaning
// of Vimeo's oEmbed answers.
// ==============================================================================
'use strict';
const path = require('path');
const assert = require('assert');
const FRONTEND = path.join(__dirname, '..', 'frontend');
const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND } });

let passed = 0; let failed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e.message}`); } };

(async () => {
  const V = await jiti.import('@/lib/video/vimeo');
  const ID = '1222056240';
  const ok = (u) => { const p = V.parseVimeoUrl(u); assert.ok(p.ok, `${u}: ${p.error}`); return p; };

  test('1 public link https://vimeo.com/<id> → id, no hash, player URL', () => {
    const p = ok(`https://vimeo.com/${ID}`);
    assert.deepStrictEqual([p.id, p.hash, p.embedUrl, p.canonicalUrl], [ID, null, `https://player.vimeo.com/video/${ID}`, `https://vimeo.com/${ID}`]);
  });
  test('2 tracking parameters ?fl=ip&fe=ec are dropped and never treated as a hash', () => {
    const p = ok(`https://vimeo.com/${ID}?fl=ip&fe=ec`);
    assert.strictEqual(p.hash, null); assert.strictEqual(p.embedUrl, `https://player.vimeo.com/video/${ID}`);
    assert.strictEqual(p.original, `https://vimeo.com/${ID}?fl=ip&fe=ec`, 'original link preserved');
    assert.strictEqual(ok(`https://vimeo.com/${ID}?fl=abcdef1234&fe=abcdef1234`).hash, null, 'hex-looking fl/fe still not a hash');
  });
  test('3 unlisted share link https://vimeo.com/<id>/<hash> keeps the hash → ?h=<hash>', () => {
    const p = ok(`https://vimeo.com/${ID}/0a1b2c3d4e?share=copy`);
    assert.strictEqual(p.hash, '0a1b2c3d4e'); assert.strictEqual(p.embedUrl, `https://player.vimeo.com/video/${ID}?h=0a1b2c3d4e`);
    assert.strictEqual(p.canonicalUrl, `https://vimeo.com/${ID}/0a1b2c3d4e`);
  });
  test('4 unlisted video without its hash: parsed as public id, hash NOT invented', () => {
    const p = ok(`https://vimeo.com/${ID}`);
    assert.strictEqual(p.hash, null); assert.ok(!/h=/.test(p.embedUrl));
  });
  test('5 player URLs: plain and with ?h=<hash> (other player params dropped)', () => {
    assert.strictEqual(ok(`https://player.vimeo.com/video/${ID}`).embedUrl, `https://player.vimeo.com/video/${ID}`);
    const p = ok(`https://player.vimeo.com/video/${ID}?h=abc123def0&badge=0&autopause=0`);
    assert.strictEqual(p.hash, 'abc123def0'); assert.strictEqual(p.embedUrl, `https://player.vimeo.com/video/${ID}?h=abc123def0`);
  });
  test('6 invalid links are refused with a reason', () => {
    for (const [u, code] of [['', 'EMPTY'], ['https://youtube.com/watch?v=abcdefghijk', 'NOT_VIMEO'], ['https://vimeo.com/channels/staffpicks', 'NO_VIDEO_ID'], ['https://vimeo.com/12', 'INVALID_ID'], ['not a url at all', 'NOT_VIMEO'], ['http://[bad', 'NOT_A_URL'], ['123', 'INVALID_ID']]) {
      const p = V.parseVimeoUrl(u); assert.ok(!p.ok, u); assert.strictEqual(p.code, code, u);
    }
  });
  test('other accepted forms: bare id, www / m hosts, no scheme, channels / showcase, trailing punctuation', () => {
    assert.strictEqual(ok(ID).embedUrl, `https://player.vimeo.com/video/${ID}`);
    assert.strictEqual(ok(`www.vimeo.com/${ID}`).id, ID);
    assert.strictEqual(ok(`https://m.vimeo.com/${ID}/abcdef1234`).hash, 'abcdef1234');
    assert.strictEqual(ok(`https://vimeo.com/channels/staffpicks/${ID}`).id, ID);
    assert.strictEqual(ok(`https://vimeo.com/showcase/123/video/${ID}`).id, ID);
    assert.strictEqual(ok(`(https://vimeo.com/${ID}).`).id, ID);
  });
  test('embed URL is always the player, never the watch page', () => {
    for (const u of [`https://vimeo.com/${ID}`, `https://vimeo.com/${ID}/abcdef1234`, `https://player.vimeo.com/video/${ID}?h=abcdef1234`]) {
      assert.ok(ok(u).embedUrl.startsWith('https://player.vimeo.com/video/'));
    }
    assert.throws(() => V.vimeoEmbedUrl('abc'));
  });

  test('compatibility: legacy record with only a numeric id plays as public', () => {
    const r = V.resolveVimeoPlayback({ vimeoVideoId: '824804225' });
    assert.deepStrictEqual([r.ok, r.id, r.hash, r.embedUrl], [true, '824804225', null, 'https://player.vimeo.com/video/824804225']);
  });
  test('compatibility: earlier import stored the hash only inside videoUrl → recovered', () => {
    const r = V.resolveVimeoPlayback({ vimeoVideoId: ID, providerVideoId: ID, videoUrl: `https://vimeo.com/${ID}/0a1b2c3d4e` });
    assert.strictEqual(r.hash, '0a1b2c3d4e'); assert.strictEqual(r.hashSource, 'videoUrl'); assert.strictEqual(r.embedUrl, `https://player.vimeo.com/video/${ID}?h=0a1b2c3d4e`);
  });
  test('compatibility: dedicated vimeoHash wins; a URL of ANOTHER video never lends its hash', () => {
    assert.strictEqual(V.resolveVimeoPlayback({ vimeoVideoId: ID, vimeoHash: 'abcdef1234', videoUrl: `https://vimeo.com/${ID}/0000000000` }).hash, 'abcdef1234');
    assert.strictEqual(V.resolveVimeoPlayback({ vimeoVideoId: ID, videoUrl: 'https://vimeo.com/999999999/0a1b2c3d4e' }).hash, null);
  });
  test('compatibility: id field holding a full link (older manual entries)', () => {
    const r = V.resolveVimeoPlayback({ vimeoVideoId: `https://vimeo.com/${ID}/abcdef1234` });
    assert.deepStrictEqual([r.ok, r.id, r.hash], [true, ID, 'abcdef1234']);
  });
  test('compatibility: no usable id → INVALID_ID (player shows a clear error)', () => {
    const r = V.resolveVimeoPlayback({ vimeoVideoId: 'lecture-1' });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.problem, 'INVALID_ID');
  });
  test('oEmbed meaning: 200 embeddable, 404 hash-missing-or-gone vs not found, 403 restricted / domain', () => {
    assert.strictEqual(V.classifyOEmbedStatus(200, false), 'EMBEDDABLE');
    assert.strictEqual(V.classifyOEmbedStatus(404, false), 'HASH_REQUIRED_OR_NOT_FOUND');
    assert.strictEqual(V.classifyOEmbedStatus(404, true), 'NOT_FOUND');
    assert.strictEqual(V.classifyOEmbedStatus(403, false), 'RESTRICTED');
    assert.strictEqual(V.classifyOEmbedStatus(500, false), 'UNKNOWN');
    for (const k of ['INVALID_URL', 'HASH_REQUIRED_OR_NOT_FOUND', 'NOT_FOUND', 'RESTRICTED', 'PASSWORD', 'PLAYER_TIMEOUT', 'PLAYER_ERROR']) {
      assert.ok(V.VIMEO_ADMIN_MESSAGES[k] && V.VIMEO_STUDENT_MESSAGES[k], k);
      assert.ok(!/hash|oEmbed|domain|Vimeo →/i.test(V.VIMEO_STUDENT_MESSAGES[k]), `student message for ${k} has no internal detail`);
    }
    assert.ok(/10qchallenge\.tech/.test(V.VIMEO_ADMIN_MESSAGES.RESTRICTED));
  });

  const Vd = await jiti.import('@/lib/db/videos');
  test('Video Master normalisation: link + id agree, hash kept, original kept, conflicts refused', () => {
    const n = Vd.normalizeVimeoFields([`https://vimeo.com/${ID}/abcdef1234?share=copy`, ID]);
    assert.ok(n.ok); assert.deepStrictEqual([n.id, n.hash, n.videoUrl, n.sourceUrl], [ID, 'abcdef1234', `https://vimeo.com/${ID}/abcdef1234`, `https://vimeo.com/${ID}/abcdef1234?share=copy`]);
    assert.ok(!Vd.normalizeVimeoFields([`https://vimeo.com/${ID}`, '123456789']).ok, 'different ids refused');
    assert.ok(!Vd.normalizeVimeoFields([`https://vimeo.com/${ID}/abcdef1234`, `https://player.vimeo.com/video/${ID}?h=1234abcdef`]).ok, 'two different hashes refused');
    assert.ok(!Vd.normalizeVimeoFields(['https://youtube.com/watch?v=abcdefghijk']).ok);
    const keep = Vd.normalizeVimeoFields([ID], { vimeoVideoId: ID, vimeoHash: 'abcdef1234' });
    assert.strictEqual(keep.hash, 'abcdef1234', 'edit with the bare id keeps the stored hash');
    const other = Vd.normalizeVimeoFields(['123456789'], { vimeoVideoId: ID, vimeoHash: 'abcdef1234' });
    assert.strictEqual(other.hash, null, 'a different video never inherits the old hash');
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
