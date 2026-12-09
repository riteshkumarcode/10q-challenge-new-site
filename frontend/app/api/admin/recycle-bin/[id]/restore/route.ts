import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { getRecycleEntry, restoreRecycleEntry } from '@/lib/admin/recycle-bin';
import { recordChangeAudit } from '@/lib/admin/audit';

export const dynamic = 'force-dynamic';

// Restores one deleted academic record. Two gates: RECYCLE_BIN create (route) AND create
// permission on the record's own module, so e.g. an Academic Manager can restore questions
// but no other role can. Every attempt (success or refusal) is audited.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'RECYCLE_BIN', 'RESTORE_RECORD');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const { id } = await params;
  const safeId = /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : '';
  let entry = null;
  try { entry = safeId ? getRecycleEntry(safeId) : null; } catch { entry = null; }
  if (!entry) return NextResponse.json({ success: false, error: 'Recycle bin entry not found.' }, { status: 404 });
  if (!hasPermission(auth.user.adminRole ?? null, entry.module, 'create')) {
    return NextResponse.json({ success: false, error: 'Forbidden: your administrator role cannot restore this record.' }, { status: 403 });
  }

  const actor = { id: auth.user.id, email: auth.user.email ?? null };
  const audit = (result: 'SUCCESS' | 'REJECTED' | 'FAILED', status: number, after: unknown, error: string | null) =>
    recordChangeAudit({
      userId: actor.id, module: entry!.module, action: 'RESTORE_RECORD', entityType: entry!.entityType, entityId: entry!.entityId,
      operation: 'restore', result, httpStatus: status, before: null, after, error, extra: { recycleEntryId: entry!.id },
      ipAddress: getClientIp(req), userAgent: req.headers.get('user-agent') || null,
    });

  try {
    const r = await restoreRecycleEntry(entry.id, actor);
    if (!r.success) {
      audit(r.status >= 500 ? 'FAILED' : 'REJECTED', r.status, null, r.error);
      return NextResponse.json({ success: false, error: r.error }, { status: r.status });
    }
    audit('SUCCESS', 200, r.record, null);
    return NextResponse.json({ success: true, message: `${r.entry.label} restored.`, data: { entityType: r.entry.entityType, entityId: r.entry.entityId } });
  } catch (err) {
    console.error('[POST /api/admin/recycle-bin/restore]', err);
    audit('FAILED', 500, null, 'Restore failed');
    return NextResponse.json({ success: false, error: 'Restore failed. Check the audit log and the record list before retrying.' }, { status: 500 });
  }
}
