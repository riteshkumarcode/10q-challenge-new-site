import { NextRequest, NextResponse } from 'next/server';
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { setTestSeriesQuestionOrder } from '@/lib/db/question-series';
import {
  getTestSeriesById,
  calculateTestPaperMetrics,
  TestSeriesRecord,
  MarkingSchemeConfig,
} from '@/lib/db/test-series';
import { readQuestionsFromDb, QuestionRecord } from '@/lib/db/questions';
import { readSubjectsFromDb } from '@/lib/db/subjects';
import { readChaptersFromDb } from '@/lib/db/chapters';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readTopicsFromDb } from '@/lib/db/topics';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { AuthDb } from '@/lib/auth/database';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';
import { chapterLabel } from '@/lib/db/question-identity';

export const dynamic = 'force-dynamic';

interface EnrichedQuestion extends QuestionRecord {
  courseName?: string;
  subjectName: string;
  chapterName: string;
  topicName?: string;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'TEST_SERIES', 'VIEW');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  const paperId = Number(id);
  const paper = getTestSeriesById(paperId);

  if (!paper) {
    return NextResponse.json(
      { success: false, error: 'Test paper not found.' },
      { status: 404 }
    );
  }

  const { searchParams } = new URL(req.url);
  const courseIdParam = searchParams.get('courseId');
  const subjectIdParam = searchParams.get('subjectId');
  const chapterIdParam = searchParams.get('chapterId');
  const topicIdParam = searchParams.get('topicId');
  const typeParam = searchParams.get('type');
  const difficultyParam = searchParams.get('difficulty');
  const searchParam = searchParams.get('search');

  const allQuestions = visibleRecords(readQuestionsFromDb()); // committed questions only
  const allCourses = readCoursesFromDb().filter((c) => c.isActive !== false);
  const allSubjects = readSubjectsFromDb().filter((s) => s.isActive !== false);
  const allChapters = visibleRecords(readChaptersFromDb()).filter((c) => c.isActive !== false);
  const allTopics = visibleRecords(readTopicsFromDb()).filter((t) => t.isActive !== false);

  const courseMap = new Map<number, string>();
  // All courses (archived included): a paper's course must still be named in the admin screen.
  readCoursesFromDb().forEach((c) => courseMap.set(Number(c.id), c.title));

  const subjectMap = new Map<number, string>();
  allSubjects.forEach((s) => subjectMap.set(Number(s.id), s.subjectName));

  const chapterMap = new Map<number, string>();
  allChapters.forEach((c) => chapterMap.set(Number(c.id), c.chapterName));

  const topicMap = new Map<number, string>();
  allTopics.forEach((t) => topicMap.set(Number(t.id), t.topicName));

  // Map for all questions
  const questionMap = new Map<number, QuestionRecord>();
  allQuestions.forEach((q) => questionMap.set(Number(q.id), q));

  // Build linked questions in exact order of paper.questionIds
  const linkedQuestionIds = paper.questionIds || [];
  const linkedQuestions: EnrichedQuestion[] = [];
  const linkedIdSet = new Set<number>();

  for (const qId of linkedQuestionIds) {
    const q = questionMap.get(Number(qId));
    if (q) {
      linkedIdSet.add(Number(qId));
      linkedQuestions.push({
        ...q,
        courseName: paper.courseId ? courseMap.get(Number(paper.courseId)) : undefined,
        subjectName: subjectMap.get(Number(q.subjectId)) || `Subject #${q.subjectId}`,
        chapterName: chapterLabel(q.chapterId, chapterMap.get(Number(q.chapterId))),
        topicName: q.topicId ? topicMap.get(Number(q.topicId)) : undefined,
      });
    }
  }

  // Available = active questions that belong to NO test series yet. A question that belongs to another
  // series is moved from Question Management (one test series per question).
  let availableQuestions: EnrichedQuestion[] = allQuestions
    .filter((q) => q.isActive !== false && !q.testSeriesId && !linkedIdSet.has(Number(q.id)))
    .map((q) => ({
      ...q,
      courseName: undefined,
      subjectName: subjectMap.get(Number(q.subjectId)) || `Subject #${q.subjectId}`,
      chapterName: chapterLabel(q.chapterId, chapterMap.get(Number(q.chapterId))),
      topicName: q.topicId ? topicMap.get(Number(q.topicId)) : undefined,
    }));

  void courseIdParam; // course is derived from the paper; unassigned questions have none

  if (subjectIdParam && subjectIdParam !== 'ALL') {
    const sId = Number(subjectIdParam);
    if (!isNaN(sId)) {
      availableQuestions = availableQuestions.filter((q) => Number(q.subjectId) === sId);
    }
  }

  if (chapterIdParam && chapterIdParam !== 'ALL') {
    const chId = Number(chapterIdParam);
    if (!isNaN(chId)) {
      availableQuestions = availableQuestions.filter((q) => Number(q.chapterId) === chId);
    }
  }

  if (topicIdParam && topicIdParam !== 'ALL') {
    const tId = Number(topicIdParam);
    if (!isNaN(tId)) {
      availableQuestions = availableQuestions.filter((q) => Number(q.topicId) === tId);
    }
  }

  if (typeParam && typeParam !== 'ALL' && (typeParam === 'objective' || typeParam === 'numerical')) {
    availableQuestions = availableQuestions.filter((q) => q.questionType === typeParam);
  }

  if (difficultyParam && difficultyParam !== 'ALL') {
    availableQuestions = availableQuestions.filter(
      (q) => q.difficulty?.toLowerCase() === difficultyParam.toLowerCase()
    );
  }

  if (searchParam && searchParam.trim()) {
    const qTerm = searchParam.trim().toLowerCase();
    availableQuestions = availableQuestions.filter(
      (q) =>
        q.questionContent.toLowerCase().includes(qTerm) ||
        (q.optionA && q.optionA.toLowerCase().includes(qTerm)) ||
        (q.optionB && q.optionB.toLowerCase().includes(qTerm)) ||
        (q.optionC && q.optionC.toLowerCase().includes(qTerm)) ||
        (q.optionD && q.optionD.toLowerCase().includes(qTerm)) ||
        String(q.id) === qTerm
    );
  }

  const metrics = calculateTestPaperMetrics(linkedQuestionIds, paper.markingScheme);

  return NextResponse.json({
    success: true,
    data: {
      paper: {
        id: paper.id,
        title: paper.title,
        examTag: paper.examTag,
        targetYear: paper.targetYear,
        description: paper.description,
        durationMinutes: paper.durationMinutes,
        totalQuestions: metrics.totalQuestions,
        totalMarks: metrics.totalMarks,
        price: paper.price,
        status: paper.status,
        courseId: paper.courseId,
        courseTitle: paper.courseId ? courseMap.get(Number(paper.courseId)) : undefined,
        version: paper.version || 1,
        markingScheme: paper.markingScheme || { positiveMarks: 3, negativeMarks: 1 },
        sections: paper.sections || [],
        instructions: paper.instructions,
        startDate: paper.startDate,
        endDate: paper.endDate,
        createdAt: paper.createdAt,
        updatedAt: paper.updatedAt,
      },
      linkedQuestions,
      availableQuestions,
      courses: allCourses.map((c) => ({
        id: c.id,
        title: c.title,
        slug: c.slug,
      })),
      subjects: allSubjects.map((s) => ({
        id: s.id,
        subjectName: s.subjectName,
        subjectCode: s.subjectCode,
      })),
      chapters: allChapters.map((c) => ({
        id: c.id,
        chapterName: c.chapterName,
        subjectId: c.subjectId,
      })),
      topics: allTopics.map((t) => ({
        id: t.id,
        topicName: t.topicName,
        chapterId: t.chapterId,
        subjectId: t.subjectId,
      })),
      metrics,
    },
  });
}

