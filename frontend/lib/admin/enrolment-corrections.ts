// ==============================================================================
// 10Q CHALLENGE — enrolment corrections (agreed business rules only)
//
//   * Verified settled payment for the student + course = entitled (settlement pipeline).
//   * Verified successful PayU transaction with matching evidence = entitled (pipeline).
//   * Pending / failed / reversed payment = no new entitlement (pipeline never settles them).
//   * Unverified historical enrolment = quarantined for review; NO automatic new entitlement
//     and existing access is PRESERVED until investigated (review is read-only + notes).
//   * Complimentary access: Super Admin only, mandatory reason, immutable record.
//   * Full CONFIRMED refund = revoke access after verification of the refund totals.
//   * Confirmed chargeback = suspend access pending investigation.
//   * Pending refund request = preserve access. Partial refund = preserve access.
//   * Students are notified of suspension / revocation (reason, effective date, support route).
//   * Owner-approved 2026-12-04:
//       - chargeback resolved in favour of 10Q -> Super Admin may reinstate after verification
//         (SUSPENDED -> ACTIVE; gateway resolution reference required; student notified);
//       - chargeback lost (funds returned to the student) -> Super Admin revokes
//         (SUSPENDED -> REVOKED; resolution reference required; student notified);
//       - unresolved chargebacks keep access suspended; a new purchase never lifts it;
//       - a new verified purchase after revocation creates a NEW enrolment (settlement,
//         migration 08). A revoked enrolment is never reactivated by any action here.
//
// Every correction: Super Admin only (route + service), mandatory reason, idempotency key
// (duplicates return the original result), row lock on the enrolment, an append-only ledger
// row (commerce.enrollment_corrections) and a detailed admin audit row.
// Reinstatement exists ONLY for chargeback suspensions won by 10Q. Revoked enrolments are never
// reinstated (a new purchase creates a new enrolment instead).
// ==============================================================================
import { parseProductKey, productDisplayTitle, testSeriesCatalogueEntry } from '../commerce/products';
import crypto from 'crypto';
import { getCommerceDb } from '@/lib/commerce/db';
import { AuthDb } from '@/lib/auth/database';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readPlatformSettings } from '@/lib/db/settings';
import { sendEmail, publicAppUrl } from '@/lib/email/mailer';
import { resolveStudentUuid } from '@/lib/identity/student-uuid';

export type CorrectionAction = 'COMPLIMENTARY_GRANT' | 'REVOKE_FULL_REFUND' | 'SUSPEND_CHARGEBACK' | 'REVIEW_NOTE' | 'REINSTATE_CHARGEBACK_WON' | 'REVOKE_CHARGEBACK_LOST' | 'TEST_ENROLMENT_GRANT' | 'TEST_ENROLMENT_REVOKE';
export interface Actor { id: number; email: string | null; adminRole: string | null }
export type CorrectionResult =
  | { ok: true; status: number; duplicate: boolean; correction: any; notice?: any }
  | { ok: false; status: number; error: string; code: string };

const ACCESS_GRANTED = ['ACTIVE', 'PROVISIONED'];
const money = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
const fail = (status: number, code: string, error: string): CorrectionResult => ({ ok: false, status, code, error });

function validateCommon(actor: Actor, reason: unknown, key: unknown): CorrectionResult | null {
  if (actor.adminRole !== 'SUPER_ADMIN') return fail(403, 'SUPER_ADMIN_ONLY', 'Only a Super Admin can make enrolment corrections.');
  const r = String(reason ?? '').trim();
  if (r.length < 10 || r.length > 1000) return fail(400, 'REASON_REQUIRED', 'A reason of 10–1000 characters is required.');
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(key)) return fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A unique idempotency key (16–100 characters) is required.');
  return null;
}

const fingerprint = (parts: unknown[]) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

