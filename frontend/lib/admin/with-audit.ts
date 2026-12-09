// ==============================================================================
// 10Q CHALLENGE — route wrapper for detailed change audit (+ recycle bin on delete)
//
// Wraps an existing admin route handler WITHOUT changing its logic:
//   1. loads the record before the change (update/delete),
//   2. runs the original handler (which performs requireAdmin, validation and the write),
//   3. if the request was made by a verified administrator, loads the record after the
//      change and appends a detailed audit row (actor, action, entity, before/after, result),
//   4. for a successful delete of a recyclable entity, stores the snapshot in the recycle bin.
// Requests rejected by requireAdmin (401/403) are not re-logged here: requireAdmin already
// records PERMISSION_DENIED.
// ==============================================================================
import type { NextRequest } from 'next/server';
import { recordChangeAudit } from '@/lib/admin/audit';
import { requireAuth } from '@/lib/auth/serverAuth';
import { addRecycleEntry, discardStagedFile, recycleBinDir, stageDocumentFile, type RecyclableType } from '@/lib/admin/recycle-bin';

export interface AuditSpec {
  module: string;
  action: string;
  entityType: string;
  operation: 'create' | 'update' | 'delete';
  /** Load the current record. For singleton entities (settings) the id is ''. */
  load?: (id: string) => unknown | Promise<unknown>;
  singleton?: boolean;
  recycle?: RecyclableType;
}

type Actor = { id: number; email: string | null; adminRole: string | null; ip?: string; userAgent?: string };

async function safe<T>(fn: () => T | Promise<T>): Promise<T | null> {
  try { return (await fn()) ?? null; } catch { return null; }
}

function idFromBody(body: any): string | null {
  const seen = new Set<any>();
  const walk = (o: any, depth: number): string | null => {
    if (!o || typeof o !== 'object' || seen.has(o) || depth > 3) return null;
    seen.add(o);
    if ((typeof o.id === 'number' && o.id > 0) || (typeof o.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(o.id))) return String(o.id);
    for (const v of Object.values(o)) { const r = walk(v, depth + 1); if (r) return r; }
    return null;
  };
  return walk(body?.data ?? body, 0);
}

export function withAudit<C>(spec: AuditSpec, handler: (req: NextRequest, ctx: C) => Promise<Response>) {
  return async (req: NextRequest, ctx: C): Promise<Response> => {
    let id: string | null = null;
    try {
      const p = (ctx as any)?.params;
      const v = p ? await p : null;
      id = v && v.id !== undefined ? String(v.id) : null;
    } catch {}
    const loadKey = spec.singleton ? '' : id;

    const before = spec.operation !== 'create' && loadKey !== null && spec.load ? await safe(() => spec.load!(loadKey)) : null;

    let attempted: unknown = null;
    if (spec.operation !== 'delete' && /json/i.test(req.headers.get('content-type') || '')) {
      attempted = await safe(async () => JSON.parse(await req.clone().text()));
    }

    let staged: string | null = null;
    if (spec.operation === 'delete' && spec.recycle) {
      if (!recycleBinDir()) {
        // Fail safe: never delete without a recovery copy. Only tell verified admins why.
        const pre = await safe(() => requireAuth(req));
        if (pre && pre.authenticated && pre.user?.role === 'ADMIN') {
          return Response.json({ success: false, error: 'Deletion is unavailable: recovery storage (DATA_STORE_DIR) is not configured.' }, { status: 503 });
        }
        return handler(req, ctx);
      }
      if (spec.recycle === 'document' && before && (before as any).storedFilename) {
        staged = await safe(() => stageDocumentFile(String((before as any).storedFilename)));
      }
    }

    const res = await handler(req, ctx);
    const actor: Actor | undefined = (req as any).__adminActor;
    if (!actor) {
      if (staged) discardStagedFile(staged);
      return res;
    }

    let body: any = {};
    try { body = await res.clone().json(); } catch {}
    const ok = res.status < 400 && body?.success !== false;
    const result = ok ? 'SUCCESS' : res.status >= 500 ? 'FAILED' : 'REJECTED';
    const entityId = spec.operation === 'create' ? (ok ? idFromBody(body) : null) : spec.singleton ? null : id;

    let after: unknown = null;
    if (ok && spec.operation !== 'delete' && spec.load) {
      const key = spec.singleton ? '' : entityId;
      if (key !== null) after = await safe(() => spec.load!(key));
    }
    if (ok && spec.operation === 'create' && !after) after = body?.data ?? null;

    const extra: Record<string, unknown> = {};
    if (!ok && attempted) extra.attempted = attempted;
    if (spec.operation === 'delete' && spec.recycle) {
      if (ok && before) {
        try {
          const entry = await addRecycleEntry({ entityType: spec.recycle, snapshot: before as Record<string, any>, actor: { id: actor.id, email: actor.email }, stagedFile: staged });
          extra.recycleEntryId = entry.id;
        } catch (err) {
          extra.recycleError = (err as Error)?.message || 'Recycle bin write failed';
          console.error('[withAudit] recycle bin write failed', err);
        }
      } else if (staged) {
        discardStagedFile(staged);
      }
    }

    try {
      recordChangeAudit({
        userId: actor.id,
        module: spec.module,
        action: spec.action,
        entityType: spec.entityType,
        entityId,
        operation: spec.operation,
        result,
        httpStatus: res.status,
        before: spec.operation === 'create' ? undefined : before,
        after: spec.operation === 'delete' ? undefined : after,
        error: ok ? null : body?.error || null,
        extra: Object.keys(extra).length ? extra : undefined,
        ipAddress: actor.ip ?? null,
        userAgent: actor.userAgent ?? null,
      });
    } catch (err) {
      console.error('[withAudit] audit write failed', err);
    }
    return res;
  };
}
