/**
 * 10Q CHALLENGE — Course -> Test Series -> Question relationship (single owner of the link).
 *
 *   Course 1 ──< Test Series (testSeries.courseId) 1 ──< Question (question.testSeriesId)
 *
 * Rules (enforced here, the only code that changes which series a question belongs to):
 *   * every question belongs to exactly ONE test series; question.testSeriesId is authoritative;
 *   * the series' ordered questionIds list (what students sit) always contains exactly its own
 *     questions — kept in sync here, under one in-process lock, with rollback if a later write fails;
 *   * a question's course is DERIVED through its series; nothing stores a course on a question;
 *   * linking (create / move / import) requires an existing, non-archived series that has a course;
 *   * editing a question without changing its series never removes or duplicates its link.
 * Published papers with student attempts keep their history: updateTestSeries snapshots the old
 * question list as an immutable version before the list changes.
 */
import {
  readQuestionsFromDb,
  getQuestionById,
  getAdminQuestions,
  createQuestion,
  updateQuestion,
  bulkCreateQuestions,
  mutateQuestionRecords,
  type QuestionInput,
  type QuestionRecord,
  type QuestionSeriesContext,
  type QuestionType,
  type DifficultyLevel,
} from './questions';
import { readTestSeriesFromDb, getTestSeriesById, updateTestSeries, type TestSeriesRecord, type MarkingSchemeConfig, type TestSeriesSectionConfig } from './test-series';
import { readCoursesFromDb } from './courses';

class RelationMutex {
  private queue: Promise<unknown> = Promise.resolve();
  run<T>(task: () => Promise<T>): Promise<T> {
    const res = this.queue.then(task);
    this.queue = res.catch(() => {});
    return res;
  }
}
const relationMutex = new RelationMutex();

type Fail = { success: false; error: string };
const fail = (error: string): Fail => ({ success: false, error });
const isArchivedCourse = (c: any) => c?.isActive === false || Boolean(c?.archivedAt);

function parseSeriesId(raw: unknown): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === '' || String(raw) === 'ALL') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

/**
 * Resolves the series a question is being LINKED to (create, move, import). Strict: the series must
 * exist and must not be archived; a course-linked series must point at an existing course.
 */
export function resolveSeriesForLinking(raw: unknown): { ok: true; ctx: QuestionSeriesContext; series: TestSeriesRecord } | { ok: false; error: string } {
  const id = parseSeriesId(raw);
  if (id === null) return { ok: false, error: 'Test Series is required: select the test series this question belongs to.' };
  if (Number.isNaN(id)) return { ok: false, error: 'Test Series must be a valid test series ID.' };
  const series = getTestSeriesById(id);
  if (!series) return { ok: false, error: `Test Series #${id} does not exist.` };
  if (series.status === 'Archived') return { ok: false, error: `Test series '${series.title}' is archived; questions cannot be added to it.` };
  // Independent test series (no course, sold on their own) accept questions too.
  if (!series.courseId) return { ok: true, series, ctx: { testSeriesId: series.id, testSeriesTitle: series.title, courseId: undefined, courseTitle: undefined } };
  const course = readCoursesFromDb().find((c) => Number(c.id) === Number(series.courseId));
  if (!course) return { ok: false, error: `Test series '${series.title}' points at course #${series.courseId}, which no longer exists.` };
  return { ok: true, series, ctx: { testSeriesId: series.id, testSeriesTitle: series.title, courseId: Number(course.id), courseTitle: course.title } };
}

/** Context for an UNCHANGED link (editing content only): the series must exist; a legacy series without a course is tolerated. */
function resolveCurrentSeries(id: number): { ok: true; ctx: QuestionSeriesContext } | { ok: false; error: string } {
  const series = getTestSeriesById(id);
  if (!series) return { ok: false, error: `This question's test series #${id} no longer exists. Select a test series.` };
  const course = series.courseId ? readCoursesFromDb().find((c) => Number(c.id) === Number(series.courseId)) : undefined;
  return { ok: true, ctx: { testSeriesId: series.id, testSeriesTitle: series.title, courseId: course ? Number(course.id) : undefined, courseTitle: course?.title } };
}

