import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { AuthDb } from '@/lib/auth/database';
import { hashPassword } from '@/lib/auth/password';
import { checkNewPassword } from '@/lib/auth/password-policy';
import { createAuthSession, setAuthCookies } from '@/lib/auth/session';
import { checkRateLimit, recordFailedAttempt, clearRateLimit, consumeRateLimit } from '@/lib/auth/rateLimiter';
import { validateOrigin } from '@/lib/auth/serverAuth';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  // Phase H: refuse browser requests from untrusted origins (registration CSRF). Same rule as password
  // reset (validateOrigin); requests without Origin/Referer (non-browser clients) are unchanged.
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

    const { fullName, email, mobileNumber, password, targetExam } = body || {};

    // Validate fields
    if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 2) {
      return NextResponse.json({ success: false, error: 'Full name must be at least 2 characters.' }, { status: 400 });
    }

    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ success: false, error: 'A valid email address is required.' }, { status: 400 });
    }

    // Phase 4.4: strength + private reuse blocklist (fails closed in production when unconfigured).
    const policy = checkNewPassword(password);
    if (!policy.valid) {
      return NextResponse.json({ success: false, error: policy.reason, code: policy.code }, { status: policy.status });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const rateLimitKey = `register:${ip}`;

    // Rate limiting check: max 5 registrations per 15 minutes per IP
    const rateCheck = checkRateLimit(rateLimitKey, 5, 15 * 60 * 1000);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many registration attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
        },
        { status: 429 }
      );
    }

    // R6: successful registrations are capped too (the failure counter above is cleared on success,
    // so on its own it never limited account creation). 5 new accounts per hour per client IP.
    const createKey = `register_ok:${ip}`;
    const createCheck = checkRateLimit(createKey, 5, 60 * 60 * 1000);
    if (!createCheck.allowed) {
      return NextResponse.json(
        { success: false, error: `Too many accounts created from this network. Please try again in ${createCheck.retryAfterSeconds} seconds.` },
        { status: 429 }
      );
    }

    // Check duplicate email
    const existing = AuthDb.findUserByEmail(normalizedEmail);
    if (existing) {
      recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { success: false, error: 'An account with this email address already exists.' },
        { status: 400 }
      );
    }

    // Hash password securely with memory-hard scrypt
    const passwordHash = await hashPassword(password);

    // Create student user
    const newUser = AuthDb.createUser({
      fullName: fullName.trim(),
      email: normalizedEmail,
      mobileNumber: mobileNumber?.trim() || null,
      passwordHash,
      role: 'STUDENT',
      targetExam: targetExam || 'BITSAT',
      isActive: true,
    });

    clearRateLimit(rateLimitKey);
    consumeRateLimit(createKey, 5, 60 * 60 * 1000);

    // Create session
    const sessionResult = await createAuthSession(newUser, ip, userAgent);

    const response = NextResponse.json({
      success: true,
      message: 'Account successfully registered.',
      user: sessionResult.user,
      csrfToken: sessionResult.csrfToken,
    });

    setAuthCookies(response, sessionResult.token, sessionResult.csrfToken);
    return response;
  } catch (error: any) {
    console.error('[POST /api/auth/register Error]', error);
    return NextResponse.json(
      { success: false, error: 'Registration service encountered an error.' },
      { status: 500 }
    );
  }
}
