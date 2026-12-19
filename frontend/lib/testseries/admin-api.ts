// Shared helpers for /api/admin/ts/* (Test Series platform admin APIs).
import { NextRequest, NextResponse } from 'next/server';
import { adminFor, audit, bad, readJson } from '@/lib/academic/api';

export { adminFor, audit, bad, readJson };

export type Res<T> = { ok: true; value: T } | { ok: false; status: number; error: string; details?: string[] };

export const MODULE = 'TEST_SERIES';

export function posId(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function idParam(params: Promise<{ id: string }>): Promise<number | null> {
  return posId((await params).id);
}

/** Turn a library result into a JSON response, auditing the write. */
export function respond<T>(
  req: NextRequest,
  a: { user: { id: number } },
  r: Res<T>,
  meta: { action: string; entityType: string; entityId: number | string | null; operation: 'create' | 'update' | 'delete'; before?: unknown },
  okStatus = 200
) {
  audit(req, { userId: a.user.id, module: MODULE, action: meta.action, entityType: meta.entityType, entityId: meta.entityId, operation: meta.operation, status: r.ok ? okStatus : r.status, before: meta.before, after: r.ok ? r.value : undefined, error: r.ok ? null : r.error });
  if (!r.ok) return bad(r.error, r.status, r.details ? { details: r.details } : {});
  return NextResponse.json({ success: true, data: r.value }, { status: okStatus });
}

export function expected(v: unknown): number | null {
  return v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
}

export function serverError(where: string, err: any) {
  console.error(`[${where}]`, err);
  return bad('The request could not be completed. Please try again.', 500);
}
