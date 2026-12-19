#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — Academic libraries upgrade: inventory + placement backfill (re-runnable).
//
//   node scripts/academic-upgrade.js inventory [--out <file.json>]
//   node scripts/academic-upgrade.js backfill --operator "<name>" [--confirm]
//   (production: tenq-operator academic-upgrade <inventory|backfill> ...)
//
// inventory  READ-ONLY. Counts every academic store, checks ids / foreign keys / duplicates, lists
//            the placement mapping (old master fields -> origin placement), and — when DATABASE_URL
//            is set — inventories learning.student_topic_progress: duplicates on the new key
//            (user, course, chapter, topic), rows whose recorded course/chapter differs from the
//            topic's current home (AMBIGUOUS: reported, never re-mapped), rows pointing at
//            missing topics/courses. Writes nothing (except --out, which must be outside the store).
// backfill   Dry run by default. With --confirm: writes exactly ONE origin placement row per
//            chapter (course + subject + chapter) and per topic (course + chapter + topic), taken
//            from the master's CURRENT fields; preserves every id; never touches a master, an
//            assignment or any progress; skips masters whose parent is missing (reported, not
//            guessed). Copies the placement stores to <DATA_STORE_DIR>/audit/academic-backfill-<ts>/
//            first, writes under the application's own lock, then re-reads and verifies, and
//            appends an audit line to <DATA_STORE_DIR>/audit/operations.log.jsonl.
//            Idempotent: a second run finds nothing to do.
//
// Rollback: the backfill only ADDS origin rows. Reads never depend on them (the master's fields
// stay authoritative for the home context), so rollback = restore the two placement files from the
// audit copy (or delete the rows with origin:true). The previous release ignores these files.
// Exit codes: 0 ok, 2 refused, 3 ambiguity found (backfill of the affected rows skipped), 1 error.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const TOOL = 'academic-upgrade/1.0.0';

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
    else out._.push(a);
  }
  return out;
}
function refuse(msg) { console.log(JSON.stringify({ tool: TOOL, status: 'REFUSED', reason: msg }, null, 2)); process.exit(2); }

async function loadApp(rel) {
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true, moduleCache: true });
  return jiti.import(path.join(FRONTEND, rel));
}

const n = (v) => Number(v);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const STORES = ['courses.json', 'subjects.json', 'course-subjects.json', 'chapters.json', 'topics.json', 'videos.json', 'documents.json',
  'video-assignments.json', 'document-assignments.json', 'chapter-placements.json', 'topic-placements.json'];

function dupIds(rows) {
  const seen = new Set();
  const d = [];
  for (const r of rows) { const id = n(r && r.id); if (seen.has(id)) d.push(id); seen.add(id); }
  return d;
}

async function loadStores(store) {
  const out = {};
  for (const f of STORES) out[f] = store.readJsonArray(f); // strict: a corrupted store aborts
  return out;
}

function fingerprint(store) {
  const fp = {};
  for (const f of STORES) {
    const p = store.jsonStorePaths(f).find((x) => fs.existsSync(x));
    fp[f] = p ? { sha256: sha(fs.readFileSync(p)), bytes: fs.statSync(p).size } : { missing: true };
  }
  return fp;
}

