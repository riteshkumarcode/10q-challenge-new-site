// ==============================================================================
// 10Q CHALLENGE — Excel import commit: everything or nothing, also across crashes and restarts.
//
// Every row is validated again (import analysis, then the question-bank dry run) before anything is
// written. Then, in this order, each step through its owning module (and its locks):
//   0. journal: a PENDING record with a new import id   (ts-question-imports.json)
//   1. new Chapter Library chapters / topics, tagged with the import id
//   2. the questions (tagged) + the series' question list
//   3. placement in a draft test (a new draft test is tagged)
//   4. COMMIT POINT: the journal record becomes COMMITTED in one atomic store write
// Each store write is atomic (temp file + fsync + rename). If a step fails, rollbackImport() removes
// what the import wrote, found by its import id — the same routine recovery runs for a PENDING record
// left by a crash, a killed process or a restart (at server start, before every commit and when the
// import history is read). Rollback is idempotent: it works from the current state, so it can be
// interrupted and run again. The journal record is kept (ROLLED_BACK) as the audit trail.
// Single application instance: imports are serialised by withImportLock in this process.
// ==============================================================================
import { getTestSeriesById } from '@/lib/db/test-series';
import { bulkCreateQuestionsInSeries, removeCreatedQuestions } from '@/lib/db/question-series';
import { createPaper, deletePaper, getPaper, papersForSeries, readPapersStore as readPapers, setSectionQuestions, stripQuestionsFromDraftPapers, syncLegacyTestFromSeries } from './papers';
import { readQuestionsFromDb } from '@/lib/db/questions';
import crypto from 'node:crypto';
import { getPattern } from './library';
import { bundlesForSeries } from './selling';
import { createImportEntries, removeTaggedEntries, type CreatedEntries } from './chapter-library';
import {
  analyse, beginImport, buildContext, claimImport, importsInFlight, categoryOfSeries, categoryPatternIds, findBatch, LeaseLostError, listBatches, pendingImports, readUploadSheets, renewLease, toQuestionInput, updateImport,
  type ImportAnalysis, type ImportRow, type RowIssue,
} from './question-import';

export const IMPORT_TEST_TYPES = ['FULL_MOCK', 'SUBJECT', 'CHAPTER', 'CUSTOM'] as const;
export type FaultPoint = 'after-journal' | 'after-library' | 'after-questions' | 'after-paper';

/** The series an import belongs to, with its category, configuration (stream) and course links. */
export function seriesContext(seriesId: number) {
  const series = getTestSeriesById(seriesId) as any;
  if (!series) return { error: 'Test series not found.' as string };
  if (series.status === 'Archived') return { error: `Test series "${series.title}" is archived; questions cannot be added to it.` };
  const cat = categoryOfSeries(series);
  if (!cat) return { error: `Test series "${series.title}" has no exam category (exam tag "${series.examTag || ''}").` };
  const courseIds = [...new Set([...(series.courseId ? [Number(series.courseId)] : []), ...bundlesForSeries(seriesId).map((b) => Number(b.courseId))])];
  const ctx = buildContext(cat.key, { courseIds, patternId: series.patternId ?? null, seriesId, seriesCourseId: Number(series.courseId) || null });
  if (!ctx) return { error: 'Exam category not found.' };
  return { series, cat, ctx };
}

/**
 * Migrated tests of the series that mirror the series question list: adding questions to the series
 * also adds them to these tests (for NEW attempts when the test is published). Attempts already
 * started keep their own snapshot.
 */
export function mirroringTests(seriesId: number) {
  return papersForSeries(seriesId).filter((p) => p.legacy && !p.detached && p.status !== 'Archived').map((p) => ({ id: Number(p.id), title: p.title, status: p.status }));
}

/**
 * Section of a test that takes one group of imported rows: the section with the same key (exam pattern
 * part), else the only main section of that subject, else the test's only main section when it has no
 * subject. Bonus rows go only into the bonus part.
 */
export function placeFor(sections: any[], key: string, subjectId: number | null): any | null {
  const byKey = sections.find((x) => x.key === key);
  if (byKey) return byKey;
  if (key === 'BONUS') return null;
  const main = sections.filter((x) => !x.isBonus);
  const bySubject = subjectId ? main.filter((x) => Number(x.subjectId) === Number(subjectId)) : [];
  if (bySubject.length === 1) return bySubject[0];
  return main.length === 1 && !(Number(main[0].subjectId) > 0) ? main[0] : null;
}

