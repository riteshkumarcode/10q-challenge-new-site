// ==============================================================================
// 10Q CHALLENGE — student-side helpers for the Test Series platform (server only).
// Access is always decided on the SERIES (the commercial unit) through lib/commerce rules; a test is
// startable only when the series is Published, the test is Published (has a snapshot) and its
// availability window is open.
// ==============================================================================
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { getTestSeriesById, readTestSeriesFromDb, type TestSeriesRecord } from '../db/test-series';
import { getAttemptsForStudent, type TestAttemptRecord } from '../db/test-attempts';
import { getPaper, papersForSeries, questionType, readPapersStore } from './papers';
import { snapshotMaxMarks } from './score';
import { readQuestionsFromDb } from '../db/questions';
import { displayMaxMarks, resultDisplayMax } from './score-display';
import type { TestPaper } from './types';
import type { PreviousAttempt } from './analytics';

export type StartResolution =
  | { kind: 'v2'; test: TestPaper; series: TestSeriesRecord }
  | { kind: 'legacy' }
  | { kind: 'error'; status: number; code: string; message: string };

export function resolveTestForStart(paperId: number): StartResolution {
  const test = getPaper(paperId);
  if (!test) return { kind: 'legacy' }; // not migrated yet: the previous engine handles it
  const series = getTestSeriesById(test.seriesId);
  if (!series) return { kind: 'error', status: 404, code: 'NOT_FOUND', message: 'Test series not found.' };
  if (series.status !== 'Published') return { kind: 'error', status: 403, code: 'NOT_AVAILABLE', message: 'This test series is not currently published.' };
  if (test.status !== 'Published' || !test.published) return { kind: 'error', status: 403, code: 'NOT_PUBLISHED', message: 'This test is not currently published for attempts.' };
  const now = Date.now();
  const s = test.availability?.startsAt ? new Date(test.availability.startsAt).getTime() : NaN;
  const e = test.availability?.endsAt ? new Date(test.availability.endsAt).getTime() : NaN;
  if (Number.isFinite(s) && s > now) return { kind: 'error', status: 403, code: 'NOT_OPEN', message: `This test opens on ${new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.` };
  if (Number.isFinite(e) && e < now) return { kind: 'error', status: 403, code: 'CLOSED', message: `This test closed on ${new Date(e).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.` };
  return { kind: 'v2', test, series };
}

/** Result / solution visibility for an attempt (staff with attempt-read permission always see both). */
export function visibilityFor(a: TestAttemptRecord, isStaff: boolean): { result: boolean; solutions: boolean; reason: string | null } {
  if (isStaff) return { result: true, solutions: true, reason: null };
  const test = getPaper(Number(a.paperId));
  if (!test) return { result: true, solutions: true, reason: null }; // previous engine: always shown
  const ended = !test.availability?.endsAt || new Date(test.availability.endsAt).getTime() < Date.now();
  const result = test.resultVisibility === 'IMMEDIATE' || (test.resultVisibility === 'AFTER_WINDOW' && ended);
  const solutions = result && (test.solutionVisibility === 'WITH_RESULT' || (test.solutionVisibility === 'AFTER_WINDOW' && ended));
  const reason = !result
    ? test.resultVisibility === 'HIDDEN' ? 'Results for this test are not released.' : 'Results are released when the test window closes.'
    : !solutions ? (test.solutionVisibility === 'HIDDEN' ? 'Solutions for this test are not released.' : 'Solutions are released when the test window closes.') : null;
  return { result, solutions, reason };
}

/** The student's other completed attempts of the same exam, oldest first (for trends). */
export function previousAttempts(a: TestAttemptRecord): PreviousAttempt[] {
  return getAttemptsForStudent(a.studentId)
    .filter((x) => x.id !== a.id && x.status === 'COMPLETED' && x.result && x.examTag === a.examTag && new Date(x.submittedAt || 0) < new Date(a.submittedAt || Date.now()))
    // Never reveal, through a comparison or trend, a score that its own test has not released.
    .filter((x) => visibilityFor(x, false).result)
    .sort((x, y) => String(x.submittedAt).localeCompare(String(y.submittedAt)))
    .slice(-10)
    .map((x) => ({ attemptId: x.id, title: x.paperTitle, submittedAt: x.submittedAt!, score: x.result!.finalScore, maxMarks: resultDisplayMax(x.result), accuracy: x.result!.accuracy }));
}

/** Tests a student can see inside a series (published only), with their own attempt summary. */
export function studentTestsForSeries(seriesId: number, studentId: number) {
  const mine = getAttemptsForStudent(studentId);
  const now = Date.now();
  // Display only: the maximum shown includes the bonus section (the stored snapshot keeps main only).
  let qtypes: Map<number, ReturnType<typeof questionType>> | null = null;
  const bonusMax = (t: TestPaper) => {
    if (!t.published!.sections.some((x) => x.isBonus && x.questionIds.length)) return 0;
    qtypes = qtypes || new Map(visibleRecords(readQuestionsFromDb()).map((q) => [Number(q.id), questionType(q)]));
    return snapshotMaxMarks(t.published!, (qid) => qtypes!.get(qid) ?? null).bonus;
  };
  return papersForSeries(seriesId)
    .filter((t) => t.status === 'Published' && t.published)
    .map((t) => {
      const at = mine.filter((a) => Number(a.paperId) === t.id);
      const live = at.find((a) => a.status === 'IN_PROGRESS' && new Date(a.expiresAt).getTime() > now);
      const done = at.filter((a) => a.status === 'COMPLETED');
      const s = t.availability?.startsAt ? new Date(t.availability.startsAt).getTime() : NaN;
      const e = t.availability?.endsAt ? new Date(t.availability.endsAt).getTime() : NaN;
      const state = live ? 'IN_PROGRESS' : Number.isFinite(s) && s > now ? 'UPCOMING' : Number.isFinite(e) && e < now ? 'CLOSED' : done.length ? 'COMPLETED' : 'AVAILABLE';
      const last = done.sort((x, y) => String(y.submittedAt).localeCompare(String(x.submittedAt)))[0];
      const bm = bonusMax(t);
      return {
        id: t.id, title: t.title, testType: t.testType, durationMinutes: t.published!.durationMinutes,
        questions: t.published!.sections.filter((x) => !x.isBonus).reduce((m, x) => m + x.questionIds.length, 0),
        maxMarks: displayMaxMarks(t.published!.maxMarks, bm), mainMaxMarks: t.published!.maxMarks, bonusMaxMarks: bm, sections: t.published!.sections.filter((x) => !x.isBonus).map((x) => x.name),
        hasBonus: !!t.published!.bonus.enabled && t.published!.sections.some((x) => x.isBonus),
        startsAt: t.availability?.startsAt || null, endsAt: t.availability?.endsAt || null,
        attemptLimit: t.attemptLimit, attemptsUsed: at.filter((a) => a.status !== 'IN_PROGRESS').length,
        state, activeAttemptId: live?.id ?? null, lastCompletedAttemptId: last?.id ?? null,
        lastScore: last?.result && visibilityFor(last, false).result ? { score: last.result.finalScore, maxMarks: resultDisplayMax(last.result) } : null,
      };
    });
}

/** Series ids that have individual tests (for listings). */
export function seriesWithTests(): Map<number, number> {
  const m = new Map<number, number>();
  for (const t of readPapersStore()) if (t.status === 'Published' && t.published) m.set(Number(t.seriesId), (m.get(Number(t.seriesId)) || 0) + 1);
  return m;
}

export { readTestSeriesFromDb };