async function findExisting(db: any, key: string, fp: string): Promise<CorrectionResult | null> {
  const prev = (await db.query('SELECT * FROM commerce.enrollment_corrections WHERE idempotency_key = $1', [key])).rows[0];
  if (!prev) return null;
  if (prev.request_fingerprint !== fp) return fail(409, 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used for a different request.');
  const notice = (await db.query('SELECT * FROM commerce.student_access_notices WHERE correction_id = $1', [prev.id])).rows[0];
  return { ok: true, status: 200, duplicate: true, correction: prev, notice };
}

function supportRoute(): string {
  let email = '';
  try { email = String(readPlatformSettings().supportEmail || '').trim(); } catch {}
  return `${email ? `E-mail ${email} or ` : ''}use the contact form at ${publicAppUrl()}/contact`;
}

/** Orders that paid for an enrolment: its own order plus linked repeat purchases. */
async function enrolmentOrderIds(db: any, enrolment: any): Promise<string[]> {
  const ids = new Set<string>();
  if (enrolment.order_id) ids.add(String(enrolment.order_id));
  const linked = (await db.query('SELECT order_id FROM commerce.enrollment_payment_orders WHERE enrollment_id = $1', [enrolment.id])).rows;
  for (const l of linked) if (l.order_id) ids.add(String(l.order_id));
  return [...ids];
}

async function insertCorrection(db: any, c: {
  key: string; fp: string; action: CorrectionAction; enrollmentId: string | null; orderId: string | null; userId: number; courseId: string;
  prev: string | null; next: string | null; reason: string; evidence: any; actor: Actor;
}) {
  return (await db.query(
    `INSERT INTO commerce.enrollment_corrections
       (idempotency_key, action, enrollment_id, order_id, user_id, course_id, previous_access_state, new_access_state, reason, evidence, request_fingerprint, actor_admin_id, actor_admin_role)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [c.key, c.action, c.enrollmentId, c.orderId, c.userId, c.courseId, c.prev, c.next, c.reason, JSON.stringify(c.evidence), c.fp, c.actor.id, c.actor.adminRole]
  )).rows[0];
}

export async function deliverNotice(notice: any): Promise<any> {
  const db = await getCommerceDb();
  const user = AuthDb.getDb().prepare('SELECT fullName, email FROM users WHERE id = ?').get(Number(notice.user_id)) as any;
  const title = productDisplayTitle(notice.course_id, (id) => (readCoursesFromDb() as any[]).find((c) => String(c.id) === id)?.title);
  if (!user) return notice;
  const verb = notice.notice_type === 'REVOKED' ? 'revoked' : notice.notice_type === 'REINSTATED' ? 'reinstated' : 'suspended';
  const result = await sendEmail({
    to: user.email,
    subject: `Your access to ${title} has been ${verb}`,
    text: `Hello ${user.fullName},\n\nYour access to "${title}" has been ${verb}.\n\nReason: ${notice.reason}\nEffective: ${new Date(notice.effective_at).toUTCString()}\n\nNeed help? ${notice.support_route}\n`,
  });
  const status = result.ok ? 'SENT' : /not configured|not set|only available/i.test(result.error) ? 'NOT_CONFIGURED' : 'FAILED';
  return (await db.query(
    `UPDATE commerce.student_access_notices SET email_status = $1, email_error = $2, email_attempts = email_attempts + 1, last_email_attempt_at = NOW() WHERE id = $3 RETURNING *`,
    [status, result.ok ? null : result.error, notice.id]
  )).rows[0];
}

/** Run a correction in one transaction; a concurrent duplicate key resolves to the stored result. */
async function runCorrection(key: string, fp: string, work: (tx: any) => Promise<CorrectionResult>): Promise<CorrectionResult> {
  const db = await getCommerceDb();
  const existing = await findExisting(db, key, fp);
  if (existing) return existing;
  try {
    const result = await db.transaction(async (tx: any) => work(tx));
    if (result.ok && result.notice) result.notice = await deliverNotice(result.notice);
    return result;
  } catch (err: any) {
    if (String(err?.code) === '23505' || /duplicate key|unique/i.test(String(err?.message))) {
      const again = await findExisting(db, key, fp);
      if (again) return again;
    }
    throw err;
  }
}

export async function grantComplimentary(actor: Actor, input: { userId: unknown; courseId: unknown; reason: unknown; idempotencyKey: unknown }): Promise<CorrectionResult> {
  const bad = validateCommon(actor, input.reason, input.idempotencyKey);
  if (bad) return bad;
  const userId = Number(input.userId);
  const courseId = String(input.courseId ?? '').trim();
  const reason = String(input.reason).trim();
  const key = String(input.idempotencyKey);
  const fp = fingerprint(['COMPLIMENTARY_GRANT', userId, courseId, reason]);
  if (!Number.isInteger(userId) || userId <= 0) return fail(400, 'INVALID_STUDENT', 'A valid student is required.');
  const student = AuthDb.getDb().prepare('SELECT id, role FROM users WHERE id = ?').get(userId) as any;
  if (!student || student.role !== 'STUDENT') return fail(404, 'STUDENT_NOT_FOUND', 'Student account not found.');
  // Product keys: a Course Master id, or "TS:<paperId>" for a paid test series (same entitlement rules).
  const parsedKey = parseProductKey(courseId);
  const course = parsedKey?.type === 'TEST_SERIES'
    ? testSeriesCatalogueEntry(parsedKey.id)
    : (readCoursesFromDb() as any[]).find((c) => String(c.id) === courseId);
  if (!course) return fail(404, 'COURSE_NOT_FOUND', 'Course not found.');
  // Test series: any series that is not Archived may be granted individually (hidden, course-linked or
  // not yet on sale); courses keep the original rule (active, not archived).
  if (parsedKey?.type === 'TEST_SERIES' ? !course.grantable : (course.isActive === false || String(course.status || '').toLowerCase() === 'archived')) {
    return fail(409, 'COURSE_NOT_ACTIVE', parsedKey?.type === 'TEST_SERIES' ? 'Complimentary access cannot be granted to an archived test series.' : 'Complimentary access cannot be granted to an inactive or archived course.');
  }

  return runCorrection(key, fp, async (tx) => {
    const existing = (await tx.query("SELECT id, access_state, enrollment_source FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2 ORDER BY (access_state <> 'REVOKED') DESC, enrolled_at DESC FOR UPDATE", [userId, courseId])).rows[0];
    if (existing) {
      return fail(409, 'ENROLMENT_EXISTS', `This student already has an enrolment record for this course (${existing.enrollment_source}, ${existing.access_state}). A complimentary grant cannot overwrite it.`);
    }
    const enrolment = (await tx.query(
      `INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata, student_uuid)
       VALUES (NULL, $1, $2, 'NOT_APPLICABLE', 'COMPLIMENTARY_GRANT', 'ACTIVE', $3, $4) RETURNING *`,
      [userId, courseId, JSON.stringify({ grantedByAdminId: actor.id, idempotencyKey: key }), resolveStudentUuid(userId)]
    )).rows[0];
    const correction = await insertCorrection(tx, { key, fp, action: 'COMPLIMENTARY_GRANT', enrollmentId: enrolment.id, orderId: null, userId, courseId, prev: null, next: 'ACTIVE', reason, evidence: { courseTitle: course.title }, actor });
    return { ok: true, status: 201, duplicate: false, correction };
  });
}

// ------------------------------------------------------------------------------
// Owner Test Enrollment (owner-approved 2026-12-12)
//   * Super Admin only, mandatory reason, idempotency key, append-only correction row + audit row.
//   * Source OWNER_TEST, settlement NOT_APPLICABLE, no order: no payment, invoice, revenue or
//     reconciliation record is created or changed.
//   * Unlike a complimentary grant it may target an INACTIVE (unpublished) course so the owner can
//     review content before sales open. Archived courses and test series are refused.
//   * Revocation only ever applies to OWNER_TEST enrolments and sends no student notice.
// ------------------------------------------------------------------------------
export const TEST_ENROLMENT_SOURCE = 'OWNER_TEST';

export async function grantTestEnrolment(actor: Actor, input: { userId: unknown; courseId: unknown; reason: unknown; idempotencyKey: unknown }): Promise<CorrectionResult> {
  const bad = validateCommon(actor, input.reason, input.idempotencyKey);
  if (bad) return bad;
  const userId = Number(input.userId);
  const courseId = String(input.courseId ?? '').trim();
  const reason = String(input.reason).trim();
  const key = String(input.idempotencyKey);
  const fp = fingerprint(['TEST_ENROLMENT_GRANT', userId, courseId, reason]);
  if (!Number.isInteger(userId) || userId <= 0) return fail(400, 'INVALID_STUDENT', 'A valid test student account is required.');
  const student = AuthDb.getDb().prepare('SELECT id, role, isActive FROM users WHERE id = ?').get(userId) as any;
  if (!student || student.role !== 'STUDENT') return fail(404, 'STUDENT_NOT_FOUND', 'Test enrolments can only be given to a student account.');
  if (!Number(student.isActive)) return fail(409, 'STUDENT_INACTIVE', 'This student account is deactivated.');
  const parsedKey = parseProductKey(courseId);
  const course = parsedKey?.type === 'TEST_SERIES'
    ? testSeriesCatalogueEntry(parsedKey.id)
    : (readCoursesFromDb() as any[]).find((c) => String(c.id) === courseId);
  if (!course) return fail(404, 'COURSE_NOT_FOUND', 'Course not found.');
  const archived = parsedKey?.type === 'TEST_SERIES'
    ? !course.grantable
    : (String(course.status || '').toLowerCase() === 'archived' || !!course.archivedAt);
  if (archived) return fail(409, 'COURSE_ARCHIVED', 'Test access cannot be given to an archived course or test series.');

  return runCorrection(key, fp, async (tx) => {
    const existing = (await tx.query("SELECT id, access_state, enrollment_source FROM commerce.enrollments WHERE user_id = $1 AND course_id = $2 AND access_state <> 'REVOKED' ORDER BY enrolled_at DESC FOR UPDATE", [userId, courseId])).rows[0];
    if (existing) {
      return fail(409, 'ENROLMENT_EXISTS', `This account already has access to this course (${existing.enrollment_source}, ${existing.access_state}). A test enrolment cannot overwrite it.`);
    }
    const enrolment = (await tx.query(
      `INSERT INTO commerce.enrollments (order_id, user_id, course_id, settlement_status, enrollment_source, access_state, provenance_metadata, student_uuid)
       VALUES (NULL, $1, $2, 'NOT_APPLICABLE', 'OWNER_TEST', 'ACTIVE', $3, $4) RETURNING *`,
      [userId, courseId, JSON.stringify({ testEnrolment: true, grantedByAdminId: actor.id, idempotencyKey: key }), resolveStudentUuid(userId)]
    )).rows[0];
    const correction = await insertCorrection(tx, { key, fp, action: 'TEST_ENROLMENT_GRANT', enrollmentId: enrolment.id, orderId: null, userId, courseId, prev: null, next: 'ACTIVE', reason, evidence: { courseTitle: course.title, testEnrolment: true }, actor });
    return { ok: true, status: 201, duplicate: false, correction };
  });
}

export async function revokeTestEnrolment(actor: Actor, input: { enrollmentId: unknown; reason: unknown; idempotencyKey: unknown }): Promise<CorrectionResult> {
  const bad = validateCommon(actor, input.reason, input.idempotencyKey);
  if (bad) return bad;
  const enrollmentId = String(input.enrollmentId ?? '');
  if (!UUID_RE.test(enrollmentId)) return fail(400, 'INVALID_ENROLMENT', 'A valid enrolment id is required.');
  const reason = String(input.reason).trim();
  const key = String(input.idempotencyKey);
  const fp = fingerprint(['TEST_ENROLMENT_REVOKE', enrollmentId, reason]);
  return runCorrection(key, fp, async (tx) => {
    const e = await loadEnrolmentForUpdate(tx, enrollmentId);
    if (!e) return fail(404, 'ENROLMENT_NOT_FOUND', 'Enrolment not found.');
    if (e.enrollment_source !== 'OWNER_TEST') return fail(409, 'NOT_TEST_ENROLMENT', 'Only test enrolments can be revoked here. Real enrolments follow the refund and chargeback rules.');
    if (e.access_state === 'REVOKED') return fail(409, 'ALREADY_REVOKED', 'This test access is already revoked.');
    await tx.query(`UPDATE commerce.enrollments SET access_state = 'REVOKED' WHERE id = $1`, [e.id]);
    const correction = await insertCorrection(tx, { key, fp, action: 'TEST_ENROLMENT_REVOKE', enrollmentId: e.id, orderId: null, userId: Number(e.user_id), courseId: String(e.course_id), prev: e.access_state, next: 'REVOKED', reason, evidence: { testEnrolment: true }, actor });
    return { ok: true, status: 200, duplicate: false, correction };
  });
}

async function loadEnrolmentForUpdate(tx: any, enrollmentId: string) {
  return (await tx.query('SELECT * FROM commerce.enrollments WHERE id = $1 FOR UPDATE', [enrollmentId])).rows[0];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function revokeAfterFullRefund(actor: Actor, input: { enrollmentId: unknown; reason: unknown; idempotencyKey: unknown }): Promise<CorrectionResult> {
  const bad = validateCommon(actor, input.reason, input.idempotencyKey);
  if (bad) return bad;
  const enrollmentId = String(input.enrollmentId ?? '');
  if (!UUID_RE.test(enrollmentId)) return fail(400, 'INVALID_ENROLMENT', 'A valid enrolment ID is required.');
  const reason = String(input.reason).trim();
  const key = String(input.idempotencyKey);
  const fp = fingerprint(['REVOKE_FULL_REFUND', enrollmentId, reason]);
  return runCorrection(key, fp, async (tx) => {
    const e = await loadEnrolmentForUpdate(tx, enrollmentId);
    if (!e) return fail(404, 'ENROLMENT_NOT_FOUND', 'Enrolment not found.');
    if (e.access_state === 'REVOKED') return fail(409, 'ALREADY_REVOKED', 'Access is already revoked.');
    const orderIds = await enrolmentOrderIds(tx, e);
    if (orderIds.length === 0) return fail(409, 'NO_PAYMENT', 'This enrolment has no paid order; a refund revocation does not apply.');
    const settled = money((await tx.query(`SELECT COALESCE(SUM(amount),0) s FROM commerce.payments WHERE order_id = ANY($1::uuid[]) AND settlement_status = 'SETTLED'`, [orderIds])).rows[0].s);
    const refunds = (await tx.query(`SELECT status, COALESCE(SUM(amount),0) s, COUNT(*)::int c FROM commerce.refunds WHERE order_id = ANY($1::uuid[]) GROUP BY status`, [orderIds])).rows;
    const confirmed = money(refunds.filter((r: any) => r.status === 'CONFIRMED').reduce((s: number, r: any) => s + Number(r.s), 0));
    const pending = refunds.filter((r: any) => r.status === 'REQUESTED' || r.status === 'PROCESSING').reduce((s: number, r: any) => s + Number(r.c), 0);
    const evidence = { orderIds, settledAmount: settled, confirmedRefundAmount: confirmed, pendingRefundRequests: pending };
    if (settled <= 0) return fail(409, 'NO_SETTLED_PAYMENT', 'No settled payment was found for this enrolment.');
    if (confirmed >= settled) {
      await tx.query(`UPDATE commerce.enrollments SET access_state = 'REVOKED' WHERE id = $1`, [e.id]);
      const correction = await insertCorrection(tx, { key, fp, action: 'REVOKE_FULL_REFUND', enrollmentId: e.id, orderId: e.order_id, userId: Number(e.user_id), courseId: String(e.course_id), prev: e.access_state, next: 'REVOKED', reason, evidence, actor });
      const notice = (await tx.query(
        `INSERT INTO commerce.student_access_notices (correction_id, user_id, course_id, notice_type, reason, effective_at, support_route, student_uuid) VALUES ($1,$2,$3,'REVOKED',$4,$5,$6,$7) RETURNING *`,
        [correction.id, e.user_id, e.course_id, reason, correction.effective_at, supportRoute(), e.student_uuid ?? null]
      )).rows[0];
      return { ok: true, status: 200, duplicate: false, correction, notice };
    }
    if (pending > 0) return fail(409, 'REFUND_PENDING', `A refund request is still pending (${pending}). Access is preserved until the refund is confirmed in full.`);
    if (confirmed > 0) return fail(409, 'PARTIAL_REFUND', `Only ₹${confirmed} of ₹${settled} has been refunded. Access is preserved for partial refunds.`);
    return fail(409, 'NO_CONFIRMED_REFUND', 'There is no confirmed refund for this enrolment.');
  });
}

/**
 * R7 — automatic revocation on a confirmed FULL refund (Rule 4, owner-approved 2026-12-04).
 * Runs INSIDE the refund transaction (the caller's `tx`), so the refund, the order status and the
 * revocation commit or roll back together. Applies exactly the rule of revokeAfterFullRefund():
 * every enrolment paid for by this order (own order or linked repeat purchase) is revoked only when
 * the CONFIRMED refunds across ALL of that enrolment's orders cover its settled payments.
 * Partial refunds and pending refund requests never revoke. Each revocation writes an audit row in
 * commerce.enrollment_corrections (deterministic idempotency key per refund + enrolment) and a
 * student notice; notices are returned so the caller can deliver them after COMMIT.
 */
export async function revokeEnrolmentsForRefundedOrder(
  tx: any,
  input: { orderId: string; refundId: string; refundReference: string; actorAdminId: number; actorAdminRole: string | null }
): Promise<{ revoked: string[]; notices: any[] }> {
  const rows = (await tx.query(
    `SELECT e.* FROM commerce.enrollments e
      WHERE (e.order_id = $1 OR e.id IN (SELECT enrollment_id FROM commerce.enrollment_payment_orders WHERE order_id = $1))
        AND e.access_state <> 'REVOKED'
      ORDER BY e.enrolled_at FOR UPDATE`,
    [input.orderId]
  )).rows;
  const revoked: string[] = [];
  const notices: any[] = [];
  for (const e of rows) {
    const orderIds = await enrolmentOrderIds(tx, e);
    const settled = money((await tx.query(`SELECT COALESCE(SUM(amount),0) s FROM commerce.payments WHERE order_id = ANY($1::uuid[]) AND settlement_status = 'SETTLED'`, [orderIds])).rows[0].s);
    const confirmed = money((await tx.query(`SELECT COALESCE(SUM(amount),0) s FROM commerce.refunds WHERE order_id = ANY($1::uuid[]) AND status = 'CONFIRMED'`, [orderIds])).rows[0].s);
    if (settled <= 0 || confirmed < settled) continue;
    const reason = `Automatic revocation: full refund ${input.refundReference} confirmed.`;
    const key = `auto-refund-${input.refundId}-${e.id}`.slice(0, 100);
    const fp = fingerprint(['REVOKE_FULL_REFUND', 'AUTO', input.refundId, e.id]);
    await tx.query(`UPDATE commerce.enrollments SET access_state = 'REVOKED' WHERE id = $1`, [e.id]);
    const correction = await insertCorrection(tx, {
      key, fp, action: 'REVOKE_FULL_REFUND', enrollmentId: e.id, orderId: e.order_id, userId: Number(e.user_id), courseId: String(e.course_id),
      prev: e.access_state, next: 'REVOKED', reason,
      evidence: { automatic: true, trigger: 'REFUND_CONFIRMED', refundId: input.refundId, refundReference: input.refundReference, orderIds, settledAmount: settled, confirmedRefundAmount: confirmed },
      actor: { id: input.actorAdminId, email: null, adminRole: input.actorAdminRole || 'UNKNOWN' },
    });
    notices.push((await tx.query(
      `INSERT INTO commerce.student_access_notices (correction_id, user_id, course_id, notice_type, reason, effective_at, support_route, student_uuid) VALUES ($1,$2,$3,'REVOKED',$4,$5,$6,$7) RETURNING *`,
      [correction.id, e.user_id, e.course_id, reason, correction.effective_at, supportRoute(), e.student_uuid ?? null]
    )).rows[0]);
    revoked.push(String(e.id));
  }
  return { revoked, notices };
}

export async function suspendForChargeback(actor: Actor, input: { enrollmentId: unknown; reason: unknown; chargebackReference: unknown; idempotencyKey: unknown }): Promise<CorrectionResult> {
  const bad = validateCommon(actor, input.reason, input.idempotencyKey);
  if (bad) return bad;
  const enrollmentId = String(input.enrollmentId ?? '');
  if (!UUID_RE.test(enrollmentId)) return fail(400, 'INVALID_ENROLMENT', 'A valid enrolment ID is required.');
  const ref = String(input.chargebackReference ?? '').trim();
  if (!/^[A-Za-z0-9._:/-]{3,100}$/.test(ref)) return fail(400, 'CHARGEBACK_REFERENCE_REQUIRED', 'The confirmed chargeback reference (3–100 characters) is required.');
  const reason = String(input.reason).trim();
  const key = String(input.idempotencyKey);
  const fp = fingerprint(['SUSPEND_CHARGEBACK', enrollmentId, reason, ref]);
  return runCorrection(key, fp, async (tx) => {
    const e = await loadEnrolmentForUpdate(tx, enrollmentId);
    if (!e) return fail(404, 'ENROLMENT_NOT_FOUND', 'Enrolment not found.');
    if (!ACCESS_GRANTED.includes(e.access_state)) return fail(409, 'NOT_ACTIVE', `Access is ${e.access_state}; only active access can be suspended.`);
    const orderIds = await enrolmentOrderIds(tx, e);
    const settled = orderIds.length ? money((await tx.query(`SELECT COALESCE(SUM(amount),0) s FROM commerce.payments WHERE order_id = ANY($1::uuid[]) AND settlement_status = 'SETTLED'`, [orderIds])).rows[0].s) : 0;
    if (settled <= 0) return fail(409, 'NO_SETTLED_PAYMENT', 'No settled payment was found for this enrolment, so a chargeback does not apply.');
    await tx.query(`UPDATE commerce.enrollments SET access_state = 'SUSPENDED' WHERE id = $1`, [e.id]);
    const correction = await insertCorrection(tx, { key, fp, action: 'SUSPEND_CHARGEBACK', enrollmentId: e.id, orderId: e.order_id, userId: Number(e.user_id), courseId: String(e.course_id), prev: e.access_state, next: 'SUSPENDED', reason, evidence: { chargebackReference: ref, orderIds, settledAmount: settled }, actor });
    const notice = (await tx.query(
      `INSERT INTO commerce.student_access_notices (correction_id, user_id, course_id, notice_type, reason, effective_at, support_route, student_uuid) VALUES ($1,$2,$3,'SUSPENDED',$4,$5,$6,$7) RETURNING *`,
      [correction.id, e.user_id, e.course_id, reason, correction.effective_at, supportRoute(), e.student_uuid ?? null]
    )).rows[0];
    return { ok: true, status: 200, duplicate: false, correction, notice };
  });
}

/**
 * Record the outcome of a chargeback on a SUSPENDED enrolment (approved Rule 3 and C2).
 *   WON  -> verified: the suspension came from a recorded chargeback, the payment is still
 *           settled and not fully refunded -> ACTIVE, notice REINSTATED.
 *   LOST -> funds returned to the student -> REVOKED, notice REVOKED.
 * Super Admin only, mandatory reason, gateway resolution reference, idempotency key, ledger,
 * audit (route) and student notice. Never applies to a REVOKED enrolment.
 */
export async function resolveChargeback(actor: Actor, input: { enrollmentId: unknown; outcome: unknown; reason: unknown; resolutionReference: unknown; idempotencyKey: unknown }): Promise<CorrectionResult> {
  const bad = validateCommon(actor, input.reason, input.idempotencyKey);
  if (bad) return bad;
  const outcome = String(input.outcome ?? '').toUpperCase();
  if (outcome !== 'WON' && outcome !== 'LOST') return fail(400, 'INVALID_OUTCOME', "The chargeback outcome must be 'WON' (resolved in favour of 10Q Challenge) or 'LOST'.");
  const enrollmentId = String(input.enrollmentId ?? '');
  if (!UUID_RE.test(enrollmentId)) return fail(400, 'INVALID_ENROLMENT', 'A valid enrolment ID is required.');
  const ref = String(input.resolutionReference ?? '').trim();
  if (!/^[A-Za-z0-9._:/-]{3,100}$/.test(ref)) return fail(400, 'RESOLUTION_REFERENCE_REQUIRED', 'The gateway chargeback resolution reference (3–100 characters) is required.');
  const reason = String(input.reason).trim();
  const key = String(input.idempotencyKey);
  const action: CorrectionAction = outcome === 'WON' ? 'REINSTATE_CHARGEBACK_WON' : 'REVOKE_CHARGEBACK_LOST';
  const fp = fingerprint([action, enrollmentId, reason, ref]);
  return runCorrection(key, fp, async (tx) => {
    const e = await loadEnrolmentForUpdate(tx, enrollmentId);
    if (!e) return fail(404, 'ENROLMENT_NOT_FOUND', 'Enrolment not found.');
    if (e.access_state !== 'SUSPENDED') return fail(409, 'NOT_SUSPENDED', `Access is ${e.access_state}; only a chargeback suspension can be resolved.`);
    // Verification: the current suspension must come from a recorded chargeback correction.
    const last = (await tx.query(
      `SELECT * FROM commerce.enrollment_corrections WHERE enrollment_id = $1 AND new_access_state IS DISTINCT FROM previous_access_state ORDER BY id DESC LIMIT 1`, [e.id])).rows[0];
    if (!last || last.action !== 'SUSPEND_CHARGEBACK') return fail(409, 'NO_CHARGEBACK_SUSPENSION', 'This suspension has no recorded chargeback, so a chargeback resolution does not apply.');
    const orderIds = await enrolmentOrderIds(tx, e);
    const settled = orderIds.length ? money((await tx.query(`SELECT COALESCE(SUM(amount),0) s FROM commerce.payments WHERE order_id = ANY($1::uuid[]) AND settlement_status = 'SETTLED'`, [orderIds])).rows[0].s) : 0;
    const confirmed = orderIds.length ? money((await tx.query(`SELECT COALESCE(SUM(amount),0) s FROM commerce.refunds WHERE order_id = ANY($1::uuid[]) AND status = 'CONFIRMED'`, [orderIds])).rows[0].s) : 0;
    const evidence = { outcome, resolutionReference: ref, chargebackReference: last.evidence?.chargebackReference ?? null, suspensionCorrectionId: Number(last.id), orderIds, settledAmount: settled, confirmedRefundAmount: confirmed };
    if (outcome === 'WON') {
      if (settled <= 0) return fail(409, 'NO_SETTLED_PAYMENT', 'No settled payment remains for this enrolment; access cannot be reinstated.');
      if (confirmed >= settled) return fail(409, 'FULLY_REFUNDED', 'The payment has been fully refunded; access cannot be reinstated.');
    }
    const next = outcome === 'WON' ? 'ACTIVE' : 'REVOKED';
    await tx.query(`UPDATE commerce.enrollments SET access_state = $2 WHERE id = $1`, [e.id, next]);
    const correction = await insertCorrection(tx, { key, fp, action, enrollmentId: e.id, orderId: e.order_id, userId: Number(e.user_id), courseId: String(e.course_id), prev: e.access_state, next, reason, evidence, actor });
    const notice = (await tx.query(
      `INSERT INTO commerce.student_access_notices (correction_id, user_id, course_id, notice_type, reason, effective_at, support_route, student_uuid) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [correction.id, e.user_id, e.course_id, outcome === 'WON' ? 'REINSTATED' : 'REVOKED', reason, correction.effective_at, supportRoute(), e.student_uuid ?? null]
    )).rows[0];
    return { ok: true, status: 200, duplicate: false, correction, notice };
  });
}

