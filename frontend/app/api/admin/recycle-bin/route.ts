import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { listRecycleEntries, RECYCLABLE_TYPES, isRecyclableType, moduleForRecyclable, type RecyclableType } from '@/lib/admin/recycle-bin';
import { sanitizeForAudit } from '@/lib/admin/audit';

export const dynamic = 'force-dynamic';

// Lists deleted academic records the caller may read. Read-only; restore is a separate route.
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'RECYCLE_BIN', 'VIEW_RECYCLE_BIN');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const role = auth.user.adminRole ?? null;

  const sp = req.nextUrl.searchParams;
  const readable = RECYCLABLE_TYPES.filter((t) => hasPermission(role, moduleForRecyclable(t), 'read'));
  const requested = sp.get('type');
  const types: RecyclableType[] = requested && isRecyclableType(requested) ? (readable.includes(requested) ? [requested] : []) : readable;
  const statusParam = String(sp.get('status') || 'DELETED').toUpperCase();
  const status = statusParam === 'RESTORED' || statusParam === 'ALL' ? statusParam : 'DELETED';

  try {
    const r = listRecycleEntries({ types, status, page: Number(sp.get('page')) || 1, pageSize: Number(sp.get('pageSize')) || 25 });
    if (!r.available) {
      return NextResponse.json({ success: true, available: false, reason: 'Recovery storage (DATA_STORE_DIR) is not configured.', data: [], total: 0, page: 1, totalPages: 1, types: readable });
    }
    const data = r.entries.map((e) => ({
      id: e.id,
      entityType: e.entityType,
      entityId: e.entityId,
      label: e.label,
      status: e.status,
      deletedAt: e.deletedAt,
      deletedBy: e.deletedBy?.email || `Admin #${e.deletedBy?.id}`,
      restoredAt: e.restoredAt || null,
      restoredBy: e.restoredBy ? e.restoredBy.email || `Admin #${e.restoredBy.id}` : null,
      hasFile: Boolean(e.file),
      canRestore: e.status === 'DELETED' && hasPermission(role, e.module, 'create'),
      preview: sanitizeForAudit(e.snapshot),
    }));
    return NextResponse.json({ success: true, available: true, data, total: r.total, page: r.page, pageSize: r.pageSize, totalPages: r.totalPages, types: readable });
  } catch (err) {
    console.error('[GET /api/admin/recycle-bin]', err);
    return NextResponse.json({ success: false, error: 'Could not read the recycle bin.' }, { status: 500 });
  }
}
