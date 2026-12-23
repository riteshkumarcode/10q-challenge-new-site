import { NextRequest, NextResponse } from 'next/server';
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { getQuestionById, deleteQuestion, getQuestionDependencies } from '@/lib/db/questions';
import { updateQuestionWithSeries } from '@/lib/db/question-series';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'QUESTIONS', 'GET_QUESTION');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const questionId = Number(id);

    if (!questionId || isNaN(questionId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric question ID required.' }, { status: 400 });
    }

    const question = getQuestionById(questionId);

    if (!question || !visibleRecords([question]).length) { // a question of an unfinished import is not shown
      return NextResponse.json({ success: false, error: 'Question not found.' }, { status: 404 });
    }

    const dependencies = getQuestionDependencies(questionId);

    return NextResponse.json({ success: true, data: question, dependencies });
  } catch (error: any) {
    console.error('[GET /api/admin/questions/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Server error.' }, { status: 500 });
  }
}

async function PUT_handler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'QUESTIONS', 'UPDATE_QUESTION');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const questionId = Number(id);

    if (!questionId || isNaN(questionId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric question ID required.' }, { status: 400 });
    }

    const body = await req.json();
    const adminUser = `${auth.user.fullName} (${auth.user.email})`;

    const result = await updateQuestionWithSeries(questionId, body, adminUser);

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      data: result.question,
      message: 'Question updated successfully.',
    });
  } catch (error: any) {
    console.error('[PUT /api/admin/questions/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Server error.' }, { status: 500 });
  }
}

async function DELETE_handler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'QUESTIONS', 'DELETE_QUESTION');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { id } = await params;
    const questionId = Number(id);

    if (!questionId || isNaN(questionId)) {
      return NextResponse.json({ success: false, error: 'Valid numeric question ID required.' }, { status: 400 });
    }

    const result = await deleteQuestion(questionId);

    if (!result.success) {
      const isConflict = result.error?.includes('Cannot delete') || result.error?.includes('referenced by');
      return NextResponse.json({ success: false, error: result.error }, { status: isConflict ? 409 : 400 });
    }

    return NextResponse.json({
      success: true,
      data: result.question,
      message: 'Question deleted successfully from Question Bank.',
    });
  } catch (error: any) {
    console.error('[DELETE /api/admin/questions/[id] Exception]', error);
    return NextResponse.json({ success: false, error: error?.message || 'Server error.' }, { status: 500 });
  }
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const PUT = withAudit({ module: 'QUESTIONS', action: 'UPDATE_QUESTION', entityType: 'question', operation: 'update', load: auditLoaders.question }, PUT_handler);
export const DELETE = withAudit({ module: 'QUESTIONS', action: 'DELETE_QUESTION', entityType: 'question', operation: 'delete', load: auditLoaders.question, recycle: 'question' }, DELETE_handler);