/** Investigation note on a quarantined (or any) enrolment. Never changes access. */
export async function addReviewNote(actor: Actor, input: { enrollmentId: unknown; reason: unknown; idempotencyKey: unknown }): Promise<CorrectionResult> {
  const bad = validateCommon(actor, input.reason, input.idempotencyKey);
  if (bad) return bad;
  const enrollmentId = String(input.enrollmentId ?? '');
  if (!UUID_RE.test(enrollmentId)) return fail(400, 'INVALID_ENROLMENT', 'A valid enrolment ID is required.');
  const reason = String(input.reason).trim();
  const key = String(input.idempotencyKey);
  const fp = fingerprint(['REVIEW_NOTE', enrollmentId, reason]);
  return runCorrection(key, fp, async (tx) => {
    const e = await loadEnrolmentForUpdate(tx, enrollmentId);
    if (!e) return fail(404, 'ENROLMENT_NOT_FOUND', 'Enrolment not found.');
    const evidence = await historicalEvidence(tx, Number(e.user_id), String(e.course_id));
    const correction = await insertCorrection(tx, { key, fp, action: 'REVIEW_NOTE', enrollmentId: e.id, orderId: e.order_id, userId: Number(e.user_id), courseId: String(e.course_id), prev: e.access_state, next: e.access_state, reason, evidence, actor });
    return { ok: true, status: 201, duplicate: false, correction };
  });
}

