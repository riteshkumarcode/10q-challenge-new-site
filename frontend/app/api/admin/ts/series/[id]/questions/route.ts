import { NextRequest, NextResponse } from 'next/server';
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { MODULE, adminFor, idParam, bad, serverError } from '@/lib/testseries/admin-api';
import { getTestSeriesById } from '@/lib/db/test-series';
import { readQuestionsFromDb } from '@/lib/db/questions';
import { readJsonArraySafe } from '@/lib/academic/json-store';
import { papersForSeries, questionType } from '@/lib/testseries/papers';
import { NO_CHAPTER_LABEL } from '@/lib/db/question-identity';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ id: string }> };
const TYPE: Record<string, string> = { objective: 'MCQ', multiple: 'MSQ', numerical: 'NUMERICAL' };
const DIFF: Record<string, string> = { Low: 'Easy', Medium: 'Medium', High: 'Hard' };
const plain = (s: unknown) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/**
 * The questions of one test series, organised Subject → Chapter → Topic (chapter / topic optional),
 * with the tests each question is placed in. Read-only.
 */
export async function GET(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'LIST_SERIES_QUESTIONS');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid series id.', 404);
  try {
    const series = getTestSeriesById(id) as any;
    if (!series) return bad('Test series not found.', 404);
    const subjects = new Map(readJsonArraySafe<any>('subjects.json').map((s) => [Number(s.id), String(s.subjectName)]));
    const chapters = new Map(readJsonArraySafe<any>('chapters.json').map((c) => [Number(c.id), { name: String(c.chapterName), archived: !!c.archived }]));
    const topics = new Map(readJsonArraySafe<any>('topics.json').map((t) => [Number(t.id), { name: String(t.topicName), archived: !!t.archived }]));
    const inTests = new Map<number, Array<{ id: number; title: string; status: string; bonus: boolean }>>();
    for (const p of papersForSeries(id)) for (const s of p.sections) for (const q of s.questionIds) inTests.set(Number(q), [...(inTests.get(Number(q)) || []), { id: Number(p.id), title: p.title, status: p.status, bonus: !!s.isBonus }]);
    const rows = visibleRecords(readQuestionsFromDb()).filter((q) => Number(q.testSeriesId) === id).map((q) => {
      const ch = Number(q.chapterId) > 0 ? chapters.get(Number(q.chapterId)) : null;
      const tp = Number(q.topicId) > 0 ? topics.get(Number(q.topicId)) : null;
      return {
        id: Number(q.id), subjectId: Number(q.subjectId), subjectName: subjects.get(Number(q.subjectId)) || `Subject #${q.subjectId}`,
        chapterId: Number(q.chapterId) > 0 ? Number(q.chapterId) : null, chapterName: Number(q.chapterId) > 0 ? ch?.name || `Chapter #${q.chapterId}` : NO_CHAPTER_LABEL, chapterArchived: !!ch?.archived,
        topicId: Number(q.topicId) > 0 ? Number(q.topicId) : null, topicName: tp?.name || (Number(q.topicId) > 0 ? `Topic #${q.topicId}` : null), topicArchived: !!tp?.archived,
        type: TYPE[questionType(q)] || q.questionType, difficulty: DIFF[q.difficulty] || q.difficulty, isActive: q.isActive !== false,
        text: plain(q.questionContent).slice(0, 220), tests: inTests.get(Number(q.id)) || [],
      };
    }).sort((x, y) => x.subjectName.localeCompare(y.subjectName) || (x.chapterId === null ? 1 : 0) - (y.chapterId === null ? 1 : 0) || x.chapterName.localeCompare(y.chapterName) || String(x.topicName || '').localeCompare(String(y.topicName || '')) || x.id - y.id);
    const summary = new Map<string, { subjectName: string; chapterName: string; topicName: string | null; count: number; types: Record<string, number> }>();
    for (const r of rows) {
      const k = `${r.subjectId}|${r.chapterId ?? 0}|${r.topicId ?? 0}`;
      const g = summary.get(k) || { subjectName: r.subjectName, chapterName: r.chapterName, topicName: r.topicName, count: 0, types: {} };
      g.count++; g.types[r.type] = (g.types[r.type] || 0) + 1; summary.set(k, g);
    }
    return NextResponse.json({ success: true, data: { series: { id: series.id, title: series.title, examTag: series.examTag, status: series.status }, questions: rows, summary: [...summary.values()] } });
  } catch (err) { return serverError('GET /api/admin/ts/series/[id]/questions', err); }
}
