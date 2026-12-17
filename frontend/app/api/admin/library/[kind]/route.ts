import { NextRequest, NextResponse } from 'next/server';
import { libraryAuth } from '@/lib/library/api-helpers';
import { listLibrary, hierarchyOptions } from '@/lib/library/library-service';

export const dynamic = 'force-dynamic';

/** Library listing: master records with all placements. Filters: q, platform, status, courseId, subjectId, chapterId, topicId. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  const a = await libraryAuth(req, (await params).kind, 'LIST_LIBRARY');
  if (!a.ok) return a.response;
  const sp = new URL(req.url).searchParams;
  const num = (k: string) => (sp.get(k) && Number(sp.get(k)) > 0 ? Number(sp.get(k)) : undefined);
  try {
    const items = listLibrary(a.k.kind, {
      q: sp.get('q') || undefined,
      platform: sp.get('platform') || undefined,
      status: sp.get('status') || undefined,
      courseId: num('courseId'),
      subjectId: num('subjectId'),
      chapterId: num('chapterId'),
      topicId: num('topicId'),
    });
    return NextResponse.json({ success: true, data: items, options: hierarchyOptions() });
  } catch (err: any) {
    console.error('[GET /api/admin/library]', err);
    return NextResponse.json({ success: false, error: err?.message || 'The library could not be loaded.' }, { status: 500 });
  }
}
