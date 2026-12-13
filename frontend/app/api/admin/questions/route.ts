import { NextRequest, NextResponse } from 'next/server';
import { QuestionType, DifficultyLevel } from '@/lib/db/questions';
import { getAdminQuestionsWithSeries, createQuestionInSeries, getLinkableTestSeries } from '@/lib/db/question-series';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'QUESTIONS', 'LIST_QUESTIONS');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { searchParams } = new URL(req.url);
    const typeParam = searchParams.get('type') as QuestionType | null;
    const courseIdParam = searchParams.get('courseId');
    const testSeriesIdParam = searchParams.get('testSeriesId');
    const issuesOnly = searchParams.get('issues') === 'true';
    const subjectIdParam = searchParams.get('subjectId');
    const chapterIdParam = searchParams.get('chapterId');
    const topicIdParam = searchParams.get('topicId');
    const difficultyParam = searchParams.get('difficulty') as DifficultyLevel | null;
    const search = searchParams.get('search') || undefined;
    const statusParam = searchParams.get('isActive');

    const courseId = courseIdParam && courseIdParam !== 'ALL' ? Number(courseIdParam) : undefined;
    const testSeriesId = testSeriesIdParam && testSeriesIdParam !== 'ALL' ? Number(testSeriesIdParam) : undefined;
    const subjectId = subjectIdParam && subjectIdParam !== 'ALL' ? Number(subjectIdParam) : undefined;
    const chapterId = chapterIdParam && chapterIdParam !== 'ALL' ? Number(chapterIdParam) : undefined;
    const topicId = topicIdParam && topicIdParam !== 'ALL' ? Number(topicIdParam) : undefined;
    const isActive = statusParam !== null ? statusParam === 'true' : undefined;

    // Course is derived through each question's test series (identification and filtering only).
    const questions = getAdminQuestionsWithSeries({
      questionType: typeParam || undefined,
      courseId,
      testSeriesId,
      issuesOnly,
      subjectId,
      chapterId,
      topicId,
      difficulty: difficultyParam || undefined,
      search,
      isActive,
    });

    return NextResponse.json({
      success: true,
      data: questions,
      count: questions.length,
      testSeries: getLinkableTestSeries(),
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('[GET /api/admin/questions Exception]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to fetch questions.' },
      { status: 500 }
    );
  }
}

async function POST_handler(req: NextRequest) {
  const auth = await requireAdmin(req, 'QUESTIONS', 'CREATE_QUESTION');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const body = await req.json();
    const adminUser = `${auth.user.fullName} (${auth.user.email})`;

    const result = await createQuestionInSeries(body, adminUser);

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }

    return NextResponse.json(
      {
        success: true,
        data: result.question,
        message: 'Question created successfully in Master Question Bank.',
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error('[POST /api/admin/questions Exception]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to create question.' },
      { status: 500 }
    );
  }
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const POST = withAudit({ module: 'QUESTIONS', action: 'CREATE_QUESTION', entityType: 'question', operation: 'create', load: auditLoaders.question }, POST_handler);
