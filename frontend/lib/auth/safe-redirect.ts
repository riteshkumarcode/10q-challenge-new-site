// ==============================================================================
// 10Q CHALLENGE — where to send a user after signing in or registering.
//
// The `?redirect=` parameter on /login and /register comes from the URL, so anyone can set it.
// It is only followed when it is a same-site path on a short allowlist for the signed-in user's role:
//   - students: their own area, the cart/checkout journey and public course / Test Series pages;
//   - administrators: the admin area and admin content previews.
// Anything else (other sites, protocol-relative "//host", backslashes, encoded separators, dot
// segments, control characters, a student asking for /admin) falls back to the role's home page.
// The server still authorises every page and API call; this only decides the first navigation.
// ==============================================================================

export const STUDENT_HOME = '/student/dashboard';
export const ADMIN_HOME = '/admin';

const STUDENT_PREFIXES = [
  '/student',
  '/checkout',
  '/cart',
  '/course-detail',
  '/courses',
  '/course',
  '/test-series',
  '/mentorship-detail',
];
const ADMIN_PREFIXES = ['/admin', '/preview'];

const BASE = 'https://return-path.invalid';

/** A same-site path (with its query and hash) or null when the value is not a safe local path. */
export function sanitizeReturnPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 512) return null;
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  // Backslashes ("/\evil.com" is treated as "//evil.com" by browsers), whitespace and control characters.
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return null;
  const pathPart = value.split(/[?#]/)[0];
  // Encoded slashes, backslashes, dots and control characters in the path.
  if (/%(2f|5c|2e|[01][0-9a-f]|7f)/i.test(pathPart)) return null;
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  // Dot segments ("/student/../admin") are resolved by URL(); refuse any value that changed.
  if (url.pathname !== pathPart) return null;
  return url.pathname + url.search + url.hash;
}

function underPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** The page to open after a successful sign-in or registration for a user with this role. */
export function resolvePostLoginPath(raw: unknown, role: string | null | undefined): string {
  const isAdmin = role === 'ADMIN';
  const safe = sanitizeReturnPath(raw);
  if (safe) {
    const pathname = safe.split(/[?#]/)[0];
    if (underPrefix(pathname, isAdmin ? ADMIN_PREFIXES : STUDENT_PREFIXES)) return safe;
  }
  return isAdmin ? ADMIN_HOME : STUDENT_HOME;
}

/**
 * The redirect value to carry between /login, /register and /forget-password links. Only paths that
 * could be valid for some role are kept, so a crafted value is dropped instead of being passed along.
 */
export function carriedReturnPath(raw: unknown): string | null {
  const safe = sanitizeReturnPath(raw);
  if (!safe) return null;
  const pathname = safe.split(/[?#]/)[0];
  return underPrefix(pathname, [...STUDENT_PREFIXES, ...ADMIN_PREFIXES]) ? safe : null;
}
