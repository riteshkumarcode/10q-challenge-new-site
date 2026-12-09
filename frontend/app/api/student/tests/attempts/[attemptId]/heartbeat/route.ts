// Phase 3.14: exam heartbeat. Body: { sessionId (UUID), seq (int, increasing per session),
// clientSentAt (ISO), takeover? (bool), position?: { questionId, sectionId, questionIndex } }.
// Server time is authoritative; the response carries serverNow / expiresAt / remainingSeconds.
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { consumeRateLimit } from '@/lib/auth/rateLimiter';
import { recordHeartbeat } from '@/lib/exam/session';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: Promise<{ attemptId: string }> }) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const { attemptId } = await params;
  const rl = consumeRateLimit(`exam_hb_${auth.user.id}`, 240, 60 * 1000);
  if (!rl.allowed) return NextResponse.json({ success: false, code: 'RATE_LIMITED', error: 'Too many heartbeat requests.' }, { status: 429 });
  const body = await req.json().catch(() => ({}));
  const r = await recordHeartbeat(
    { userId: auth.user.id, publicId: (auth.user as any).publicId ?? null },
    { attemptId: String(attemptId || '').trim(), sessionId: body.sessionId, seq: body.seq, clientSentAt: body.clientSentAt, takeover: body.takeover === true, position: body.position ?? null }
  );
  if (!r.ok) return NextResponse.json({ success: false, code: r.code, error: r.error, ...(r.data ? { data: r.data } : {}) }, { status: r.status });
  return NextResponse.json({ success: true, data: r.data }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
}
