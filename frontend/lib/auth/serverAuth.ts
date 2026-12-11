import crypto from 'crypto';
import { getClientIp } from '@/lib/auth/client-ip';
import type { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, CSRF_COOKIE_NAME, validateSessionAndUser } from './session';
import { AuthDb, type UserEntity, type SessionEntity } from './database';
import { actionForMethod, hasPermission } from './permissions';

export { validateSessionAndUser };

export interface AuthContextResult {
  authenticated: boolean;
  user?: UserEntity;
  session?: SessionEntity;
  errorResponse?: NextResponse | Response;
}

export function extractAuthToken(req: NextRequest | any): string | null {
  // 1. Check HTTP-Only session cookie
  const cookieToken = req.cookies.get(AUTH_COOKIE_NAME)?.value;
  if (cookieToken) return cookieToken;

  // 2. Check Authorization Bearer header
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7).trim();
  }

  return null;
}

function safeCompare(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Trusted production web origins (exact host match). Additional origins come only from configuration
 * (NEXT_PUBLIC_APP_URL / APP_URL), e.g. a staging deployment sets its own URL there.
 * 10qchallenge.tech is the production and canonical domain of the fresh platform (owner decision,
 * 2026-12-11). The old 10qchallenge.in site is a separate system and is deliberately NOT trusted.
 * www.10qchallenge.tech only redirects to the apex (Caddy), but is listed so a request that reaches
 * the app from it is judged by the same rule. Exact hosts only — no wildcards, so subdomains and
 * look-alikes are never trusted implicitly.
 */
export const TRUSTED_PRODUCTION_HOSTS = ['10qchallenge.tech', 'www.10qchallenge.tech'];

/**
 * Origin / Referer check for state-changing requests (CSRF defence in depth).
 *   - Safe methods (GET/HEAD/OPTIONS) and requests with neither header pass to the CSRF-token check.
 *   - Otherwise the origin's host must EXACTLY match (host incl. port) one of:
 *       TRUSTED_PRODUCTION_HOSTS, the host of NEXT_PUBLIC_APP_URL, the host of APP_URL;
 *     outside production also localhost / 127.0.0.1 on any port (local development, isolated tests).
 *   - In production the origin must use https (configured http app URLs are honoured as configured).
 *   - Client-supplied Host / X-Forwarded-Host are never trusted.
 */
export function validateOrigin(req: NextRequest | any): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    return true;
  }

  const origin = req.headers.get('origin');
  const referer = req.headers.get('referer');
  const target = origin || referer;
  // If no Origin or Referer header is sent, allow CSRF token check to decide
  if (!target) {
    return true;
  }
  if (target === 'null') {
    return false; // opaque origins (sandboxed frames, file://) are never trusted
  }

  const isProduction = process.env.NODE_ENV === 'production';
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  const host = url.host.toLowerCase();
  const hostname = url.hostname.toLowerCase();

  const configured = new Map<string, string>(); // host -> protocol
  for (const value of [process.env.NEXT_PUBLIC_APP_URL, process.env.APP_URL]) {
    if (!value) continue;
    try {
      const u = new URL(value);
      configured.set(u.host.toLowerCase(), u.protocol);
    } catch {}
  }

  if (configured.has(host)) {
    return url.protocol === configured.get(host) || url.protocol === 'https:';
  }
  if (TRUSTED_PRODUCTION_HOSTS.includes(host)) {
    return !isProduction || url.protocol === 'https:';
  }
  if (!isProduction && (hostname === 'localhost' || hostname === '127.0.0.1')) {
    return true;
  }
  return false;
}

export function validateCsrfToken(req: NextRequest | any, expectedCsrfToken?: string): boolean {
  const method = (req.method || 'GET').toUpperCase();
  // Safe read-only HTTP methods do not require CSRF verification
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    return true;
  }

  // If request uses Bearer token, it is not an automatic ambient cookie request
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return true;
  }

  // Validate request origin against trusted domains
  if (!validateOrigin(req)) {
    return false;
  }

  // For cookie-based sessions, verify CSRF token from header (case-insensitive checks)
  const clientCsrfHeader =
    req.headers.get('x-csrf-token') ||
    req.headers.get('X-CSRF-Token') ||
    req.headers.get('x-xsrf-token') ||
    req.headers.get('X-XSRF-Token') ||
    req.headers.get('csrf-token') ||
    req.headers.get('CSRF-Token');

  const clientCsrfCookie = req.cookies.get(CSRF_COOKIE_NAME)?.value;

  if (!clientCsrfHeader || typeof clientCsrfHeader !== 'string') {
    return false;
  }

  // 1. Verify against session CSRF token (database-bound) using constant-time comparison
  if (expectedCsrfToken && safeCompare(clientCsrfHeader, expectedCsrfToken)) {
    return true;
  }

  // 2. Verify against client CSRF cookie (double-submit cookie pattern) using constant-time comparison
  if (clientCsrfCookie && safeCompare(clientCsrfHeader, clientCsrfCookie)) {
    return true;
  }

  return false;
}

