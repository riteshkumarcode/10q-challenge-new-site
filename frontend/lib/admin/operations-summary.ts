// ==============================================================================
// 10Q CHALLENGE — ADMIN OPERATIONS SUMMARY (dashboard)
// Every figure is computed from real records. A section that cannot be computed is returned
// as { available: false, reason } — never as a placeholder number. Callers decide which
// sections a role may see (lib/auth/permissions.ts).
// ==============================================================================
import { productDisplayTitle } from '@/lib/commerce/products';
import { AuthDb } from '@/lib/auth/database';
import { getCommerceDb } from '@/lib/commerce/db';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';
import { partitionStaffAttempts } from '@/lib/admin/staff-attempts';
import { readTestSeriesFromDb } from '@/lib/db/test-series';
import { readBlogsFromDb } from '@/lib/db/blogs';
import { DoubtService } from '@/lib/doubts/service';
import { getContentDb } from '@/lib/content/db';
import { splitByClassification, TEST_ORDER_REPORTING_NOTE } from '@/lib/admin/financial-classification';

type Section<T> = ({ available: true } & T) | { available: false; reason: string };

const DAY = 24 * 60 * 60 * 1000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

async function safe<T>(fn: () => Promise<T> | T, label: string): Promise<Section<T>> {
  try {
    return { available: true, ...(await fn()) } as Section<T>;
  } catch (err) {
    console.error(`[AdminOverview] ${label} unavailable:`, (err as Error).message);
    return { available: false, reason: `${label} data could not be loaded.` };
  }
}

export function studentsSummary() {
  return safe(() => {
    const db = AuthDb.getDb();
    const one = (sql: string, ...p: any[]) => Number((db.prepare(sql).get(...p) as any)?.c || 0);
    const recent = (db
      .prepare("SELECT id, fullName, email, targetExam, createdAt FROM users WHERE role = 'STUDENT' ORDER BY createdAt DESC LIMIT 5")
      .all() as any[]).map((r) => ({ id: Number(r.id), fullName: r.fullName, email: r.email, targetExam: r.targetExam || null, createdAt: r.createdAt }));
    return {
      total: one("SELECT COUNT(*) c FROM users WHERE role = 'STUDENT'"),
      active: one("SELECT COUNT(*) c FROM users WHERE role = 'STUDENT' AND isActive = 1"),
      newLast7Days: one("SELECT COUNT(*) c FROM users WHERE role = 'STUDENT' AND createdAt >= ?", iso(7 * DAY)),
      newLast30Days: one("SELECT COUNT(*) c FROM users WHERE role = 'STUDENT' AND createdAt >= ?", iso(30 * DAY)),
      recent,
    };
  }, 'Student');
}

export function enrolmentSummary() {
  return safe(async () => {
    const db = await getCommerceDb();
    const courses = new Map(readCoursesFromDb().map((c) => [String(c.id), c.title]));
    const byState = (await db.query("SELECT access_state, COUNT(*)::int AS c FROM commerce.enrollments WHERE enrollment_source <> 'OWNER_TEST' GROUP BY access_state")).rows;
    const byCourse = (await db.query(
      // Same rule the classroom uses for access (lib/learning/progress-service.ts). Owner test
      // enrolments (OWNER_TEST) are excluded from these business figures.
      "SELECT course_id, COUNT(*)::int AS c FROM commerce.enrollments WHERE access_state IN ('ACTIVE', 'PROVISIONED') AND enrollment_source <> 'OWNER_TEST' GROUP BY course_id ORDER BY c DESC LIMIT 10"
    )).rows;
    const recent = (await db.query("SELECT id, user_id, course_id, access_state, enrolled_at FROM commerce.enrollments WHERE enrollment_source <> 'OWNER_TEST' ORDER BY enrolled_at DESC LIMIT 5")).rows;
    return {
      byAccessState: Object.fromEntries(byState.map((r: any) => [r.access_state, Number(r.c)])),
      activeByCourse: byCourse.map((r: any) => ({ courseId: String(r.course_id), courseTitle: productDisplayTitle(r.course_id, (id) => courses.get(id)), active: Number(r.c) })),
      recent: recent.map((r: any) => ({ id: r.id, userId: Number(r.user_id), courseId: String(r.course_id), courseTitle: productDisplayTitle(r.course_id, (id) => courses.get(id)), accessState: r.access_state, enrolledAt: r.enrolled_at })),
    };
  }, 'Enrolment');
}

