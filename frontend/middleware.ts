import { NextRequest, NextResponse } from 'next/server';
import { verifyJwt, AUTH_COOKIE_NAME } from './lib/auth/jwt';

export const config = {
  matcher: [
    '/admin/:path*',
    '/preview/:path*',
    '/student/:path*',
  ],
};

// /login and /register are deliberately NOT redirected here. This edge check can only verify the JWT
// signature and expiry; it cannot see a session revoked in the auth database (logout elsewhere,
// credential reset, role change). Redirecting on such a cookie looped /login -> /student/dashboard ->
// /api/auth/me 401 -> /login forever. The login page now redirects only after /api/auth/me confirms
// the session server-side, and /api/auth/me clears a cookie it rejects.

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const token = req.cookies.get(AUTH_COOKIE_NAME)?.value;

  const payload = token ? await verifyJwt(token) : null;
  const isAuthenticated = Boolean(payload);
  const isAdmin = payload?.role === 'ADMIN';

  // 1. Guard Admin Routes (/admin/*) and admin content previews (/preview/*)
  if (pathname.startsWith('/admin') || pathname.startsWith('/preview/')) {
    if (!isAuthenticated || !isAdmin) {
      const loginUrl = new URL('/login', req.url);
      loginUrl.searchParams.set('redirect', pathname);
      if (isAuthenticated && !isAdmin) {
        loginUrl.searchParams.set('error', 'forbidden');
      }
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  // 2. Guard Student Routes (/student/*)
  if (pathname.startsWith('/student')) {
    if (!isAuthenticated) {
      const loginUrl = new URL('/login', req.url);
      loginUrl.searchParams.set('redirect', pathname);
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  return NextResponse.next();
}
