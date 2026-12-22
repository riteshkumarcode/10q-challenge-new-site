// ==============================================================================
// 10Q CHALLENGE — checkout entitlement policy (owner-approved 2026-12-04)
//
//   * R1: a student with CURRENT access (ACTIVE / PROVISIONED) cannot buy the same course again.
//   * R3: while access is SUSPENDED for an unresolved chargeback, checkout is blocked
//         (Rule 2: a new payment never lifts the suspension, so it would buy nothing).
//   * Rule 1: after REVOCATION (full refund / lost chargeback) a new purchase is allowed; on
//         verified settlement it creates a NEW enrolment (migration 08). The revoked enrolment
//         is never reactivated.
//   * Rule 7: archived (or expired) courses are not purchasable (PricingEngine.isPurchasable).
// ==============================================================================
import { getCommerceDb } from '@/lib/commerce/db';

//   * R4: one active pending order per student + course; a second order is refused with
//         PENDING_ORDER_EXISTS identifying the existing order (lib/commerce/order-service.ts).
export type CheckoutRefusalCode = 'ALREADY_ENROLLED' | 'ACCESS_SUSPENDED' | 'PENDING_ORDER_EXISTS';

export class CheckoutRefusedError extends Error {
  constructor(public code: CheckoutRefusalCode | 'COURSE_NOT_PURCHASABLE' | 'EMAIL_NOT_VERIFIED', message: string, public details?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = 'CheckoutRefusedError';
  }
}

/** The student's current (non-revoked) enrolment for a course, if any. */
export async function currentEnrolment(userId: number, courseId: string): Promise<{ id: string; access_state: string } | null> {
  const db = await getCommerceDb();
  const r = await db.query(
    `SELECT id, access_state FROM commerce.enrollments
      WHERE user_id = $1 AND course_id = $2 AND access_state <> 'REVOKED'
      ORDER BY enrolled_at DESC LIMIT 1`,
    [userId, String(courseId)]
  );
  return (r.rows[0] as any) || null;
}

/** Throws CheckoutRefusedError when the approved rules forbid a new order. */
export async function assertCheckoutAllowed(userId: number, courseId: string): Promise<void> {
  const current = await currentEnrolment(userId, courseId);
  if (!current) return;
  if (current.access_state === 'SUSPENDED') {
    throw new CheckoutRefusedError('ACCESS_SUSPENDED', 'Your access to this course is suspended while a payment dispute is reviewed. Please contact support; a new purchase is not possible until it is resolved.');
  }
  throw new CheckoutRefusedError('ALREADY_ENROLLED', 'You already have access to this course.');
}
