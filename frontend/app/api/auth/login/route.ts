import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { AuthDb } from '@/lib/auth/database';
import { verifyPassword } from '@/lib/auth/password';
import { createAuthSession, setAuthCookies } from '@/lib/auth/session';
import { checkRateLimit, recordFailedAttempt, clearRateLimit } from '@/lib/auth/rateLimiter';
import { isCredentialBlocked } from '@/lib/auth/credential-status';
import { isBlockedPassword } from '@/lib/auth/password-policy';
import { validateOrigin } from '@/lib/auth/serverAuth';

// Phase 3.1D: a fixed, valid-format hash verified for unknown accounts so that response timing does
// not reveal whether an account exists (generated once per process; it can never match).
let timingDummyHash: string | null = null;
async function timingDummy(password: string) {
  if (!timingDummyHash) {
    const { hashPassword } = await import('@/lib/auth/password');
    timingDummyHash = await hashPassword(crypto.randomUUID());
  }
  await verifyPassword(password, timingDummyHash);
}
// Phase 3.1D: in addition to the per-account limit, an IP-wide limit on failed logins.
const IP_MAX_FAILED = 30;
const ACCOUNT_MAX_FAILED = 20; // Phase 3.1D: per account, across all IPs
const WINDOW_MS = 15 * 60 * 1000;

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  // Phase H: refuse browser requests from untrusted origins (login CSRF). Same rule as password reset
  // (validateOrigin); requests without Origin/Referer (non-browser clients) are unchanged.
  if (!validateOrigin(req)) {
    return NextResponse.json({ success: false, error: 'Forbidden: invalid request origin.' }, { status: 403 });
  }
  try {
    const ip = getClientIp(req);
    const userAgent = req.headers.get('user-agent') || 'Unknown';

    let body;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON request payload.' }, { status: 400 });
    }

    const { email, password } = body || {};

    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return NextResponse.json({ success: false, error: 'Email and password are required.' }, { status: 400 });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const rateLimitKey = `login:${ip}:${normalizedEmail}`;

    // Rate limiting check (per account+IP, and per IP)
    const ipKey = `login-ip:${ip}`;
    // Phase 3.1D: account-wide limit across all IPs (distributed guessing of an exposed password).
    // Higher than the per-IP limit so a single mistyping user is never locked out by it.
    const accountKey = `login-account:${normalizedEmail}`;
    const rateCheck = checkRateLimit(rateLimitKey, 5, WINDOW_MS);
    const ipCheck = checkRateLimit(ipKey, IP_MAX_FAILED, WINDOW_MS);
    const accountCheck = checkRateLimit(accountKey, ACCOUNT_MAX_FAILED, WINDOW_MS);
    if (!rateCheck.allowed || !ipCheck.allowed || !accountCheck.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many failed login attempts. Please try again in ${Math.max(rateCheck.retryAfterSeconds, ipCheck.retryAfterSeconds, accountCheck.retryAfterSeconds)} seconds.`,
        },
        { status: 429 }
      );
    }

    // Lookup user in database
    const user = AuthDb.findUserByEmail(normalizedEmail);
    // Unknown, deactivated and credential-blocked (exposed password) accounts all get the SAME
    // response as a wrong password, after the same amount of hashing work.
    if (!user || !user.isActive || isCredentialBlocked(user)) {
      if (user && user.isActive) await verifyPassword(password, user.passwordHash);
      else await timingDummy(password);
      recordFailedAttempt(rateLimitKey);
      recordFailedAttempt(ipKey);
      recordFailedAttempt(accountKey);
      return NextResponse.json(
        { success: false, error: 'Invalid email or password.' },
        { status: 401 }
      );
    }

    // Verify cryptographic password hash
    const passwordMatch = await verifyPassword(password, user.passwordHash);
    // Phase 4.4: a correct password that is on the private reuse blocklist (retired shared
    // credential) never authenticates; the response is identical to a wrong password, so it does
    // not reveal the list. The user sets a new password through "Forgot password".
    const blocked = passwordMatch && isBlockedPassword(password);
    if (blocked) console.warn(`[auth] login refused for user ${user.id}: password is on the reuse blocklist (reset required)`);
    if (!passwordMatch || blocked) {
      recordFailedAttempt(rateLimitKey);
      recordFailedAttempt(ipKey);
      recordFailedAttempt(accountKey);
      return NextResponse.json(
        { success: false, error: 'Invalid email or password.' },
        { status: 401 }
      );
    }

    // Clear rate limit on success
    clearRateLimit(rateLimitKey);

    // Create session and sign token
    const sessionResult = await createAuthSession(user, ip, userAgent);

    const response = NextResponse.json({
      success: true,
      message: 'Authentication successful.',
      user: sessionResult.user,
      csrfToken: sessionResult.csrfToken,
    });

    setAuthCookies(response, sessionResult.token, sessionResult.csrfToken);
    return response;
  } catch (error: any) {
    console.error('[POST /api/auth/login Error]', error);
    return NextResponse.json(
      { success: false, error: 'Authentication service encountered an error.' },
      { status: 500 }
    );
  }
}
