import { NextRequest, NextResponse } from 'next/server';
import { extractAuthToken } from '@/lib/auth/serverAuth';
import { validateSessionAndUser, clearAuthCookies, CSRF_COOKIE_NAME, SESSION_DURATION_SECONDS } from '@/lib/auth/session';
import { permissionsForRole } from '@/lib/auth/permissions';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const token = extractAuthToken(req);
    if (!token) {
      return NextResponse.json(
        { success: false, authenticated: false, user: null },
        { status: 401 }
      );
    }

    const result = await validateSessionAndUser(token);
    if (!result.valid || !result.user || !result.session) {
      const rejected = NextResponse.json(
        { success: false, authenticated: false, error: result.reason || 'Invalid session.', user: null },
        { status: 401 }
      );
      // The token was presented and rejected (revoked, expired or for a changed account): expire it so
      // the edge route guards stop treating this browser as signed in.
      clearAuthCookies(rejected);
      return rejected;
    }

    const csrfToken = result.session.csrfToken;

    const response = NextResponse.json({
      success: true,
      authenticated: true,
      user: {
        id: result.user.id,
        fullName: result.user.fullName,
        email: result.user.email,
        mobileNumber: result.user.mobileNumber,
        role: result.user.role,
        targetExam: result.user.targetExam,
        // Admin UI only mirrors these; every admin API enforces them server-side.
        ...(result.user.role === 'ADMIN'
          ? { adminRole: result.user.adminRole ?? null, permissions: permissionsForRole(result.user.adminRole) }
          : {}),
      },
      csrfToken,
    });

    // Synchronize client-accessible CSRF cookie with the database session token
    const isSecure =
      process.env.COOKIE_SECURE === 'true' ||
      (process.env.NODE_ENV === 'production' &&
        !process.env.NEXT_PUBLIC_APP_URL?.startsWith('http://localhost') &&
        !process.env.NEXT_PUBLIC_APP_URL?.startsWith('http://127.0.0.1'));

    response.cookies.set(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure: isSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_DURATION_SECONDS,
    });

    return response;
  } catch (error: any) {
    console.error('[GET /api/auth/me Error]', error);
    return NextResponse.json(
      { success: false, authenticated: false, user: null },
      { status: 500 }
    );
  }
}