async function PUT_handler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'TEST_SERIES', 'UPDATE_QUESTIONS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  const paperId = Number(id);
  const paper = getTestSeriesById(paperId);

  if (!paper) {
    return NextResponse.json(
      { success: false, error: 'Test paper not found.' },
      { status: 404 }
    );
  }

  const body = await req.json();
  const { questionIds, markingScheme, expectedVersion, sections } = body;

  // Concurrency Conflict Check
  if (expectedVersion !== undefined && paper.version !== undefined && expectedVersion !== paper.version) {
    return NextResponse.json(
      {
        success: false,
        error: `Conflict: This test paper was modified (current version is v${paper.version}, expected v${expectedVersion}). Please reload and retry.`,
      },
      { status: 409 }
    );
  }

  if (!Array.isArray(questionIds)) {
    return NextResponse.json(
      { success: false, error: 'questionIds must be an array of numeric question IDs.' },
      { status: 400 }
    );
  }

  const cleanIds = questionIds.map((n: any) => Number(n)).filter((n) => !isNaN(n) && n > 0);

  // Validate that all questions exist in Question Master
  const allQuestions = visibleRecords(readQuestionsFromDb()); // a question of an unfinished import cannot be linked
  const validIdSet = new Set(allQuestions.map((q) => Number(q.id)));
  const invalidIds = cleanIds.filter((qid) => !validIdSet.has(qid));

  if (invalidIds.length > 0) {
    return NextResponse.json(
      {
        success: false,
        error: `Cannot link non-existent question IDs: [${invalidIds.join(', ')}].`,
      },
      { status: 400 }
    );
  }

  if (paper.status === 'Published' && cleanIds.length === 0) {
    return NextResponse.json(
      {
        success: false,
        error: 'Cannot save an empty question list on a Published test paper. Unpublish or add questions first.',
      },
      { status: 400 }
    );
  }

  const adminUser = `${auth.user.fullName} (${auth.user.email})`;
  const updateData: Partial<TestSeriesRecord> = {
    questionIds: cleanIds,
    ...(Array.isArray(sections) ? { sections } : {}),
  };

  if (markingScheme && typeof markingScheme === 'object') {
    updateData.markingScheme = {
      positiveMarks: Number(markingScheme.positiveMarks) || 3,
      negativeMarks: Number(markingScheme.negativeMarks) ?? 1,
      sectionOverrides: markingScheme.sectionOverrides || {},
    };
  }

  // One test series per question: only reorder this paper's own questions or adopt unassigned ones.
  const result = await setTestSeriesQuestionOrder(
    paperId, cleanIds, { markingScheme: updateData.markingScheme, sections: updateData.sections }, adminUser,
    expectedVersion !== undefined && expectedVersion !== null ? Number(expectedVersion) : undefined
  );

  if (!result.success) {
    return NextResponse.json(
      { success: false, error: result.error || 'Failed to update test series questions.' },
      { status: 'conflict' in result && result.conflict ? 409 : 400 }
    );
  }

  // Audit Logging
  try {
    AuthDb.logAdminActivity({
      userId: auth.user.id,
      action: 'UPDATE_TEST_QUESTIONS',
      module: 'TEST_SERIES',
      entityId: String(paperId),
      details: JSON.stringify({
        totalQuestions: cleanIds.length,
        version: result.testSeries.version,
        markingScheme: result.testSeries.markingScheme,
      }),
    });
  } catch (logErr) {
    console.error('[AdminActivityLog] Failed to log:', logErr);
  }

  const metrics = calculateTestPaperMetrics(cleanIds, result.testSeries.markingScheme);

  return NextResponse.json({
    success: true,
    data: {
      testSeries: result.testSeries,
      metrics,
    },
  });
}

// Support POST as well for environments or clients that send POST
async function POST_handler(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return PUT(req, context);
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const PUT = withAudit({ module: 'TEST_SERIES', action: 'LINK_TEST_QUESTIONS', entityType: 'test_series', operation: 'update', load: auditLoaders.testSeries }, PUT_handler);
export const POST = withAudit({ module: 'TEST_SERIES', action: 'LINK_TEST_QUESTIONS', entityType: 'test_series', operation: 'update', load: auditLoaders.testSeries }, POST_handler);
