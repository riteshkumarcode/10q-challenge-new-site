#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — one-time data migration: Course -> Test Series -> Question (owner-approved 2026-12-13)
//
//   node scripts/migrate-question-test-series.js --operator "<name>" [--confirm]
//   (production: tenq-operator question-series-migrate --operator "<name>" [--confirm])
//
// Without --confirm: prints the plan and writes NOTHING.
//
// What it does (owner decisions of 2026-12-13):
//   1. Test series without a course get one by exam: a series' examTag must match exactly ONE course
//      (course examTag or exam; "JEE Main" matches exam "JEE"). No match / several matches -> left
//      unassigned and flagged (e.g. COMEDK: no COMEDK course exists). No course is invented.
//      The mapping may point at an ARCHIVED course (BITSAT); that is accepted for this migration only.
//   2. Each question belongs to exactly ONE test series: its first series (lowest id) keeps the
//      original question; for every OTHER series that lists it, an identical copy is created
//      (copiedFromQuestionId = original id) and replaces the original IN THE SAME POSITION of that
//      series' list. Nothing is deleted; published papers keep all their questions.
//      Papers with student attempts get an immutable version snapshot of their old list first
//      (the application's own updateTestSeries), so results of past attempts stay exact.
//   3. The legacy direct course link stored on questions (courseId) is removed: the course is
//      derived through the test series.
//   4. Questions that no series lists stay unassigned and are flagged in the admin panel.
//
// Safety: refuses while any affected paper has an IN_PROGRESS attempt; copies questions.json and
// test-series.json into <DATA_STORE_DIR>/audit/question-series-migration-<ts>/ before writing;
// idempotent (a re-run reuses existing copies and changes nothing once migrated); ends with the
// integrity check and an audit line in <DATA_STORE_DIR>/audit/operations.log.jsonl.
// Exit codes: 0 ok, 2 refused, 1 error.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const FRONTEND = path.join(REPO, 'frontend');
const TOOL = 'migrate-question-test-series/1.0.0';

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') out.confirm = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; }
  }
  return out;
}
function refuse(msg) { console.log(JSON.stringify({ tool: TOOL, status: 'REFUSED', reason: msg }, null, 2)); process.exit(2); }

