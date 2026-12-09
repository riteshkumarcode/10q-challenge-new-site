// ==============================================================================
// 10Q CHALLENGE — payment reconciliation cases (owner-approved R4 / A3, 2026-12-04;
// Super Admin reconciliation console, Phase 2 operational close-out)
//
// Cases are opened by the settlement procedure (migration 09) when a VERIFIED payment cannot
// grant access: late payment for an expired order, payment for an order cancelled (course
// archived), or a duplicate payment while the student already has access.
//
// This module only records the reconciliation / refund STATUS. It never issues a refund
// (refunds of these payments are performed in the PayU dashboard and referenced here) and
// never grants or removes access: it writes only commerce.payment_reconciliation_cases and
// commerce.payment_events. Every change is written to commerce.payment_events with the actor,
// previous status, new status, reason and reference (timestamp = event created_at).
//
// Timestamps: "callback received" is the case created_at (server clock when the verified
// callback was settled). PayU's verify_payment response is unsigned and carries no documented
// completion timestamp, so no gateway-supplied time is used to decide anything here.
// ==============================================================================
import { getCommerceDb } from '@/lib/commerce/db';
import { AuthDb } from '@/lib/auth/database';
import { readCoursesFromDb } from '@/lib/db/courses';

export type ReconciliationStatus = 'OPEN' | 'REFUND_INITIATED' | 'REFUNDED' | 'CLOSED';
export const RECONCILIATION_STATUSES: ReconciliationStatus[] = ['OPEN', 'REFUND_INITIATED', 'REFUNDED', 'CLOSED'];
export const RECONCILIATION_CASE_TYPES = [
  'LATE_PAYMENT_EXPIRED_ORDER',
  'LATE_PAYMENT_CANCELLED_ORDER',
  'LATE_PAYMENT_COURSE_ARCHIVED',
  'DUPLICATE_PAYMENT_EXISTING_ACCESS',
] as const;
const TRANSITIONS: Record<ReconciliationStatus, ReconciliationStatus[]> = {
  OPEN: ['REFUND_INITIATED', 'REFUNDED', 'CLOSED'],
  REFUND_INITIATED: ['REFUNDED', 'CLOSED'],
  REFUNDED: [],
  CLOSED: [],
};
const REFERENCE_RE = /^[A-Za-z0-9._:/-]{3,100}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTE_MIN = 10;
const NOTE_MAX = 2000;
// Only these payload keys of commerce.payment_events are ever returned to the browser. Raw
// gateway payloads, hashes, keys, salts and card / bank details are never exposed.
const SAFE_EVENT_KEYS = [
  'caseId', 'caseType', 'lateReason', 'previousStatus', 'reason', 'from', 'to', 'note', 'reference',
  'actorId', 'orderStatus', 'studentHadAccess', 'disposition', 'statusCode',
];

export const isSuperAdmin = (adminRole: string | null | undefined) => adminRole === 'SUPER_ADMIN';

function courseTitles(): Map<string, string> {
  const m = new Map<string, string>();
  try { for (const c of readCoursesFromDb()) m.set(String(c.id), c.title); } catch {}
  return m;
}
function userSummary(id: number, cache: Map<number, { name: string | null; email: string | null }>) {
  if (!cache.has(id)) {
    let v = { name: null as string | null, email: null as string | null };
    try { const u = AuthDb.findUserById(id); if (u) v = { name: u.fullName || null, email: u.email || null }; } catch {}
    cache.set(id, v);
  }
  return cache.get(id)!;
}

function toCaseDto(r: any, titles: Map<string, string>, users: Map<number, { name: string | null; email: string | null }>) {
  const u = userSummary(Number(r.user_id), users);
  const resolver = r.resolved_by != null ? userSummary(Number(r.resolved_by), users) : null;
  return {
    id: r.id,
    caseType: r.case_type,
    status: r.status,
    reason: r.reason,
    student: { id: Number(r.user_id), name: u.name || r.billing_full_name || null, email: u.email || r.billing_email || null },
    course: { id: String(r.course_id), title: titles.get(String(r.course_id)) || `Course #${r.course_id}` },
    orderId: r.order_id,
    orderNumber: r.order_number,
    orderStatus: r.order_status,
    paymentState: r.payment_state,
    gatewayPaymentId: r.gateway_payment_id,
    merchantTxnId: r.merchant_txn_id || null,
    verifiedAmount: Number(r.amount),
    orderExpiresAt: r.expires_at || null,
    callbackReceivedAt: r.created_at,
    updatedAt: r.updated_at,
    resolvedAt: r.resolved_at || null,
    resolvedBy: r.resolved_by != null ? { id: Number(r.resolved_by), name: resolver?.name || null } : null,
    resolutionReference: r.resolution_reference || null,
    resolutionNote: r.resolution_note || null,
    hasExistingAccess: !!r.existing_enrollment_id,
  };
}

