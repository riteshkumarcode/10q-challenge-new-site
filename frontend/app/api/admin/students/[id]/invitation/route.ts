import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { recordChangeAudit } from '@/lib/admin/audit';
import { emailReadiness, resendInvitation } from '@/lib/auth/invitations';

export const dynamic = 'force-dynamic';

// Re-issue the invitation of a pending imported student (older links stop working). Audited.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'STUDENTS', 'RESEND_INVITATION');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const { id } = await params;
  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) return NextResponse.json({ success: false, error: 'Invalid student ID.' }, { status: 400 });
  const ready = emailReadiness();
  if (!ready.ready) return NextResponse.json({ success: false, error: `Invitations are disabled: ${ready.reason}` }, { status: 503 });
  const r = await resendInvitation(userId, { id: auth.user.id });
  recordChangeAudit({
    userId: auth.user.id, module: 'STUDENTS', action: 'RESEND_INVITATION', entityType: 'student', entityId: userId, operation: 'update',
    result: r.ok ? 'SUCCESS' : 'REJECTED', httpStatus: r.status, before: null, after: r.ok ? { delivered: r.delivered } : null, error: r.ok ? (r.delivered ? null : r.error || null) : r.error || null,
  });
  if (!r.ok) return NextResponse.json({ success: false, error: r.error }, { status: r.status });
  return NextResponse.json({ success: true, delivered: r.delivered, message: r.delivered ? 'A new invitation was sent. Older links no longer work.' : `A new invitation was created but delivery failed: ${r.error}` });
}
