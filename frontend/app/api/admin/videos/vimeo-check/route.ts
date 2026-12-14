import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { readVimeoChecks, runVimeoChecks } from '@/lib/video/vimeo-check';

export const dynamic = 'force-dynamic';

/** Latest Vimeo embed-check result per video (Video Master badges). */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'VIDEOS', 'LIST_VIMEO_CHECKS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  return NextResponse.json({ success: true, data: readVimeoChecks() });
}

/**
 * Ask Vimeo (public oEmbed API) whether each video can be embedded on this website.
 * Body: { videoIds?: number[] } (default: every Vimeo video). Never changes video records.
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'VIDEOS', 'CHECK_VIMEO_PLAYBACK');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }
  const ids = Array.isArray(body?.videoIds) ? body.videoIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 500) : undefined;
  try {
    const results = await runVimeoChecks(ids);
    return NextResponse.json({ success: true, data: results });
  } catch (e: any) {
    console.error('[POST /api/admin/videos/vimeo-check]', e?.message);
    return NextResponse.json({ success: false, error: 'The Vimeo check could not be completed.' }, { status: 500 });
  }
}