/** Placement plan + foreign-key report from the current masters. Pure. */
function analyse(s) {
  const courses = new Map(s['courses.json'].map((c) => [n(c.id), c]));
  const subjects = new Map(s['subjects.json'].map((x) => [n(x.id), x]));
  const assigned = new Set(s['course-subjects.json'].map((r) => `${n(r.courseId)}:${n(r.subjectId)}`));
  const chapters = new Map(s['chapters.json'].map((c) => [n(c.id), c]));
  const cpRows = s['chapter-placements.json'];
  const tpRows = s['topic-placements.json'];
  const cOrigin = new Map();
  const tOrigin = new Map();
  const report = { chapterOriginDuplicates: [], topicOriginDuplicates: [], chapterOriginDrift: [], topicOriginDrift: [] };
  for (const r of cpRows) if (r.origin) { if (cOrigin.has(n(r.chapterId))) report.chapterOriginDuplicates.push(r.id); else cOrigin.set(n(r.chapterId), r); }
  for (const r of tpRows) if (r.origin) { if (tOrigin.has(n(r.topicId))) report.topicOriginDuplicates.push(r.id); else tOrigin.set(n(r.topicId), r); }

  const issues = { chaptersMissingCourse: [], chaptersMissingSubject: [], chaptersSubjectNotAssigned: [], topicsMissingChapter: [], topicsContextMismatch: [] };
  const plan = { chapters: [], topics: [] };
  const mapping = { chapters: [], topics: [] };

  for (const ch of s['chapters.json']) {
    const id = n(ch.id);
    const ctx = { chapterId: id, courseId: n(ch.courseId), subjectId: n(ch.subjectId), displayOrder: n(ch.displayOrder) || 0 };
    if (!courses.has(ctx.courseId)) { issues.chaptersMissingCourse.push(id); continue; }
    if (!subjects.has(ctx.subjectId)) { issues.chaptersMissingSubject.push(id); continue; }
    if (!assigned.has(`${ctx.courseId}:${ctx.subjectId}`)) issues.chaptersSubjectNotAssigned.push(id); // reported; mirrors the master as it is
    const existing = cOrigin.get(id);
    if (existing) {
      if (n(existing.courseId) !== ctx.courseId || n(existing.subjectId) !== ctx.subjectId) report.chapterOriginDrift.push({ chapterId: id, row: existing.id, recorded: { courseId: n(existing.courseId), subjectId: n(existing.subjectId) }, master: { courseId: ctx.courseId, subjectId: ctx.subjectId } });
      mapping.chapters.push({ ...ctx, placementRowId: existing.id, state: 'already-backfilled' });
    } else {
      plan.chapters.push(ctx);
      mapping.chapters.push({ ...ctx, placementRowId: null, state: 'to-backfill' });
    }
  }
  for (const t of s['topics.json']) {
    const id = n(t.id);
    const ch = chapters.get(n(t.chapterId));
    if (!ch) { issues.topicsMissingChapter.push(id); continue; }
    if (n(ch.courseId) !== n(t.courseId) || n(ch.subjectId) !== n(t.subjectId)) {
      // The topic's own course/subject disagree with its chapter: which is right cannot be decided
      // safely, so the topic is NOT backfilled and is reported for a human decision.
      issues.topicsContextMismatch.push({ topicId: id, topic: { courseId: n(t.courseId), subjectId: n(t.subjectId) }, chapter: { chapterId: n(ch.id), courseId: n(ch.courseId), subjectId: n(ch.subjectId) } });
      continue;
    }
    const ctx = { topicId: id, courseId: n(t.courseId), chapterId: n(t.chapterId), displayOrder: n(t.displayOrder) || 0 };
    const existing = tOrigin.get(id);
    if (existing) {
      if (n(existing.courseId) !== ctx.courseId || n(existing.chapterId) !== ctx.chapterId) report.topicOriginDrift.push({ topicId: id, row: existing.id, recorded: { courseId: n(existing.courseId), chapterId: n(existing.chapterId) }, master: { courseId: ctx.courseId, chapterId: ctx.chapterId } });
      mapping.topics.push({ ...ctx, placementRowId: existing.id, state: 'already-backfilled' });
    } else {
      plan.topics.push(ctx);
      mapping.topics.push({ ...ctx, placementRowId: null, state: 'to-backfill' });
    }
  }
  // Assignments that point at contexts that no longer exist (reported only).
  const assignmentIssues = {};
  for (const f of ['video-assignments.json', 'document-assignments.json']) {
    const bad = [];
    for (const a of s[f]) {
      if (a.status && a.status !== 'ACTIVE') continue;
      if (!courses.has(n(a.courseId))) bad.push({ id: a.id, reason: 'course missing' });
      else if (a.chapterId != null && !chapters.has(n(a.chapterId))) bad.push({ id: a.id, reason: 'chapter missing' });
    }
    assignmentIssues[f] = bad;
  }
  return { plan, mapping, issues, report, assignmentIssues };
}

/** A read-only SQL client: PostgreSQL via DATABASE_URL, or (isolated test copies only) a PGlite directory. */
async function sqlClient() {
  if (process.env.DATABASE_URL) {
    const { Client } = require(path.join(FRONTEND, 'node_modules', 'pg'));
    const { postgresPoolTarget } = await loadApp('lib/db-tls.ts');
    const c = new Client(postgresPoolTarget(process.env.DATABASE_URL));
    await c.connect();
    return { query: (sql) => c.query(sql), end: () => c.end() };
  }
  const dir = process.env.ISOLATED_PGLITE_DIR;
  if (dir) {
    // Isolated copies only (the server using that directory must be stopped).
    const { PGlite } = await import(require('url').pathToFileURL(path.join(FRONTEND, 'node_modules', '@electric-sql', 'pglite', 'dist', 'index.js')).href);
    const db = new PGlite(dir);
    await db.waitReady;
    return { query: (sql) => db.query(sql), end: () => db.close() };
  }
  return null;
}

