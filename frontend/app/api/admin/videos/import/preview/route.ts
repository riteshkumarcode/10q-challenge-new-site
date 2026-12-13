import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { previewImport } from '@/lib/video-import/service';

export const dynamic = 'force-dynamic';

/** Step 2: server-side validation and topic matching of the (possibly edited) rows. Writes nothing. */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'VIDEOS', 'IMPORT_VIDEOS_PREVIEW');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  const result = previewImport(
    { courseId: body?.courseId, subjectId: body?.subjectId, chapterId: body?.chapterId },
    Array.isArray(body?.rows) ? body.rows : []
  );
  if (!result.ok) return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  return NextResponse.json({ success: true, data: result });
}
