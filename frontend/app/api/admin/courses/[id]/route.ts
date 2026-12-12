import { NextRequest, NextResponse } from 'next/server';
import { getCourseBySlugOrId, updateCourse, deleteCourse } from '@/lib/db/courses';
import { assignSubjectsToCourse, parseSubjectIdList } from '@/lib/db/subjects';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';
import { OrderService } from '@/lib/commerce/order-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'COURSES', 'GET_COURSE');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const course = getCourseBySlugOrId(id, true);

    if (!course) {
      return NextResponse.json({ success: false, error: 'Course not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, data: course });
  } catch (error: any) {
    console.error('[GET /api/admin/courses/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Server error.' }, { status: 500 });
  }
}

async function PUT_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'COURSES', 'UPDATE_COURSE');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const courseId = Number(id);

    if (isNaN(courseId)) {
      return NextResponse.json({ success: false, error: 'Invalid course ID.' }, { status: 400 });
    }

    const body = await req.json();
    const adminUser = `${auth.user.fullName} (${auth.user.email})`;
    const before = getCourseBySlugOrId(String(courseId), true) as any;

    // Reject a malformed subject selection before anything is written (see parseSubjectIdList).
    let subjectIds: number[] | null = null;
    if (body.subjectIds !== undefined) {
      subjectIds = parseSubjectIdList(body.subjectIds);
      if (!subjectIds) {
        return NextResponse.json({ success: false, error: 'Invalid subject selection: subjectIds must be a list of subject IDs.' }, { status: 400 });
      }
      body.subjectIds = subjectIds;
    }

    const result = await updateCourse(courseId, body, adminUser);

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }

    // A3 (owner-approved): archiving a course cancels its unpaid open orders (audited). Paid
    // orders, payments, invoices and existing access are untouched. If this step fails, the
    // archive stands and settlement still refuses access for the archived course.
    let openOrderCancellation: { status: 'NOT_APPLICABLE' | 'DONE' | 'FAILED'; cancelledOrders?: string[] } = { status: 'NOT_APPLICABLE' };
    const withdrawn = (c: any) => !!c && (c.isActive === false || String(c.status || '').toLowerCase() === 'archived');
    if (before && !withdrawn(before) && withdrawn(result.course)) {
      try {
        const r = await OrderService.cancelOpenOrdersForArchivedCourse(String(courseId), { id: auth.user.id, label: adminUser });
        openOrderCancellation = { status: 'DONE', cancelledOrders: r.cancelled.map((o) => o.orderNumber) };
      } catch (err) {
        console.error('[PUT /api/admin/courses/[id]] open-order cancellation failed', err);
        openOrderCancellation = { status: 'FAILED' };
      }
    }

    // Persist Course-Subject many-to-many relationships if subjectIds passed
    if (subjectIds) {
      const assigned = await assignSubjectsToCourse(courseId, subjectIds);
      if (!assigned.success) {
        return NextResponse.json({ success: false, error: `Course saved, but its subjects could not be updated: ${assigned.error || 'unknown error'}.` }, { status: 500 });
      }
    }

    return NextResponse.json({
      success: true,
      data: result.course,
      message: 'Course updated successfully.',
      openOrderCancellation,
    });
  } catch (error: any) {
    console.error('[PUT /api/admin/courses/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Server error.' }, { status: 500 });
  }
}

async function DELETE_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'COURSES', 'DELETE_COURSE');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const courseId = Number(id);

    if (isNaN(courseId)) {
      return NextResponse.json({ success: false, error: 'Invalid course ID.' }, { status: 400 });
    }

    const result = await deleteCourse(courseId);

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: result.error,
          code: result.code || 'DELETION_DISABLED_USE_ARCHIVE',
          dependencies: result.dependencies,
        },
        { status: 400 }
      );
    }

    // Clean up course-subject joins for deleted course
    try {
      await assignSubjectsToCourse(courseId, []);
    } catch {}

    return NextResponse.json({
      success: true,
      message: 'Course deleted successfully.',
    });
  } catch (error: any) {
    console.error('[DELETE /api/admin/courses/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Server error.' }, { status: 500 });
  }
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const PUT = withAudit({ module: 'COURSES', action: 'UPDATE_COURSE', entityType: 'course', operation: 'update', load: auditLoaders.course }, PUT_handler);
export const DELETE = withAudit({ module: 'COURSES', action: 'DELETE_COURSE', entityType: 'course', operation: 'delete', load: auditLoaders.course }, DELETE_handler);
