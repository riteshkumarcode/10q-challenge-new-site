import { NextRequest, NextResponse } from 'next/server';
import { libraryAuth, audit, readJson } from '@/lib/library/api-helpers';
import { updateAssignment, removeAssignment } from '@/lib/library/library-service';

export const dynamic = 'force-dynamic';

/** Reassign (move) one assignment or change its display order / note. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ kind: string; assignmentId: string }> }) {
  const p = await params;
  const a = await libraryAuth(req, p.kind, 'UPDATE_LIBRARY_ASSIGNMENT');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body || typeof body !== 'object') return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 });
  try {
    const r = await updateAssignment(a.k.kind, p.assignmentId, body, a.actor);
    const status = r.success ? 200 : r.status;
    audit(req, {
      userId: a.user.id, module: a.k.module, action: 'LIBRARY_REASSIGN', entityType: `${a.k.entity}-assignment`, entityId: Number(p.assignmentId) || null,
      operation: 'update', status, before: r.success ? r.before : undefined, after: r.success ? r.assignment : undefined, error: r.success ? null : r.error,
    });
    if (!r.success) return NextResponse.json({ success: false, error: r.error }, { status: r.status });
    return NextResponse.json({ success: true, data: r.assignment });
  } catch (err: any) {
    console.error('[PATCH /api/admin/library/assignments]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Update failed; nothing was changed.' }, { status: 500 });
  }
}

/** Remove ONE assignment. The master record, its file and its other placements are untouched. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ kind: string; assignmentId: string }> }) {
  const p = await params;
  const a = await libraryAuth(req, p.kind, 'REMOVE_LIBRARY_ASSIGNMENT');
  if (!a.ok) return a.response;
  try {
    const r = await removeAssignment(a.k.kind, p.assignmentId, a.actor);
    const status = r.success ? 200 : r.status;
    audit(req, {
      userId: a.user.id, module: a.k.module, action: 'LIBRARY_UNASSIGN', entityType: `${a.k.entity}-assignment`, entityId: Number(p.assignmentId) || null,
      operation: 'delete', status, before: r.success ? r.assignment : undefined, error: r.success ? null : r.error,
    });
    if (!r.success) return NextResponse.json({ success: false, error: r.error }, { status: r.status });
    return NextResponse.json({ success: true, data: r.assignment });
  } catch (err: any) {
    console.error('[DELETE /api/admin/library/assignments]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Removal failed; nothing was changed.' }, { status: 500 });
  }
}
