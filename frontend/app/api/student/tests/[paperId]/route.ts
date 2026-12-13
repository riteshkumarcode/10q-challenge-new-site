import { NextRequest, NextResponse } from 'next/server';
import { getTestSeriesById } from '@/lib/db/test-series';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { decideForUser, isStandalonePurchasable, isVisibleToStudent } from '@/lib/commerce/test-series-access';
import { readCoursesFromDb } from '@/lib/db/courses';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ paperId: string }> }
) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const resolvedParams = await params;
    const paperId = parseInt(resolvedParams.paperId, 10);

    if (isNaN(paperId) || paperId <= 0) {
      return NextResponse.json(
        { success: false, error: 'Invalid test paper ID.' },
        { status: 400 }
      );
    }

    const test = getTestSeriesById(paperId);
    if (!test || test.status !== 'Published') {
      return NextResponse.json(
        { success: false, error: 'Test paper not found or currently unavailable.' },
        { status: 404 }
      );
    }

    // Server-side decision for this user only. A hidden series the student cannot use is reported as
    // not found (never revealed by guessing its id); Draft / Archived were refused above.
    const d = await decideForUser(auth.user as any, test, hasPermission((auth.user as any).adminRole, 'TEST_SERIES', 'update'));
    if (!isVisibleToStudent(test, d)) {
      return NextResponse.json({ success: false, error: 'Test paper not found or currently unavailable.' }, { status: 404 });
    }
    const course = d.courseId ? (readCoursesFromDb() as any[]).find((c) => Number(c.id) === d.courseId) : undefined;
    const purchasable = !d.allowed && isStandalonePurchasable(test);
    const access = {
      isFree: d.basis === 'FREE',
      purchased: d.basis === 'PURCHASE',
      canStart: d.allowed,
      basis: d.basis,
      code: d.code,
      purchasable,
      productKey: purchasable ? d.productKey : null,
      courseId: d.courseId,
      courseTitle: course ? String(course.title) : null,
      courseSlug: course && course.isActive !== false && !course.archivedAt ? String(course.slug || '') || null : null,
    };

    // Return student-safe test paper metadata without answer keys
    const sanitized = {
      id: test.id,
      title: test.title,
      examTag: test.examTag,
      targetYear: test.targetYear,
      description: test.description,
      durationMinutes: test.durationMinutes,
      totalQuestions: test.totalQuestions,
      totalMarks: test.totalMarks,
      price: d.courseId ? 0 : d.price,
      status: test.status,
      markingScheme: test.markingScheme
        ? {
            positiveMarks: test.markingScheme.positiveMarks,
            negativeMarks: test.markingScheme.negativeMarks,
          }
        : undefined,
      sections: test.sections
        ? test.sections.map((s) => ({
            name: s.name,
            questionCount: s.questionCount,
            totalMarks: s.totalMarks,
          }))
        : undefined,
      instructions: test.instructions,
      startDate: test.startDate,
      endDate: test.endDate,
      createdAt: test.createdAt,
      access,
    };

    return NextResponse.json({
      success: true,
      data: sanitized,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to fetch test paper details.' },
      { status: 500 }
    );
  }
}
