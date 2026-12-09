import { NextRequest, NextResponse } from 'next/server';
import { confirmEmailVerification } from '@/lib/auth/account';
import { consumeRateLimit } from '@/lib/auth/rateLimiter';
import { getClientIp } from '@/lib/auth/client-ip';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const rate = consumeRateLimit(`verify_confirm:${getClientIp(req)}`, 20, 15 * 60 * 1000);
  if (!rate.allowed) return NextResponse.json({ success: false, error: 'Too many attempts. Please try again later.' }, { status: 429 });
  const body = await req.json().catch(() => ({}));
  const r = confirmEmailVerification(body?.token);
  if (!r.ok) return NextResponse.json({ success: false, error: r.error, code: r.code }, { status: r.status });
  return NextResponse.json({ success: true, message: 'Your e-mail address has been verified.' });
}
