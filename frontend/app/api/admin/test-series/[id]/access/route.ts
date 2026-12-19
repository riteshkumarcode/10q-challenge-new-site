import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { AuthDb } from '@/lib/auth/database';
import { getCommerceDb } from '@/lib/commerce/db';
import { ACCESS_GRANTING_ENROLMENT_SQL, testSeriesProductKey } from '@/lib/commerce/product-keys';
import { bundledCourseIds, independentSaleEnabled, isShownOnPublicSite, isStandalonePurchasable, saleModelOf } from '@/lib/commerce/test-series-rules';
import { attachSelling } from '@/lib/testseries/selling';
import { getTestSeriesById } from '@/lib/db/test-series';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';

export const dynamic = 'force-dynamic';

/**
 * Read-only: who can use this test series and why, plus attempt / result counts.
 *   course-linked  -> enrolments in the linked course (product key "<courseId>") and any individual
 *                     "TS:<id>" purchase / grant (always honoured);
 *   independent    -> "TS:<id>" purchases / grants.
 * Lists every enrolment row for those products (also revoked / pending ones, flagged grantsAccess=false)
 * so purchase status and history are visible. Needs TEST_SERIES read and ENROLLMENTS read.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'TEST_SERIES', 'VIEW_TEST_ACCESS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  if (!hasPermission((auth.user as any).adminRole, 'ENROLLMENTS', 'read')) {
    return NextResponse.json({ success: false, error: 'Forbidden: viewing student access needs the Enrolments read permission.' }, { status: 403 });
  }
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'Invalid test series id.' }, { status: 400 });
  const series = getTestSeriesById(id);
  if (!series) return NextResponse.json({ success: false, error: 'Test series not found.' }, { status: 404 });

  try {
    const sold = attachSelling(series);
    const courseIds = bundledCourseIds(sold);
    const courseId = courseIds[0] ?? null;
    const keys = [testSeriesProductKey(id), ...courseIds.map(String)];
    const db = await getCommerceDb();
    const rows = (await db.query(
      `SELECT e.id, e.user_id, e.course_id, e.enrollment_source, e.settlement_status, e.access_state, e.enrolled_at,
              (${ACCESS_GRANTING_ENROLMENT_SQL}) AS grants_access
         FROM commerce.enrollments e
        WHERE e.course_id = ANY($1::text[])
        ORDER BY e.enrolled_at DESC`,
      [keys]
    )).rows as any[];

    const users = AuthDb.getDb();
    const userInfo = (uid: number) => {
      const u = users.prepare('SELECT id, fullName, email FROM users WHERE id = ?').get(uid) as any;
      return u ? { id: u.id, fullName: u.fullName, email: u.email } : { id: uid, fullName: null, email: null };
    };
    // Attempts of every individual test of the series (migrated test id = series id).
    const attempts = readTestAttemptsFromDb().filter((a: any) => Number(a.seriesId ?? a.paperId) === id);
    const perStudent = new Map<number, { total: number; completed: number; best: number | null }>();
    for (const a of attempts as any[]) {
      const s = perStudent.get(Number(a.studentId)) || { total: 0, completed: 0, best: null };
      s.total++;
      if (a.status === 'COMPLETED') {
        s.completed++;
        const score = Number(a.result?.finalScore);
        if (Number.isFinite(score)) s.best = s.best === null ? score : Math.max(s.best, score);
      }
      perStudent.set(Number(a.studentId), s);
    }

    const access = rows.map((r) => ({
      enrollmentId: r.id,
      student: userInfo(Number(r.user_id)),
      via: String(r.course_id).startsWith('TS:') ? 'TEST_SERIES_PURCHASE_OR_GRANT' : 'COURSE_ENROLMENT',
      productKey: r.course_id,
      source: r.enrollment_source,
      settlementStatus: r.settlement_status,
      accessState: r.access_state,
      enrolledAt: r.enrolled_at,
      grantsAccess: !!r.grants_access && series.status === 'Published',
      attempts: perStudent.get(Number(r.user_id)) || { total: 0, completed: 0, best: null },
    }));
    const allCourses = readCoursesFromDb() as any[];
    const course = courseId ? allCourses.find((c) => Number(c.id) === courseId) : undefined;
    const withAccess = new Set(access.filter((a) => a.grantsAccess).map((a) => a.student.id));

    return NextResponse.json({
      success: true,
      data: {
        series: {
          id: series.id, title: series.title, status: series.status, saleModel: saleModelOf(sold),
          courseId, courseTitle: course?.title ?? null, showOnPublicSite: isShownOnPublicSite(series),
          courses: courseIds.map((c) => ({ id: c, title: allCourses.find((x) => Number(x.id) === c)?.title ?? `Course #${c}` })),
          independentSale: independentSaleEnabled(sold),
          purchasable: isStandalonePurchasable(series), price: independentSaleEnabled(sold) ? Number(series.price) || 0 : null,
        },
        summary: {
          studentsWithAccess: withAccess.size,
          enrolmentRows: access.length,
          attempts: attempts.length,
          completedAttempts: attempts.filter((a: any) => a.status === 'COMPLETED').length,
          studentsWhoAttempted: perStudent.size,
        },
        access,
      },
    });
  } catch (err: any) {
    console.error('[GET /api/admin/test-series/[id]/access]', err?.message);
    return NextResponse.json({ success: false, error: 'Failed to load access information.' }, { status: 500 });
  }
}
