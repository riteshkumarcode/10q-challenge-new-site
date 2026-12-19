// Shared helpers for the /api/admin/academic/* and /api/admin/ordering routes.
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
export { audit, readJson } from '@/lib/library/api-helpers';

export async function adminFor(req: NextRequest, module: string, action: string) {
  const auth = await requireAdmin(req, module, action);
  if (!auth.authenticated || !auth.user) return { ok: false as const, response: auth.errorResponse as Response };
  const user = auth.user;
  return { ok: true as const, user, actor: `${user.fullName} (${user.email})` };
}

export const bad = (error: string, status = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ success: false, error, ...extra }, { status });
