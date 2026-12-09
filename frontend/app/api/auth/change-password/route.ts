import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { changePassword } from '@/lib/auth/account';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user || !auth.session) return auth.errorResponse!;
  const body = await req.json().catch(() => ({}));
  const r = await changePassword(auth.user.id, auth.session.sessionId, body?.currentPassword, body?.newPassword);
  if (!r.ok) return NextResponse.json({ success: false, error: r.error, code: r.code }, { status: r.status });
  return NextResponse.json({ success: true, message: 'Password changed. Other sessions were signed out.', revokedSessions: r.revokedSessions });
}
