import { NextRequest, NextResponse } from 'next/server';
import { getExamBySlugOrId, updateExam, deleteExam } from '@/lib/db/exams';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'EXAMS', 'GET_EXAM');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const numId = Number(id);

    if (!numId || isNaN(numId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric ID required.' }, { status: 400 });
    }

    const exam = getExamBySlugOrId(numId, true);

    if (!exam) {
      return NextResponse.json({ success: false, error: 'Exam not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, data: exam });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message }, { status: 500 });
  }
}

async function PUT_handler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'EXAMS', 'UPDATE_EXAM');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const numId = Number(id);

    if (!numId || isNaN(numId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric ID required.' }, { status: 400 });
    }

    const body = await req.json();
    const adminUser = `${auth.user.fullName} (${auth.user.email})`;

    const result = await updateExam(numId, body, adminUser);

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      data: result.exam,
      message: 'Exam updated successfully.',
    });
  } catch (error: any) {
    console.error('[PUT /api/admin/exams/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Failed to update exam.' }, { status: 500 });
  }
}

async function DELETE_handler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'EXAMS', 'DELETE_EXAM');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const numId = Number(id);

    if (!numId || isNaN(numId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric ID required.' }, { status: 400 });
    }

    const result = await deleteExam(numId);

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: result.error,
          associatedCoursesCount: result.associatedCoursesCount,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Exam successfully removed from master catalogue.',
    });
  } catch (error: any) {
    console.error('[DELETE /api/admin/exams/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Failed to delete exam.' }, { status: 500 });
  }
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const PUT = withAudit({ module: 'EXAMS', action: 'UPDATE_EXAM', entityType: 'exam', operation: 'update', load: auditLoaders.exam }, PUT_handler);
export const DELETE = withAudit({ module: 'EXAMS', action: 'DELETE_EXAM', entityType: 'exam', operation: 'delete', load: auditLoaders.exam, recycle: 'exam' }, DELETE_handler);
