import { NextRequest, NextResponse } from 'next/server';
import { getTestSeriesById } from '@/lib/db/test-series';
import { getPaper } from '@/lib/testseries/papers';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { decideForUser, isStandalonePurchasable, isVisibleToStudent } from '@/lib/commerce/test-series-access';
import { isInHiddenCategory } from '@/lib/testseries/categories';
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

    // Individual test (Test Series platform): details come from its published copy; access is the series'.
    const individual = getPaper(paperId);
    if (individual && (individual.status !== 'Published' || !individual.published)) {
      return NextResponse.json({ success: false, error: 'Test paper not found or currently unavailable.' }, { status: 404 });
    }
    const test = individual ? getTestSeriesById(individual.seriesId) : getTestSeriesById(paperId);
    if (!test || test.status !== 'Published') {
      return NextResponse.json(
        { success: false, error: 'Test paper not found or currently unavailable.' },
        { status: 404 }
      );
    }

    // Server-side decision for this user only. A hidden series the student cannot use is reported as
    // not found (never revealed by guessing its id); Draft / Archived were refused above.
    const d = await decideForUser(auth.user as any, test, hasPermission((auth.user as any).adminRole, 'TEST_SERIES', 'update'));
    // Hidden exam category: not found unless the student already has access (never revoked).
    if (!isVisibleToStudent(test, d) || (!d.allowed && isInHiddenCategory(test))) {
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
    const snap = individual?.published || null;
    const ruleOf = (type: string) => { const sc: any = snap ? snap.schemes[snap.defaultSchemeKey] : null; return sc ? (sc.rules.find((r: any) => r.questionType === type) || sc.rules.find((r: any) => r.questionType === 'any')) : null; };
    const mainSecs = snap ? snap.sections.filter((x) => !x.isBonus) : [];
    const v2 = snap && individual ? {
      testId: individual.id, seriesId: test.id, seriesTitle: test.title, testType: individual.testType,
      navigation: snap.navigation.mode, sectionTimed: snap.navigation.mode === 'SEQUENTIAL',
      sections: snap.sections.map((x) => ({ name: x.name, questionCount: x.questionIds.length, durationMinutes: x.durationMinutes, isBonus: !!x.isBonus })),
      bonus: snap.bonus.enabled ? { questionCount: snap.sections.filter((x) => x.isBonus).reduce((m, x) => m + x.questionIds.length, 0), unlockRule: snap.bonus.unlockRule, locksMainAnswers: snap.bonus.locksMainAnswers } : null,
      marking: ['objective', 'multiple', 'numerical'].map((t) => ({ type: t, rule: ruleOf(t) })).filter((x) => x.rule).map((x) => ({ type: x.type, correct: x.rule.correct, incorrect: x.rule.incorrect, unanswered: x.rule.unanswered })),
      attemptLimit: individual.attemptLimit, startsAt: individual.availability?.startsAt ?? null, endsAt: individual.availability?.endsAt ?? null,
    } : null;
    const objRule = ruleOf('objective');
    const sanitized = !snap || !individual ? null : {
      id: individual.id, title: individual.title, examTag: test.examTag, targetYear: test.targetYear, description: test.description,
      durationMinutes: snap.durationMinutes, totalQuestions: mainSecs.reduce((m, x) => m + x.questionIds.length, 0), totalMarks: snap.maxMarks,
      price: d.courseId ? 0 : d.price, status: 'Published',
      markingScheme: objRule ? { positiveMarks: objRule.correct, negativeMarks: Math.abs(objRule.incorrect) } : undefined,
      sections: mainSecs.map((x) => ({ name: x.name, questionCount: x.questionIds.length })),
      instructions: individual.instructions || test.instructions, startDate: individual.availability?.startsAt ?? undefined, endDate: individual.availability?.endsAt ?? undefined,
      createdAt: individual.createdAt, access, v2,
    };
    if (sanitized) return NextResponse.json({ success: true, data: sanitized });
    const legacy = {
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
      data: legacy,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to fetch test paper details.' },
      { status: 500 }
    );
  }
}
