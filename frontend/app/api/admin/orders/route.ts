import { NextRequest, NextResponse } from 'next/server';
import { productDisplayTitle, productTypeOf } from '@/lib/commerce/products';
import { getCommerceDb } from '@/lib/commerce/db';
import { readCoursesFromDb } from '@/lib/db/courses';
import { requireAdmin } from '@/lib/auth/serverAuth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'ORDERS', 'LIST_ORDERS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  try {
    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search')?.toLowerCase().trim();
    const statusParam = searchParams.get('status');

    const db = await getCommerceDb();
    const courses = readCoursesFromDb();
    const courseMap = new Map<string, string>();
    courses.forEach((c) => courseMap.set(String(c.id), c.title));

    // Query orders joined with payment attempts, payments and refunds
    const sql = `
      SELECT 
        o.id,
        o.order_number,
        o.user_id,
        o.course_id,
        o.original_amount,
        o.discount_amount,
        o.net_payable_amount,
        o.tax_inclusive_amount,
        o.tax_amount,
        o.coupon_code,
        o.billing_full_name,
        o.billing_email,
        o.billing_phone,
        o.billing_state_code,
        o.status AS order_status,
        o.created_at,
        o.completed_at,
        pa.id AS attempt_id,
        pa.merchant_txn_id,
        pa.gateway_name,
        pa.status AS attempt_status,
        pa.attempted_amount,
        p.id AS payment_id,
        p.gateway_payment_id,
        p.settlement_status,
        p.settled_at,
        COALESCE((SELECT SUM(r.amount) FROM commerce.refunds r WHERE r.order_id = o.id AND r.status IN ('REQUESTED', 'PROCESSING', 'CONFIRMED')), 0) as total_refunded,
        p.amount AS payment_amount,
        (SELECT COUNT(*)::int FROM commerce.payment_attempts pa2 WHERE pa2.order_id = o.id) AS attempt_count
      FROM commerce.orders o
      -- One row per order: the successful attempt if any, otherwise the latest attempt
      -- (a plain join returned one row per attempt and double-counted retried orders).
      LEFT JOIN LATERAL (
        SELECT pa1.* FROM commerce.payment_attempts pa1 WHERE pa1.order_id = o.id
        ORDER BY (pa1.status = 'SUCCESS') DESC, pa1.initiated_at DESC LIMIT 1
      ) pa ON TRUE
      LEFT JOIN LATERAL (
        SELECT p1.* FROM commerce.payments p1 WHERE p1.order_id = o.id
        ORDER BY (p1.settlement_status = 'SETTLED') DESC, p1.settled_at DESC LIMIT 1
      ) p ON TRUE
      ORDER BY o.created_at DESC;
    `;

    const res = await db.query(sql);

    // Also query count of payment anomalies
    let anomalyCount = 0;
    try {
      const anomRes = await db.query(`SELECT COUNT(*) as count FROM commerce.payment_anomalies`);
      anomalyCount = parseInt(anomRes.rows[0]?.count || '0', 10);
    } catch {}

    const orders = res.rows.map((r: any) => ({
      id: r.id,
      orderNumber: r.order_number,
      userId: Number(r.user_id),
      courseId: String(r.course_id),
      courseTitle: productDisplayTitle(r.course_id, (id) => courseMap.get(id)),
      productType: productTypeOf(r.course_id),
      originalAmount: parseFloat(r.original_amount) || 0,
      discountAmount: parseFloat(r.discount_amount) || 0,
      netPayableAmount: parseFloat(r.net_payable_amount) || 0,
      taxInclusiveAmount: parseFloat(r.tax_inclusive_amount || r.net_payable_amount) || 0,
      taxAmount: parseFloat(r.tax_amount || '0.00') || 0,
      couponCode: r.coupon_code || null,
      billingFullName: r.billing_full_name,
      billingEmail: r.billing_email,
      billingPhone: r.billing_phone,
      billingStateCode: r.billing_state_code,
      orderStatus: r.order_status,
      merchantTxnId: r.merchant_txn_id || null,
      gatewayName: r.gateway_name || 'PayU Sandbox',
      gatewayPaymentId: r.gateway_payment_id || null,
      settlementStatus: r.settlement_status || (['PAID', 'SETTLED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(r.order_status) ? 'SETTLED' : 'UNSETTLED'),
      settledAt: r.settled_at || null,
      completedAt: r.completed_at || null,
      totalRefunded: parseFloat(r.total_refunded || '0'),
      attemptCount: Number(r.attempt_count || 0),
      settledPaymentAmount: r.settlement_status === 'SETTLED' ? parseFloat(r.payment_amount || '0') || 0 : 0,
      createdAt: r.created_at,
    }));

    let filtered = orders;
    if (statusParam && statusParam !== 'ALL') {
      filtered = filtered.filter((o) => o.orderStatus === statusParam);
    }

    if (search) {
      filtered = filtered.filter(
        (o) =>
          o.orderNumber.toLowerCase().includes(search) ||
          o.billingFullName.toLowerCase().includes(search) ||
          o.billingEmail.toLowerCase().includes(search) ||
          (o.merchantTxnId && o.merchantTxnId.toLowerCase().includes(search)) ||
          (o.gatewayPaymentId && o.gatewayPaymentId.toLowerCase().includes(search))
      );
    }

    // KPI Metrics calculation
    const totalOrders = orders.length;
    const paidOrders = orders.filter((o) => ['PAID', 'SETTLED', 'PARTIALLY_REFUNDED'].includes(o.orderStatus));
    // Collections = SETTLED payment amounts (server-verified), not order totals.
    const totalRevenue = Math.round(orders.reduce((sum, o) => sum + o.settledPaymentAmount, 0) * 100) / 100;
    const pendingCount = orders.filter((o) => ['PENDING', 'PENDING_PAYMENT'].includes(o.orderStatus)).length;
    const failedCount = orders.filter((o) => ['FAILED', 'CANCELLED', 'USER_CANCELLED'].includes(o.orderStatus)).length;
    const refundedCount = orders.filter((o) => ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(o.orderStatus)).length;

    return NextResponse.json({
      success: true,
      data: filtered,
      metrics: {
        totalOrders,
        settledCount: paidOrders.length,
        totalRevenue,
        pendingCount,
        failedCount,
        refundedCount,
        anomalyCount,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
