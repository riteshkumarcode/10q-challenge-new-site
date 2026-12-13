import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { checkTestSeriesAttachmentAccess, parsePositiveId } from '@/lib/documents/attachment-access';
import { publicAttachmentList } from '@/lib/db/pdf-library';

export const dynamic = 'force-dynamic';

/** PDFs assigned to a test series, for a student who may take it (see attachment-access.ts). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ paperId: string }> }) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const paperId = parsePositiveId((await params).paperId);
  if (!paperId) return NextResponse.json({ success: false, error: 'Invalid test paper ID.' }, { status: 400 });
  const access = await checkTestSeriesAttachmentAccess(auth.user, paperId);
  if (!access.ok) return access.response;
  const data = publicAttachmentList('TEST_SERIES', paperId).map((a) => ({ ...a, streamUrl: `/api/student/tests/${paperId}/pdfs/${a.id}` }));
  return NextResponse.json({ success: true, data });
}