/** Payment evidence for a student + course (read-only). */
async function historicalEvidence(db: any, userId: number, courseId: string) {
  const settled = (await db.query(
    `SELECT p.id, p.amount, p.gateway_payment_id, o.order_number FROM commerce.payments p JOIN commerce.orders o ON o.id = p.order_id
     WHERE o.user_id = $1 AND o.course_id = $2 AND p.settlement_status = 'SETTLED'`, [userId, courseId])).rows;
  const payuSuccess = (await db.query(
    `SELECT a.merchant_txn_id, a.gateway_payment_id, o.order_number FROM commerce.payment_attempts a JOIN commerce.orders o ON o.id = a.order_id
     WHERE o.user_id = $1 AND o.course_id = $2 AND a.status = 'SUCCESS' AND a.gateway_payment_id IS NOT NULL`, [userId, courseId])).rows;
  const classification = settled.length ? 'VERIFIED_SETTLED_PAYMENT' : payuSuccess.length ? 'VERIFIED_PAYU_SUCCESS' : 'NO_PAYMENT_EVIDENCE';
  return { classification, settledPayments: settled.map((p: any) => ({ orderNumber: p.order_number, amount: money(p.amount), gatewayPaymentId: p.gateway_payment_id })), payuSuccessAttempts: payuSuccess.map((a: any) => ({ orderNumber: a.order_number, merchantTxnId: a.merchant_txn_id, gatewayPaymentId: a.gateway_payment_id })) };
}

