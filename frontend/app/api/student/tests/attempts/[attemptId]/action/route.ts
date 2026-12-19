// Engine v2 in-test actions: navigate (time accounting + palette "visited"), finish the current
// section (sequential tests), unlock bonus questions. All rules and the clock are server-side.
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { finishSectionV2, navigateV2, unlockBonusV2 } from '@/lib/testseries/engine';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: Promise<{ attemptId: string }> }) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const attemptId = String((await params).attemptId || '').trim();
  const body = await req.json().catch(() => ({}));
  const actor = { studentId: auth.user.id, sessionId: req.headers.get('x-exam-session') || (typeof body?.sessionId === 'string' ? body.sessionId : null) };
  let r: any;
  if (body?.action === 'navigate') r = await navigateV2(actor, attemptId, Number(body.questionId));
  else if (body?.action === 'finish-section') r = await finishSectionV2(actor, attemptId, String(body.sectionKey || ''));
  else if (body?.action === 'unlock-bonus') r = await unlockBonusV2(actor, attemptId);
  else return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
  if (!r.ok) return NextResponse.json({ success: false, error: r.error, code: r.code, state: r.state ?? null }, { status: r.status });
  return NextResponse.json({ success: true, ...r.value });
}
