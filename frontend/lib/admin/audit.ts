// ==============================================================================
// 10Q CHALLENGE — detailed administrative change audit
//
// Writes one append-only row per data-changing admin operation into admin_activity_logs
// (UPDATE/DELETE are blocked by SQLite triggers). Each row records the administrator, the
// action, entity type and id, the operation result and the relevant before/after values.
// Values are sanitised: credential/secret-like keys are never recorded, long strings are
// truncated and the detail payload is size-capped.
// ==============================================================================
import { AuthDb } from '@/lib/auth/database';

export type AuditResult = 'SUCCESS' | 'REJECTED' | 'FAILED';

const SENSITIVE_KEY = /pass(word)?|pwd|token|secret|salt|hash|api[_-]?key|merchant[_-]?key|signature|csrf|otp|private[_-]?key|credential|authorization|cookie/i;
const IGNORED_DIFF_KEYS = new Set(['updatedAt', 'updatedBy']);
const MAX_STRING = 400;
const MAX_ARRAY = 50;
const MAX_DEPTH = 4;
const MAX_DETAILS_CHARS = 24000;

export function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… [${value.length} chars]` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return '[nested]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((v) => sanitizeForAudit(v, depth + 1));
    return value.length > MAX_ARRAY ? [...items, `… [${value.length - MAX_ARRAY} more]`] : items;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(k)) continue; // never record credentials or secrets
      out[k] = sanitizeForAudit(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** Field-level diff of two records; returns only changed top-level fields. */
export function diffForAudit(before: any, after: any): { changedFields: string[]; before: Record<string, unknown>; after: Record<string, unknown> } {
  const b = before && typeof before === 'object' ? before : {};
  const a = after && typeof after === 'object' ? after : {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  const changedFields: string[] = [];
  const bOut: Record<string, unknown> = {};
  const aOut: Record<string, unknown> = {};
  for (const k of keys) {
    if (IGNORED_DIFF_KEYS.has(k) || SENSITIVE_KEY.test(k)) continue;
    if (JSON.stringify(b[k]) === JSON.stringify(a[k])) continue;
    changedFields.push(k);
    bOut[k] = sanitizeForAudit(b[k], 1);
    aOut[k] = sanitizeForAudit(a[k], 1);
  }
  return { changedFields, before: bOut, after: aOut };
}

export interface ChangeAuditInput {
  userId: number;
  module: string;
  action: string;
  entityType: string;
  entityId: string | number | null;
  operation: 'create' | 'update' | 'delete' | 'restore' | 'import' | 'export';
  result: AuditResult;
  httpStatus?: number;
  before?: unknown;
  after?: unknown;
  error?: string | null;
  extra?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export function recordChangeAudit(input: ChangeAuditInput): void {
  let values: Record<string, unknown>;
  if (input.operation === 'update') {
    values = diffForAudit(input.before, input.after);
  } else {
    values = {
      before: input.before === undefined ? null : sanitizeForAudit(input.before),
      after: input.after === undefined ? null : sanitizeForAudit(input.after),
    };
  }
  const details: Record<string, unknown> = {
    kind: 'CHANGE',
    entityType: input.entityType,
    operation: input.operation,
    result: input.result,
    httpStatus: input.httpStatus ?? null,
    ...values,
    error: input.error ? String(input.error).slice(0, 300) : null,
    ...(input.extra ? { extra: sanitizeForAudit(input.extra) } : {}),
  };
  let json = JSON.stringify(details);
  if (json.length > MAX_DETAILS_CHARS) {
    // Keep identity, result and the list of changed fields; drop bulky values.
    json = JSON.stringify({ ...details, before: '[omitted: too large]', after: '[omitted: too large]', truncated: true });
  }
  AuthDb.logAdminActivity({
    userId: input.userId,
    action: input.action,
    module: input.module,
    entityId: input.entityId === null || input.entityId === undefined ? null : String(input.entityId),
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    details: json,
  });
}
