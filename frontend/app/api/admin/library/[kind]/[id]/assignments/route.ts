import { NextRequest, NextResponse } from 'next/server';
import { libraryAuth, audit, readJson } from '@/lib/library/api-helpers';
import { assignResource } from '@/lib/library/library-service';

export const dynamic = 'force-dynamic';

/**
 * Assign one master video / document to several destinations in one all-or-nothing operation.
 * Body: { destinations: [{ courseId, subjectId, chapterId, topicId?, displayOrder?, note? }] }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const p = await params;
  const a = await libraryAuth(req, p.kind, 'ASSIGN_LIBRARY_RESOURCE');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body || typeof body !== 'object') return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 });
  try {
    const r = await assignResource(a.k.kind, p.id, body.destinations, a.actor);
    const status = r.success ? 200 : r.status;
    audit(req, {
      userId: a.user.id, module: a.k.module, action: 'LIBRARY_ASSIGN', entityType: a.k.entity, entityId: Number(p.id) || null, operation: 'create', status,
      after: r.success ? { created: r.created, reactivated: r.reactivated } : undefined, error: r.success ? null : r.error,
    });
    if (!r.success) return NextResponse.json({ success: false, error: r.error, errors: r.errors }, { status: r.status });
    return NextResponse.json({ success: true, created: r.created.length, reactivated: r.reactivated.length, data: r });
  } catch (err: any) {
    console.error('[POST /api/admin/library/assignments]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Assignment failed; nothing was changed.' }, { status: 500 });
  }
}
