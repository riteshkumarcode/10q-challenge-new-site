// ==============================================================================
// 10Q CHALLENGE — Test Series access & selling rules (single source of truth, server only)
//
// SUPERSEDED (Test Series platform): a series can now be sold independently, included in course
// bundles, or both — see lib/commerce/test-series-rules.ts. Historical description below:
// A test series is sold in exactly one of two ways (owner decision 2026-12-14):
//
//   COURSE-LINKED  testSeries.courseId set. Part of that course's package: a student with a current,
//                  access-granting enrolment for the COURSE (product key "<courseId>") may use every
//                  PUBLISHED series linked to it. The series' own price is not used and the series is
//                  never sold on its own (no double charge).
//   INDEPENDENT    no courseId. Sold on its own as product "TS:<id>" through the existing commerce
//                  engine (orders, PayU verification, settlement, refunds, Super Admin grants).
//                  price > 0 -> a "TS:<id>" entitlement is required.
//                  price = 0 -> open to every signed-in student ONLY when the admin explicitly marked
//                  it free (isFree: true). Publishing never makes a series free by itself.
//
// Public visibility (showOnPublicSite, default true) only controls the public catalogue and whether
// an independent series can be BOUGHT. It never grants and never revokes access.
//
// Status: Draft and Archived series cannot be started. Archived series keep their results history.
// A "TS:<id>" entitlement that already exists (e.g. bought before the series was linked to a course)
// is always honoured, so changing a series' configuration never takes access away from a purchaser.
//
// The browser never decides any of this: every route derives access from the test-series store,
// commerce.enrollments and the authenticated session.
// ==============================================================================
import { getCommerceDb } from './db';
import { ACCESS_GRANTING_ENROLMENT_SQL, parseProductKey } from './product-keys';
import { decideTestSeriesAccess, type StudentEntitlements, type TestSeriesAccessDecision } from './test-series-rules';
import { attachSelling } from '../testseries/selling';

export * from './test-series-rules';

const positiveInt = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** One query: the student's current access-granting entitlements (courses and standalone test series). */
export async function loadStudentEntitlements(userId: number): Promise<StudentEntitlements> {
  const out: StudentEntitlements = { courseIds: new Set(), testSeriesIds: new Set(), testSeriesEnrolledAt: new Map() };
  const uid = positiveInt(userId);
  if (!uid) return out;
  const db = await getCommerceDb();
  const r = await db.query(
    `SELECT e.course_id, MIN(e.enrolled_at) AS enrolled_at FROM commerce.enrollments e WHERE e.user_id = $1 AND ${ACCESS_GRANTING_ENROLMENT_SQL} GROUP BY e.course_id`,
    [uid]
  );
  for (const row of r.rows as any[]) {
    const p = parseProductKey(row.course_id);
    if (p?.type === 'COURSE') out.courseIds.add(p.id);
    else if (p?.type === 'TEST_SERIES') {
      out.testSeriesIds.add(p.id);
      const at = row.enrolled_at ? new Date(row.enrolled_at).getTime() : NaN;
      if (Number.isFinite(at)) out.testSeriesEnrolledAt!.set(p.id, at);
    }
  }
  return out;
}

/** Convenience: load entitlements and decide for one series. */
export async function decideForUser(
  user: { id: number; role?: string | null },
  series: any,
  canManageTestSeries: boolean
): Promise<TestSeriesAccessDecision> {
  const ent = user?.role === 'ADMIN' && canManageTestSeries ? { courseIds: new Set<number>(), testSeriesIds: new Set<number>() } : await loadStudentEntitlements(user.id);
  return decideTestSeriesAccess(user, series?.__bundles ? series : series ? attachSelling(series) : series, ent, canManageTestSeries);
}

