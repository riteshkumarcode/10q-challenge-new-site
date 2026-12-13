import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { AuthDb } from '@/lib/auth/database';
import { getClientIp } from '@/lib/auth/client-ip';
import { commitImport } from '@/lib/video-import/service';

export const dynamic = 'force-dynamic';

/**
 * Step 3: confirm. Re-validates every row on the server, then creates / updates / skips each row
 * exactly as the administrator chose, and records the run in the import history.
 * Needs VIDEOS create; rows chosen for "update" additionally need VIDEOS update.
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'VIDEOS', 'IMPORT_VIDEOS_COMMIT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  const rows = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.some((r: any) => r?.action === 'update') && !hasPermission((auth.user as any).adminRole, 'VIDEOS', 'update')) {
    return NextResponse.json({ success: false, error: 'Forbidden: updating existing videos needs the Videos update permission.' }, { status: 403 });
  }
  const u = auth.user;
  const result = await commitImport(
    {
      importToken: body?.importToken,
      fileName: body?.fileName,
      fileSha256: body?.fileSha256,
      scope: { courseId: body?.courseId, subjectId: body?.subjectId, chapterId: body?.chapterId },
      videoStatus: body?.videoStatus,
      rows,
    },
    { id: u.id, name: u.fullName, email: u.email }
  );
  if (!result.ok) return NextResponse.json({ success: false, error: result.error }, { status: result.status });
  if (!result.duplicateRequest) {
    try {
      AuthDb.logAdminActivity({
        userId: u.id,
        action: 'BULK_IMPORT_VIDEOS',
        module: 'VIDEOS',
        entityId: result.record.id,
        ipAddress: getClientIp(req),
        userAgent: req.headers.get('user-agent') || 'Unknown',
        details: JSON.stringify({ fileName: result.record.fileName, fileSha256: result.record.fileSha256, scope: result.record.scope, totals: result.record.totals,
          videoIds: result.record.rows.filter((r) => r.videoId).map((r) => ({ id: r.videoId, result: r.result })) }),
      } as any);
    } catch (e: any) {
      console.error('[video import] audit log failed:', e?.message);
    }
  }
  return NextResponse.json({ success: true, duplicateRequest: result.duplicateRequest, data: result.record }, { status: result.duplicateRequest ? 200 : 201 });
}