const CASE_SELECT = `
  SELECT c.id, c.case_type, c.status, c.order_id, c.payment_id, c.gateway_payment_id, c.user_id, c.course_id,
         c.amount, c.reason, c.existing_enrollment_id, c.created_at, c.updated_at, c.resolved_at, c.resolved_by,
         c.resolution_reference, c.resolution_note,
         o.order_number, o.status AS order_status, o.expires_at, o.billing_full_name, o.billing_email,
         p.settlement_status AS payment_state, pa.merchant_txn_id
    FROM commerce.payment_reconciliation_cases c
    JOIN commerce.orders o ON o.id = c.order_id
    JOIN commerce.payments p ON p.id = c.payment_id
    LEFT JOIN commerce.payment_attempts pa ON pa.id = c.payment_attempt_id`;

export async function listReconciliationCases(opts: { status?: string; caseType?: string; search?: string; page?: number; pageSize?: number } = {}) {
  const db = await getCommerceDb();
  const pageSize = Math.min(Math.max(Math.floor(Number(opts.pageSize)) || 25, 1), 100);
  const page = Math.min(Math.max(Math.floor(Number(opts.page)) || 1, 1), 100000);
  const status = opts.status && (RECONCILIATION_STATUSES as string[]).includes(opts.status) ? opts.status : null;
  const caseType = opts.caseType && (RECONCILIATION_CASE_TYPES as readonly string[]).includes(opts.caseType) ? opts.caseType : null;
  const rawSearch = typeof opts.search === 'string' ? opts.search.trim().slice(0, 100) : '';
  const search = rawSearch ? `%${rawSearch.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
  const where = `
    WHERE ($1::text IS NULL OR c.status = $1)
      AND ($2::text IS NULL OR c.case_type = $2)
      AND ($3::text IS NULL OR o.order_number ILIKE $3 OR c.gateway_payment_id ILIKE $3 OR pa.merchant_txn_id ILIKE $3
           OR o.billing_full_name ILIKE $3 OR o.billing_email ILIKE $3 OR c.course_id ILIKE $3 OR c.user_id::text = $4)`;
  const params = [status, caseType, search, rawSearch];
  const rows = (await db.query(`${CASE_SELECT} ${where} ORDER BY c.created_at DESC, c.id LIMIT $5 OFFSET $6;`, [...params, pageSize, (page - 1) * pageSize])).rows;
  const total = Number((await db.query(
    `SELECT COUNT(*)::int AS n FROM commerce.payment_reconciliation_cases c
       JOIN commerce.orders o ON o.id = c.order_id
       LEFT JOIN commerce.payment_attempts pa ON pa.id = c.payment_attempt_id ${where};`, params
  )).rows[0]?.n || 0);
  const counts: Record<string, number> = { OPEN: 0, REFUND_INITIATED: 0, REFUNDED: 0, CLOSED: 0 };
  for (const r of (await db.query(`SELECT status, COUNT(*)::int AS n FROM commerce.payment_reconciliation_cases GROUP BY status;`)).rows) counts[r.status] = Number(r.n);
  const titles = courseTitles();
  const users = new Map();
  return { data: rows.map((r: any) => toCaseDto(r, titles, users)), page, pageSize, total, counts };
}

function safePayload(payload: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!payload || typeof payload !== 'object') return out;
  for (const k of SAFE_EVENT_KEYS) {
    const v = payload[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 2000);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

export async function getReconciliationCase(caseId: unknown) {
  if (typeof caseId !== 'string' || !UUID_RE.test(caseId)) return { ok: false as const, status: 400, code: 'INVALID_CASE_ID', error: 'A valid caseId is required.' };
  const db = await getCommerceDb();
  const row = (await db.query(`${CASE_SELECT} WHERE c.id = $1;`, [caseId])).rows[0];
  if (!row) return { ok: false as const, status: 404, code: 'CASE_NOT_FOUND', error: 'Reconciliation case not found.' };
  const titles = courseTitles();
  const users = new Map();
  const events = (await db.query(
    `SELECT id, event_type, severity, source, payload, created_at FROM commerce.payment_events
      WHERE order_id = $1 OR payment_id = $2 OR payload->>'caseId' = $3
      ORDER BY created_at ASC, id ASC LIMIT 200;`,
    [row.order_id, row.payment_id, caseId]
  )).rows;
  const history = events.map((e: any) => {
    const p = safePayload(e.payload);
    const actorId = typeof p.actorId === 'number' ? p.actorId : null;
    return {
      id: e.id, eventType: e.event_type, severity: e.severity, source: e.source, at: e.created_at, details: p,
      actor: actorId != null ? { id: actorId, name: userSummary(actorId, users).name } : null,
    };
  });
  return { ok: true as const, case: toCaseDto(row, titles, users), history };
}

export type ReconciliationResult =
  | { ok: true; duplicate: boolean; case: any; previousStatus: ReconciliationStatus }
  | { ok: false; status: number; code: string; error: string };

/**
 * Super Admin only. Moves a case along OPEN -> REFUND_INITIATED -> REFUNDED, or to CLOSED
 * (resolved without refund). Validated, transactional (row lock), idempotent: repeating the
 * same transition with the same reference is a no-op and writes no second audit event.
 * Never issues a refund and never changes orders, payments or enrolments.
 */
export async function updateReconciliationStatus(
  actor: { id: number; adminRole: string | null },
  input: { caseId?: unknown; status?: unknown; note?: unknown; reference?: unknown }
): Promise<ReconciliationResult> {
  if (!isSuperAdmin(actor.adminRole)) return { ok: false, status: 403, code: 'SUPER_ADMIN_REQUIRED', error: 'Only a Super Admin can change a reconciliation case.' };
  if (!Number.isInteger(actor.id) || actor.id <= 0) return { ok: false, status: 403, code: 'SUPER_ADMIN_REQUIRED', error: 'Unknown actor.' };
  const caseId = typeof input.caseId === 'string' ? input.caseId : '';
  const target = (typeof input.status === 'string' ? input.status : '') as ReconciliationStatus;
  const note = typeof input.note === 'string' ? input.note.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : '';
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  if (!UUID_RE.test(caseId)) return { ok: false, status: 400, code: 'INVALID_CASE_ID', error: 'caseId is required.' };
  if (!(RECONCILIATION_STATUSES as string[]).includes(target) || target === 'OPEN') return { ok: false, status: 400, code: 'INVALID_STATUS', error: 'status must be REFUND_INITIATED, REFUNDED or CLOSED.' };
  if (note.length < NOTE_MIN) return { ok: false, status: 400, code: 'NOTE_REQUIRED', error: `A reason of at least ${NOTE_MIN} characters is required.` };
  if (note.length > NOTE_MAX) return { ok: false, status: 400, code: 'NOTE_TOO_LONG', error: `The reason must be at most ${NOTE_MAX} characters.` };
  if ((target === 'REFUND_INITIATED' || target === 'REFUNDED') && !REFERENCE_RE.test(reference)) {
    return { ok: false, status: 400, code: 'REFERENCE_REQUIRED', error: 'A PayU refund reference (3-100 letters, digits or ._:/-) is required.' };
  }
  if (target === 'CLOSED' && reference && !REFERENCE_RE.test(reference)) {
    return { ok: false, status: 400, code: 'INVALID_REFERENCE', error: 'The reference may contain only 3-100 letters, digits or ._:/-.' };
  }

  const db = await getCommerceDb();
  return await db.transaction(async (tx) => {
    const current = (await tx.query(`SELECT * FROM commerce.payment_reconciliation_cases WHERE id = $1 FOR UPDATE;`, [caseId])).rows[0];
    if (!current) return { ok: false, status: 404, code: 'CASE_NOT_FOUND', error: 'Reconciliation case not found.' } as ReconciliationResult;
    if (current.status === target && (current.resolution_reference || '') === reference) {
      return { ok: true, duplicate: true, case: current, previousStatus: current.status } as ReconciliationResult;
    }
    if (!TRANSITIONS[current.status as ReconciliationStatus]?.includes(target)) {
      return { ok: false, status: 409, code: 'INVALID_TRANSITION', error: `A case in ${current.status} cannot move to ${target}.` } as ReconciliationResult;
    }
    const updated = (await tx.query(
      `UPDATE commerce.payment_reconciliation_cases
          SET status = $2, resolution_note = $3, resolution_reference = NULLIF($4, ''), resolved_by = $5,
              resolved_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND status = $6 RETURNING *;`,
      [caseId, target, note, reference, actor.id, current.status]
    )).rows[0];
    if (!updated) throw new Error('reconciliation case changed concurrently');
    await tx.query(
      `INSERT INTO commerce.payment_events (order_id, payment_id, event_type, severity, source, payload, created_at)
       VALUES ($1, $2, 'RECONCILIATION_STATUS_CHANGED', 'INFO', 'ADMIN', $3, NOW());`,
      [current.order_id, current.payment_id, JSON.stringify({ caseId, from: current.status, to: target, note, reference: reference || null, actorId: actor.id })]
    );
    return { ok: true, duplicate: false, case: updated, previousStatus: current.status } as ReconciliationResult;
  });
}
