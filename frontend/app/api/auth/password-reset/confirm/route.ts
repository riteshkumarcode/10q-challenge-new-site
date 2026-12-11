import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { hashPassword } from '@/lib/auth/password';
import { checkNewPassword } from '@/lib/auth/password-policy';
import { checkRateLimit, recordFailedAttempt } from '@/lib/auth/rateLimiter';
import { validateOrigin } from '@/lib/auth/serverAuth';
import { resetPasswordWithToken } from '@/lib/auth/password-reset';
import { AuthDb } from '@/lib/auth/database';

export const dynamic = 'force-dynamic';

// Phase 3.1D — public: set a new password with a reset token (single use, 30 minutes). Every token
// failure returns the same generic message. All sessions of the account are revoked on success.
export async function POST(req: NextRequest) {
  if (!validateOrigin(req)) {
    return NextResponse.json({ success: false, error: 'Forbidden: invalid request origin.' }, { status: 403 });
  }
  const ip = getClientIp(req);
  const key = `reset-confirm-ip:${ip}`;
  const rate = checkRateLimit(key, 10, 15 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json({ success: false, error: `Too many attempts. Try again in ${rate.retryAfterSeconds} seconds.` }, { status: 429 });
  }
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 }); }
  const token = typeof body?.token === 'string' ? body.token : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const policy = checkNewPassword(password); // Phase 4.4: strength + private reuse blocklist
  if (!policy.valid) return NextResponse.json({ success: false, error: policy.reason, code: policy.code }, { status: policy.status });

  const result = resetPasswordWithToken(token, await hashPassword(password));
  if (!result.ok) {
    recordFailedAttempt(key);
    return NextResponse.json({ success: false, error: result.error }, { status: result.status });
  }
  AuthDb.logAdminActivity({
    userId: result.userId!,
    action: result.ownerBootstrap ? 'OWNER_BOOTSTRAP_PASSWORD_SET' : 'PASSWORD_RESET_COMPLETED',
    module: 'STUDENTS',
    entityId: String(result.userId),
    ipAddress: ip,
    userAgent: req.headers.get('user-agent') || null,
    details: JSON.stringify({ kind: 'CHANGE', entityType: 'user', operation: 'update', result: 'SUCCESS', after: { credentialStatus: null }, revokedSessions: result.revokedSessions, emailVerified: result.ownerBootstrap ? false : undefined }),
  });
  return NextResponse.json({ success: true, message: 'Your password has been reset. Sign in with your new password.' });
}
