import { NextRequest, NextResponse } from 'next/server';
import { productDisplayTitle, productTypeOf } from '@/lib/commerce/products';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { AuthDb } from '@/lib/auth/database';
import { getCommerceDb } from '@/lib/commerce/db';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readTestSeriesFromDb } from '@/lib/db/test-series';

export const dynamic = 'force-dynamic';

const ACCESS_STATES = ['PROVISIONED', 'ACTIVE', 'SUSPENDED', 'REVOKED', 'EXPIRED'];
const SOURCES = ['COMMERCE_ORDER', 'INTERNAL_FREE_GRANT', 'COMPLIMENTARY_GRANT', 'OWNER_TEST', 'LEGACY_MIGRATION', 'MANUAL_REVIEW_QUARANTINE'];

/**
 * Read-only enrolment register: every enrolment with its student, course, access state,
 * source, and the linked order/payment. No write endpoint exists here by design — access
 * corrections need an approved business rule (historical access must never be revoked
 * automatically; see the Phase 2 report).
 */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'ENROLLMENTS', 'LIST_ENROLLMENTS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const sp = new URL(req.url).searchParams;
  const pageSize = Math.min(Math.max(parseInt(sp.get('pageSize') || '25', 10) || 25, 1), 100);
  const page = Math.max(parseInt(sp.get('page') || '1', 10) || 1, 1);
  const courseId = (sp.get('courseId') || '').trim().slice(0, 64);
  const accessState = (sp.get('accessState') || '').toUpperCase();
  const source = (sp.get('source') || '').toUpperCase();
  const search = (sp.get('search') || '').trim().slice(0, 100);

  const where: string[] = [];
  const params: any[] = [];
  if (courseId) { params.push(courseId); where.push(`e.course_id = $${params.length}`); }
  if (ACCESS_STATES.includes(accessState)) { params.push(accessState); where.push(`e.access_state = $${params.length}`); }
  if (SOURCES.includes(source)) { params.push(source); where.push(`e.enrollment_source = $${params.length}`); }
  if (search) {
    // Student lookup happens in the auth database; match enrolments by those user IDs.
    const { users } = AuthDb.listUsers({ role: 'STUDENT', search, limit: 500 });
    if (users.length === 0) {
      return NextResponse.json({ success: true, data: [], total: 0, page, pageSize, totalPages: 1 });
    }
    params.push(users.map((u) => u.id));
    where.push(`e.user_id = ANY($${params.length}::bigint[])`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

  try {
    const db = await getCommerceDb();
    const total = Number((await db.query(`SELECT COUNT(*)::int AS n FROM commerce.enrollments e ${clause}`, params)).rows[0]?.n || 0);
    const rows = (await db.query(
      `SELECT e.id, e.user_id, e.course_id, e.enrollment_source, e.settlement_status, e.access_state, e.enrolled_at,
              o.order_number, o.status AS order_status, o.net_payable_amount,
              p.amount AS paid_amount, p.settled_at
         FROM commerce.enrollments e
         LEFT JOIN commerce.orders o ON o.id = e.order_id
         LEFT JOIN commerce.payments p ON p.order_id = e.order_id
         ${clause}
        ORDER BY e.enrolled_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize]
    )).rows;

    const courses = new Map(readCoursesFromDb().map((c) => [String(c.id), c]));
    const data = rows.map((r: any) => {
      const student = AuthDb.findUserById(Number(r.user_id));
      const course = courses.get(String(r.course_id));
      return {
        id: r.id,
        student: student ? { id: student.id, fullName: student.fullName, email: student.email, isActive: student.isActive } : { id: Number(r.user_id), fullName: null, email: null, isActive: null },
        course: { id: String(r.course_id), productType: productTypeOf(r.course_id), title: productDisplayTitle(r.course_id, (id) => courses.get(id)?.title), enrolmentOpenUntil: (course as any)?.expiryDate || null },
        accessState: r.access_state,
        source: r.enrollment_source,
        settlementStatus: r.settlement_status,
        enrolledAt: r.enrolled_at,
        order: r.order_number ? { orderNumber: r.order_number, status: r.order_status, amount: Number(r.net_payable_amount) } : null,
        payment: r.paid_amount != null ? { amount: Number(r.paid_amount), settledAt: r.settled_at } : null,
      };
    });

    return NextResponse.json({
      success: true,
      data,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      filters: { accessStates: ACCESS_STATES, sources: SOURCES, courses: [...courses.values()].map((c: any) => ({ id: String(c.id), title: c.title, isActive: c.isActive !== false, archived: String(c.status || '').toLowerCase() === 'archived' || !!c.archivedAt })),
        // Test series as grantable products ("TS:<id>"); archived series cannot be granted.
        testSeries: readTestSeriesFromDb().map((t: any) => ({ id: `TS:${t.id}`, title: t.title, status: t.status, independent: !t.courseId, courseTitle: t.courseId ? courses.get(String(t.courseId))?.title ?? null : null, archived: t.status === 'Archived' })) },
    });
  } catch (err) {
    console.error('[Admin Enrollments] list failed:', (err as Error).message);
    return NextResponse.json({ success: false, error: 'Failed to load enrolments.' }, { status: 500 });
  }
}
