import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { consumeRateLimit } from '@/lib/auth/rateLimiter';
import { checkVideoAttachmentAccess, parsePositiveId } from '@/lib/documents/attachment-access';
import { attachmentsForTarget } from '@/lib/db/pdf-library';
import { streamAuthorisedPdf } from '@/lib/documents/pdf-stream';

export const dynamic = 'force-dynamic';

/** Streams a PDF assigned to a video, to a student who may watch that video (see attachment-access.ts). */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ courseId: string; videoId: string; docId: string }> }
) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const p = await params;
  const courseId = parsePositiveId(p.courseId);
  const videoId = parsePositiveId(p.videoId);
  const docId = parsePositiveId(p.docId);
  if (!courseId || !videoId || !docId) return NextResponse.json({ success: false, error: 'Invalid course, video or document ID.' }, { status: 400 });

  const rl = consumeRateLimit(`video_pdf_${auth.user.id}_${videoId}`, 300, 60 * 1000); // PDF viewers fetch many Range chunks
  if (!rl.allowed) {
    return NextResponse.json({ success: false, error: 'Too many requests. Please slow down.' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } });
  }

  const rawAssignment = new URL(req.url).searchParams.get('assignment');
  const assignmentId = rawAssignment ? parsePositiveId(rawAssignment) : null;
  if (rawAssignment !== null && !assignmentId) return NextResponse.json({ success: false, error: 'Invalid assignment id.' }, { status: 400 });
  const access = await checkVideoAttachmentAccess(auth.user, courseId, videoId, assignmentId);
  if (!access.ok) return access.response;
  const item = attachmentsForTarget('VIDEO', videoId).find((a) => a.id === docId);
  if (!item) return NextResponse.json({ success: false, error: 'This PDF is not available for this video.' }, { status: 404 });
  try {
    return streamAuthorisedPdf(req, item.doc, { isAdmin: access.isStaff });
  } catch (err) {
    console.error('[video pdf stream]', err);
    return NextResponse.json({ success: false, error: 'Internal server error streaming document.' }, { status: 500 });
  }
}