async function loadApp(rel) {
  const { createJiti } = require(path.join(FRONTEND, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(FRONTEND, 'package.json'), { alias: { '@': FRONTEND }, interopDefault: true, moduleCache: true });
  return jiti.import(path.join(FRONTEND, rel));
}

const norm = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');

function matchCourse(series, courses) {
  const tag = norm(series.examTag);
  if (!tag) return { courseId: null, reason: 'series has no exam tag' };
  const hits = courses.filter((c) => {
    const keys = [norm(c.examTag), norm(c.exam)].filter(Boolean);
    return keys.some((k) => k === tag || tag.startsWith(`${k} `));
  });
  if (hits.length === 1) return { courseId: Number(hits[0].id), courseTitle: hits[0].title, archived: hits[0].isActive === false || Boolean(hits[0].archivedAt) };
  return { courseId: null, reason: hits.length ? `several courses match exam "${series.examTag}"` : `no course for exam "${series.examTag}"` };
}

(async () => {
  const a = args(process.argv.slice(2));
  const operator = String(a.operator || '').trim();
  if (operator.length < 2) refuse('--operator "<name>" is required.');
  const dataDir = process.env.DATA_STORE_DIR && process.env.DATA_STORE_DIR.trim();
  if (!dataDir || !path.isAbsolute(dataDir) || !fs.existsSync(dataDir)) refuse('DATA_STORE_DIR must point at the existing data store.');

  const Q = await loadApp('lib/db/questions.ts');
  const T = await loadApp('lib/db/test-series.ts');
  const C = await loadApp('lib/db/courses.ts');
  const D = await loadApp('lib/db/dependency-scan.ts');
  const REL = await loadApp('lib/db/question-series.ts');

  const courses = C.readCoursesFromDb();
  const series = T.readTestSeriesFromDb().slice().sort((x, y) => x.id - y.id);
  const questions = Q.readQuestionsFromDb();
  const attempts = D.readJsonArrayUnion('test-attempts.json');

  // ---- 1. Course per series ---------------------------------------------------------------------
  const courseAssignments = [];
  const unassignedSeries = [];
  for (const s of series) {
    if (s.courseId) continue;
    const m = matchCourse(s, courses);
    if (m.courseId) courseAssignments.push({ seriesId: s.id, title: s.title, examTag: s.examTag, courseId: m.courseId, courseTitle: m.courseTitle, courseArchived: m.archived });
    else unassignedSeries.push({ seriesId: s.id, title: s.title, examTag: s.examTag, reason: m.reason });
  }

  // ---- 2. One series per question ------------------------------------------------------------------
  const byId = new Map(questions.map((q) => [Number(q.id), q]));
  let nextId = questions.reduce((m, q) => Math.max(m, Number(q.id) || 0), 0) + 1;
  const primary = [];          // { questionId, seriesId }
  const copies = [];           // { originalId, seriesId, newId, reused }
  const unassignedQuestions = [];
  const newLists = new Map();  // seriesId -> new questionIds
  for (const q of questions) {
    if (q.copiedFromQuestionId) continue; // copies are handled with their original
    const lists = series.filter((s) => (s.questionIds || []).map(Number).includes(Number(q.id)));
    if (!lists.length) { if (!q.testSeriesId) unassignedQuestions.push(q.id); continue; }
    const keep = lists.find((s) => Number(s.id) === Number(q.testSeriesId)) || lists[0];
    if (Number(q.testSeriesId) !== Number(keep.id)) primary.push({ questionId: q.id, seriesId: keep.id });
    for (const s of lists) {
      if (s.id === keep.id) continue;
      const existingCopy = questions.find((x) => Number(x.copiedFromQuestionId) === Number(q.id) && Number(x.testSeriesId) === Number(s.id));
      const newId = existingCopy ? Number(existingCopy.id) : nextId++;
      copies.push({ originalId: q.id, seriesId: s.id, newId, reused: Boolean(existingCopy) });
      const list = newLists.get(s.id) || (s.questionIds || []).map(Number);
      newLists.set(s.id, list.map((x) => (x === Number(q.id) ? newId : x)));
    }
  }
  const legacyCourse = questions.filter((q) => q.courseId !== undefined).map((q) => q.id);
  const affectedSeries = [...new Set([...newLists.keys(), ...courseAssignments.map((c) => c.seriesId)])];

  const inProgress = attempts.filter((t) => t.status === 'IN_PROGRESS' && newLists.has(Number(t.paperId)));
  const withAttempts = [...newLists.keys()].filter((sid) => attempts.some((t) => Number(t.paperId) === sid));

  const plan = {
    courseAssignments,
    seriesLeftWithoutCourse: unassignedSeries,
    questionsKeptInTheirFirstSeries: primary,
    copiesToCreate: copies.filter((c) => !c.reused),
    copiesAlreadyPresent: copies.filter((c) => c.reused),
    seriesListsChanged: [...newLists.entries()].map(([id, ids]) => ({ seriesId: id, questionIds: ids })),
    papersWithAttemptsGettingAVersionSnapshot: withAttempts,
    questionsWithoutAnySeries: unassignedQuestions,
    legacyCourseLinksRemoved: legacyCourse,
  };
  const nothingToDo = !courseAssignments.length && !primary.length && !copies.some((c) => !c.reused) && ![...newLists.keys()].length && !legacyCourse.length;

  if (inProgress.length) refuse(`${inProgress.length} IN_PROGRESS attempt(s) on paper(s) #${[...new Set(inProgress.map((t) => t.paperId))].join(', #')}; wait until they finish.`);
  if (!a.confirm || nothingToDo) {
    console.log(JSON.stringify({ tool: TOOL, mode: a.confirm ? 'CONFIRM' : 'DRY_RUN', status: nothingToDo ? 'ALREADY_MIGRATED' : 'DRY_RUN_OK', plan, integrityNow: REL.checkQuestionSeriesIntegrity() }, null, 2));
    process.exit(0);
  }

  // ---- Write ---------------------------------------------------------------------------------------
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const bdir = path.join(dataDir, 'audit', `question-series-migration-${stamp}`);
  fs.mkdirSync(bdir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(bdir, 'questions.json'), JSON.stringify(questions, null, 2), { mode: 0o600 });
  fs.writeFileSync(path.join(bdir, 'test-series.json'), JSON.stringify(T.readTestSeriesFromDb(), null, 2), { mode: 0o600 });
  const user = `migration:${operator}`;
  const now = new Date().toISOString();

  const w = await Q.mutateQuestionRecords((all) => {
    const out = all.map((q) => {
      const p = primary.find((x) => x.questionId === q.id);
      const { courseId: _drop, ...rest } = q;
      return p ? { ...rest, testSeriesId: p.seriesId, updatedAt: now, updatedBy: user } : (q.courseId !== undefined ? rest : q);
    });
    for (const c of copies) {
      if (c.reused) continue;
      const orig = byId.get(Number(c.originalId));
      const { courseId: _drop, ...rest } = orig;
      out.push({ ...rest, id: c.newId, testSeriesId: c.seriesId, copiedFromQuestionId: orig.id, createdAt: now, updatedAt: now, createdBy: user, updatedBy: user });
    }
    return out;
  });
  if (!w.success) refuse(`writing questions failed (${w.error}); nothing else changed. Backup: ${bdir}`);

  const results = [];
  for (const sid of affectedSeries) {
    const patch = {};
    if (newLists.has(sid)) patch.questionIds = newLists.get(sid);
    const ca = courseAssignments.find((c) => c.seriesId === sid);
    if (ca) patch.courseId = ca.courseId;
    const r = await T.updateTestSeries(sid, patch, user, { membershipChange: true, allowArchivedCourse: true });
    results.push({ seriesId: sid, ok: r.success, error: r.error, version: r.testSeries && r.testSeries.version });
  }

  const integrity = REL.checkQuestionSeriesIntegrity();
  const failed = results.filter((r) => !r.ok);
  const status = failed.length ? 'PARTIAL' : integrity.ok ? 'APPLIED' : 'APPLIED_WITH_INTEGRITY_FINDINGS';
  fs.appendFileSync(path.join(dataDir, 'audit', 'operations.log.jsonl'), JSON.stringify({ at: now, tool: TOOL, operator, status, backup: bdir, copiesCreated: plan.copiesToCreate.length, seriesUpdated: results.length, courseAssignments: courseAssignments.length }) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ tool: TOOL, mode: 'CONFIRM', status, backup: bdir, plan, results, integrity }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(`[ERROR] ${e && e.stack || e}`); process.exit(1); });