export function commerceSummary() {
  return safe(async () => {
    const db = await getCommerceDb();
    const courses = new Map(readCoursesFromDb().map((c) => [String(c.id), c.title]));
    const ordersByStatus = (await db.query('SELECT status, COUNT(*)::int AS c FROM commerce.orders GROUP BY status')).rows;
    const attemptsByStatus = (await db.query('SELECT status, COUNT(*)::int AS c FROM commerce.payment_attempts GROUP BY status')).rows;
    // Recognised revenue = payments with settlement_status SETTLED minus confirmed refunds (never order
    // totals, attempts, or PENDING / FAILED / REVERSED / CANCELLED / UNVERIFIED_HISTORICAL payment rows).
    const settled = (await db.query("SELECT COALESCE(SUM(amount), 0)::numeric AS s, COUNT(*)::int AS c FROM commerce.payments WHERE settlement_status = 'SETTLED'")).rows[0];
    const paymentsByStatus = (await db.query('SELECT settlement_status, COUNT(*)::int AS c, COALESCE(SUM(amount), 0)::numeric AS s FROM commerce.payments GROUP BY settlement_status')).rows;
    const refunded = (await db.query("SELECT COALESCE(SUM(amount), 0)::numeric AS s, COUNT(*)::int AS c FROM commerce.refunds WHERE status = 'CONFIRMED'")).rows[0];
    const recentOrders = (await db.query(
      'SELECT id, order_number, user_id, course_id, net_payable_amount, status, created_at FROM commerce.orders ORDER BY created_at DESC LIMIT 5'
    )).rows;
    const settledAmount = Number(settled.s);
    const refundedAmount = Number(refunded.s);
    // Phase 3.1C: genuine-commercial vs test-order split (additive). The totals above remain the
    // gateway reconciliation totals over every record, test orders included.
    const settledRows = (await db.query("SELECT p.amount, o.billing_email FROM commerce.payments p JOIN commerce.orders o ON o.id = p.order_id WHERE p.settlement_status = 'SETTLED'")).rows as any[];
    const refundRows = (await db.query("SELECT r.amount, o.billing_email FROM commerce.refunds r JOIN commerce.orders o ON o.id = r.order_id WHERE r.status = 'CONFIRMED'")).rows as any[];
    const orderRows = (await db.query('SELECT billing_email FROM commerce.orders')).rows as any[];
    const settledSplit = splitByClassification(settledRows, (r) => r.amount);
    const refundSplit = splitByClassification(refundRows, (r) => r.amount);
    const orderSplit = splitByClassification(orderRows, () => 0);
    return {
      ordersByStatus: Object.fromEntries(ordersByStatus.map((r: any) => [r.status, Number(r.c)])),
      paymentAttemptsByStatus: Object.fromEntries(attemptsByStatus.map((r: any) => [r.status, Number(r.c)])),
      settledPayments: { count: Number(settled.c), amount: settledAmount },
      paymentsBySettlementStatus: Object.fromEntries(paymentsByStatus.map((r: any) => [r.settlement_status, { count: Number(r.c), amount: Number(r.s) }])),
      confirmedRefunds: { count: Number(refunded.c), amount: refundedAmount },
      netRecognisedRevenue: Math.round((settledAmount - refundedAmount) * 100) / 100,
      genuineCommercial: {
        settledPayments: settledSplit.genuine,
        confirmedRefunds: refundSplit.genuine,
        netRevenue: Math.round((settledSplit.genuine.amount - refundSplit.genuine.amount) * 100) / 100,
      },
      testOrders: {
        orders: orderSplit.test.count,
        settledPayments: settledSplit.test,
        confirmedRefunds: refundSplit.test,
        note: TEST_ORDER_REPORTING_NOTE,
      },
      currency: 'INR',
      recentOrders: recentOrders.map((r: any) => ({
        id: r.id, orderNumber: r.order_number, userId: Number(r.user_id), courseId: String(r.course_id),
        courseTitle: productDisplayTitle(r.course_id, (id) => courses.get(id)), amount: Number(r.net_payable_amount), status: r.status, createdAt: r.created_at,
      })),
    };
  }, 'Order and payment');
}

export function doubtsSummary() {
  return safe(async () => {
    const { list, metrics } = await DoubtService.getAdminDoubts({});
    const open = list.filter((d: any) => !['RESOLVED', 'CLOSED'].includes(String(d.status).toUpperCase()));
    return {
      metrics,
      oldestOpen: open
        .sort((a: any, b: any) => new Date(a.createdAt || a.created_at).getTime() - new Date(b.createdAt || b.created_at).getTime())
        .slice(0, 5)
        .map((d: any) => ({ id: d.id, title: d.title || d.subject || `Doubt #${d.id}`, status: d.status, createdAt: d.createdAt || d.created_at })),
    };
  }, 'Doubt');
}

export function testActivitySummary() {
  return safe(() => {
    // Student performance only: ADMIN and designated test-identity attempts are excluded (and preserved unchanged).
    const { student: attempts, staff, test } = partitionStaffAttempts(readTestAttemptsFromDb());
    const since = Date.now() - 7 * DAY;
    return {
      staffAttemptsExcluded: staff.length,
      testDataAttemptsExcluded: test.length,
      totalAttempts: attempts.length,
      completed: attempts.filter((a) => a.status === 'COMPLETED').length,
      inProgress: attempts.filter((a) => a.status === 'IN_PROGRESS').length,
      startedLast7Days: attempts.filter((a) => new Date(a.startedAt).getTime() >= since).length,
    };
  }, 'Test activity');
}

export function contentPipelineSummary(opts: { blogs: boolean; tests: boolean }) {
  return safe(() => {
    const out: Record<string, unknown> = {};
    if (opts.blogs) {
      const blogs = readBlogsFromDb();
      const count = (s: string) => blogs.filter((b: any) => String(b.status) === s).length;
      out.blogs = { published: count('Published'), draft: count('Draft'), scheduled: count('Scheduled'), inReview: count('In Review') + count('Review') };
    }
    if (opts.tests) {
      const tests = readTestSeriesFromDb();
      out.testSeries = { published: tests.filter((t: any) => t.status === 'Published').length, draft: tests.filter((t: any) => t.status === 'Draft').length };
    }
    return out;
  }, 'Content');
}

export function enquiriesSummary() {
  return safe(async () => {
    const db = await getContentDb();
    const exists = (await db.query("SELECT to_regclass('content.contact_enquiries') AS t")).rows[0]?.t;
    if (!exists) return { total: 0, new: 0, last7Days: 0 };
    const rows = (await db.query(
      "SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'NEW')::int AS new, COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS last7 FROM content.contact_enquiries"
    )).rows[0];
    return { total: Number(rows.total), new: Number(rows.new), last7Days: Number(rows.last7) };
  }, 'Enquiry');
}
