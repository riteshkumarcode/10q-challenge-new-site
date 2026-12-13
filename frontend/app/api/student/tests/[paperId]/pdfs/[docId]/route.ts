import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { consumeRateLimit } from '@/lib/auth/rateLimiter';
import { checkTestSeriesAttachmentAccess, parsePositiveId } from '@/lib/documents/attachment-access';
import { attachmentsForTarget } from '@/lib/db/pdf-library';
import { streamAuthorisedPdf } from '@/lib/documents/pdf-stream';

export const dynamic = 'force-dynamic';

/** Streams a PDF assigned to a test series, to a student who may take it (see attachment-access.ts). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ paperId: string; docId: string }> }) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const p = await params;
  const paperId = parsePositiveId(p.paperId);
  const docId = parsePositiveId(p.docId);
  if (!paperId || !docId) return NextResponse.json({ success: false, error: 'Invalid test paper or document ID.' }, { status: 400 });

  const rl = consumeRateLimit(`test_pdf_${auth.user.id}_${paperId}`, 300, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json({ success: false, error: 'Too many requests. Please slow down.' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } });
  }

  const access = await checkTestSeriesAttachmentAccess(auth.user, paperId);
  if (!access.ok) return access.response;
  const item = attachmentsForTarget('TEST_SERIES', paperId).find((a) => a.id === docId);
  if (!item) return NextResponse.json({ success: false, error: 'This PDF is not available for this test series.' }, { status: 404 });
  try {
    return streamAuthorisedPdf(req, item.doc, { isAdmin: access.isStaff });
  } catch (err) {
    console.error('[test pdf stream]', err);
    return NextResponse.json({ success: false, error: 'Internal server error streaming document.' }, { status: 500 });
  }
}
