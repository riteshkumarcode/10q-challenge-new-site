import { NextRequest, NextResponse } from 'next/server';
import { getTestSeriesById } from '@/lib/db/test-series';
import { createTestAttempt, getAttemptsForStudent, getActiveAttemptForStudent } from '@/lib/db/test-attempts';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { decideTestStartAccess } from '@/lib/commerce/products';
import { resolveTestForStart } from '@/lib/testseries/student';
import { readQuestionsFromDb } from '@/lib/db/questions';
import { startAttemptV2 } from '@/lib/testseries/engine';

export const dynamic = 'force-dynamic';

export async function POST(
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

    // 0. Test Series platform: individual tests (migrated tests share the series id) run on engine v2.
    const resolved = resolveTestForStart(paperId);
    if (resolved.kind === 'error') {
      const live = getActiveAttemptForStudent(auth.user.id, paperId);
      if (!live) return NextResponse.json({ success: false, error: resolved.code, message: resolved.message }, { status: resolved.status });
      return NextResponse.json({ success: true, attemptId: live.id, isExisting: true, destination: `/student/tests/session/${live.id}` });
    }
    if (resolved.kind === 'v2') {
      const { test, series } = resolved;
      // Access is decided on the series (the commercial unit); bundles are attached by decideForUser.
      const access = await decideTestStartAccess(auth.user as any, series, hasPermission((auth.user as any).adminRole, 'TEST_SERIES', 'update'));
      const resumable = !access.allowed && !!getActiveAttemptForStudent(auth.user.id, paperId);
      if (!access.allowed && !resumable) {
        if (access.code === 'COURSE_ENROLMENT_REQUIRED') return NextResponse.json({ success: false, error: 'COURSE_ENROLMENT_REQUIRED', message: 'This test series is included in a course. Enrol in the course to start an attempt.', courseId: access.courseId }, { status: 403 });
        if (access.code === 'NOT_AVAILABLE' || access.code === 'NOT_PUBLISHED') return NextResponse.json({ success: false, error: 'NOT_AVAILABLE', message: 'This test series is not available.' }, { status: 403 });
        return NextResponse.json({ success: false, error: 'PURCHASE_REQUIRED', message: 'This is a paid test series. Purchase it to start an attempt.', price: access.price, productKey: access.productKey }, { status: 402 });
      }
      const started = await startAttemptV2({
        studentId: auth.user.id, studentName: auth.user.fullName, studentEmail: auth.user.email, studentUuid: auth.user.publicId ?? null,
        test, series: { id: series.id, title: series.title, examTag: series.examTag || '', targetYear: series.targetYear || new Date().getFullYear() },
      });
      if (!started.ok) return NextResponse.json({ success: false, error: started.code, message: started.error }, { status: started.status });
      const at = started.value.attempt;
      return NextResponse.json({ success: true, attemptId: at.id, engineVersion: 2, isExisting: started.value.isExisting, destination: `/student/tests/session/${at.id}`,
        attempt: { id: at.id, paperId: at.paperId, paperTitle: at.paperTitle, examTag: at.examTag, durationMinutes: at.durationMinutes, totalQuestions: at.totalQuestions, totalMarks: at.totalMarks, startedAt: at.startedAt, expiresAt: at.expiresAt, status: at.status } },
        { status: started.value.isExisting ? 200 : 201 });
    }

    // 1. Authoritative existence & publication check (previous engine: series not migrated yet)
    const paper = getTestSeriesById(paperId);
    if (!paper) {
      return NextResponse.json(
        { success: false, error: 'Test paper not found.' },
        { status: 404 }
      );
    }

    if (paper.status !== 'Published') {
      return NextResponse.json(
        { success: false, error: 'This test paper is not currently published for attempts.' },
        { status: 403 }
      );
    }

    // The previous engine scores only single-correct and numerical questions. A series that contains a
    // multiple-correct question can only be taken through its individual test (engine v2).
    {
      const ids = new Set((paper.questionIds || []).map(Number));
      if (readQuestionsFromDb().some((q) => ids.has(Number(q.id)) && String(q.questionType) === 'multiple')) {
        return NextResponse.json({ success: false, error: 'ENGINE_REQUIRED', message: 'This test is being upgraded and will be available shortly.' }, { status: 409 });
      }
    }

    // Availability Window Verification
    if (paper.startDate) {
      const startMs = new Date(paper.startDate).getTime();
      if (!isNaN(startMs) && startMs > Date.now()) {
        return NextResponse.json(
          {
            success: false,
            error: `This examination is scheduled to open on ${new Date(paper.startDate).toLocaleString()}. Early access is restricted.`,
          },
          { status: 403 }
        );
      }
    }

    if (paper.endDate) {
      const endMs = new Date(paper.endDate).getTime();
      if (!isNaN(endMs) && endMs < Date.now()) {
        return NextResponse.json(
          {
            success: false,
            error: `The examination window closed on ${new Date(paper.endDate).toLocaleString()}. New attempts cannot be started.`,
          },
          { status: 403 }
        );
      }
    }

    // Paid-test entitlement (server-side only: price from the test-series store, entitlement from
    // commerce.enrollments, staff status from the session's role). Free papers stay open to any
    // signed-in user; paid papers need a verified purchase or a Super Admin complimentary grant.
    const access = await decideTestStartAccess(
      auth.user as any,
      paper,
      hasPermission((auth.user as any).adminRole, 'TEST_SERIES', 'update')
    );
    // Resuming an attempt that is already IN_PROGRESS grants no new access (it was started while
    // the student was entitled or before enforcement); it is returned by the idempotent create below.
    const resumable = !access.allowed && !!getActiveAttemptForStudent(auth.user.id, paperId);
    if (!access.allowed && !resumable) {
      if (access.code === 'COURSE_ENROLMENT_REQUIRED') {
        return NextResponse.json(
          {
            success: false,
            error: 'COURSE_ENROLMENT_REQUIRED',
            message: 'This test series is included in a course. Enrol in the course to start an attempt.',
            courseId: access.courseId,
          },
          { status: 403 }
        );
      }
      if (access.code === 'NOT_AVAILABLE' || access.code === 'NOT_PUBLISHED') {
        return NextResponse.json({ success: false, error: 'NOT_AVAILABLE', message: 'This test series is not available.' }, { status: 403 });
      }
      return NextResponse.json(
        {
          success: false,
          error: 'PURCHASE_REQUIRED',
          message: 'This is a paid test series. Purchase it to start an attempt.',
          price: access.price,
          productKey: access.productKey,
        },
        { status: 402 }
      );
    }

    // Attempt Limits Enforcement
    const studentAttempts = getAttemptsForStudent(auth.user.id);
    const completedAttemptsCount = studentAttempts.filter(
      (a) => Number(a.paperId) === paperId && (a.status === 'COMPLETED' || a.status === 'ABANDONED')
    ).length;

    const maxAllowed = (paper as any).maxAttempts || (paper as any).allowedAttempts;
    if (typeof maxAllowed === 'number' && maxAllowed > 0 && completedAttemptsCount >= maxAllowed) {
      return NextResponse.json(
        {
          success: false,
          error: `You have reached the maximum allowed attempts (${maxAllowed}) for this examination.`,
        },
        { status: 403 }
      );
    }

    // 2. Validate essential test parameters & question configuration
    if (!paper.durationMinutes || paper.durationMinutes <= 0) {
      return NextResponse.json(
        { success: false, error: 'Test paper has invalid duration configuration.' },
        { status: 400 }
      );
    }

    if (!paper.questionIds || !Array.isArray(paper.questionIds) || paper.questionIds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'This test paper has no questions configured and cannot be attempted.' },
        { status: 400 }
      );
    }

    // 3. Create or reuse active attempt (Idempotent server-side generation)
    const { attempt, isExisting } = await createTestAttempt({
      studentId: auth.user.id,
      studentName: auth.user.fullName,
      studentEmail: auth.user.email,
      studentUuid: auth.user.publicId ?? null,
      paperId: paper.id,
      paperTitle: paper.title,
      examTag: paper.examTag || 'BITSAT',
      targetYear: paper.targetYear || 2026,
      durationMinutes: paper.durationMinutes,
      totalQuestions: paper.totalQuestions || 130,
      totalMarks: paper.totalMarks || 390,
    });

    const sanitizedAttempt = {
      id: attempt.id,
      paperId: attempt.paperId,
      paperTitle: attempt.paperTitle,
      examTag: attempt.examTag,
      targetYear: attempt.targetYear,
      durationMinutes: attempt.durationMinutes,
      totalQuestions: attempt.totalQuestions,
      totalMarks: attempt.totalMarks,
      markingScheme: attempt.markingScheme,
      startedAt: attempt.startedAt,
      expiresAt: attempt.expiresAt,
      status: attempt.status,
    };

    return NextResponse.json(
      {
        success: true,
        attemptId: attempt.id,
        attempt: sanitizedAttempt,
        isExisting,
        destination: `/student/tests/session/${attempt.id}`,
      },
      { status: isExisting ? 200 : 201 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to initialize test attempt.' },
      { status: 500 }
    );
  }
}
