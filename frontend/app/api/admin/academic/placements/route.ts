import { NextRequest, NextResponse } from 'next/server';
import { adminFor, audit, readJson, bad } from '@/lib/academic/api';
import { addChapterPlacement, addTopicPlacement } from '@/lib/academic/placements';

export const dynamic = 'force-dynamic';

/**
 * Place an existing Chapter / Topic master in a course (reuse; the master keeps its id).
 * Body: { type: 'chapter', courseId, subjectId, chapterId, includeTopics?, displayOrder? }
 *    or { type: 'topic', courseId, chapterId, topicId, displayOrder? }
 */
export async function POST(req: NextRequest) {
  const body = await readJson(req);
  if (!body || typeof body !== 'object') return bad('Invalid JSON body.');
  const type = body.type === 'topic' ? 'topic' : body.type === 'chapter' ? 'chapter' : null;
  if (!type) return bad("type must be 'chapter' or 'topic'.");
  const module = type === 'chapter' ? 'CHAPTERS' : 'TOPICS';
  const a = await adminFor(req, module, 'ADD_PLACEMENT');
  if (!a.ok) return a.response;
  try {
    const r = type === 'chapter'
      ? await addChapterPlacement({ courseId: body.courseId, subjectId: body.subjectId, chapterId: body.chapterId, displayOrder: body.displayOrder, includeTopics: body.includeTopics !== false }, a.actor)
      : await addTopicPlacement({ courseId: body.courseId, chapterId: body.chapterId, topicId: body.topicId, displayOrder: body.displayOrder }, a.actor);
    const status = r.success ? 200 : r.status;
    audit(req, {
      userId: a.user.id, module, action: 'ADD_PLACEMENT', entityType: `${type}-placement`, entityId: r.success ? r.placement.id : null, operation: 'create', status,
      after: r.success ? r : undefined, error: r.success ? null : r.error,
    });
    if (!r.success) return bad(r.error, r.status);
    return NextResponse.json({ success: true, data: r });
  } catch (err: any) {
    console.error('[POST /api/admin/academic/placements]', err);
    return bad(err?.message || 'The placement could not be saved; nothing was changed.', 500);
  }
}
