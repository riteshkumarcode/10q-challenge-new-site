// ==============================================================================
// 10Q CHALLENGE — Phase 3.17: e-mail journeys triggered by verified server-side events only.
//   * settlement success (server-verified PayU payment) -> PAYMENT_CONFIRMATION + COURSE_ENROLMENT
//     or TEST_SERIES_PURCHASE           (dedupe: payment:<paymentId>:<kind>)
//   * committed refund                  -> REFUND_PROCESSED       (dedupe: refund:<refundId>)
//   * student-visible faculty reply     -> DOUBT_RESPONSE         (dedupe: doubt-reply:<replyId>)
// The recipient is the account's own e-mail (auth DB), never a client-supplied address.
// Every function swallows its own errors: a notification can never fail a payment, refund or reply.
// ==============================================================================
import { getCommerceDb } from '@/lib/commerce/db';
import { AuthDb } from '@/lib/auth/database';
import { parseProductKey, productDisplayTitle } from '@/lib/commerce/products';
import { readCoursesFromDb } from '@/lib/db/courses';
import { notifySafely } from '@/lib/email/notifications';

const accountEmail = (userId: number): string | null => {
  try { return AuthDb.findUserById(Number(userId))?.email || null; } catch { return null; }
};
const courseTitle = (id: string) => {
  try { return (readCoursesFromDb() as any[]).find((c) => String(c.id) === String(id))?.title; } catch { return undefined; }
};

export async function notifySettlementSuccess(orderId: string, paymentId: string): Promise<void> {
  try {
    const db = await getCommerceDb();
    const o = (await db.query(`SELECT id, order_number, user_id, course_id, net_payable_amount FROM commerce.orders WHERE id = $1`, [orderId])).rows[0];
    if (!o) return;
    const to = accountEmail(Number(o.user_id));
    if (!to) return;
    const product = parseProductKey(o.course_id);
    const title = productDisplayTitle(o.course_id, courseTitle);
    const base = { orderNumber: String(o.order_number), amount: Number(o.net_payable_amount), productTitle: title };
    await notifySafely({ kind: 'PAYMENT_CONFIRMATION', userId: Number(o.user_id), to, dedupeKey: `payment:${paymentId}:PAYMENT_CONFIRMATION`, data: base });
    if (product?.type === 'TEST_SERIES') {
      await notifySafely({ kind: 'TEST_SERIES_PURCHASE', userId: Number(o.user_id), to, dedupeKey: `payment:${paymentId}:TEST_SERIES_PURCHASE`, data: { ...base, paperId: product.id } });
    } else if (product?.type === 'COURSE') {
      await notifySafely({ kind: 'COURSE_ENROLMENT', userId: Number(o.user_id), to, dedupeKey: `payment:${paymentId}:COURSE_ENROLMENT`, data: { ...base, courseId: product.id } });
    }
  } catch (e: any) { console.error('[journeys] settlement notification skipped:', String(e?.message || e).slice(0, 120)); }
}

export async function notifyRefundProcessed(refund: { id: string; orderId: string; refundReference: string; amount: number }, fullRefund: boolean): Promise<void> {
  try {
    const db = await getCommerceDb();
    const o = (await db.query(`SELECT order_number, user_id FROM commerce.orders WHERE id = $1`, [refund.orderId])).rows[0];
    if (!o) return;
    const to = accountEmail(Number(o.user_id));
    if (!to) return;
    await notifySafely({ kind: 'REFUND_PROCESSED', userId: Number(o.user_id), to, dedupeKey: `refund:${refund.id}`,
      data: { orderNumber: String(o.order_number), amount: Number(refund.amount), refundReference: String(refund.refundReference), fullRefund: fullRefund ? 1 : 0 } });
  } catch (e: any) { console.error('[journeys] refund notification skipped:', String(e?.message || e).slice(0, 120)); }
}

export async function notifyDoubtResponse(doubtId: number, replyId: number | string): Promise<void> {
  try {
    const db = await getCommerceDb();
    const d = (await db.query(`SELECT id, student_id, title FROM learning.student_doubts WHERE id = $1`, [doubtId])).rows[0];
    if (!d) return;
    const to = accountEmail(Number(d.student_id));
    if (!to) return;
    await notifySafely({ kind: 'DOUBT_RESPONSE', userId: Number(d.student_id), to, dedupeKey: `doubt-reply:${replyId}`, data: { doubtId: Number(d.id), doubtTitle: String(d.title).slice(0, 120) } });
  } catch (e: any) { console.error('[journeys] doubt notification skipped:', String(e?.message || e).slice(0, 120)); }
}
