// ==============================================================================
// 10Q CHALLENGE LMS — FEATURE 11: SERVER-SIDE ORDER & LIFECYCLE SERVICE
// Framework: Next.js 16 + TypeScript
// Integration: PostgreSQL 16 (Commerce) + SQLite (Identity/Auth)
// ==============================================================================

import * as crypto from 'node:crypto';
import { getCommerceDb } from './db';
import { PricingEngine } from './pricing';
import { assertCheckoutAllowed, CheckoutRefusedError } from './entitlement-policy';
import { PayUService } from './payu';
import { CouponService } from './coupon-service';
import { InvoiceService } from './invoice-service';
import {
  OrderEntity,
  PaymentAttemptEntity,
  PayUInitiationParams,
  OrderItemEntity,
  PaymentEntity,
  RefundEntity,
} from './types';
import { resolveStudentUuid } from '../identity/student-uuid';
import { paidMentorshipSeatsTaken } from './products';
import { activeFreeEnrolmentCount } from '../mentorship/programs';

/** R4 refusal identifying the student's existing live pending order. */
function pendingOrderRefusal(row: { order_number?: string; expires_at?: any }): CheckoutRefusedError {
  const expiresAt = row.expires_at ? new Date(row.expires_at).toISOString() : null;
  return new CheckoutRefusedError(
    'PENDING_ORDER_EXISTS',
    `You already have a payment in progress for this course${row.order_number ? ` (order ${row.order_number})` : ''}. Complete it, or start a new order after it expires${expiresAt ? ` at ${expiresAt} (UTC)` : ''}.`,
    { orderNumber: row.order_number ?? null, expiresAt }
  );
}

function isPendingOrderUniqueViolation(err: any): boolean {
  const text = `${err?.constraint || ''} ${err?.message || ''}`;
  return (String(err?.code) === '23505' || /duplicate key/i.test(text)) && /uq_orders_one_pending_per_student_course/.test(text);
}

/** Course withdrawn by an administrator (archived / deactivated) — distinct from normal expiry (A2). */
function isCourseWithdrawn(course: any): boolean {
  return !course || course.isActive === false || String(course.status || '').toLowerCase() === 'archived';
}

export interface CreateOrderInput {
  userId: number; // Authentic SQLite User ID
  courseId: string;
  couponCode?: string;
  billingFullName: string;
  billingEmail: string;
  billingPhone?: string;
  billingAddressLine1?: string;
  billingAddressLine2?: string;
  billingCity?: string;
  billingStateCode: string; // Mandatory 2-letter state code e.g. 'KA'
  billingPostalCode?: string;
}

export interface CreateOrderOutput {
  order: OrderEntity;
  paymentAttempt: PaymentAttemptEntity;
  payuParams: PayUInitiationParams;
  payuPaymentUrl: string;
}

