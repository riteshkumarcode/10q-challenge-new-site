import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { AuthDb } from '@/lib/auth/database';
import { recordChangeAudit } from '@/lib/admin/audit';
import { getReconciliationCase, isSuperAdmin, listReconciliationCases, updateReconciliationStatus } from '@/lib/admin/payment-reconciliation';

export const dynamic = 'force-dynamic';

// Payment reconciliation console — SUPER ADMIN ONLY (late payments, cancelled-order payments,
// duplicate payments). The ORDERS module gate runs first; every other admin role (including
// Finance Manager) is then refused with 403 and the refusal is logged as PERMISSION_DENIED.
async function requireSuperAdmin(req: NextRequest, action: string) {
  const auth = await requireAdmin(req, 'ORDERS', action);
  if (!auth.authenticated || !auth.user) return { error: auth.errorResponse! };
  if (!isSuperAdmin(auth.user.adminRole)) {
    try {
      AuthDb.logAdminActivity({
        userId: auth.user.id, action: 'PERMISSION_DENIED', module: 'ORDERS', entityId: null,
        ipAddress: getClientIp(req),
        userAgent: req.headers.get('user-agent') || 'Unknown',
        details: JSON.stringify({ method: req.method, path: '/api/admin/payments/reconciliation', requiredRole: 'SUPER_ADMIN', adminRole: auth.user.adminRole ?? null, attempted: action }),
      } as any);
    } catch {}
    return { error: NextResponse.json({ success: false, code: 'SUPER_ADMIN_REQUIRED', error: 'Forbidden: payment reconciliation is restricted to Super Admins.' }, { status: 403 }) };
  }
  return { user: auth.user };
}

// GET                      -> paginated list (?status=&caseType=&search=&page=&pageSize=)
// GET ?caseId=<uuid>       -> one case with its audit history (whitelisted fields only)
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const gate = await requireSuperAdmin(req, sp.has('caseId') ? 'VIEW_RECONCILIATION_CASE' : 'LIST_RECONCILIATION_CASES');
  if ('error' in gate) return gate.error;
  try {
    if (sp.has('caseId')) {
      const r = await getReconciliationCase(sp.get('caseId'));
      if (!r.ok) return NextResponse.json({ success: false, code: r.code, error: r.error }, { status: r.status });
      return NextResponse.json({ success: true, case: r.case, history: r.history });
    }
    const r = await listReconciliationCases({
      status: sp.get('status') || undefined, caseType: sp.get('caseType') || undefined, search: sp.get('search') || undefined,
      page: Number(sp.get('page')) || 1, pageSize: Number(sp.get('pageSize')) || 25,
    });
    return NextResponse.json({ success: true, ...r });
  } catch (err) {
    console.error('[GET /api/admin/payments/reconciliation]', err);
    return NextResponse.json({ success: false, error: 'Could not load reconciliation cases.' }, { status: 500 });
  }
}

// POST { caseId, status: REFUND_INITIATED | REFUNDED | CLOSED, note, reference? }
// Records status only; refunds are performed in the PayU dashboard. No access is granted or removed.
export async function POST(req: NextRequest) {
  const gate = await requireSuperAdmin(req, 'UPDATE_RECONCILIATION_CASE');
  if ('error' in gate) return gate.error;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, code: 'INVALID_BODY', error: 'Request body must be JSON.' }, { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ success: false, code: 'INVALID_BODY', error: 'Request body must be a JSON object.' }, { status: 400 });
  const actor = { id: gate.user.id, adminRole: gate.user.adminRole ?? null };
  try {
    const r = await updateReconciliationStatus(actor, body);
    recordChangeAudit({
      userId: actor.id, module: 'ORDERS', action: 'RECONCILIATION_STATUS_CHANGE', entityType: 'payment_reconciliation_case',
      entityId: typeof body.caseId === 'string' ? body.caseId.slice(0, 64) : null, operation: 'update',
      result: r.ok ? 'SUCCESS' : 'REJECTED', httpStatus: r.ok ? 200 : r.status,
      before: r.ok ? { status: r.previousStatus } : null,
      after: r.ok ? { status: r.case.status, reference: r.case.resolution_reference } : null,
      error: r.ok ? null : `${r.code}: ${r.error}`,
      extra: r.ok ? { duplicate: r.duplicate } : { attempted: { status: typeof body.status === 'string' ? body.status.slice(0, 32) : null } },
    });
    if (!r.ok) return NextResponse.json({ success: false, code: r.code, error: r.error }, { status: r.status });
    return NextResponse.json({
      success: true, duplicate: r.duplicate, previousStatus: r.previousStatus,
      case: { id: r.case.id, status: r.case.status, resolutionReference: r.case.resolution_reference, resolutionNote: r.case.resolution_note, resolvedAt: r.case.resolved_at, resolvedBy: r.case.resolved_by != null ? Number(r.case.resolved_by) : null },
    });
  } catch (err) {
    console.error('[POST /api/admin/payments/reconciliation]', err);
    return NextResponse.json({ success: false, error: 'The case could not be updated. No change was made.' }, { status: 500 });
  }
}
