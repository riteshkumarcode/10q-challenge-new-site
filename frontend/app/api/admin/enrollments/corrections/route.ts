import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { recordChangeAudit } from '@/lib/admin/audit';
import {
  addReviewNote,
  grantComplimentary,
  grantTestEnrolment,
  revokeTestEnrolment,
  listCorrections,
  resolveChargeback,
  revokeAfterFullRefund,
  suspendForChargeback,
  type CorrectionResult,
} from '@/lib/admin/enrolment-corrections';

export const dynamic = 'force-dynamic';

// GET: immutable correction history (filter by enrollmentId or userId).
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'ENROLLMENTS', 'LIST_ENROLMENT_CORRECTIONS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const sp = req.nextUrl.searchParams;
  try {
    const r = await listCorrections({ enrollmentId: sp.get('enrollmentId') || undefined, userId: Number(sp.get('userId')) || undefined, page: Number(sp.get('page')) || 1, pageSize: Number(sp.get('pageSize')) || 25 });
    return NextResponse.json({ success: true, ...r });
  } catch (err) {
    console.error('[GET /api/admin/enrollments/corrections]', err);
    return NextResponse.json({ success: false, error: 'Could not load corrections.' }, { status: 500 });
  }
}

// POST { action, idempotencyKey, reason, ... } — Super Admin only (ENROLLMENTS create + service check).
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'ENROLLMENTS', 'ENROLMENT_CORRECTION');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Request body must be JSON.' }, { status: 400 }); }
  const actor = { id: auth.user.id, email: auth.user.email ?? null, adminRole: auth.user.adminRole ?? null };
  const action = String(body?.action || '');
  let result: CorrectionResult;
  try {
    if (action === 'COMPLIMENTARY_GRANT') result = await grantComplimentary(actor, body);
    else if (action === 'REVOKE_FULL_REFUND') result = await revokeAfterFullRefund(actor, body);
    else if (action === 'SUSPEND_CHARGEBACK') result = await suspendForChargeback(actor, body);
    else if (action === 'REVIEW_NOTE') result = await addReviewNote(actor, body);
    else if (action === 'RESOLVE_CHARGEBACK') result = await resolveChargeback(actor, body);
    else if (action === 'TEST_ENROLMENT_GRANT') result = await grantTestEnrolment(actor, body);
    else if (action === 'TEST_ENROLMENT_REVOKE') result = await revokeTestEnrolment(actor, body);
    else return NextResponse.json({ success: false, error: 'Unknown correction action.' }, { status: 400 });
  } catch (err) {
    console.error('[POST /api/admin/enrollments/corrections]', err);
    recordChangeAudit({ userId: actor.id, module: 'ENROLLMENTS', action: `ENROLMENT_${action}`, entityType: 'enrollment', entityId: null, operation: 'update', result: 'FAILED', httpStatus: 500, before: null, after: null, error: 'Correction failed' });
    return NextResponse.json({ success: false, error: 'The correction could not be applied. No change was made.' }, { status: 500 });
  }

  const c = result.ok ? result.correction : null;
  recordChangeAudit({
    userId: actor.id,
    module: 'ENROLLMENTS',
    action: `ENROLMENT_${action}`,
    entityType: 'enrollment',
    entityId: c ? c.enrollment_id : (typeof body?.enrollmentId === 'string' ? body.enrollmentId.slice(0, 64) : null),
    operation: action === 'COMPLIMENTARY_GRANT' || action === 'TEST_ENROLMENT_GRANT' ? 'create' : 'update',
    result: result.ok ? 'SUCCESS' : 'REJECTED',
    httpStatus: result.status,
    before: c ? { accessState: c.previous_access_state } : null,
    after: c ? { accessState: c.new_access_state, correctionId: Number(c.id), userId: Number(c.user_id), courseId: c.course_id } : null,
    error: result.ok ? null : `${result.code}: ${result.error}`,
    extra: result.ok ? { testEnrolment: action.startsWith('TEST_ENROLMENT'), duplicate: result.duplicate, reason: c.reason, noticeEmailStatus: result.notice?.email_status || null } : { attempted: { action, enrollmentId: body?.enrollmentId, userId: body?.userId, courseId: body?.courseId } },
  });
  if (!result.ok) return NextResponse.json({ success: false, code: result.code, error: result.error }, { status: result.status });
  return NextResponse.json({
    success: true,
    duplicate: result.duplicate,
    correction: { id: Number(c.id), action: c.action, enrollmentId: c.enrollment_id, userId: Number(c.user_id), courseId: c.course_id, previousAccessState: c.previous_access_state, newAccessState: c.new_access_state, effectiveAt: c.effective_at },
    notice: result.notice ? { type: result.notice.notice_type, emailStatus: result.notice.email_status, emailError: result.notice.email_error } : null,
  }, { status: result.duplicate ? 200 : result.status });
}