/** Series whose question list currently contains the question (normally exactly its own series). */
function listedIn(questionId: number, all: TestSeriesRecord[] = readTestSeriesFromDb()): TestSeriesRecord[] {
  return all.filter((t) => (t.questionIds || []).map(Number).includes(Number(questionId)));
}

async function setSeriesList(seriesId: number, ids: number[], user: string) {
  return updateTestSeries(seriesId, { questionIds: ids }, user, { membershipChange: true });
}

async function restoreQuestionRecord(record: QuestionRecord) {
  return mutateQuestionRecords((all) => all.map((q) => (Number(q.id) === Number(record.id) ? record : q)));
}

// ------------------------------------------------------------------------------------------------
// Create
// ------------------------------------------------------------------------------------------------
export async function createQuestionInSeries(
  data: QuestionInput,
  user = 'Administrator'
): Promise<{ success: true; question: QuestionRecord } | Fail> {
  return relationMutex.run(async () => {
    const r = resolveSeriesForLinking((data as any).testSeriesId);
    if (!r.ok) return fail(r.error);
    const created = await createQuestion(data, user, { series: r.ctx });
    if (!created.success || !created.question) return fail(created.error || 'Failed to create question.');
    const q = created.question;
    const fresh = getTestSeriesById(r.ctx.testSeriesId);
    const linked = await setSeriesList(r.ctx.testSeriesId, [...(fresh?.questionIds || []).map(Number), q.id], user);
    if (!linked.success) {
      await mutateQuestionRecords((all) => all.filter((x) => Number(x.id) !== Number(q.id)));
      return fail(`Question not saved: linking it to test series '${r.ctx.testSeriesTitle}' failed (${linked.error}).`);
    }
    return { success: true, question: q };
  });
}

// ------------------------------------------------------------------------------------------------
// Update (content and/or test series)
// ------------------------------------------------------------------------------------------------
export async function updateQuestionWithSeries(
  id: number,
  data: Partial<QuestionRecord> & Record<string, any>,
  user = 'Administrator'
): Promise<{ success: true; question: QuestionRecord; moved: boolean } | Fail> {
  return relationMutex.run(async () => {
    const existing = getQuestionById(id);
    if (!existing) return fail(`Question with ID ${id} not found.`);

    // An explicit null / empty value is an attempt to remove the link: refused, never ignored.
    if ('testSeriesId' in data && (data.testSeriesId === null || String(data.testSeriesId).trim() === '')) {
      return fail('Test Series is required: a question cannot be removed from its test series, only moved to another one.');
    }
    const requested = parseSeriesId(data.testSeriesId);
    if (Number.isNaN(requested)) return fail('Test Series must be a valid test series ID.');
    // An omitted testSeriesId keeps the current link: an edit never silently unlinks.
    const targetId = requested ?? (existing.testSeriesId ? Number(existing.testSeriesId) : null);
    if (!targetId) return fail('This question has no test series yet. Select the test series it belongs to.');

    const allSeries = readTestSeriesFromDb();
    const currentLists = listedIn(existing.id, allSeries);
    const inSync = Number(existing.testSeriesId) === targetId && currentLists.length === 1 && Number(currentLists[0].id) === targetId;

    if (inSync) {
      const cur = resolveCurrentSeries(targetId);
      if (!cur.ok) return fail(cur.error);
      const res = await updateQuestion(existing.id, data, user, { series: cur.ctx });
      return res.success && res.question ? { success: true, question: res.question, moved: false } : fail(res.error || 'Failed to update question.');
    }

    // Moving (or repairing an out-of-sync link): validate EVERYTHING before the first write.
    const r = resolveSeriesForLinking(targetId);
    if (!r.ok) return fail(r.error);
    const leaving = currentLists.filter((t) => Number(t.id) !== targetId);
    for (const t of leaving) {
      const remaining = (t.questionIds || []).map(Number).filter((x) => x !== existing.id);
      if (t.status === 'Published' && remaining.length === 0) {
        return fail(`Test series '${t.title}' is published and this is its only question. Add another question to it or set it to Draft before moving this one.`);
      }
    }

    // 1. Question record (runs every content and hierarchy validation; writes testSeriesId).
    const res = await updateQuestion(existing.id, data, user, { series: r.ctx });
    if (!res.success || !res.question) return fail(res.error || 'Failed to update question.');

    // 2. Add to the target series list (if not already there).
    const target = getTestSeriesById(targetId)!;
    const targetIds = (target.questionIds || []).map(Number);
    if (!targetIds.includes(existing.id)) {
      const added = await setSeriesList(targetId, [...targetIds, existing.id], user);
      if (!added.success) {
        await restoreQuestionRecord(existing);
        return fail(`Test series not changed: ${added.error}`);
      }
    }

    // 3. Remove from every other list; roll everything back if one fails.
    const undo: Array<{ id: number; ids: number[] }> = [];
    for (const t of leaving) {
      const before = (getTestSeriesById(t.id)?.questionIds || []).map(Number);
      const removed = await setSeriesList(t.id, before.filter((x) => x !== existing.id), user);
      if (!removed.success) {
        for (const u of undo.reverse()) await setSeriesList(u.id, u.ids, user);
        if (!targetIds.includes(existing.id)) await setSeriesList(targetId, targetIds, user);
        await restoreQuestionRecord(existing);
        return fail(`Test series not changed: removing the question from '${t.title}' failed (${removed.error}).`);
      }
      undo.push({ id: t.id, ids: before });
    }
    return { success: true, question: res.question, moved: Number(existing.testSeriesId) !== targetId };
  });
}

