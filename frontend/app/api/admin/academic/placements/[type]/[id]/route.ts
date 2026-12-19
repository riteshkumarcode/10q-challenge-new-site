import { NextRequest, NextResponse } from 'next/server';
import { adminFor, audit, bad } from '@/lib/academic/api';
import { removeChapterPlacement, removeTopicPlacement } from '@/lib/academic/placements';
import { activeAssignments } from '@/lib/library/assignment-store';

export const dynamic = 'force-dynamic';

function assignmentsAt(pred: (a: any) => boolean): string[] {
  const out: string[] = [];
  const v = activeAssignments('VIDEO').filter(pred).length;
  const d = activeAssignments('DOCUMENT').filter(pred).length;
  if (v) out.push(`${v} video placement(s)`);
  if (d) out.push(`${d} document placement(s)`);
  return out;
}

/** Remove a REUSE placement (the master and every other placement stay untouched). */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ type: string; id: string }> }) {
  const p = await params;
  const type = p.type === 'topic' ? 'topic' : p.type === 'chapter' ? 'chapter' : null;
  if (!type) return bad('Unknown placement type.', 404);
  const module = type === 'chapter' ? 'CHAPTERS' : 'TOPICS';
  const a = await adminFor(req, module, 'REMOVE_PLACEMENT');
  if (!a.ok) return a.response;
  try {
    const r = type === 'chapter'
      ? await removeChapterPlacement(p.id, a.actor, (courseId, chapterId) => assignmentsAt((x) => Number(x.courseId) === courseId && Number(x.chapterId) === chapterId))
      : await removeTopicPlacement(p.id, a.actor, (courseId, topicId) => assignmentsAt((x) => Number(x.courseId) === courseId && Number(x.topicId) === topicId));
    const status = r.success ? 200 : r.status;
    audit(req, {
      userId: a.user.id, module, action: 'REMOVE_PLACEMENT', entityType: `${type}-placement`, entityId: Number(p.id) || null, operation: 'delete', status,
      after: r.success ? r.placement : undefined, error: r.success ? null : r.error,
    });
    if (!r.success) return bad(r.error, r.status);
    return NextResponse.json({ success: true, data: r.placement });
  } catch (err: any) {
    console.error('[DELETE /api/admin/academic/placements]', err);
    return bad(err?.message || 'The placement could not be removed; nothing was changed.', 500);
  }
}
