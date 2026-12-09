// Client-safe helpers for the admin UI. These only decide what to SHOW; every admin API
// enforces the same matrix on the server (lib/auth/permissions.ts via requireAdmin).
import { ADMIN_PAGE_MODULES } from './permissions';

type Permissions = Record<string, Array<'read' | 'create' | 'update' | 'delete'>> | undefined | null;

/** Module a /admin/... path needs read access to (null for the bare /admin route). */
export function moduleForAdminPath(pathname: string): string | null {
  const segment = pathname.replace(/^\/admin\/?/, '').split('/')[0];
  if (!segment) return null;
  return ADMIN_PAGE_MODULES[segment] ?? 'UNKNOWN';
}

export function canReadAdminPath(permissions: Permissions, pathname: string): boolean {
  if (!permissions) return true; // permissions not loaded yet: render, APIs still enforce access
  const module = moduleForAdminPath(pathname);
  if (module === null) return true;
  if (module === 'UNKNOWN') return Array.isArray(permissions.ROLES); // unmapped pages: Super Admin only
  return Array.isArray(permissions[module]) && permissions[module].includes('read');
}

export function canAdmin(permissions: Permissions, module: string, action: 'read' | 'create' | 'update' | 'delete'): boolean {
  if (!permissions) return false;
  return Array.isArray(permissions[module]) && permissions[module].includes(action);
}
