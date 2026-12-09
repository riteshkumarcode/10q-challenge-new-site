import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { requestEmailVerification, emailVerificationStatus } from '@/lib/auth/account';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  return NextResponse.json({ success: true, data: emailVerificationStatus(auth.user.id) });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const r = await requestEmailVerification(auth.user.id);
  if (!r.ok) return NextResponse.json({ success: false, error: r.error, code: r.code }, { status: r.status });
  const message = r.alreadyVerified
    ? 'Your e-mail address is already verified.'
    : r.emailStatus === 'SENT'
      ? 'A verification link has been sent to your e-mail address.'
      : 'The verification e-mail could not be sent right now (e-mail delivery is not available). Please try again later or contact support.';
  return NextResponse.json({ success: true, emailStatus: r.emailStatus, alreadyVerified: !!r.alreadyVerified, message }, { status: r.status });
}