async function progressInventory(s) {
  const c = await sqlClient();
  if (!c) return { skipped: 'DATABASE_URL not set' };
  try {
    await c.query('BEGIN READ ONLY');
    const has = (await c.query(`SELECT to_regclass('learning.student_topic_progress') AS t, to_regclass('learning.student_content_progress') AS c`)).rows[0];
    if (!has.t) { await c.query('ROLLBACK'); return { skipped: 'learning.student_topic_progress does not exist' }; }
    const total = (await c.query(`SELECT COUNT(*)::int AS rows, COUNT(DISTINCT user_id)::int AS users, COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed FROM learning.student_topic_progress`)).rows[0];
    const dupNew = (await c.query(`SELECT COUNT(*)::int AS groups FROM (SELECT 1 FROM learning.student_topic_progress GROUP BY user_id, course_id, chapter_id, topic_id HAVING COUNT(*) > 1) d`)).rows[0].groups;
    const dupOld = (await c.query(`SELECT COUNT(*)::int AS groups FROM (SELECT 1 FROM learning.student_topic_progress GROUP BY user_id, topic_id HAVING COUNT(*) > 1) d`)).rows[0].groups;
    const rows = (await c.query(`SELECT topic_id, course_id, chapter_id, subject_id, COUNT(*)::int AS n FROM learning.student_topic_progress GROUP BY 1,2,3,4`)).rows;
    const idx = (await c.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'learning' AND tablename = 'student_topic_progress' ORDER BY 1`)).rows.map((r) => r.indexname);
    const cons = (await c.query(`SELECT conname FROM pg_constraint WHERE conrelid = 'learning.student_topic_progress'::regclass ORDER BY 1`)).rows.map((r) => r.conname);
    const content = has.c ? (await c.query(`SELECT content_type, COUNT(*)::int AS rows, COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed FROM learning.student_content_progress GROUP BY 1 ORDER BY 1`)).rows : [];
    await c.query('ROLLBACK');
    const topics = new Map(s['topics.json'].map((t) => [n(t.id), t]));
    const courses = new Set(s['courses.json'].map((x) => n(x.id)));
    const reuse = new Set(s['topic-placements.json'].filter((r) => !r.origin && r.status === 'ACTIVE').map((r) => `${n(r.topicId)}:${n(r.courseId)}:${n(r.chapterId)}`));
    const matchesHome = [], matchesReuse = [], ambiguous = [], missingTopic = [], missingCourse = [];
    for (const r of rows) {
      const t = topics.get(n(r.topic_id));
      const g = { topicId: n(r.topic_id), courseId: n(r.course_id), chapterId: n(r.chapter_id), subjectId: n(r.subject_id), rows: r.n };
      if (!courses.has(g.courseId)) missingCourse.push(g);
      if (!t) { missingTopic.push(g); continue; }
      if (n(t.courseId) === g.courseId && n(t.chapterId) === g.chapterId) matchesHome.push(g);
      else if (reuse.has(`${g.topicId}:${g.courseId}:${g.chapterId}`)) matchesReuse.push(g);
      // No current placement of the topic in the recorded course/chapter (topic moved, or a reuse
      // placement was removed). Kept exactly as recorded; reported for a human decision.
      else ambiguous.push({ ...g, home: { courseId: n(t.courseId), chapterId: n(t.chapterId) } });
    }
    const sum = (a) => a.reduce((m, g) => m + g.rows, 0);
    return {
      table: 'learning.student_topic_progress', ...total,
      duplicatesOnNewKey: dupNew, duplicatesOnOldKey: dupOld,
      rowsMatchingTopicHome: sum(matchesHome),
      rowsMatchingReusePlacement: sum(matchesReuse),
      rowsAmbiguous: sum(ambiguous), ambiguousGroups: ambiguous,
      rowsMissingTopic: sum(missingTopic), missingTopicGroups: missingTopic,
      rowsMissingCourse: sum(missingCourse),
      indexes: idx, constraints: cons,
      contentProgress: content,
      note: 'Ambiguous rows keep their recorded course/chapter; they are NOT re-mapped or duplicated by this tool.',
    };
  } finally {
    await c.end().catch(() => {});
  }
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  if (cmd !== 'inventory' && cmd !== 'backfill') refuse('usage: academic-upgrade <inventory|backfill> [--operator "<name>"] [--confirm] [--out file]');
  const dataDir = process.env.DATA_STORE_DIR && process.env.DATA_STORE_DIR.trim();
  if (!dataDir || !path.isAbsolute(dataDir) || !fs.existsSync(dataDir)) refuse('DATA_STORE_DIR must point at the existing data store.');
  const store = await loadApp('lib/academic/json-store.ts');
  const { CHAPTER_PLACEMENTS, TOPIC_PLACEMENTS } = await loadApp('lib/academic/placements.ts');

  for (const f of ['courses.json', 'chapters.json']) {
    if (!store.jsonStorePaths(f).some((p) => fs.existsSync(p))) refuse(`${f} not found under DATA_STORE_DIR (${dataDir}); refusing to report an empty inventory for what may be the wrong directory.`);
  }
  const s = await loadStores(store);
  const counts = Object.fromEntries(STORES.map((f) => [f, s[f].length]));
  const duplicates = Object.fromEntries(STORES.map((f) => [f, dupIds(s[f])]).filter(([, d]) => d.length));
  const a1 = analyse(s);
  const ambiguity = a1.issues.topicsContextMismatch.length + a1.report.chapterOriginDuplicates.length + a1.report.topicOriginDuplicates.length;

  if (cmd === 'inventory') {
    const progress = await progressInventory(s);
    const out = {
      tool: TOOL, status: 'OK', mode: 'READ_ONLY', at: new Date().toISOString(), dataDir,
      counts, duplicateIds: duplicates, fingerprint: fingerprint(store),
      placements: {
        chapterOriginRows: s[CHAPTER_PLACEMENTS].filter((r) => r.origin).length,
        chapterReuseActive: s[CHAPTER_PLACEMENTS].filter((r) => !r.origin && r.status === 'ACTIVE').length,
        topicOriginRows: s[TOPIC_PLACEMENTS].filter((r) => r.origin).length,
        topicReuseActive: s[TOPIC_PLACEMENTS].filter((r) => !r.origin && r.status === 'ACTIVE').length,
        toBackfill: { chapters: a1.plan.chapters.length, topics: a1.plan.topics.length },
      },
      foreignKeyIssues: a1.issues, originRowReport: a1.report, assignmentIssues: a1.assignmentIssues,
      mapping: a1.mapping, progress,
    };
    const text = JSON.stringify(out, null, 2);
    if (a.out) {
      const target = path.resolve(a.out);
      if (target.startsWith(path.resolve(dataDir) + path.sep)) refuse('--out must be outside the data store.');
      fs.writeFileSync(target, text);
    }
    console.log(text);
    process.exit(ambiguity || (progress && progress.rowsAmbiguous) ? 3 : 0);
  }

  // ---- backfill ----
  const operator = String(a.operator || '').trim();
  if (operator.length < 2) refuse('--operator "<name>" is required.');
  if (Object.keys(duplicates).length) refuse(`duplicate ids in ${Object.keys(duplicates).join(', ')}; resolve before backfilling.`);
  const plan = { chapters: a1.plan.chapters.length, topics: a1.plan.topics.length };
  const skipped = { ...a1.issues };
  if (!a.confirm) {
    console.log(JSON.stringify({ tool: TOOL, status: 'DRY_RUN', plan, skipped, originRowReport: a1.report, counts, note: 'Nothing written. Re-run with --confirm to write the origin rows.' }, null, 2));
    process.exit(ambiguity ? 3 : 0);
  }
  if (plan.chapters === 0 && plan.topics === 0) {
    console.log(JSON.stringify({ tool: TOOL, status: 'NOTHING_TO_DO', counts, skipped }, null, 2));
    process.exit(ambiguity ? 3 : 0);
  }
  const before = fingerprint(store);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const auditDir = path.join(dataDir, 'audit', `academic-backfill-${ts}`);
  fs.mkdirSync(auditDir, { recursive: true });
  for (const f of [CHAPTER_PLACEMENTS, TOPIC_PLACEMENTS]) {
    const p = store.jsonStorePaths(f).find((x) => fs.existsSync(x));
    fs.writeFileSync(path.join(auditDir, f), p ? fs.readFileSync(p) : '[]');
  }
  fs.writeFileSync(path.join(auditDir, 'fingerprint-before.json'), JSON.stringify(before, null, 2));

  const now = new Date().toISOString();
  const actor = `${operator} (academic-upgrade backfill)`;
  const written = await store.mutateJsonStores([CHAPTER_PLACEMENTS, TOPIC_PLACEMENTS], (rows) => {
    // Re-plan under the lock (a concurrent write may have added origin rows meanwhile).
    const fresh = analyse({ ...s, [CHAPTER_PLACEMENTS]: rows[CHAPTER_PLACEMENTS], [TOPIC_PLACEMENTS]: rows[TOPIC_PLACEMENTS] });
    const cp = rows[CHAPTER_PLACEMENTS];
    const tp = rows[TOPIC_PLACEMENTS];
    let cid = store.nextId(cp);
    let tid = store.nextId(tp);
    for (const c of fresh.plan.chapters) cp.push({ id: cid++, courseId: c.courseId, subjectId: c.subjectId, chapterId: c.chapterId, displayOrder: c.displayOrder, status: 'ACTIVE', origin: true, createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor });
    for (const t of fresh.plan.topics) tp.push({ id: tid++, courseId: t.courseId, chapterId: t.chapterId, topicId: t.topicId, displayOrder: t.displayOrder, status: 'ACTIVE', origin: true, createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor });
    return { rows: { [CHAPTER_PLACEMENTS]: cp, [TOPIC_PLACEMENTS]: tp }, result: { chapters: fresh.plan.chapters.length, topics: fresh.plan.topics.length } };
  }, (file, rows) => {
    const key = file === CHAPTER_PLACEMENTS ? 'chapterId' : 'topicId';
    const seen = new Set();
    for (const r of rows) {
      if (!r.origin) continue;
      if (seen.has(n(r[key]))) throw new Error(`validation: two origin rows for ${key} ${r[key]} in ${file}`);
      seen.add(n(r[key]));
    }
    if (new Set(rows.map((r) => n(r.id))).size !== rows.length) throw new Error(`validation: duplicate row ids in ${file}`);
  });

  // Verify: re-read everything; masters and assignments must be byte-identical; each placed master
  // has exactly one origin row matching its current fields.
  const after = fingerprint(store);
  const changedOther = STORES.filter((f) => f !== CHAPTER_PLACEMENTS && f !== TOPIC_PLACEMENTS && JSON.stringify(before[f]) !== JSON.stringify(after[f]));
  const s2 = await loadStores(store);
  const a2 = analyse(s2);
  const verify = {
    otherStoresUnchanged: changedOther.length === 0, changedOther,
    remainingToBackfill: { chapters: a2.plan.chapters.length, topics: a2.plan.topics.length },
    originDrift: a2.report.chapterOriginDrift.length + a2.report.topicOriginDrift.length,
    originDuplicates: a2.report.chapterOriginDuplicates.length + a2.report.topicOriginDuplicates.length,
    chapterOriginRows: s2[CHAPTER_PLACEMENTS].filter((r) => r.origin).length,
    topicOriginRows: s2[TOPIC_PLACEMENTS].filter((r) => r.origin).length,
  };
  const ok = verify.otherStoresUnchanged && verify.remainingToBackfill.chapters === 0 && verify.remainingToBackfill.topics === 0 && verify.originDrift === 0 && verify.originDuplicates === 0;
  fs.writeFileSync(path.join(auditDir, 'fingerprint-after.json'), JSON.stringify(after, null, 2));
  const line = { at: new Date().toISOString(), tool: TOOL, op: 'academic-placement-backfill', operator, written, verify, auditDir, ok };
  fs.mkdirSync(path.join(dataDir, 'audit'), { recursive: true });
  fs.appendFileSync(path.join(dataDir, 'audit', 'operations.log.jsonl'), JSON.stringify(line) + '\n');
  console.log(JSON.stringify({ tool: TOOL, status: ok ? 'APPLIED' : 'VERIFY_FAILED', written, verify, skipped, auditDir, rollback: `restore ${CHAPTER_PLACEMENTS} and ${TOPIC_PLACEMENTS} from ${auditDir}` }, null, 2));
  process.exit(ok ? (ambiguity ? 3 : 0) : 1);
}

main().catch((e) => { console.error(JSON.stringify({ tool: TOOL, status: 'ERROR', error: String(e && e.message || e) })); process.exit(1); });
