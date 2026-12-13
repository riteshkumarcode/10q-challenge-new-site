import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { readImportHistory } from '@/lib/video-import/service';

export const dynamic = 'force-dynamic';

/** Import history, newest first (VIDEOS read). */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'VIDEOS', 'LIST_VIDEO_IMPORTS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  try {
    const data = readImportHistory().slice().reverse();
    return NextResponse.json({ success: true, data, count: data.length });
  } catch (err: any) {
    console.error('[GET /api/admin/videos/import/history]', err?.message);
    return NextResponse.json({ success: false, error: 'Failed to read the import history.' }, { status: 500 });
  }
}
