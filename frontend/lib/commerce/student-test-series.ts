// Student test-series listing shared by GET /api/student/tests and the student dashboard.
// Access is decided on the server for the signed-in user only (lib/commerce/test-series-access.ts).
import { readCoursesFromDb } from '@/lib/db/courses';
import { getAttemptsForStudent } from '@/lib/db/test-attempts';
import type { TestSeriesRecord } from '@/lib/db/test-series';
import {
  decideTestSeriesAccess,
  isStandalonePurchasable,
  isVisibleToStudent,
  loadStudentEntitlements,
  type StudentEntitlements,
} from '@/lib/commerce/test-series-access';
import { attachSellingAll } from '@/lib/testseries/selling';

export type StudentTestSeriesGroup = 'COURSE' | 'PURCHASED' | 'FREE' | 'AVAILABLE' | 'PREVIEW';

/** `list` must already be limited to Published series (and any filters). */
export async function buildStudentTestSeriesList(
  user: { id: number; role?: string | null },
  list: TestSeriesRecord[],
  staffPreview: boolean
) {
  const ent: StudentEntitlements = staffPreview ? { courseIds: new Set(), testSeriesIds: new Set() } : await loadStudentEntitlements(user.id);
  const courses = new Map(readCoursesFromDb().map((c: any) => [Number(c.id), c]));
  const myAttempts = getAttemptsForStudent(user.id);

  const data = [];
  for (const t of attachSellingAll(list)) {
    const d = decideTestSeriesAccess(user as any, t, ent, staffPreview);
    if (!isVisibleToStudent(t, d)) continue;
    const course = d.courseId ? courses.get(d.courseId) : undefined;
    const attempts = myAttempts.filter((a) => Number(a.paperId) === Number(t.id));
    const active = attempts.find((a) => a.status === 'IN_PROGRESS');
    const completed = attempts.filter((a) => a.status === 'COMPLETED');
    const group = d.basis === 'STAFF_PREVIEW' ? 'PREVIEW'
      : d.basis === 'COURSE_ENROLMENT' ? 'COURSE'
      : d.basis === 'PURCHASE' ? 'PURCHASED'
      : d.basis === 'FREE' ? 'FREE'
      : 'AVAILABLE';
    const purchasable = !d.allowed && isStandalonePurchasable(t);
    data.push({
      id: t.id,
      title: t.title,
      examTag: t.examTag,
      targetYear: t.targetYear,
      description: t.description,
      durationMinutes: t.durationMinutes,
      totalQuestions: t.totalQuestions,
      totalMarks: t.totalMarks,
      // Series sold only through course bundles are never priced on their own.
      price: d.price,
      status: t.status,
      startDate: t.startDate,
      endDate: t.endDate,
      courseId: d.courseId,
      courseIds: d.courseIds,
      courseTitle: course ? String(course.title) : d.courseId ? `Course #${d.courseId}` : null,
      courseSlug: course && course.isActive !== false && !course.archivedAt ? String(course.slug || '') || null : null,
      saleModel: d.saleModel,
      group,
      access: {
        isFree: d.basis === 'FREE',
        purchased: d.basis === 'PURCHASE',
        expired: !!d.expired,
        canStart: d.allowed,
        basis: d.basis,
        code: d.code,
        purchasable,
        productKey: purchasable ? d.productKey : null,
      },
      attemptsSummary: {
        total: attempts.length,
        completed: completed.length,
        activeAttemptId: active ? active.id : null,
        lastCompletedAttemptId: completed.length ? completed[completed.length - 1].id : null,
      },
    });
  }

  return data;
}