export interface CommitInput {
  seriesId: number;
  batchId: string;
  fileName: string;
  buf: Buffer;
  category?: string | null;
  target: string;
  testType?: string | null;
  testId?: number | null;
  testTitle?: string | null;
  durationMinutes?: number | null;
  /** Required when the series has a published migrated test that mirrors its question list. */
  confirmLiveTest?: boolean;
  /** The administrator may create Chapter Library entries (CHAPTERS / TOPICS create permission). */
  canCreateLibrary: boolean;
}
export type CommitResult =
  | { ok: true; data: { batchId: string; created: number; testId: number | null; createdChapters: number; createdTopics: number; fullMockReady: boolean; bySection: ImportAnalysis['bySection']; liveTests: Array<{ id: number; title: string }> } }
  | { ok: false; status: number; error: string; extra?: Record<string, unknown> };

const fail = (status: number, error: string, extra: Record<string, unknown> = {}): CommitResult => ({ ok: false, status, error, extra });
class StepError extends Error { constructor(message: string, public status = 400, public errors: RowIssue[] = []) { super(message); } }

/**
 * Test hooks (module API only, never reachable over HTTP): failAt throws at a step (application
 * exception); crashAt ends the process abruptly at a step, as a power cut or kill would.
 */
export async function commitImport(input: CommitInput, actor: string, opts: { failAt?: FaultPoint; crashAt?: FaultPoint; pauseAt?: FaultPoint; pauseMs?: number } = {}): Promise<CommitResult> {
  // An unfinished import from a crashed / restarted process is rolled back before a new one starts.
  await recoverInterruptedImports('recovery before import');
  const seriesId = Number(input.seriesId) || 0;
  const target = String(input.target || 'new-test');
  if (!['new-test', 'existing-test', 'bank'].includes(target)) return fail(400, 'Choose where the questions go.');
  const testType = (IMPORT_TEST_TYPES as readonly string[]).includes(String(input.testType)) ? (input.testType as (typeof IMPORT_TEST_TYPES)[number]) : 'FULL_MOCK';
  const sc = seriesContext(seriesId);
  if ('error' in sc) return fail(404, sc.error!);
  const { series, cat, ctx } = sc;
  if (input.category && input.category !== cat.key) return fail(400, `This series belongs to ${cat.name}, not to the exam chosen for the file.`);
  let sheets;
  try { sheets = readUploadSheets(input.fileName, input.buf); } catch (e: any) { return fail(400, e?.message || 'The file could not be read.'); }
  const an = analyse(sheets, ctx);
  if (an.batchId !== String(input.batchId || '')) return fail(409, 'The file or the exam configuration changed since it was validated. Validate it again.');
  const prior = findBatch(an.batchId, seriesId);
  if (prior) return fail(409, `This file was already imported into this series on ${prior.createdAt.slice(0, 10)} (${prior.questionIds.length} questions). Nothing was imported again.`);
  if (an.errors.length) return fail(400, `The file has ${an.errors.length} error(s); nothing was imported.`, { errors: an.errors.slice(0, 200) });
  if (!an.rows.length) return fail(400, 'The file has no valid question rows.');
  if ((an.newChapters.length || an.newTopics.length) && !input.canCreateLibrary) {
    const names = [...an.newChapters.map((c) => `chapter "${c.subjectName} › ${c.name}"`), ...an.newTopics.map((t) => `topic "${t.chapterName} › ${t.name}"`)];
    return fail(403, `This file needs ${names.length} new Chapter Library entr${names.length === 1 ? 'y' : 'ies'} (${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}). Creating them requires the Chapters and Topics "create" permission, which your admin role does not have. Nothing was imported. Ask a Super Admin or Academic Manager to add them in the Chapter Library first, or change those rows to existing chapters / topics (or leave the chapter empty for a subject-level question).`, { code: 'LIBRARY_PERMISSION_REQUIRED', requiredPermissions: ['CHAPTERS:create', 'TOPICS:create'], newChapters: an.newChapters.map((c) => c.name), newTopics: an.newTopics.map((t) => t.name) });
  }
  const patternId = an.configuration.patternId;
  const pat = patternId ? getPattern(patternId) : null;
  if (patternId && !categoryPatternIds(cat).includes(patternId)) return fail(400, 'The series uses an exam configuration of another exam.');
  const live = mirroringTests(seriesId).filter((t) => t.status === 'Published');
  if (live.length && !input.confirmLiveTest) {
    return fail(409, `This series has a published test that shows every question of the series (${live.map((t) => `#${t.id} "${t.title}"`).join(', ')}). Importing adds these ${an.rows.length} questions to it for new attempts. Confirm to continue.`, { code: 'CONFIRM_LIVE_TEST', liveTests: live });
  }

  // ---- where the questions go (checked before anything is written)
  const bonusRows = an.rows.filter((r) => r.isBonus);
  const keyOf = (r: ImportRow) => r.sectionKey || 'MAIN';
  const grouped = new Map<string, ImportRow[]>();
  for (const r of an.rows) grouped.set(keyOf(r), [...(grouped.get(keyOf(r)) || []), r]);
  let existing: any = null;
  if (target === 'existing-test') {
    existing = getPaper(Number(input.testId));
    if (!existing || Number(existing.seriesId) !== seriesId) return fail(404, 'Choose a test of this series.');
    if (existing.status !== 'Draft') return fail(409, 'Questions can only be imported into a draft test. Unpublish it first or import into a new test.');
    for (const [k, list] of grouped) {
      const s = placeFor(existing.sections, k, list[0].subjectId);
      if (!s) return fail(400, `The test has no place for ${k === 'BONUS' ? 'bonus' : list[0].sectionName || list[0].subjectName} questions. Import into a new test instead.`);
      const ps = pat?.sections.find((x) => x.key === k);
      const cap = k === 'BONUS' ? pat?.bonus.questionCount : ps?.questionCount;
      if (existing.testType === 'FULL_MOCK' && cap && s.questionIds.length + list.length > cap) return fail(400, `"${s.name}" would have ${s.questionIds.length + list.length} questions; the full mock allows ${cap}.`);
    }
  } else if (target === 'new-test') {
    if (testType === 'FULL_MOCK') {
      if (!pat) return fail(400, `${cat.name} has no exam configuration, so a full mock cannot be built. Choose another test type.`);
      for (const g of an.bySection) if (g.configured !== null && g.imported > g.configured) return fail(400, `${g.name}: ${g.imported} questions, but a full mock has ${g.configured}. Remove the extra rows or choose another test type.`);
    } else if (bonusRows.length) return fail(400, 'Bonus questions can only be imported into a full mock.');
  }

  // ---- write (journal first), rolled back by import id if anything fails before the commit point
  const importId = crypto.randomUUID();
  // Between steps: test hooks, then the lease is renewed (throws if recovery in another process took it over).
  const fault = async (p: FaultPoint) => {
    if (opts.crashAt === p) { console.error(`[commitImport] simulated crash (${p})`); process.exit(137); }
    if (opts.failAt === p) throw new StepError(`Injected failure (${p}).`, 500);
    if (opts.pauseAt === p && opts.pauseMs) await new Promise((r) => setTimeout(r, opts.pauseMs));
    await renewLease(importId);
  };
  const where = (i: number) => { const r = an.rows[i - 1]; return r ? { sheet: r.sheet, row: r.row } : { row: 0 }; };
  const startedAt = new Date().toISOString();
  importsInFlight().add(importId);
  try {
    return await writeImport();
  } finally {
    importsInFlight().delete(importId);
  }
  async function writeImport(): Promise<CommitResult> {
  try {
    await beginImport({
      importId, batchId: an.batchId, categoryKey: cat.key, patternId: patternId ?? null, seriesId, testId: target === 'existing-test' ? Number(existing.id) : null,
      target, fileName: input.fileName, questionIds: [], createdChapterIds: [], createdTopicIds: [], rows: an.rows.length,
      status: 'PENDING', note: null, createdAt: startedAt, createdBy: actor,
    });
  } catch (e: any) { return fail(409, e?.message || 'The import could not be started.'); }
  try {
    await fault('after-journal');
    // 1. Chapter Library entries
    let created: CreatedEntries = { chapterIds: {}, topicIds: {}, createdChapterIds: [], createdTopicIds: [] };
    if (an.newChapters.length || an.newTopics.length) {
      created = await createImportEntries({
        chapters: an.newChapters.map((c) => ({ ref: c.ref, examKey: cat.key, subjectId: c.subjectId, name: c.name })),
        topics: an.newTopics.map((t) => ({ ref: t.ref, chapterId: t.chapterId, chapterRef: t.chapterRef, name: t.name })),
      }, actor, importId);
    }
    await fault('after-library');

    // 2. questions (validated again by the bank writer, written in one store write)
    const inputs = an.rows.map((r) => toQuestionInput(r, seriesId, series.examId ? Number(series.examId) : null, {
      chapterId: r.chapterId ?? (r.chapterRef ? created.chapterIds[r.chapterRef] ?? null : null),
      topicId: r.topicId ?? (r.topicRef ? created.topicIds[r.topicRef] ?? null : null),
    }, importId));
    if (inputs.some((x, i) => (an.rows[i].chapterRef && !x.chapterId) || (an.rows[i].topicRef && !x.topicId))) throw new StepError('A new chapter or topic could not be created.', 500);
    const dry = await bulkCreateQuestionsInSeries(inputs, actor, { dryRun: true });
    if (!dry.success) throw new StepError('The questions did not pass the question bank checks; nothing was imported.', 400, dry.errors.slice(0, 200).map((x) => ({ ...where(x.row), message: x.error })));
    const res = await bulkCreateQuestionsInSeries(inputs, actor);
    if (!res.success || !res.written) throw new StepError('The questions could not be written; nothing was imported.', 400, res.errors.slice(0, 200).map((x) => ({ ...where(x.row), message: x.error })));
    const ids = res.created.map((q) => Number(q.id));
    await fault('after-questions');
    const idsBy = new Map<string, number[]>();
    an.rows.forEach((r, i) => idsBy.set(keyOf(r), [...(idsBy.get(keyOf(r)) || []), ids[i]]));

    // 3. placement in a draft test
    let testId: number | null = null;
    if (target !== 'bank') {
      let paper: any = existing;
      if (target === 'new-test') {
        const title = String(input.testTitle || '').trim().slice(0, 200) || `${series.title} — ${testType === 'FULL_MOCK' ? 'Full mock' : 'Test'} (${new Date().toISOString().slice(0, 10)})`;
        const p: any = { seriesId, title, testType, patternId: pat ? pat.id : null };
        if (testType === 'FULL_MOCK') p.durationMinutes = pat!.durationMinutes;
        else {
          const used = pat ? pat.sections.filter((s) => idsBy.has(s.key)) : [];
          p.durationMinutes = Math.min(600, Math.max(1, Math.floor(Number(input.durationMinutes) || 60)));
          p.navigation = { mode: 'FREE', allowSectionSwitch: true, allowReturnToCompletedSections: false, allowEarlySectionSubmit: true };
          p.bonus = { enabled: false };
          if (pat) { p.defaultMarkingSchemeId = pat.defaultMarkingSchemeId; p.sections = used.map((s) => ({ key: s.key, name: s.name, subjectId: s.subjectId, durationMinutes: null, markingSchemeId: s.markingSchemeId })); }
        }
        const cr = await createPaper(p, actor, { importId });
        if (!cr.ok) throw new StepError(`The draft test could not be created: ${cr.error}`, cr.status);
        paper = cr.value;
      }
      testId = Number(paper.id);
      let version = Number(getPaper(testId)!.version);
      for (const [k, qids] of idsBy) {
        const sec = placeFor(paper.sections, k, grouped.get(k)?.[0]?.subjectId ?? null);
        if (!sec) throw new StepError(`The test has no place for "${k}" questions.`, 400);
        const current = (getPaper(testId)!.sections.find((s: any) => s.key === sec.key)?.questionIds || []) as number[];
        const r = await setSectionQuestions(testId, sec.key, [...current, ...qids], version, actor, { importId });
        if (!r.ok) throw new StepError(`The questions could not be placed in the test: ${r.error}`, r.status);
        version = Number(r.value.version);
      }
    }
    await fault('after-paper');

    // 4. commit point (only while this instance still holds the lease); the lease is released here
    const mirrors = mirroringTests(seriesId).length > 0;
    await updateImport(importId, { status: 'COMMITTED', testId, questionIds: ids, createdChapterIds: created.createdChapterIds, createdTopicIds: created.createdTopicIds, committedAt: new Date().toISOString(), lease: null, ...(mirrors ? { mirrorsSynced: false } : {}) }, 'PENDING', true);
    // 5. now visible: refresh mirrored migrated tests (their published snapshot for NEW attempts). If this
    //    is interrupted, recovery finishes it (mirrorsSynced stays false until then).
    if (mirrors) await finishMirrors(importId, seriesId);
    return { ok: true, data: { batchId: an.batchId, created: ids.length, testId, createdChapters: created.createdChapterIds.length, createdTopics: created.createdTopicIds.length, fullMockReady: an.fullMockReady, bySection: an.bySection, liveTests: live.map((t) => ({ id: t.id, title: t.title })) } };
  } catch (err: any) {
    if (err instanceof LeaseLostError) {
      // Another process (recovery) took this import over; it rolls it back. Nothing more is done here.
      console.error('[commitImport] lease lost', importId);
      return fail(409, 'The import took too long and was rolled back by recovery. Nothing was imported; please try again.', { importId, rolledBack: true, undoErrors: [] });
    }
    const se = err instanceof StepError ? err : new StepError(err?.message || 'The import failed.', 500);
    const rb = await rollbackImport(importId, actor, se.message);
    if (!rb.ok) console.error('[commitImport] rollback incomplete', importId, rb.errors);
    return fail(se.status, !rb.ok ? `${se.message} The undo was incomplete (${rb.errors.join('; ')}); the import is marked ROLLBACK_FAILED in the import history.` : `${se.message}${/nothing was imported/i.test(se.message) ? '' : ' Nothing was imported.'}`, { errors: se.errors, rolledBack: rb.ok, undoErrors: rb.errors, importId });
  }
  }
}

/** Refresh the mirrored migrated tests of a series after a commit, then mark the journal. */
async function finishMirrors(importId: string, seriesId: number): Promise<boolean> {
  try {
    const series = getTestSeriesById(seriesId);
    if (series) await syncLegacyTestFromSeries(series as any);
    await updateImport(importId, { mirrorsSynced: true });
    return true;
  } catch (e: any) {
    console.error('[import] mirrored test refresh failed; recovery will retry', importId, e?.message);
    return false;
  }
}

type RollbackResult = { ok: boolean; busy?: boolean; errors: string[]; removedQuestions: number; removedChapters: number; removedTopics: number; removedTests: number[] };

/**
 * Remove everything an unfinished import wrote, found by its import id (and the journal), then mark
 * its journal record ROLLED_BACK. Idempotent and safe to repeat after an interruption. Never touches a
 * COMMITTED import, and never removes a question that a published / non-draft test holds (that is
 * reported as ROLLBACK_FAILED for an administrator instead).
 *
 * Exclusive: the import's lease is claimed first (atomically, in the journal store's cross-process
 * lock), so only one commit or rollback can process an import id at a time. If another live process
 * holds it, nothing is touched and `busy` is returned. `pauseAfterClaimMs` is a test hook.
 */
export async function rollbackImport(importId: string, actor: string, reason: string, opts: { pauseAfterClaimMs?: number } = {}): Promise<RollbackResult> {
  const none = { removedQuestions: 0, removedChapters: 0, removedTopics: 0, removedTests: [] as number[] };
  const claim = await claimImport(importId, 'rollback', ['PENDING', 'ROLLBACK_FAILED']);
  if (!claim.ok) {
    if (claim.reason === 'busy') return { ok: false, busy: true, errors: [`Import ${importId} is being processed by another process (${claim.rec?.lease?.op} lease until ${claim.rec?.lease?.expiresAt}); nothing was changed.`], ...none };
    if (claim.reason === 'missing') { /* no journal record: still remove anything tagged with the id */ }
    else return { ok: claim.rec!.status === 'ROLLED_BACK', errors: claim.rec!.status === 'ROLLED_BACK' ? [] : [`Import ${importId} is ${claim.rec!.status}; it is never rolled back.`], ...none };
  }
  const rec = claim.ok ? claim.rec : null;
  if (opts.pauseAfterClaimMs) await new Promise((r) => setTimeout(r, opts.pauseAfterClaimMs));
  const keep = async () => { if (rec) await renewLease(importId); };
  const errors: string[] = [];
  try {
    const qIds = new Set<number>([...readQuestionsFromDb().filter((q) => q.importId === importId).map((q) => Number(q.id)), ...((rec?.questionIds || []).map(Number))]);
    const removedTests: number[] = [];
    // 1. tests: the draft test this import created is deleted; its questions leave every other draft test
    for (const p of readPapers().filter((x) => x.importId === importId)) {
      if (p.status !== 'Draft' || p.published) { errors.push(`test #${p.id} is ${p.status}; it was not deleted`); continue; }
      const r = await deletePaper(Number(p.id), 0);
      if (r.ok) removedTests.push(Number(p.id)); else errors.push(`test #${p.id}: ${r.error}`);
    }
    await keep();
    let blocked: Array<{ id: number; status: string }> = [];
    if (qIds.size) {
      const s = await stripQuestionsFromDraftPapers(qIds, actor);
      blocked = s.blocked;
      for (const b of blocked) errors.push(`test #${b.id} (${b.status}) holds questions of this import; they were kept`);
    }
    await keep();
    // 2. questions (also unlinked from every series list; migrated tests follow the series list)
    let removedQuestions = 0;
    if (qIds.size && !blocked.length) {
      const present = new Set(readQuestionsFromDb().map((q) => Number(q.id)));
      const ids = [...qIds].filter((id) => present.has(id));
      const r = await removeCreatedQuestions(ids, actor);
      if (r.success) removedQuestions = ids.length; else errors.push(`questions: ${r.error}`);
    }
    await keep();
    // 3. Chapter Library entries the import created and nothing uses
    let removedChapters = 0, removedTopics = 0;
    if (!errors.length) {
      const r = await removeTaggedEntries(importId);
      removedChapters = r.removedChapters.length; removedTopics = r.removedTopics.length;
      for (const k of r.kept) errors.push(`${k} kept`);
    }
    // 4. journal: the record stays as the audit trail; the lease is released
    const ok = errors.length === 0;
    if (rec) await updateImport(importId, { status: ok ? 'ROLLED_BACK' : 'ROLLBACK_FAILED', rolledBackAt: new Date().toISOString(), rollbackReason: reason.slice(0, 500), rollbackErrors: errors, questionIds: [], testId: rec.target === 'existing-test' ? rec.testId : null, lease: null }, undefined, true);
    return { ok, errors, removedQuestions, removedChapters, removedTopics, removedTests };
  } catch (e: any) {
    if (e instanceof LeaseLostError) return { ok: false, busy: true, errors: [e.message], ...none };
    throw e;
  }
}

/**
 * Roll back every PENDING import that is not running in this process, and finish the mirrored-test
 * refresh of committed imports interrupted after their commit point. Called inside the import lock
 * (before each commit, when the history is read) and at server start. Imports held by another live
 * process are skipped (their lease decides). Returns what was handled.
 */
export async function recoverInterruptedImports(reason = 'recovery'): Promise<Array<{ importId: string; ok: boolean; busy?: boolean; errors: string[] }>> {
  const out: Array<{ importId: string; ok: boolean; busy?: boolean; errors: string[] }> = [];
  for (const b of pendingImports()) {
    if (!b.importId || importsInFlight().has(b.importId)) continue;
    const r = await rollbackImport(b.importId, 'import-recovery', `${reason}: the import (started ${b.createdAt}) did not reach its commit point`);
    if (r.busy) { console.warn(`[import-recovery] ${b.importId}: skipped, ${r.errors[0]}`); out.push({ importId: b.importId, ok: false, busy: true, errors: r.errors }); continue; }
    out.push({ importId: b.importId, ok: r.ok, errors: r.errors });
    console.warn(`[import-recovery] ${b.importId} (series ${b.seriesId}, ${b.fileName}): ${r.ok ? `rolled back (${r.removedQuestions} questions, ${r.removedChapters} chapters, ${r.removedTopics} topics, tests ${r.removedTests.join(',') || '-'})` : `INCOMPLETE: ${r.errors.join('; ')}`}`);
  }
  for (const b of listBatches().filter((x) => x.importId && x.mirrorsSynced === false && isCommittedStatus(x.status))) {
    const ok = await finishMirrors(b.importId!, Number(b.seriesId));
    console.warn(`[import-recovery] ${b.importId}: mirrored test refresh after commit ${ok ? 'completed' : 'still failing'}`);
  }
  return out;
}
const isCommittedStatus = (s: unknown) => s === 'COMMITTED' || s === 'COMMITTED_TEST_NOT_UPDATED';
