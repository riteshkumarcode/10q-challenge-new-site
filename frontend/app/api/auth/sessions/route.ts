import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { listOwnSessions, revokeOwnSession } from '@/lib/auth/account';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user || !auth.session) return auth.errorResponse!;
  return NextResponse.json({ success: true, data: listOwnSessions(auth.user.id, auth.session.sessionId) });
}

/** Body: { handle: "<24-hex handle>" | "others" } */
export async function DELETE(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user || !auth.session) return auth.errorResponse!;
  const body = await req.json().catch(() => ({}));
  const r = revokeOwnSession(auth.user.id, auth.session.sessionId, body?.handle);
  if (!r.ok) return NextResponse.json({ success: false, error: r.error, code: r.code }, { status: r.status });
  return NextResponse.json({ success: true, revoked: r.revoked });
}
