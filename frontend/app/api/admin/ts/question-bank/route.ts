import { NextRequest, NextResponse } from 'next/server';
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { MODULE, adminFor, posId, serverError } from '@/lib/testseries/admin-api';
import { readQuestionsFromDb } from '@/lib/db/questions';
import { questionType, readPapersStore } from '@/lib/testseries/papers';

export const dynamic = 'force-dynamic';

const plain = (html: string) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Question bank search for assignment (questions are referenced by id, never copied).
 * ?search=&type=&subjectId=&chapterId=&topicId=&difficulty=&excludeTestId=&page=&pageSize=
 * Each row says which tests already use the question.
 */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, 'QUESTIONS', 'SEARCH_QUESTION_BANK');
  if (!a.ok) return a.response;
  try {
    const sp = new URL(req.url).searchParams;
    const search = (sp.get('search') || '').trim().toLowerCase().slice(0, 100);
    const type = sp.get('type') || '';
    const subjectId = posId(sp.get('subjectId')), chapterId = posId(sp.get('chapterId')), topicId = posId(sp.get('topicId'));
    const difficulty = sp.get('difficulty') || '';
    const page = Math.max(1, Number(sp.get('page')) || 1), pageSize = Math.min(100, Math.max(5, Number(sp.get('pageSize')) || 25));
    const usedIn = new Map<number, Array<{ testId: number; sectionKey: string }>>();
    for (const t of readPapersStore()) {
      if (t.status === 'Archived') continue;
      for (const s of t.sections) for (const q of s.questionIds) { const l = usedIn.get(q) || []; l.push({ testId: t.id, sectionKey: s.key }); usedIn.set(q, l); }
    }
    let rows = visibleRecords(readQuestionsFromDb()).filter((q) => q.isActive !== false);
    if (type) rows = rows.filter((q) => questionType(q) === type);
    if (subjectId) rows = rows.filter((q) => Number(q.subjectId) === subjectId);
    if (chapterId) rows = rows.filter((q) => Number(q.chapterId) === chapterId);
    if (topicId) rows = rows.filter((q) => Number(q.topicId) === topicId);
    if (difficulty) rows = rows.filter((q) => String(q.difficulty) === difficulty);
    if (search) rows = rows.filter((q) => String(q.id) === search || plain(q.questionContent).toLowerCase().includes(search));
    const total = rows.length;
    const data = rows.slice((page - 1) * pageSize, page * pageSize).map((q) => ({
      id: q.id, type: questionType(q), subjectId: q.subjectId, chapterId: q.chapterId, topicId: q.topicId ?? null, examId: q.examId ?? null,
      difficulty: q.difficulty, testSeriesId: q.testSeriesId ?? null, text: plain(q.questionContent).slice(0, 200), usedIn: usedIn.get(Number(q.id)) || [],
    }));
    return NextResponse.json({ success: true, data, pagination: { page, pageSize, total } });
  } catch (err) { return serverError('GET /api/admin/ts/question-bank', err); }
}
