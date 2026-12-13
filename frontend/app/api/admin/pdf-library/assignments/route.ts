import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { isPdfTargetType, PdfTargetType } from '@/lib/db/pdf-assignments-store';
import { assignPdfs, removePdfAssignments, assignmentCountsByTarget } from '@/lib/db/pdf-library';

export const dynamic = 'force-dynamic';

// ?targetType=VIDEO | TEST_SERIES selects the destination module, whose permission is enforced
// (VIDEOS / TEST_SERIES; GET → read, POST → create, DELETE → delete) before the body is read.
const MODULE: Record<PdfTargetType, string> = { VIDEO: 'VIDEOS', TEST_SERIES: 'TEST_SERIES' };

function targetTypeOf(req: NextRequest): PdfTargetType | null {
  const t = new URL(req.url).searchParams.get('targetType');
  return isPdfTargetType(t) ? t : null;
}
const badType = () => NextResponse.json({ success: false, error: 'targetType must be VIDEO or TEST_SERIES.' }, { status: 400 });

/** Assignment counts per destination (Video / Test Series tables). */
export async function GET(req: NextRequest) {
  const targetType = targetTypeOf(req);
  if (!targetType) return badType();
  const auth = await requireAdmin(req, MODULE[targetType], 'LIST_PDF_ASSIGNMENTS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  return NextResponse.json({ success: true, data: assignmentCountsByTarget(targetType) });
}

/** Bulk assign: { documentIds: number[], targetIds: number[] } — every PDF to every destination. */
export async function POST(req: NextRequest) {
  const targetType = targetTypeOf(req);
  if (!targetType) return badType();
  const auth = await requireAdmin(req, MODULE[targetType], 'ASSIGN_PDFS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const actor = `${auth.user.fullName} (${auth.user.email})`;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  try {
    const result = await assignPdfs(targetType, body?.documentIds, body?.targetIds, actor);
    if (!result.success) return NextResponse.json({ success: false, error: result.error }, { status: result.status || 400 });
    return NextResponse.json({ success: true, created: result.created.length, skippedExisting: result.skippedExisting.length, data: result }, { status: 200 });
  } catch (err: any) {
    console.error('[POST /api/admin/pdf-library/assignments]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Assignment failed; nothing was changed.' }, { status: 500 });
  }
}

/** Remove assignments: { assignmentIds: number[] }. The PDFs themselves are never deleted here. */
export async function DELETE(req: NextRequest) {
  const targetType = targetTypeOf(req);
  if (!targetType) return badType();
  const auth = await requireAdmin(req, MODULE[targetType], 'UNASSIGN_PDFS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  try {
    const result = await removePdfAssignments(targetType, body?.assignmentIds);
    if (!result.success) return NextResponse.json({ success: false, error: result.error }, { status: result.status || 400 });
    return NextResponse.json({ success: true, removed: result.removed.length });
  } catch (err: any) {
    console.error('[DELETE /api/admin/pdf-library/assignments]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Removal failed; nothing was changed.' }, { status: 500 });
  }
}
