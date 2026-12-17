// Shared helpers for the /api/admin/library/<kind> routes (reusable Video / Document library).
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { recordChangeAudit } from '@/lib/admin/audit';
import { getClientIp } from '@/lib/auth/client-ip';
import type { LibraryKind } from './assignment-store';

export const KINDS: Record<string, { kind: LibraryKind; module: 'VIDEOS' | 'DOCUMENTS'; entity: string }> = {
  videos: { kind: 'VIDEO', module: 'VIDEOS', entity: 'video' },
  documents: { kind: 'DOCUMENT', module: 'DOCUMENTS', entity: 'document' },
};

export async function libraryAuth(req: NextRequest, kindParam: string, action: string) {
  const k = KINDS[kindParam];
  if (!k) return { ok: false as const, response: NextResponse.json({ success: false, error: 'Unknown library (use videos or documents).' }, { status: 404 }) };
  const auth = await requireAdmin(req, k.module, action);
  if (!auth.authenticated || !auth.user) return { ok: false as const, response: auth.errorResponse as Response };
  const user = auth.user;
  return { ok: true as const, k, user, actor: `${user.fullName} (${user.email})` };
}

export function audit(req: NextRequest, a: { userId: number; module: string; action: string; entityType: string; entityId: number | string | null; operation: 'create' | 'update' | 'delete'; status: number; before?: unknown; after?: unknown; error?: string | null; extra?: Record<string, unknown> }) {
  try {
    recordChangeAudit({
      userId: a.userId, module: a.module, action: a.action, entityType: a.entityType, entityId: a.entityId, operation: a.operation,
      result: a.status < 300 ? 'SUCCESS' : a.status < 500 ? 'REJECTED' : 'FAILED', httpStatus: a.status,
      before: a.before, after: a.after, error: a.error ?? null, extra: a.extra,
      ipAddress: getClientIp(req), userAgent: req.headers.get('user-agent'),
    });
  } catch (err) {
    console.error('[library audit]', (err as any)?.message);
  }
}

export async function readJson(req: NextRequest): Promise<any | null> {
  try { return await req.json(); } catch { return null; }
}
