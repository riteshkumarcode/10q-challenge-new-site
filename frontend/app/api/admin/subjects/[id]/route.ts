import { NextRequest, NextResponse } from 'next/server';
import { getSubjectById, updateSubject, deleteSubject } from '@/lib/db/subjects';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'SUBJECTS', 'GET_SUBJECT');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const numId = Number(id);

    if (!numId || isNaN(numId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric ID required.' }, { status: 400 });
    }

    const subject = getSubjectById(numId);

    if (!subject) {
      return NextResponse.json({ success: false, error: 'Subject not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, data: subject });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || 'Server error.' }, { status: 500 });
  }
}

async function PUT_handler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'SUBJECTS', 'UPDATE_SUBJECT');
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

    const result = await updateSubject(numId, body, adminUser);

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      data: result.subject,
      message: 'Subject updated successfully.',
    });
  } catch (error: any) {
    console.error('[PUT /api/admin/subjects/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Failed to update subject.' }, { status: 500 });
  }
}

async function DELETE_handler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'SUBJECTS', 'DELETE_SUBJECT');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const numId = Number(id);

    if (!numId || isNaN(numId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric ID required.' }, { status: 400 });
    }

    const result = await deleteSubject(numId);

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
      message: 'Subject successfully removed from master catalogue.',
    });
  } catch (error: any) {
    console.error('[DELETE /api/admin/subjects/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Failed to delete subject.' }, { status: 500 });
  }
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const PUT = withAudit({ module: 'SUBJECTS', action: 'UPDATE_SUBJECT', entityType: 'subject', operation: 'update', load: auditLoaders.subject }, PUT_handler);
export const DELETE = withAudit({ module: 'SUBJECTS', action: 'DELETE_SUBJECT', entityType: 'subject', operation: 'delete', load: auditLoaders.subject, recycle: 'subject' }, DELETE_handler);
