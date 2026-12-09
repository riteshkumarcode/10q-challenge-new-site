import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { checkRateLimit, recordFailedAttempt } from '@/lib/auth/rateLimiter';
import { validateOrigin } from '@/lib/auth/serverAuth';
import { requestPasswordReset, GENERIC_RESET_REQUEST_MESSAGE } from '@/lib/auth/password-reset';

export const dynamic = 'force-dynamic';

// Phase 3.1D — public: request a password reset e-mail. The response is identical whether or not
// the account exists (no enumeration). Rate-limited per IP and per e-mail address. The token is
// never logged or returned; it is only e-mailed to the account's own mailbox.
const WINDOW_MS = 15 * 60 * 1000;
export async function POST(req: NextRequest) {
  if (!validateOrigin(req)) {
    return NextResponse.json({ success: false, error: 'Forbidden: invalid request origin.' }, { status: 403 });
  }
  const ip = getClientIp(req);
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 }); }
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
  const ipKey = `reset-request-ip:${ip}`;
  const emailKey = `reset-request-email:${email}`;
  const ipCheck = checkRateLimit(ipKey, 10, WINDOW_MS);
  const emailCheck = checkRateLimit(emailKey, 3, WINDOW_MS);
  if (!ipCheck.allowed || !emailCheck.allowed) {
    return NextResponse.json({ success: false, error: `Too many reset requests. Try again in ${Math.max(ipCheck.retryAfterSeconds, emailCheck.retryAfterSeconds)} seconds.` }, { status: 429 });
  }
  // Every request counts towards both limits (a reset request is never "successful" to the client).
  recordFailedAttempt(ipKey, WINDOW_MS);
  if (email) recordFailedAttempt(emailKey, WINDOW_MS);
  try {
    await requestPasswordReset(email);
  } catch (err: any) {
    // Never include the e-mail address, token or link in logs.
    console.error('[POST /api/auth/password-reset/request] internal error:', err?.name || 'Error');
  }
  return NextResponse.json({ success: true, message: GENERIC_RESET_REQUEST_MESSAGE });
}
