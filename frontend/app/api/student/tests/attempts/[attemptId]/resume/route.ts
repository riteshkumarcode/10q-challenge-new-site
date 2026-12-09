// Phase 3.14: exact resume. Returns the saved position, answers, review flags, visited questions,
// last save time and the server-authoritative remaining time (the deadline is never extended).
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { getResumeState } from '@/lib/exam/session';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ attemptId: string }> }) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const { attemptId } = await params;
  const r = await getResumeState({ userId: auth.user.id, publicId: (auth.user as any).publicId ?? null }, String(attemptId || '').trim());
  if (!r.ok) return NextResponse.json({ success: false, code: r.code, error: r.error }, { status: r.status });
  return NextResponse.json({ success: true, data: r.data }, { headers: { 'Cache-Control': 'no-store' } });
}
