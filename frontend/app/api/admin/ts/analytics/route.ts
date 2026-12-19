import { NextRequest, NextResponse } from 'next/server';
import { adminFor, bad, posId, serverError } from '@/lib/testseries/admin-api';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';
import { r2 } from '@/lib/testseries/marking';

export const dynamic = 'force-dynamic';

const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : r2((s[m - 1] + s[m]) / 2); };

/**
 * Results analytics for one test (?testId=) or series (?seriesId=): computed only from submitted
 * attempts on this platform. Descriptive statistics only (no predicted ranks / percentiles).
 * Uses each attempt's FIRST completed attempt per student for the cohort figures.
 */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, 'TEST_ATTEMPTS', 'TS_ANALYTICS');
  if (!a.ok) return a.response;
  try {
    const sp = new URL(req.url).searchParams;
    const testId = posId(sp.get('testId')), seriesId = posId(sp.get('seriesId'));
    if (!testId && !seriesId) return bad('testId or seriesId is required.');
    const all = (readTestAttemptsFromDb() as any[]).filter((x) => (testId ? Number(x.paperId) === testId : Number(x.seriesId ?? x.paperId) === seriesId));
    const done = all.filter((x) => x.status === 'COMPLETED' && x.result).sort((x, y) => String(x.submittedAt).localeCompare(String(y.submittedAt)));
    const firstPerStudent = new Map<string, any>();
    for (const x of done) { const k = `${x.studentId}:${x.paperId}`; if (!firstPerStudent.has(k)) firstPerStudent.set(k, x); }
    const cohort = [...firstPerStudent.values()];
    const scores = cohort.map((x) => Number(x.result.finalScore)).filter(Number.isFinite);
    const max = cohort.length ? Math.max(...cohort.map((x) => Number(x.result.maximumMarks) || 0)) : 0;
    const buckets = Array.from({ length: 10 }, (_, i) => ({ from: r2((max * i) / 10), to: r2((max * (i + 1)) / 10), count: 0 }));
    for (const s of scores) { const i = max > 0 ? Math.min(9, Math.max(0, Math.floor((s / max) * 10))) : 0; buckets[i].count++; }
    const perQ = new Map<number, { correct: number; incorrect: number; partial: number; unattempted: number }>();
    for (const x of cohort) for (const d of x.result.questionDetails || []) {
      const q = perQ.get(Number(d.questionId)) || { correct: 0, incorrect: 0, partial: 0, unattempted: 0 };
      const st = String(d.evaluationStatus);
      if (st === 'CORRECT') q.correct++; else if (st === 'INCORRECT') q.incorrect++; else if (st === 'PARTIAL') q.partial++; else q.unattempted++;
      perQ.set(Number(d.questionId), q);
    }
    const questions = [...perQ].map(([id, q]) => { const att = q.correct + q.incorrect + q.partial; return { questionId: id, ...q, attemptRate: cohort.length ? r2((att / cohort.length) * 100) : 0, accuracy: att ? r2((q.correct / att) * 100) : null }; }).sort((x, y) => (x.accuracy ?? 101) - (y.accuracy ?? 101));
    return NextResponse.json({ success: true, data: {
      attempts: { total: all.length, completed: done.length, inProgress: all.filter((x) => x.status === 'IN_PROGRESS').length, timeouts: done.filter((x) => x.submissionReason === 'TIMEOUT').length },
      cohort: { students: cohort.length, basis: 'first completed attempt per student per test' },
      score: { max, average: scores.length ? r2(scores.reduce((t, s) => t + s, 0) / scores.length) : null, median: median(scores), highest: scores.length ? Math.max(...scores) : null, lowest: scores.length ? Math.min(...scores) : null },
      accuracy: { average: cohort.length ? r2(cohort.reduce((t, x) => t + (Number(x.result.accuracy) || 0), 0) / cohort.length) : null },
      distribution: buckets, questions,
      note: 'Descriptive statistics from attempts on this platform only. No predicted ranks or percentiles are shown.',
    } });
  } catch (err) { return serverError('GET /api/admin/ts/analytics', err); }
}