// ------------------------------------------------------------------------------------------------
// Bulk import (all-or-nothing)
// ------------------------------------------------------------------------------------------------
export async function bulkCreateQuestionsInSeries(rows: QuestionInput[], user = 'Administrator', opts: { dryRun?: boolean } = {}) {
  return relationMutex.run(async () => {
    const rowSeries = rows.map((row) => {
      const r = resolveSeriesForLinking((row as any).testSeriesId);
      return r.ok ? r.ctx : { error: r.error };
    });
    const result = await bulkCreateQuestions(rows, user, { dryRun: opts.dryRun, rowSeries });
    if (!result.written) return result;

    const bySeries = new Map<number, number[]>();
    for (const q of result.created) bySeries.set(Number(q.testSeriesId), [...(bySeries.get(Number(q.testSeriesId)) || []), q.id]);
    const undo: Array<{ id: number; ids: number[] }> = [];
    for (const [sid, qids] of bySeries) {
      const before = (getTestSeriesById(sid)?.questionIds || []).map(Number);
      const linked = await setSeriesList(sid, [...before, ...qids], user);
      if (!linked.success) {
        for (const u of undo.reverse()) await setSeriesList(u.id, u.ids, user);
        const createdIds = new Set(result.created.map((q) => Number(q.id)));
        await mutateQuestionRecords((all) => all.filter((x) => !createdIds.has(Number(x.id))));
        return { success: false, written: false, created: [], errors: [{ row: 0, error: `Import rolled back: linking to test series #${sid} failed (${linked.error}).` }] };
      }
      undo.push({ id: sid, ids: before });
    }
    return result;
  });
}

/**
 * Rollback for an import whose later step failed: unlinks exactly these (just created) questions from
 * every series list that holds them, then deletes the question records. Nothing else is touched.
 */
export async function removeCreatedQuestions(ids: number[], user = 'Administrator'): Promise<{ success: boolean; error?: string }> {
  if (!ids.length) return { success: true };
  return relationMutex.run(async () => {
    const set = new Set(ids.map(Number));
    const errors: string[] = [];
    for (const t of readTestSeriesFromDb()) {
      const list = (t.questionIds || []).map(Number);
      if (!list.some((id) => set.has(id))) continue;
      const r = await setSeriesList(Number(t.id), list.filter((id) => !set.has(id)), user);
      if (!r.success) errors.push(`series #${t.id}: ${r.error}`);
    }
    const q = await mutateQuestionRecords((all) => all.filter((x) => !set.has(Number(x.id))));
    if (!q.success) errors.push(`questions: ${q.error}`);
    return errors.length ? { success: false, error: errors.join('; ') } : { success: true };
  });
}