export class OrderService {
  /**
   * 1. Create Order, Order Items, and Payment Attempt Server-Side
   */
  public static async createOrder(input: CreateOrderInput): Promise<CreateOrderOutput> {
    const course = PricingEngine.getAuthoritativeCourse(input.courseId);
    // Approved rules: archived / expired courses are not purchasable (Rule 7); a student with
    // current access (R1) or a chargeback suspension (R3) cannot start a new order.
    const purchasability = PricingEngine.isPurchasable(course);
    if (!purchasability.purchasable) throw new CheckoutRefusedError('COURSE_NOT_PURCHASABLE', String(purchasability.reason));
    await assertCheckoutAllowed(input.userId, String(course.id));
    // Every paid product (course, Test Series, mentorship): a verified e-mail address is required before
    // checkout, so receipts and access notices reach the student. Checked on the server; never bypassed.
    {
      const { emailVerificationStatus } = await import('../auth/account');
      const ev = emailVerificationStatus(Number(input.userId));
      if (!ev.schemaReady || !ev.verified) throw new CheckoutRefusedError('EMAIL_NOT_VERIFIED', 'Verify your e-mail address before checkout. Request a verification link from your profile.');
    }
    // Mentorship seat limit (free enrolments + current paid entitlements).
    if (course.productType === 'MENTORSHIP' && course.seats) {
      const taken = (await paidMentorshipSeatsTaken(Number(course.programId))) + activeFreeEnrolmentCount(Number(course.programId));
      if (taken >= Number(course.seats)) throw new CheckoutRefusedError('COURSE_NOT_PURCHASABLE', 'All seats in this mentorship program are taken.');
    }
    const standardDisplayPrice = course.discountedPrice ?? course.price ?? course.originalPrice ?? 0;

    // Optional Coupon Validation
    let couponDiscountPaise = 0;
    let validatedCouponId: string | null = null;
    let validatedCouponCode: string | null = null;

    if (input.couponCode?.trim()) {
      const couponCheck = await CouponService.validateCoupon({
        code: input.couponCode.trim(),
        courseId: String(course.id),
        orderAmount: standardDisplayPrice,
        studentId: input.userId,
      });

      if (!couponCheck.valid) {
        throw new Error(`COUPON_INVALID: ${couponCheck.message}`);
      }

      couponDiscountPaise = PricingEngine.toPaise(couponCheck.discountAmount);
      validatedCouponId = couponCheck.couponId || null;
      validatedCouponCode = couponCheck.code;
    }

    // Authoritative Server-Side Price Calculation (Tax-Inclusive with 18% GST Breakdown)
    const price = PricingEngine.calculatePrice(String(course.id), couponDiscountPaise);

    // Generate Unique Order Number and Merchant Txn ID
    const timestamp = Date.now();
    const randomHex = crypto.randomBytes(3).toString('hex').toUpperCase();
    const orderNumber = `10Q-ORD-${timestamp}-${randomHex}`;
    const merchantTxnId = `10QTXN${timestamp}${randomHex}`;

    const db = await getCommerceDb();

    // A2: course validity context as checked at order creation (the timestamp is the order's
    // created_at, set by the database clock).
    const courseContext = {
      courseId: String(course.id),
      title: course.title ?? null,
      isActive: course.isActive !== false,
      status: course.status ?? null,
      expiryDate: course.expiryDate ?? null,
    };

    try {
    return await db.transaction(async (tx) => {
      // R4: one active pending order per student + course. Serialise order creation for this
      // student + course, expire their stale pending orders (audited), then refuse when a live
      // pending order remains. The partial unique index uq_orders_one_pending_per_student_course
      // is the database-level backstop (handled below the transaction).
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0));`, [`order-create:${input.userId}:${String(course.id)}`]);
      await tx.query(`SELECT commerce.expire_pending_orders($1, $2, 'CHECKOUT');`, [input.userId, String(course.id)]);
      const pending = await tx.query(
        `SELECT order_number, expires_at FROM commerce.orders
          WHERE user_id = $1 AND course_id = $2 AND status = 'PENDING_PAYMENT' LIMIT 1;`,
        [input.userId, String(course.id)]
      );
      if (pending.rows[0]) throw pendingOrderRefusal(pending.rows[0]);

      // Insert Order Record
      const orderInsertRes = await tx.query(
        `INSERT INTO commerce.orders (
          order_number, user_id, course_id, original_amount, discount_amount,
          net_payable_amount, tax_inclusive_amount, tax_amount, currency,
          coupon_id, coupon_code,
          billing_full_name, billing_email, billing_phone,
          billing_address_line1, billing_address_line2, billing_city,
          billing_state_code, billing_postal_code, billing_country_code,
          status, created_at, updated_at, expires_at, course_context, student_uuid
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, 'INR',
          $9, $10,
          $11, $12, $13,
          $14, $15, $16,
          $17, $18, 'IN',
          'PENDING_PAYMENT', NOW(), NOW(), NOW() + commerce.pending_order_ttl(), $19, $20
        ) RETURNING *;`,
        [
          orderNumber,
          input.userId,
          price.courseId,
          price.originalAmount,
          price.discountAmount,
          price.netPayableAmount,
          price.netPayableAmount,
          price.taxAmount,
          validatedCouponId,
          validatedCouponCode,
          input.billingFullName.trim(),
          input.billingEmail.trim().toLowerCase(),
          input.billingPhone?.trim() || null,
          input.billingAddressLine1?.trim() || null,
          input.billingAddressLine2?.trim() || null,
          input.billingCity?.trim() || null,
          input.billingStateCode.trim().toUpperCase(),
          input.billingPostalCode?.trim() || null,
          JSON.stringify(courseContext),
          // Phase 4.3 (D-13): permanent student UUID; redemptions, enrolments and invoices of this
          // order inherit it in the database (migration 10_student_uuid trigger).
          resolveStudentUuid(input.userId),
        ]
      );

      const orderRow = orderInsertRes.rows[0];

      // Insert Order Item Snapshot
      const orderItemInsertRes = await tx.query(
        `INSERT INTO commerce.order_items (
          order_id, product_type, product_id, product_title_snapshot,
          quantity, unit_price, tax_rate_snapshot, tax_amount,
          discount_amount, line_total, created_at
        ) VALUES (
          $1, $9, $2, $3,
          1, $4, $5, $6,
          $7, $8, NOW()
        ) RETURNING *;`,
        [
          orderRow.id,
          price.courseId,
          price.courseTitle,
          price.originalAmount,
          price.taxRatePercent,
          price.taxAmount,
          price.discountAmount,
          price.netPayableAmount,
          /^TS:\d+$/.test(String(price.courseId)) ? 'TEST_SERIES' : /^MP:\d+$/.test(String(price.courseId)) ? 'MENTORSHIP' : 'COURSE',
        ]
      );

      // Reserve Coupon if applied
      if (validatedCouponId) {
        await tx.query(
          `INSERT INTO commerce.coupon_redemptions (
            coupon_id, student_id, order_id, discount_amount, redemption_status, redeemed_at
          ) VALUES ($1, $2, $3, $4, 'RESERVED', NOW())
          ON CONFLICT (order_id) DO UPDATE
          SET coupon_id = $1, discount_amount = $4, redemption_status = 'RESERVED', redeemed_at = NOW();`,
          [validatedCouponId, input.userId, orderRow.id, price.discountAmount]
        );
      }

      // Insert Payment Attempt Record
      const attemptInsertRes = await tx.query(
        `INSERT INTO commerce.payment_attempts (
          order_id, merchant_txn_id, attempted_amount, currency, gateway_name,
          status, initiated_at
        ) VALUES (
          $1, $2, $3, 'INR', 'PAYU', 'INITIATED', NOW()
        ) RETURNING *;`,
        [orderRow.id, merchantTxnId, price.netPayableAmount]
      );

      const attemptRow = attemptInsertRes.rows[0];

      // Log Payment Event (Audit Trail)
      await tx.query(
        `INSERT INTO commerce.payment_events (
          order_id, payment_attempt_id, event_type, severity, source, payload, created_at
        ) VALUES (
          $1, $2, 'PAYMENT_INITIATED', 'INFO', 'STUDENT_CHECKOUT', $3, NOW()
        );`,
        [
          orderRow.id,
          attemptRow.id,
          JSON.stringify({
            orderNumber,
            merchantTxnId,
            courseId: price.courseId,
            courseTitle: price.courseTitle,
            netPayable: price.netPayableAmount,
            couponCode: validatedCouponCode,
          }),
        ]
      );

      // Generate PayU Parameters and Payment Initiation Hash
      const formattedAmount = PricingEngine.toInrString(price.netPayableAmountPaise);
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

      const hash = PayUService.generatePaymentHash({
        txnid: merchantTxnId,
        amount: formattedAmount,
        productinfo: price.courseTitle.substring(0, 100),
        firstname: input.billingFullName.split(' ')[0] || 'Student',
        email: input.billingEmail,
        udf1: attemptRow.id,
        udf2: orderRow.id,
      });

      const payuParams: PayUInitiationParams = {
        key: process.env.PAYU_MERCHANT_KEY || 'gtKFFx',
        txnid: merchantTxnId,
        amount: formattedAmount,
        productinfo: price.courseTitle.substring(0, 100),
        firstname: input.billingFullName.split(' ')[0] || 'Student',
        email: input.billingEmail,
        phone: input.billingPhone || '9999999999',
        surl: `${appUrl}/api/payment/payu-callback`,
        furl: `${appUrl}/api/payment/payu-callback`,
        hash: hash,
        udf1: attemptRow.id,
        udf2: orderRow.id,
      };

      // Update attempt with raw request params
      await tx.query(
        `UPDATE commerce.payment_attempts 
         SET raw_request = $1, status = 'SUBMITTED_TO_GATEWAY' 
         WHERE id = $2;`,
        [JSON.stringify(payuParams), attemptRow.id]
      );

      return {
        order: this.mapOrderRow(orderRow, [orderItemInsertRes.rows[0]]),
        paymentAttempt: {
          id: attemptRow.id,
          orderId: attemptRow.order_id,
          merchantTxnId: attemptRow.merchant_txn_id,
          attemptedAmount: parseFloat(attemptRow.attempted_amount),
          currency: 'INR',
          gatewayName: 'PAYU',
          status: 'SUBMITTED_TO_GATEWAY',
          initiatedAt: attemptRow.initiated_at,
        },
        payuParams,
        payuPaymentUrl: PayUService.getPaymentUrl(),
      };
    });
    } catch (err: any) {
      // Database backstop: a concurrent request inserted the pending order first.
      if (isPendingOrderUniqueViolation(err)) {
        const existing = await db.query(
          `SELECT order_number, expires_at FROM commerce.orders
            WHERE user_id = $1 AND course_id = $2 AND status = 'PENDING_PAYMENT' LIMIT 1;`,
          [input.userId, String(course.id)]
        );
        throw pendingOrderRefusal(existing.rows[0] || {});
      }
      throw err;
    }
  }

  /**
   * R4: expire every stale pending order (audited; nothing deleted). Safe to run at any time;
   * checkout and settlement apply the same rule on their own, so this only tidies status.
   */
  public static async expireStaleOrders(source = 'SWEEP'): Promise<number> {
    const db = await getCommerceDb();
    const r = await db.query(`SELECT commerce.expire_pending_orders(NULL, NULL, $1) AS n;`, [source]);
    return Number(r.rows[0]?.n || 0);
  }

  /**
   * A3: when a course is archived, cancel its unpaid open orders. Paid, refunded and settled
   * orders, payments, invoices and enrolments are not touched; nothing is deleted. Each
   * cancelled order gets an ORDER_CANCELLED audit event. A verified payment that arrives later
   * for a cancelled order is recorded and flagged for reconciliation; it grants no access.
   */
  public static async cancelOpenOrdersForArchivedCourse(
    courseId: string,
    actor: { id: number | null; label: string }
  ): Promise<{ cancelled: Array<{ id: string; orderNumber: string }> }> {
    const db = await getCommerceDb();
    return await db.transaction(async (tx) => {
      const rows = (await tx.query(
        `UPDATE commerce.orders
            SET status = 'CANCELLED', cancelled_at = NOW(), cancellation_reason = 'COURSE_ARCHIVED', updated_at = NOW()
          WHERE course_id = $1 AND status = 'PENDING_PAYMENT'
          RETURNING id, order_number;`,
        [String(courseId)]
      )).rows;
      for (const o of rows) {
        await tx.query(
          `UPDATE commerce.coupon_redemptions SET redemption_status = 'RELEASED', released_at = NOW()
            WHERE order_id = $1 AND redemption_status = 'RESERVED';`,
          [o.id]
        );
        await tx.query(
          `INSERT INTO commerce.payment_events (order_id, event_type, severity, source, payload, created_at)
           VALUES ($1, 'ORDER_CANCELLED', 'INFO', 'COURSE_ARCHIVE', $2, NOW());`,
          [o.id, JSON.stringify({ previousStatus: 'PENDING_PAYMENT', reason: 'COURSE_ARCHIVED', courseId: String(courseId), actorId: actor.id, actor: actor.label })]
        );
      }
      return { cancelled: rows.map((r: any) => ({ id: r.id, orderNumber: r.order_number })) };
    });
  }

  /**
   * 2. Authoritative Payment Settlement (Invokes Stored Procedure + Lifecycle Sync)
   */
  public static async settlePayment(params: {
    orderId: string;
    paymentAttemptId: string;
    gatewayPaymentId: string;
    verifiedAmount: number;
    gatewayTimestamp?: Date;
    rawPayload: any;
    /** Server-generated merchant txnid the gateway verified; must match the attempt. */
    merchantTxnId: string;
  }): Promise<{
    success: boolean;
    statusCode: string;
    paymentId?: string;
    anomalyId?: string;
    latePayment?: boolean;
    reconciliationCaseId?: string;
    reconciliationCaseType?: string;
  }> {
    const db = await getCommerceDb();

    // Atomic pre-settlement guard + authoritative stored procedure in ONE transaction.
    // The order row is locked first (the procedure re-locks the same row in this
    // transaction), so status/currency/txnid checks cannot race a refund or another
    // settlement. The stored procedure itself is unchanged.
    let courseExpiredAfterOrder = false;
    const row = await db.transaction(async (tx) => {
      const orderRes = await tx.query(
        `SELECT id, status, currency, course_id, created_at FROM commerce.orders WHERE id = $1 FOR UPDATE;`,
        [params.orderId]
      );
      const attemptRes = await tx.query(
        `SELECT id, merchant_txn_id, currency FROM commerce.payment_attempts WHERE id = $1 AND order_id = $2;`,
        [params.paymentAttemptId, params.orderId]
      );
      const order = orderRes.rows[0];
      const attempt = attemptRes.rows[0];

      let guardCode: string | null = null;
      if (order && attempt) {
        // EXPIRED / CANCELLED orders continue to the stored procedure, which records a verified
        // late payment (RECEIVED_LATE) and opens a reconciliation case without granting access.
        if (!['PENDING_PAYMENT', 'PAID', 'EXPIRED', 'CANCELLED'].includes(String(order.status))) {
          guardCode = 'ORDER_NOT_PAYABLE';
        } else if (String(order.currency || 'INR').toUpperCase() !== 'INR' || String(attempt.currency || 'INR').toUpperCase() !== 'INR') {
          guardCode = 'CURRENCY_MISMATCH';
        } else if (!params.merchantTxnId || attempt.merchant_txn_id !== params.merchantTxnId) {
          guardCode = 'TXNID_ATTEMPT_MISMATCH';
        } else {
          // A PayU payment ID can settle exactly one order. Concurrent settlements for
          // DIFFERENT orders lock different order rows, so serialise on the payment ID itself
          // with a transaction-scoped advisory lock (released at COMMIT/ROLLBACK). Without it,
          // READ COMMITTED lets both transactions pass this check and both settle.
          await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0));`, [`payu-gateway-payment:${params.gatewayPaymentId}`]);
          const reuse = await tx.query(
            `SELECT 1 FROM commerce.payments WHERE gateway_payment_id = $1 AND order_id <> $2 LIMIT 1;`,
            [params.gatewayPaymentId, params.orderId]
          );
          if (reuse.rows.length > 0) guardCode = 'GATEWAY_PAYMENT_ID_REUSED';
        }
      }
      // (Missing order / attempt is handled — and recorded — by the stored procedure.)

      if (guardCode) {
        const anomalyRes = await tx.query(
          `INSERT INTO commerce.payment_anomalies (order_id, payment_attempt_id, anomaly_type, severity, raw_payload, detected_at)
           VALUES ($1, $2, $3, 'CRITICAL', $4, NOW()) RETURNING id;`,
          [
            params.orderId,
            params.paymentAttemptId,
            guardCode,
            JSON.stringify({ orderStatus: order.status, gatewayPaymentId: params.gatewayPaymentId }),
          ]
        );
        return { success: false, status_code: guardCode, payment_id: null, anomaly_id: anomalyRes.rows[0]?.id ?? null };
      }

      // A3 / A2: course availability at settlement, for orders still awaiting payment.
      //   * withdrawn by an administrator (archived / deactivated / removed) -> cancel the order
      //     (audited); the procedure then records the payment as late, with no access.
      //   * normal expiry AFTER the order was created -> honoured (A2).
      //   * course already expired when the order was created (cannot pass checkout) -> treated
      //     as an invalid order: cancelled, no access.
      if (order && attempt && String(order.status) === 'PENDING_PAYMENT') {
        let course: any = null;
        try {
          course = PricingEngine.getAuthoritativeCourse(String(order.course_id));
        } catch (err: any) {
          if (!String(err?.message || '').startsWith('COURSE_NOT_FOUND')) throw err;
        }
        let cancelReason: string | null = null;
        if (isCourseWithdrawn(course)) {
          cancelReason = 'COURSE_ARCHIVED';
        } else if (course?.expiryDate) {
          const expiry = new Date(course.expiryDate).getTime();
          if (!isNaN(expiry) && expiry <= new Date(order.created_at).getTime()) cancelReason = 'COURSE_EXPIRED_BEFORE_ORDER';
          else if (!isNaN(expiry) && expiry < Date.now()) courseExpiredAfterOrder = true;
        }
        if (cancelReason) {
          await tx.query(
            `UPDATE commerce.orders SET status = 'CANCELLED', cancelled_at = NOW(), cancellation_reason = $2, updated_at = NOW() WHERE id = $1;`,
            [params.orderId, cancelReason]
          );
          await tx.query(
            `UPDATE commerce.coupon_redemptions SET redemption_status = 'RELEASED', released_at = NOW() WHERE order_id = $1 AND redemption_status = 'RESERVED';`,
            [params.orderId]
          );
          await tx.query(
            `INSERT INTO commerce.payment_events (order_id, payment_attempt_id, event_type, severity, source, payload, created_at)
             VALUES ($1, $2, 'ORDER_CANCELLED', 'WARN', 'SETTLEMENT', $3, NOW());`,
            [params.orderId, params.paymentAttemptId, JSON.stringify({ previousStatus: 'PENDING_PAYMENT', reason: cancelReason, courseId: String(order.course_id) })]
          );
        }
      }

      const res = await tx.query(
        `SELECT success, status_code, payment_id, anomaly_id
         FROM commerce.settle_payment_authoritative($1, $2, $3, $4, $5, $6);`,
        [
          params.orderId,
          params.paymentAttemptId,
          params.gatewayPaymentId,
          params.verifiedAmount,
          params.gatewayTimestamp || new Date(),
          JSON.stringify(params.rawPayload),
        ]
      );
      return res.rows[0];
    });
    const isSuccess = Boolean(row.success);
    const statusCode = String(row.status_code);
    const reconciliationCase = row.payment_id
      ? (await db.query(`SELECT id, case_type FROM commerce.payment_reconciliation_cases WHERE payment_id = $1 LIMIT 1;`, [row.payment_id])).rows[0]
      : undefined;

    // R4 / A3: a verified payment against an expired or cancelled order was recorded as
    // RECEIVED_LATE and flagged for reconciliation (inside the procedure). No access, no
    // invoice, no coupon confirmation; never reported as a rejection or discarded.
    if (statusCode === 'LATE_PAYMENT_RECORDED' || statusCode === 'LATE_PAYMENT_IDEMPOTENT') {
      return {
        success: false,
        statusCode,
        paymentId: row.payment_id || undefined,
        latePayment: true,
        reconciliationCaseId: reconciliationCase?.id,
        reconciliationCaseType: reconciliationCase?.case_type,
      };
    }

    if (isSuccess && courseExpiredAfterOrder && statusCode === 'SETTLEMENT_SUCCESS') {
      await db.query(
        `INSERT INTO commerce.payment_events (order_id, payment_attempt_id, payment_id, event_type, severity, source, payload, created_at)
         VALUES ($1, $2, $3, 'COURSE_EXPIRED_AFTER_ORDER_HONOURED', 'INFO', 'SETTLEMENT', $4, NOW());`,
        [params.orderId, params.paymentAttemptId, row.payment_id, JSON.stringify({ rule: 'A2', note: 'Order was created while the course was available; verified payment honoured after normal course expiry.' })]
      );
    }

    if (isSuccess) {
      // 1. Confirm Coupon Redemption if any was reserved
      try {
        await CouponService.confirmRedemption(params.orderId);
      } catch (err) {
        console.error('[OrderService.settlePayment confirmRedemption error]', err);
      }

      // 2. Log Settlement Success Event
      await db.query(
        `INSERT INTO commerce.payment_events (
          order_id, payment_attempt_id, payment_id, event_type, severity, source, payload, created_at
        ) VALUES ($1, $2, $3, 'SETTLEMENT_SUCCESS', 'INFO', 'PAYU_GATEWAY', $4, NOW());`,
        [
          params.orderId,
          params.paymentAttemptId,
          row.payment_id,
          JSON.stringify({
            gatewayPaymentId: params.gatewayPaymentId,
            verifiedAmount: params.verifiedAmount,
            statusCode: row.status_code,
          }),
        ]
      );

      // 3. Automatically generate immutable invoice upon confirmed payment
      try {
        await InvoiceService.generateInvoice(params.orderId);
      } catch (err) {
        console.error('[OrderService.settlePayment invoice generation error]', err);
      }

      // 4. Phase 3.17: payment confirmation + enrolment / test-series e-mail (deduplicated per
      //    payment, so duplicate or delayed callbacks never send twice; never fails settlement).
      if (row.payment_id) {
        const { notifySettlementSuccess } = await import('@/lib/email/journeys');
        await notifySettlementSuccess(params.orderId, String(row.payment_id));
      }
    } else {
      // Release Coupon Reservation on settlement rejection
      try {
        await CouponService.releaseReservation(params.orderId);
      } catch (err) {
        console.error('[OrderService.settlePayment releaseReservation error]', err);
      }

      // Log Settlement Rejection Event
      await db.query(
        `INSERT INTO commerce.payment_events (
          order_id, payment_attempt_id, event_type, severity, source, payload, created_at
        ) VALUES ($1, $2, 'SETTLEMENT_REJECTED', 'ERROR', 'PAYU_GATEWAY', $3, NOW());`,
        [
          params.orderId,
          params.paymentAttemptId,
          JSON.stringify({
            statusCode: row.status_code,
            anomalyId: row.anomaly_id,
            raw: params.rawPayload,
          }),
        ]
      );
    }

    return {
      success: isSuccess,
      statusCode: row.status_code,
      paymentId: row.payment_id || undefined,
      anomalyId: row.anomaly_id || undefined,
      reconciliationCaseId: reconciliationCase?.id,
      reconciliationCaseType: reconciliationCase?.case_type,
    };
  }

  /**
   * Retrieve Order by ID (Includes Items, Payments, Refunds)
   */
  public static async getOrderById(orderId: string): Promise<OrderEntity | null> {
    const db = await getCommerceDb();
    const res = await db.query('SELECT * FROM commerce.orders WHERE id = $1 LIMIT 1;', [orderId]);
    if (res.rows.length === 0) return null;

    const orderRow = res.rows[0];

    // Fetch order items
    const itemsRes = await db.query(
      'SELECT * FROM commerce.order_items WHERE order_id = $1 ORDER BY created_at ASC;',
      [orderId]
    );

    // Fetch payments
    const paymentsRes = await db.query(
      'SELECT * FROM commerce.payments WHERE order_id = $1 ORDER BY settled_at DESC;',
      [orderId]
    );

    // Fetch refunds
    const refundsRes = await db.query(
      'SELECT * FROM commerce.refunds WHERE order_id = $1 ORDER BY initiated_at DESC;',
      [orderId]
    );

    return this.mapOrderRow(orderRow, itemsRes.rows, paymentsRes.rows, refundsRes.rows);
  }

  /**
   * Retrieve Order by Order Number
   */
  public static async getOrderByNumber(orderNumber: string): Promise<OrderEntity | null> {
    const db = await getCommerceDb();
    const res = await db.query('SELECT * FROM commerce.orders WHERE order_number = $1 LIMIT 1;', [orderNumber]);
    if (res.rows.length === 0) return null;
    return this.getOrderById(res.rows[0].id);
  }

  /**
   * Retrieve All Orders for a Student (Anti-IDOR: strictly scoped to studentId)
   */
  public static async getStudentOrders(userId: number): Promise<OrderEntity[]> {
    const db = await getCommerceDb();
    const res = await db.query(
      `SELECT * FROM commerce.orders 
       WHERE user_id = $1 
       ORDER BY created_at DESC;`,
      [userId]
    );

    if (res.rows.length === 0) return [];

    const orderIds = res.rows.map((r: any) => r.id);

    // Fetch all items for these orders
    const itemsRes = await db.query(
      `SELECT * FROM commerce.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY created_at ASC;`,
      [orderIds]
    );
    const itemMap = new Map<string, any[]>();
    for (const item of itemsRes.rows) {
      const list = itemMap.get(item.order_id) || [];
      list.push(item);
      itemMap.set(item.order_id, list);
    }

    return res.rows.map((r: any) => this.mapOrderRow(r, itemMap.get(r.id) || []));
  }

  /**
   * Retrieve Payment Attempt by ID
   */
  public static async getAttemptById(attemptId: string): Promise<PaymentAttemptEntity | null> {
    const db = await getCommerceDb();
    const res = await db.query('SELECT * FROM commerce.payment_attempts WHERE id = $1 LIMIT 1;', [attemptId]);
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      orderId: r.order_id,
      merchantTxnId: r.merchant_txn_id,
      attemptedAmount: parseFloat(r.attempted_amount),
      currency: 'INR',
      gatewayName: 'PAYU',
      gatewayPaymentId: r.gateway_payment_id,
      status: r.status,
      initiatedAt: r.initiated_at,
      completedAt: r.completed_at,
      rawRequest: r.raw_request,
      rawResponse: r.raw_response,
    };
  }

  /**
   * Update Payment Attempt Status
   */
  public static async updateAttemptStatus(attemptId: string, status: string, rawResponse?: any): Promise<void> {
    const db = await getCommerceDb();
    await db.query(
      `UPDATE commerce.payment_attempts
       SET status = $1, raw_response = $2, completed_at = NOW()
       WHERE id = $3 AND status <> 'SUCCESS';`, // a settled attempt is never downgraded
      [status, rawResponse ? JSON.stringify(rawResponse) : null, attemptId]
    );
  }

  private static mapOrderRow(
    r: any,
    itemRows: any[] = [],
    paymentRows: any[] = [],
    refundRows: any[] = []
  ): OrderEntity {
    return {
      id: r.id,
      orderNumber: r.order_number,
      userId: Number(r.user_id),
      courseId: r.course_id,
      currency: r.currency || 'INR',
      originalAmount: parseFloat(r.original_amount),
      discountAmount: parseFloat(r.discount_amount),
      netPayableAmount: parseFloat(r.net_payable_amount),
      taxInclusiveAmount: parseFloat(r.tax_inclusive_amount || r.net_payable_amount),
      taxAmount: parseFloat(r.tax_amount || '0.00'),
      couponId: r.coupon_id || null,
      couponCode: r.coupon_code || null,
      billingFullName: r.billing_full_name,
      billingEmail: r.billing_email,
      billingPhone: r.billing_phone,
      billingAddressLine1: r.billing_address_line1,
      billingAddressLine2: r.billing_address_line2,
      billingCity: r.billing_city,
      billingStateCode: r.billing_state_code,
      billingPostalCode: r.billing_postal_code,
      billingCountryCode: r.billing_country_code || 'IN',
      status: r.status,
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
      expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
      items: itemRows.map((i: any) => ({
        id: i.id,
        orderId: i.order_id,
        productType: 'COURSE',
        productId: i.product_id,
        productTitleSnapshot: i.product_title_snapshot,
        quantity: parseInt(i.quantity, 10),
        unitPrice: parseFloat(i.unit_price),
        taxRateSnapshot: parseFloat(i.tax_rate_snapshot),
        taxAmount: parseFloat(i.tax_amount),
        discountAmount: parseFloat(i.discount_amount),
        lineTotal: parseFloat(i.line_total),
        createdAt: i.created_at ? new Date(i.created_at).toISOString() : '',
      })),
      payments: paymentRows.map((p: any) => ({
        id: p.id,
        orderId: p.order_id,
        paymentAttemptId: p.payment_attempt_id,
        gatewayName: p.gateway_name,
        gatewayPaymentId: p.gateway_payment_id,
        amount: parseFloat(p.amount),
        currency: p.currency || 'INR',
        settlementStatus: p.settlement_status,
        settledAt: p.settled_at ? new Date(p.settled_at).toISOString() : '',
        metadata: p.metadata,
      })),
      refunds: refundRows.map((ref: any) => ({
        id: ref.id,
        orderId: ref.order_id,
        paymentId: ref.payment_id,
        refundReference: ref.refund_reference,
        amount: parseFloat(ref.amount),
        currency: ref.currency || 'INR',
        reason: ref.reason,
        status: ref.status,
        gatewayRefundId: ref.gateway_refund_id,
        initiatedBy: Number(ref.initiated_by),
        initiatedAt: ref.initiated_at ? new Date(ref.initiated_at).toISOString() : '',
        processedAt: ref.processed_at ? new Date(ref.processed_at).toISOString() : null,
        failureReason: ref.failure_reason,
        createdAt: ref.created_at ? new Date(ref.created_at).toISOString() : '',
      })),
    };
  }
}
