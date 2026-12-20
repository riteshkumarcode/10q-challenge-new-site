import { NextRequest, NextResponse } from 'next/server';
import { adminFor, posId, serverError } from '@/lib/testseries/admin-api';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';
import { resultDisplayMax } from '@/lib/testseries/score-display';

export const dynamic = 'force-dynamic';

/**
 * Student attempts (read-only). ?seriesId=&testId=&status=&search=&page=&pageSize=
 * Needs TEST_ATTEMPTS read. Answers and answer keys are not included; open the report for detail.
 */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, 'TEST_ATTEMPTS', 'LIST_TS_ATTEMPTS');
  if (!a.ok) return a.response;
  try {
    const sp = new URL(req.url).searchParams;
    const seriesId = posId(sp.get('seriesId')), testId = posId(sp.get('testId'));
    const status = sp.get('status') || '';
    const search = (sp.get('search') || '').trim().toLowerCase().slice(0, 100);
    const page = Math.max(1, Number(sp.get('page')) || 1), pageSize = Math.min(100, Math.max(5, Number(sp.get('pageSize')) || 25));
    let rows = (readTestAttemptsFromDb() as any[]);
    if (seriesId) rows = rows.filter((x) => Number(x.seriesId ?? x.paperId) === seriesId);
    if (testId) rows = rows.filter((x) => Number(x.paperId) === testId);
    if (['IN_PROGRESS', 'COMPLETED', 'ABANDONED'].includes(status)) rows = rows.filter((x) => x.status === status);
    if (search) rows = rows.filter((x) => String(x.studentName || '').toLowerCase().includes(search) || String(x.studentEmail || '').toLowerCase().includes(search) || String(x.id) === search);
    rows.sort((x, y) => String(y.startedAt).localeCompare(String(x.startedAt)));
    const total = rows.length;
    const data = rows.slice((page - 1) * pageSize, page * pageSize).map((x) => ({
      id: x.id, studentId: x.studentId, studentName: x.studentName, studentEmail: x.studentEmail,
      seriesId: Number(x.seriesId ?? x.paperId), testId: x.paperId, testTitle: x.paperTitle, engine: x.v2 ? 'v2' : 'v1',
      status: x.status, startedAt: x.startedAt, submittedAt: x.submittedAt ?? null, submissionReason: x.submissionReason ?? null,
      score: x.result ? { final: x.result.finalScore, max: resultDisplayMax(x.result as any), mainMax: x.result.maximumMarks, accuracy: x.result.accuracy, correct: x.result.correctQuestions, incorrect: x.result.incorrectQuestions, unattempted: x.result.unattemptedQuestions } : null,
    }));
    return NextResponse.json({ success: true, data, pagination: { page, pageSize, total } });
  } catch (err) { return serverError('GET /api/admin/ts/attempts', err); }
}