/** Quarantine review queue: unverified historical enrolments with evidence. Read-only. */
export async function reviewQueue(opts: { page?: number; pageSize?: number } = {}) {
  const db = await getCommerceDb();
  const pageSize = Math.min(100, Math.max(1, opts.pageSize || 25));
  const page = Math.max(1, opts.page || 1);
  const total = Number((await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollments WHERE settlement_status = 'UNVERIFIED_HISTORICAL'`)).rows[0].c);
  const rows = (await db.query(
    `SELECT id, user_id, course_id, enrollment_source, access_state, enrolled_at FROM commerce.enrollments
     WHERE settlement_status = 'UNVERIFIED_HISTORICAL' ORDER BY enrolled_at ASC LIMIT $1 OFFSET $2`, [pageSize, (page - 1) * pageSize])).rows;
  const titles = new Map((readCoursesFromDb() as any[]).map((c) => [String(c.id), c.title]));
  const users = AuthDb.getDb();
  const data = [];
  for (const r of rows) {
    const u = users.prepare('SELECT fullName, email FROM users WHERE id = ?').get(Number(r.user_id)) as any;
    const notes = Number((await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollment_corrections WHERE enrollment_id = $1 AND action = 'REVIEW_NOTE'`, [r.id])).rows[0].c);
    data.push({
      enrollmentId: r.id, userId: Number(r.user_id), studentName: u?.fullName || null, studentEmail: u?.email || null,
      courseId: String(r.course_id), courseTitle: titles.get(String(r.course_id)) || `Course #${r.course_id}`,
      source: r.enrollment_source, accessState: r.access_state, enrolledAt: r.enrolled_at,
      accessPreserved: ACCESS_GRANTED.includes(r.access_state), reviewNotes: notes,
      evidence: await historicalEvidence(db, Number(r.user_id), String(r.course_id)),
    });
  }
  return { total, page, pageSize, data };
}