export async function requireAuth(req: NextRequest | any): Promise<AuthContextResult> {
  const token = extractAuthToken(req);
  if (!token) {
    return {
      authenticated: false,
      errorResponse: Response.json(
        { success: false, error: 'Unauthorized: Authentication required.' },
        { status: 401 }
      ),
    };
  }

  const result = await validateSessionAndUser(token);
  if (!result.valid || !result.user || !result.session) {
    return {
      authenticated: false,
      errorResponse: Response.json(
        { success: false, error: result.reason || 'Unauthorized: Invalid or expired session.' },
        { status: 401 }
      ),
    };
  }

  // Validate CSRF for state-changing calls
  if (!validateCsrfToken(req, result.session.csrfToken)) {
    return {
      authenticated: false,
      errorResponse: Response.json(
        { success: false, error: 'Forbidden: CSRF token validation failed.' },
        { status: 403 }
      ),
    };
  }

  return {
    authenticated: true,
    user: result.user,
    session: result.session,
  };
}

export async function requireAdmin(
  req: NextRequest | any,
  moduleName?: string,
  actionName?: string
): Promise<AuthContextResult> {
  const authResult = await requireAuth(req);
  if (!authResult.authenticated || !authResult.user) {
    return authResult;
  }

  if (authResult.user.role !== 'ADMIN') {
    return {
      authenticated: false,
      errorResponse: Response.json(
        { success: false, error: 'Forbidden: Administrator privileges required.' },
        { status: 403 }
      ),
    };
  }

  // Server-side permission enforcement (lib/auth/permissions.ts): module + HTTP method.
  // Routes that pass no module are Super Admin only (fail closed).
  const method = String(req?.method || 'GET').toUpperCase();
  const permAction = actionForMethod(method);
  const adminRole = authResult.user.adminRole ?? null;
  const allowed = moduleName ? hasPermission(adminRole, moduleName, permAction) : adminRole === 'SUPER_ADMIN';

  let pathName = '';
  try { pathName = new URL(req.url).pathname; } catch { pathName = String(req?.nextUrl?.pathname || ''); }
  const entityMatch = pathName.match(/^\/api\/admin\/[^/]+\/([A-Za-z0-9_-]{1,64})(?:\/|$)/);
  const NON_ENTITY = new Set(['authors', 'categories', 'media', 'preview-token', 'redirects', 'backfill', 'reconcile', 'import', 'export', 'invitations', 'email-test', 'corrections', 'review', 'reconciliation']);
  const entityId = entityMatch && !NON_ENTITY.has(entityMatch[1]) ? entityMatch[1] : null;
  const ip = getClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'Unknown';

  if (!allowed) {
    AuthDb.logAdminActivity({
      userId: authResult.user.id,
      action: 'PERMISSION_DENIED',
      module: moduleName || 'UNSCOPED',
      entityId,
      ipAddress: ip,
      userAgent,
      details: JSON.stringify({ method, path: pathName, requiredAction: permAction, adminRole, attempted: actionName || null }),
    });
    return {
      authenticated: false,
      errorResponse: Response.json(
        { success: false, error: 'Forbidden: your administrator role does not permit this action.' },
        { status: 403 }
      ),
    };
  }

  // Expose the verified administrator to route wrappers (lib/admin/with-audit.ts) on this request only.
  try {
    Object.defineProperty(req, '__adminActor', {
      value: { id: authResult.user.id, email: authResult.user.email, adminRole, ip, userAgent },
      configurable: true,
      enumerable: false,
    });
  } catch {}

  // Audit trail (append-only table): who, what module/action, which record, when.
  if (moduleName && actionName) {
    AuthDb.logAdminActivity({
      userId: authResult.user.id,
      action: actionName,
      module: moduleName,
      entityId,
      ipAddress: ip,
      userAgent,
      details: JSON.stringify({ method, path: pathName, adminRole }),
    });
  }

  return authResult;
}