// ------------------------------------------------------------------------------------------------
// Test-paper question list (order / adopt unassigned questions) — the Test Series questions screen
// ------------------------------------------------------------------------------------------------
export async function setTestSeriesQuestionOrder(
  paperId: number,
  questionIds: number[],
  extra: { markingScheme?: MarkingSchemeConfig; sections?: TestSeriesSectionConfig[] },
  user = 'Administrator',
  expectedVersion?: number
): Promise<{ success: true; testSeries: TestSeriesRecord } | (Fail & { conflict?: true })> {
  return relationMutex.run(async () => {
    const paper = getTestSeriesById(paperId);
    if (!paper) return fail('Test paper not found.');
    // Optimistic concurrency, checked inside the lock so two simultaneous saves cannot both pass.
    if (expectedVersion !== undefined && paper.version !== undefined && Number(expectedVersion) !== Number(paper.version)) {
      return { ...fail(`Conflict: This test paper was modified (current version is v${paper.version}, expected v${expectedVersion}). Please reload and retry.`), conflict: true as const };
    }
    const next = Array.from(new Set(questionIds.map(Number))).filter((n) => Number.isInteger(n) && n > 0);
    const current = (paper.questionIds || []).map(Number);
    const removed = current.filter((x) => !next.includes(x));
    if (removed.length) {
      return fail(`Every question must belong to a test series. To take question(s) #${removed.join(', #')} out of this paper, change their test series in Question Management.`);
    }
    const added = next.filter((x) => !current.includes(x));
    const byId = new Map(readQuestionsFromDb().map((q) => [Number(q.id), q]));
    const seriesTitles = new Map(readTestSeriesFromDb().map((t) => [Number(t.id), t.title]));
    for (const qid of added) {
      const q = byId.get(qid);
      if (!q) return fail(`Question #${qid} does not exist.`);
      if (q.testSeriesId && Number(q.testSeriesId) !== paperId) {
        return fail(`Question #${qid} belongs to test series '${seriesTitles.get(Number(q.testSeriesId)) || `#${q.testSeriesId}`}'. Change its test series in Question Management to move it here.`);
      }
    }
    if (added.length) {
      const r = resolveSeriesForLinking(paperId);
      if (!r.ok) return fail(r.error);
    }
    const res = await updateTestSeries(paperId, { questionIds: next, ...extra }, user, { membershipChange: added.length > 0 });
    if (!res.success || !res.testSeries) return fail(res.error || 'Failed to update test paper.');
    if (added.length) {
      const now = new Date().toISOString();
      const w = await mutateQuestionRecords((all) => all.map((q) => (added.includes(Number(q.id)) ? { ...q, testSeriesId: paperId, updatedAt: now, updatedBy: user } : q)));
      if (!w.success) {
        await setSeriesList(paperId, current, user);
        return fail(`Questions not linked: ${w.error}`);
      }
    }
    return { success: true, testSeries: res.testSeries };
  });
}

// ------------------------------------------------------------------------------------------------
// Admin listing (course derived through the series, for identification only) and integrity report
// ------------------------------------------------------------------------------------------------
export type RelationshipIssue = 'UNASSIGNED' | 'SERIES_MISSING' | 'OUT_OF_SYNC' | 'SERIES_WITHOUT_COURSE';

export function getAdminQuestionsWithSeries(filters: {
  questionType?: QuestionType;
  testSeriesId?: number;
  courseId?: number;
  subjectId?: number;
  chapterId?: number;
  topicId?: number;
  difficulty?: DifficultyLevel;
  search?: string;
  isActive?: boolean;
  issuesOnly?: boolean;
} = {}) {
  const { testSeriesId, courseId, issuesOnly, ...base } = filters;
  const series = readTestSeriesFromDb();
  const seriesById = new Map(series.map((t) => [Number(t.id), t]));
  const courses = new Map(readCoursesFromDb().map((c) => [Number(c.id), c]));
  const listed = new Map<number, number[]>();
  for (const t of series) for (const qid of (t.questionIds || []).map(Number)) listed.set(qid, [...(listed.get(qid) || []), Number(t.id)]);

  const rows = getAdminQuestions(base).map((q) => {
    const sid = q.testSeriesId ? Number(q.testSeriesId) : undefined;
    const t = sid ? seriesById.get(sid) : undefined;
    const c = t?.courseId ? courses.get(Number(t.courseId)) : undefined;
    const lists = listed.get(Number(q.id)) || [];
    let relationshipIssue: RelationshipIssue | undefined;
    if (!sid) relationshipIssue = 'UNASSIGNED';
    else if (!t) relationshipIssue = 'SERIES_MISSING';
    else if (lists.length !== 1 || lists[0] !== sid) relationshipIssue = 'OUT_OF_SYNC';
    else if (!c) relationshipIssue = 'SERIES_WITHOUT_COURSE';
    return {
      ...q,
      testSeriesId: sid,
      testSeriesTitle: t?.title,
      testSeriesStatus: t?.status,
      // Derived through the series; the question itself stores no course.
      courseId: c ? Number(c.id) : undefined,
      courseTitle: c?.title,
      courseExam: c?.exam,
      courseArchived: c ? isArchivedCourse(c) : undefined,
      relationshipIssue,
    };
  });
  return rows.filter((q) =>
    (!testSeriesId || q.testSeriesId === Number(testSeriesId)) &&
    (!courseId || q.courseId === Number(courseId)) &&
    (!issuesOnly || Boolean(q.relationshipIssue))
  );
}

/** Test series offered in the question form: linkable ones (course present, not archived) grouped by course. */
export function getLinkableTestSeries() {
  const courses = new Map(readCoursesFromDb().map((c) => [Number(c.id), c]));
  return readTestSeriesFromDb()
    .map((t) => {
      const c = t.courseId ? courses.get(Number(t.courseId)) : undefined;
      const reason = t.status === 'Archived' ? 'archived' : !c ? 'no course' : undefined;
      return {
        id: t.id, title: t.title, status: t.status, examTag: t.examTag,
        courseId: c ? Number(c.id) : undefined, courseTitle: c?.title, courseArchived: c ? isArchivedCourse(c) : undefined,
        linkable: !reason, notLinkableReason: reason, questionCount: (t.questionIds || []).length,
      };
    })
    .sort((a, b) => String(a.courseTitle || '~').localeCompare(String(b.courseTitle || '~')) || a.id - b.id);
}

export function checkQuestionSeriesIntegrity() {
  const questions = readQuestionsFromDb();
  const series = readTestSeriesFromDb();
  const courseIds = new Set(readCoursesFromDb().map((c) => Number(c.id)));
  const seriesIds = new Set(series.map((t) => Number(t.id)));
  const listed = new Map<number, number[]>();
  for (const t of series) for (const qid of (t.questionIds || []).map(Number)) listed.set(qid, [...(listed.get(qid) || []), Number(t.id)]);
  const qIds = new Set(questions.map((q) => Number(q.id)));
  const report = {
    questions: questions.length,
    testSeries: series.length,
    questionsWithoutSeries: questions.filter((q) => !q.testSeriesId).map((q) => q.id),
    questionsWithMissingSeries: questions.filter((q) => q.testSeriesId && !seriesIds.has(Number(q.testSeriesId))).map((q) => q.id),
    questionsListedInWrongOrSeveralSeries: questions.filter((q) => q.testSeriesId && JSON.stringify(listed.get(Number(q.id)) || []) !== JSON.stringify([Number(q.testSeriesId)])).map((q) => q.id),
    seriesListingUnknownQuestions: series.filter((t) => (t.questionIds || []).some((x) => !qIds.has(Number(x)))).map((t) => t.id),
    questionsWithStoredCourse: questions.filter((q) => (q as any).courseId !== undefined).map((q) => q.id),
    seriesWithoutCourse: series.filter((t) => !t.courseId).map((t) => t.id),
    seriesWithUnknownCourse: series.filter((t) => t.courseId && !courseIds.has(Number(t.courseId))).map((t) => t.id),
  };
  const ok =
    !report.questionsWithMissingSeries.length && !report.questionsListedInWrongOrSeveralSeries.length &&
    !report.seriesListingUnknownQuestions.length && !report.questionsWithStoredCourse.length && !report.seriesWithUnknownCourse.length;
  return { ok, ...report };
}