export async function listCorrections(opts: { enrollmentId?: string; userId?: number; page?: number; pageSize?: number } = {}) {
  const db = await getCommerceDb();
  const where: string[] = [];
  const params: any[] = [];
  if (opts.enrollmentId && UUID_RE.test(opts.enrollmentId)) { params.push(opts.enrollmentId); where.push(`c.enrollment_id = $${params.length}`); }
  if (opts.userId) { params.push(opts.userId); where.push(`c.user_id = $${params.length}`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const pageSize = Math.min(100, Math.max(1, opts.pageSize || 25));
  const page = Math.max(1, opts.page || 1);
  const total = Number((await db.query(`SELECT COUNT(*)::int c FROM commerce.enrollment_corrections c ${w}`, params)).rows[0].c);
  const rows = (await db.query(
    `SELECT c.*, n.email_status, n.email_error FROM commerce.enrollment_corrections c LEFT JOIN commerce.student_access_notices n ON n.correction_id = c.id ${w}
     ORDER BY c.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, pageSize, (page - 1) * pageSize])).rows;
  return {
    total, page, pageSize,
    data: rows.map((r: any) => ({
      id: Number(r.id), action: r.action, enrollmentId: r.enrollment_id, userId: Number(r.user_id), courseId: r.course_id,
      previousAccessState: r.previous_access_state, newAccessState: r.new_access_state, reason: r.reason, evidence: r.evidence,
      effectiveAt: r.effective_at, actorAdminId: Number(r.actor_admin_id), actorAdminRole: r.actor_admin_role, createdAt: r.created_at,
      noticeEmailStatus: r.email_status || null, noticeEmailError: r.email_error || null,
    })),
  };
}

/** A student's own access notices. */
export async function studentNotices(userId: number) {
  const db = await getCommerceDb();
  const titles = new Map((readCoursesFromDb() as any[]).map((c) => [String(c.id), c.title]));
  const rows = (await db.query(
    `SELECT id, course_id, notice_type, reason, effective_at, support_route, read_at, created_at FROM commerce.student_access_notices WHERE user_id = $1 ORDER BY id DESC`, [userId])).rows;
  return rows.map((r: any) => ({ id: Number(r.id), courseId: String(r.course_id), courseTitle: titles.get(String(r.course_id)) || `Course #${r.course_id}`, type: r.notice_type, reason: r.reason, effectiveAt: r.effective_at, supportRoute: r.support_route, readAt: r.read_at }));
}

export async function markNoticeRead(userId: number, noticeId: number): Promise<boolean> {
  const db = await getCommerceDb();
  const r = await db.query(`UPDATE commerce.student_access_notices SET read_at = NOW() WHERE id = $1 AND user_id = $2 AND read_at IS NULL RETURNING id`, [noticeId, userId]);
  return r.rows.length > 0;
}
