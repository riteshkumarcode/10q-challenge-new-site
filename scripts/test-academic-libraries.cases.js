'use strict';
// Test cases for scripts/test-academic-libraries.js (run that file, not this one).
const assert = require('assert');
const { Session, step, results, readStore, hashStore, creds, TAG, key, q, VIDEO_IDS } = require('./test-academic-libraries.js');

const allItems = (classroom) => {
  const out = [];
  for (const sub of classroom.subjects || []) for (const ch of sub.chapters || []) {
    for (const v of ch.videos || []) out.push({ ...v, type: 'VIDEO', subjectId: sub.subjectId, chapterId: ch.chapterId });
    for (const d of ch.documents || []) out.push({ ...d, type: 'PDF', subjectId: sub.subjectId, chapterId: ch.chapterId });
  }
  return out;
};
const findChapter = (c, id) => { for (const s of c.subjects || []) for (const ch of s.chapters || []) if (ch.chapterId === id) return ch; return null; };
const findTopic = (c, id) => { for (const s of c.subjects || []) for (const ch of s.chapters || []) for (const t of ch.topics || []) if (t.topicId === id) return t; return null; };

(async () => {
  const A = new Session('admin');
  const F = new Session('faculty');
  const S = new Session('student');
  const N = new Session('standard-student');
  await A.login(creds.admin); await F.login(creds.faculty); await S.login(creds.student); await N.login(creds.standardStudent);
  const ctx = {};
  const grant = (userId, c) => A.req('POST', '/api/admin/enrollments/corrections', { action: 'COMPLIMENTARY_GRANT', userId, courseId: String(c), reason: `${TAG} suite (isolated environment)`, idempotencyKey: key('g') });

  // ================================================================ LIBRARIES
  await step('L1', 'subject / chapter / topic libraries: admin 200 with usage; student refused', async () => {
    for (const kind of ['subjects', 'chapters', 'topics']) {
      const r = await A.req('GET', `/api/admin/academic/library/${kind}`);
      assert.strictEqual(r.status, 200, r.text);
      assert.ok(Array.isArray(r.json.data) && r.json.data.length > 0, kind + ' listed');
      assert.ok([401, 403].includes((await S.req('GET', `/api/admin/academic/library/${kind}`)).status), 'student refused ' + kind);
    }
    const subj = (await A.req('GET', '/api/admin/academic/library/subjects?q=physics')).json.data;
    assert.ok(subj.some((x) => x.id === 1), 'search finds Physics');
    assert.ok([400, 404].includes((await A.req('GET', '/api/admin/academic/library/nonsense')).status));
  });

  await step('L2', 'subject <-> course association: add, duplicate refused, remove; master kept; legacy subjectIds synced', async () => {
    const subjBefore = hashStore('subjects');
    const add = await A.req('POST', '/api/admin/academic/course-subjects', { courseId: 3, subjectId: 3 });
    assert.strictEqual(add.status, 200, add.text);
    assert.ok(readStore('course-subjects').some((r) => r.courseId === 3 && r.subjectId === 3));
    assert.ok(readStore('courses').find((c) => c.id === 3).subjectIds.map(Number).includes(3), 'legacy subjectIds includes 3');
    assert.strictEqual((await A.req('POST', '/api/admin/academic/course-subjects', { courseId: 3, subjectId: 3 })).status, 409, 'duplicate refused');
    const keepIds = readStore('course-subjects').filter((r) => r.courseId === 3 && r.subjectId !== 3).map((r) => r.id).sort();
    const del = await A.req('DELETE', '/api/admin/academic/course-subjects?courseId=3&subjectId=3');
    assert.strictEqual(del.status, 200, del.text);
    assert.ok(!readStore('course-subjects').some((r) => r.courseId === 3 && r.subjectId === 3));
    assert.deepStrictEqual(readStore('course-subjects').filter((r) => r.courseId === 3).map((r) => r.id).sort(), keepIds, 'other association ids preserved');
    assert.ok(!readStore('courses').find((c) => c.id === 3).subjectIds.map(Number).includes(3), 'legacy subjectIds synced');
    assert.strictEqual(hashStore('subjects'), subjBefore, 'Subject Master untouched');
    assert.ok([401, 403].includes((await S.req('POST', '/api/admin/academic/course-subjects', { courseId: 3, subjectId: 3 })).status));
  });

  // ================================================================ CHAPTER / TOPIC PLACEMENTS
  await step('C1', 'reuse chapter 5 (course 2) in course 3 with its topics; masters unchanged; duplicates refused', async () => {
    const chBefore = hashStore('chapters'), tpBefore = hashStore('topics');
    const r = await A.req('POST', '/api/admin/academic/placements', { type: 'chapter', courseId: 3, subjectId: 1, chapterId: 5, includeTopics: true });
    assert.strictEqual(r.status, 200, r.text);
    const row = readStore('chapter-placements').find((x) => !x.origin && x.courseId === 3 && x.chapterId === 5 && x.status === 'ACTIVE');
    assert.ok(row, 'placement row written');
    ctx.cp = row.id;
    assert.strictEqual(hashStore('chapters'), chBefore, 'chapters.json unchanged');
    assert.strictEqual(hashStore('topics'), tpBefore, 'topics.json unchanged');
    const tps = readStore('topic-placements').filter((t) => !t.origin && t.courseId === 3 && t.status === 'ACTIVE');
    assert.deepStrictEqual(tps.map((t) => t.topicId).sort((a, b) => a - b), [9, 10], 'topics 9, 10 placed');
    assert.strictEqual((await A.req('POST', '/api/admin/academic/placements', { type: 'chapter', courseId: 3, subjectId: 1, chapterId: 5 })).status, 409, 'duplicate refused');
    assert.ok([400, 409].includes((await A.req('POST', '/api/admin/academic/placements', { type: 'chapter', courseId: 2, subjectId: 1, chapterId: 5 })).status), 'home course refused');
    assert.ok([400, 409].includes((await A.req('POST', '/api/admin/academic/placements', { type: 'chapter', courseId: 3, subjectId: 4, chapterId: 6 })).status), 'unassigned subject refused');
    assert.strictEqual((await A.req('POST', '/api/admin/academic/placements', { type: 'topic', courseId: 3, chapterId: 5, topicId: 9 })).status, 409, 'topic already placed in course');
    assert.ok([401, 403].includes((await S.req('POST', '/api/admin/academic/placements', { type: 'chapter', courseId: 3, subjectId: 1, chapterId: 6 })).status), 'student refused');
  });

  await step('C2', 'course structure shows the reused chapter + topics; library usage lists both courses', async () => {
    const r = await A.req('GET', '/api/admin/academic/structure/3');
    assert.strictEqual(r.status, 200, r.text);
    const phys = r.json.data.subjects.find((x) => x.subjectId === 1);
    const ch = phys.chapters.find((c) => c.chapterId === 5);
    assert.ok(ch && ch.origin === false && ch.homeCourseId === 2, 'reuse placement with home course 2: ' + JSON.stringify(ch).slice(0, 200));
    assert.deepStrictEqual(ch.topics.map((t) => t.topicId), [9, 10]);
    const lib = (await A.req('GET', '/api/admin/academic/library/chapters')).json.data.find((c) => c.id === 5);
    const txt = JSON.stringify(lib);
    const courseIds = new Set((lib.placements || []).map((p) => p.courseId));
    assert.ok(courseIds.has(2) && courseIds.has(3), 'usage in courses 2 and 3: ' + txt.slice(0, 400));
  });

  await step('C3', 'archived chapter cannot be newly placed or receive topics; restore works', async () => {
    const ar = await A.req('PUT', '/api/admin/chapters/7', { archived: true });
    assert.strictEqual(ar.status, 200, ar.text);
    assert.strictEqual(readStore('chapters').find((c) => c.id === 7).archived, true);
    assert.strictEqual((await A.req('POST', '/api/admin/academic/placements', { type: 'chapter', courseId: 3, subjectId: 2, chapterId: 7 })).status, 409, 'archived refused');
    const tc = await A.req('POST', '/api/admin/topics', { courseId: 2, subjectId: 2, chapterId: 7, topicName: `${TAG} topic under archived` });
    assert.ok(tc.status >= 400, 'topic creation under archived chapter refused: ' + tc.status + ' ' + tc.text);
    assert.strictEqual((await A.req('PUT', '/api/admin/chapters/7', { archived: false })).status, 200);
    assert.ok(!readStore('chapters').find((c) => c.id === 7).archived, 'restored');
  });

  // ================================================================ RESOURCES (4 levels)
  await step('R1', '12 videos bulk-assigned to a chapter with no topics (course 2, chapter 6), appended in order', async () => {
    for (const c of [2, 3]) { const g = await grant(creds.student.id, c); assert.ok([200, 201, 409].includes(g.status), g.text); }
    const r = await A.req('POST', '/api/admin/library/videos/bulk-assign', { resourceIds: VIDEO_IDS, destinations: [{ courseId: 2, subjectId: 1, chapterId: 6, topicId: null }] });
    assert.strictEqual(r.status, 200, r.text);
    const rows = readStore('video-assignments').filter((a) => a.courseId === 2 && a.chapterId === 6 && !a.topicId && a.status === 'ACTIVE' && VIDEO_IDS.includes(a.resourceId));
    assert.strictEqual(rows.length, 12);
    assert.deepStrictEqual(rows.sort((a, b) => a.displayOrder - b.displayOrder).map((a) => a.resourceId), VIDEO_IDS, 'appended in request order');
    const again = await A.req('POST', '/api/admin/library/videos/bulk-assign', { resourceIds: [1001], destinations: [{ courseId: 2, subjectId: 1, chapterId: 6, topicId: null }] });
    assert.ok(again.status === 409 || again.status === 400, 'duplicate in the same placement refused: ' + again.status + ' ' + again.text);
    assert.strictEqual(readStore('video-assignments').filter((a) => a.resourceId === 1001 && a.courseId === 2 && a.chapterId === 6 && a.status === 'ACTIVE').length, 1, 'no duplicate row');
  });

  await step('R2', 'resource ordering in the chapter placement: persist, re-read, stale version -> 409', async () => {
    const context = { kind: 'VIDEO', courseId: 2, level: 'CHAPTER', subjectId: 1, chapterId: 6 };
    const g = await A.req('GET', '/api/admin/ordering?' + q({ scope: 'resources', ...context }));
    assert.strictEqual(g.status, 200, g.text);
    assert.ok(g.json.items.length >= 12, 'items: ' + g.json.items.length);
    const reversed = [...g.json.items].reverse().map((i) => i.key);
    const p = await A.req('PUT', '/api/admin/ordering', { scope: 'resources', context, orderedKeys: reversed, version: g.json.version });
    assert.strictEqual(p.status, 200, p.text);
    const g2 = await A.req('GET', '/api/admin/ordering?' + q({ scope: 'resources', ...context }));
    assert.deepStrictEqual(g2.json.items.map((i) => i.key), reversed, 'order persisted');
    const stale = await A.req('PUT', '/api/admin/ordering', { scope: 'resources', context, orderedKeys: g.json.items.map((i) => i.key), version: g.json.version });
    assert.strictEqual(stale.status, 409, 'stale version refused');
    assert.deepStrictEqual(stale.json.items.map((i) => i.key), reversed, '409 returns the current order');
    const g3 = await A.req('GET', '/api/admin/ordering?' + q({ scope: 'resources', ...context }));
    assert.deepStrictEqual(g3.json.items.map((i) => i.key), reversed, 'conflict changed nothing');
    ctx.savedAssignmentOrder = g3.json.items.filter((i) => i.key.startsWith('a')).map((i) => Number(i.key.slice(1)));
  });

  await step('R3', 'student classroom: chapter 6 lists the 12 videos once each, in the saved order', async () => {
    const c = await S.req('GET', '/api/student/classroom/2');
    assert.strictEqual(c.status, 200, c.text);
    const ch = findChapter(c.json.data, 6);
    const ours = ch.videos.filter((v) => VIDEO_IDS.includes(v.id));
    assert.strictEqual(ours.length, 12, 'twelve videos');
    assert.strictEqual(new Set(ours.map((v) => v.key)).size, 12, 'no duplicates');
    assert.deepStrictEqual(ours.map((v) => v.assignmentId), ctx.savedAssignmentOrder, 'saved order');
  });

  await step('R4', 'topic-, subject- and course-level resources in the reused context (course 3)', async () => {
    const t = await A.req('POST', '/api/admin/library/videos/bulk-assign', { resourceIds: [1001], destinations: [{ courseId: 3, subjectId: 1, chapterId: 5, topicId: 9 }] });
    assert.strictEqual(t.status, 200, t.text);
    const d = await A.req('POST', '/api/admin/library/documents/bulk-assign', { resourceIds: [2], destinations: [
      { courseId: 3, subjectId: null, chapterId: null, topicId: null },
      { courseId: 3, subjectId: 1, chapterId: 5, topicId: null },
      { courseId: 2, subjectId: 1, chapterId: 6, topicId: null }] });
    assert.strictEqual(d.status, 200, d.text);
    const s3 = await A.req('POST', '/api/admin/library/documents/bulk-assign', { resourceIds: [3], destinations: [{ courseId: 3, subjectId: 1, chapterId: null, topicId: null }] });
    assert.strictEqual(s3.status, 200, s3.text);
    const da = readStore('document-assignments').filter((a) => a.status === 'ACTIVE');
    ctx.d2c3course = da.find((a) => a.resourceId === 2 && a.courseId === 3 && a.subjectId == null).id;
    ctx.d2c3ch5 = da.find((a) => a.resourceId === 2 && a.courseId === 3 && a.chapterId === 5).id;
    ctx.d2c2ch6 = da.find((a) => a.resourceId === 2 && a.courseId === 2 && a.chapterId === 6).id;
    const c = await S.req('GET', '/api/student/classroom/3');
    assert.strictEqual(c.status, 200, c.text);
    const items = allItems(c.json.data);
    const topicVid = items.find((i) => i.type === 'VIDEO' && i.id === 1001);
    assert.ok(topicVid && topicVid.topicId === 9 && topicVid.chapterId === 5, 'video 1001 under topic 9 of the reused chapter: ' + JSON.stringify(topicVid));
    const courseRes = c.json.data.subjects.find((x) => x.subjectId === 0);
    assert.ok(courseRes && allItems({ subjects: [courseRes] }).some((i) => i.type === 'PDF' && i.id === 2), 'course-level document in "Course resources"');
    const subjDoc = items.find((i) => i.type === 'PDF' && i.id === 3);
    assert.ok(subjDoc && subjDoc.subjectId === 1 && subjDoc.chapterId < 0, 'subject-level document in the Physics resources block: ' + JSON.stringify(subjDoc));
    assert.ok(findTopic(c.json.data, 9) && findTopic(c.json.data, 10), 'reused topics visible in course 3');
    const c2 = await S.req('GET', '/api/student/classroom/2');
    assert.ok(!allItems(c2.json.data).some((i) => i.type === 'VIDEO' && i.id === 1001 && i.topicId === 9), 'course-3 topic assignment not shown in course 2');
  });

  await step('R5', 'access: student without entitlement refused; assignment of another course refused', async () => {
    assert.strictEqual((await N.req('GET', '/api/student/classroom/3')).status, 403);
    assert.strictEqual((await S.req('GET', `/api/student/classroom/3/document/2?assignment=${ctx.d2c2ch6}`)).status, 403, 'course-2 assignment under course 3');
    const ok = await S.req('GET', `/api/student/classroom/3/document/2?assignment=${ctx.d2c3ch5}`);
    assert.strictEqual(ok.status, 200, ok.text);
  });

  // ================================================================ PROGRESS PER PLACEMENT
  await step('P1', 'topic progress is independent per course context (topic 9: course 2 vs reused in course 3)', async () => {
    const a = await S.req('POST', '/api/student/progress/topics', { courseId: 2, topicId: 9, status: 'COMPLETED' });
    assert.strictEqual(a.status, 200, a.text);
    const b = await S.req('POST', '/api/student/progress/topics', { courseId: 3, topicId: 9, status: 'IN_PROGRESS' });
    assert.strictEqual(b.status, 200, b.text);
    assert.strictEqual(b.json.data.record.courseId, 3);
    const c2 = (await S.req('GET', '/api/student/classroom/2')).json.data;
    const c3 = (await S.req('GET', '/api/student/classroom/3')).json.data;
    assert.strictEqual(findTopic(c2, 9).status, 'COMPLETED');
    assert.strictEqual(findTopic(c3, 9).status, 'IN_PROGRESS', 'course 3 keeps its own state');
    const again = await S.req('POST', '/api/student/progress/topics', { courseId: 3, topicId: 9, status: 'IN_PROGRESS' });
    assert.strictEqual(again.status, 200, 'repeat in same context is an update, not a duplicate');
    const bad = await S.req('POST', '/api/student/progress/topics', { courseId: 3, topicId: 7, status: 'COMPLETED' });
    assert.ok(bad.status >= 400, 'topic not placed in course 3 refused: ' + bad.status);
  });

  await step('P2', 'document progress is independent per placement (same PDF in three placements)', async () => {
    const p = await S.req('POST', '/api/student/progress/content', { courseId: 3, contentType: 'PDF', contentIdentifier: `2@a${ctx.d2c3ch5}`, status: 'COMPLETED' });
    assert.strictEqual(p.status, 200, p.text);
    const c3 = allItems((await S.req('GET', '/api/student/classroom/3')).json.data).filter((i) => i.type === 'PDF' && i.id === 2);
    const byA = Object.fromEntries(c3.map((i) => [i.assignmentId, i.status]));
    assert.strictEqual(byA[ctx.d2c3ch5], 'COMPLETED', JSON.stringify(byA));
    assert.notStrictEqual(byA[ctx.d2c3course], 'COMPLETED', 'course-level placement independent');
    const c2 = allItems((await S.req('GET', '/api/student/classroom/2')).json.data).find((i) => i.type === 'PDF' && i.assignmentId === ctx.d2c2ch6);
    assert.ok(c2 && c2.status !== 'COMPLETED', 'course-2 placement independent');
    const cross = await S.req('POST', '/api/student/progress/content', { courseId: 3, contentType: 'PDF', contentIdentifier: `2@a${ctx.d2c2ch6}`, status: 'COMPLETED' });
    assert.ok(cross.status >= 400, 'assignment of another course refused');
  });

  // ================================================================ PLACEMENT REMOVAL
  await step('C4', 'removing a reused chapter: refused while content remains; then removed; master + home intact', async () => {
    const r1 = await A.req('DELETE', `/api/admin/academic/placements/chapter/${ctx.cp}`);
    assert.strictEqual(r1.status, 409, 'dependents block removal: ' + r1.text);
    for (const a of readStore('video-assignments').filter((x) => x.status === 'ACTIVE' && x.courseId === 3 && x.chapterId === 5)) assert.strictEqual((await A.req('DELETE', `/api/admin/library/videos/assignments/${a.id}`)).status, 200);
    for (const a of readStore('document-assignments').filter((x) => x.status === 'ACTIVE' && x.courseId === 3 && x.chapterId === 5)) assert.strictEqual((await A.req('DELETE', `/api/admin/library/documents/assignments/${a.id}`)).status, 200);
    for (const t of readStore('topic-placements').filter((x) => !x.origin && x.status === 'ACTIVE' && x.courseId === 3 && x.chapterId === 5)) {
      const rt = await A.req('DELETE', `/api/admin/academic/placements/topic/${t.id}`);
      assert.strictEqual(rt.status, 200, rt.text);
    }
    const r2 = await A.req('DELETE', `/api/admin/academic/placements/chapter/${ctx.cp}`);
    assert.strictEqual(r2.status, 200, r2.text);
    assert.ok(readStore('chapters').some((c) => c.id === 5 && c.courseId === 2), 'master and home intact');
    const origin = readStore('chapter-placements').find((r) => r.origin && r.chapterId === 5);
    if (origin) assert.strictEqual((await A.req('DELETE', `/api/admin/academic/placements/chapter/${origin.id}`)).status, 409, 'home placement cannot be removed');
    const c3 = (await S.req('GET', '/api/student/classroom/3')).json.data;
    assert.ok(!findChapter(c3, 5), 'chapter gone from course 3');
    const c2 = (await S.req('GET', '/api/student/classroom/2')).json.data;
    assert.strictEqual(findTopic(c2, 9).status, 'COMPLETED', 'home progress intact');
  });

  // ================================================================ GLOBAL ORDERING
  await step('O1', 'ordering of courses / subjects / exams / test series / course-subjects / chapters / topics: persist + 409', async () => {
    const cases = [['courses', {}], ['subjects', {}], ['exams', {}], ['test-series', {}], ['course-subjects', { courseId: 3 }], ['chapters', { courseId: 2, subjectId: 1 }], ['topics', { courseId: 2, chapterId: 5 }]];
    for (const [scope, context] of cases) {
      const g = await A.req('GET', '/api/admin/ordering?' + q({ scope, ...context }));
      assert.strictEqual(g.status, 200, scope + ' ' + g.text);
      if (g.json.items.length < 2) { console.log(`     (${scope}: fewer than 2 items, skipped)`); continue; }
      const keys = g.json.items.map((i) => i.key);
      const swapped = [keys[1], keys[0], ...keys.slice(2)];
      const p = await A.req('PUT', '/api/admin/ordering', { scope, context, orderedKeys: swapped, version: g.json.version });
      assert.strictEqual(p.status, 200, scope + ' save ' + p.text);
      const g2 = await A.req('GET', '/api/admin/ordering?' + q({ scope, ...context }));
      assert.deepStrictEqual(g2.json.items.map((i) => i.key), swapped, scope + ' persisted');
      assert.deepStrictEqual(g2.json.items.map((i) => i.displayOrder), swapped.map((_, i) => i + 1), scope + ' renumbered 1..n');
      assert.strictEqual((await A.req('PUT', '/api/admin/ordering', { scope, context, orderedKeys: keys, version: g.json.version })).status, 409, scope + ' stale 409');
      const bad = await A.req('PUT', '/api/admin/ordering', { scope, context, orderedKeys: swapped.slice(1), version: g2.json.version });
      assert.ok(bad.status === 400 || bad.status === 409, scope + ' incomplete key list refused: ' + bad.status);
      assert.strictEqual((await A.req('PUT', '/api/admin/ordering', { scope, context, orderedKeys: keys, version: g2.json.version })).status, 200, scope + ' restore');
    }
    assert.ok([401, 403].includes((await S.req('GET', '/api/admin/ordering?scope=courses')).status));
    assert.strictEqual((await A.req('GET', '/api/admin/ordering?scope=nope')).status, 400);
  });

  await step('O2', 'saved Test Series order is applied server-side to the admin list', async () => {
    const g = await A.req('GET', '/api/admin/ordering?scope=test-series');
    if (g.json.items.length < 2) return;
    const keys = g.json.items.map((i) => i.key);
    const rev = [...keys].reverse();
    assert.strictEqual((await A.req('PUT', '/api/admin/ordering', { scope: 'test-series', context: {}, orderedKeys: rev, version: g.json.version })).status, 200);
    const list = await A.req('GET', '/api/admin/test-series');
    const admin = (list.json.data || []).map((t) => String(t.id)).filter((k) => rev.includes(k));
    assert.deepStrictEqual(admin, rev, 'admin list follows saved order');
    const g2 = await A.req('GET', '/api/admin/ordering?scope=test-series');
    await A.req('PUT', '/api/admin/ordering', { scope: 'test-series', context: {}, orderedKeys: keys, version: g2.json.version });
  });

  // ================================================================ DRAFTS
  await step('D1', 'server drafts: create, read, version conflict 409, update, delete; record never changed', async () => {
    const chBefore = hashStore('chapters');
    const base = { entityType: 'chapter', entityKey: '5', data: { chapterName: `${TAG} draft name` }, baseVersion: 'x' };
    const p1 = await A.req('PUT', '/api/admin/drafts', { ...base, expectedVersion: null });
    assert.strictEqual(p1.status, 200, p1.text);
    assert.strictEqual(p1.json.draft.version, 1);
    const g = await A.req('GET', '/api/admin/drafts?entityType=chapter&entityKey=5');
    assert.strictEqual(g.json.draft.data.chapterName, `${TAG} draft name`);
    const stale = await A.req('PUT', '/api/admin/drafts', { ...base, data: { chapterName: 'other tab' }, expectedVersion: null });
    assert.strictEqual(stale.status, 409, 'a second "new" save against an existing draft conflicts: ' + stale.text);
    assert.strictEqual((await A.req('PUT', '/api/admin/drafts', { ...base, expectedVersion: 7 })).status, 409);
    const p2 = await A.req('PUT', '/api/admin/drafts', { ...base, data: { chapterName: 'v2' }, expectedVersion: 1 });
    assert.strictEqual(p2.status, 200, p2.text);
    assert.strictEqual(p2.json.draft.version, 2);
    assert.strictEqual(hashStore('chapters'), chBefore, 'chapter record untouched by drafts');
    const list = await A.req('GET', '/api/admin/drafts?entityType=chapter');
    assert.ok(list.json.drafts.some((d) => d.entityKey === '5' && d.data === undefined), 'list returns metadata only');
    assert.strictEqual((await A.req('DELETE', '/api/admin/drafts?entityType=chapter&entityKey=5&version=1')).status, 409, 'delete with stale version refused');
    assert.strictEqual((await A.req('DELETE', '/api/admin/drafts?entityType=chapter&entityKey=5&version=2')).status, 200);
    assert.strictEqual((await A.req('GET', '/api/admin/drafts?entityType=chapter&entityKey=5')).json.draft, null);
    assert.strictEqual(hashStore('chapters'), chBefore);
  });

  await step('D2', 'drafts: validation, size cap, permissions, per-admin isolation', async () => {
    assert.strictEqual((await A.req('PUT', '/api/admin/drafts', { entityType: 'nope', entityKey: '1', data: {} })).status, 400);
    assert.strictEqual((await A.req('PUT', '/api/admin/drafts', { entityType: 'chapter', entityKey: '../x', data: {} })).status, 400);
    const big = await A.req('PUT', '/api/admin/drafts', { entityType: 'chapter', entityKey: 'new', data: { blob: 'x'.repeat(600 * 1024) } });
    assert.ok([400, 413].includes(big.status), 'oversize refused: ' + big.status);
    assert.ok([401, 403].includes((await S.req('PUT', '/api/admin/drafts', { entityType: 'chapter', entityKey: 'new', data: {} })).status), 'student refused');
    assert.ok([401, 403].includes((await S.req('GET', '/api/admin/drafts?entityType=chapter&entityKey=new')).status));
    const mine = await A.req('PUT', '/api/admin/drafts', { entityType: 'blog', entityKey: 'new', data: { formData: { title: 'x' } }, expectedVersion: null });
    assert.strictEqual(mine.status, 200, mine.text);
    const fac = await F.req('GET', '/api/admin/drafts?entityType=blog&entityKey=new');
    assert.ok(fac.status !== 200 || fac.json.draft === null, 'another administrator never sees my draft');
    const ts = await A.req('PUT', '/api/admin/drafts', { entityType: 'test-series-questions', entityKey: '1', data: { questionIds: [1, 2] }, expectedVersion: null });
    assert.strictEqual(ts.status, 200, 'test-series-questions draft entity: ' + ts.text);
    await A.req('DELETE', '/api/admin/drafts?entityType=test-series-questions&entityKey=1');
    await A.req('DELETE', '/api/admin/drafts?entityType=blog&entityKey=new');
  });

  await step('D3', 'a draft of a published blog never changes the article', async () => {
    const pub = readStore('blogs').find((b) => b.status === 'Published');
    if (!pub) { console.log('     (no published blog in this copy, skipped)'); return; }
    const before = JSON.stringify(pub);
    const r = await A.req('PUT', '/api/admin/drafts', { entityType: 'blog', entityKey: String(pub.id), data: { formData: { ...pub, status: 'Draft', title: 'changed' } }, baseVersion: pub.updatedAt, expectedVersion: null });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(JSON.stringify(readStore('blogs').find((b) => b.id === pub.id)), before, 'published article unchanged');
    await A.req('DELETE', `/api/admin/drafts?entityType=blog&entityKey=${pub.id}`);
  });

  await step('T1', 'Test Series question list: stale expectedVersion -> 409, nothing changed', async () => {
    const ts = readStore('test-series').find((t) => (t.questionIds || []).length >= 2 && t.version !== undefined);
    if (!ts) { console.log('     (no versioned test series with 2+ questions, skipped)'); return; }
    const before = JSON.stringify(ts);
    const r = await A.req('PUT', `/api/admin/test-series/${ts.id}/questions`, { questionIds: [...ts.questionIds].reverse(), expectedVersion: Number(ts.version) - 1 });
    assert.strictEqual(r.status, 409, r.text);
    assert.strictEqual(JSON.stringify(readStore('test-series').find((t) => t.id === ts.id)), before);
  });

  const failed = results.filter(([, s]) => s === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? ' — FAILED: ' + failed.map(([i]) => i).join(', ') : ''}`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
