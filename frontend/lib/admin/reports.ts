// ==============================================================================
// 10Q CHALLENGE — admin reports (real data only)
//
// Every figure is computed from the live stores; nothing is estimated or fabricated.
// Definitions (kept consistent with the dashboard and SettlementService):
//   - payment ATTEMPTS (commerce.payment_attempts) are never counted as payments;
//   - successful payments = commerce.payments with settlement_status = 'SETTLED';
//   - recognised revenue = SETTLED payment amount − CONFIRMED refund amount, per period;
//   - UNVERIFIED_HISTORICAL payments are reported separately and never counted as revenue;
//   - enrolments with access = access_state IN ('ACTIVE', 'PROVISIONED');
//   - financial reports show GATEWAY RECONCILIATION totals (every record, test orders included) and,
//     separately, GENUINE COMMERCIAL figures that exclude TEST orders (orders billed to a designated
//     test identity, see lib/admin/financial-classification.ts). No record is altered or excluded
//     from reconciliation.
// Dates are calendar days in India Standard Time (UTC+05:30), inclusive.
// ==============================================================================
import { AuthDb } from '@/lib/auth/database';
import { getCommerceDb } from '@/lib/commerce/db';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';
import { partitionStaffAttempts, STAFF_EXCLUSION_NOTE, TEST_DATA_EXCLUSION_NOTE } from '@/lib/admin/staff-attempts';
import { readTestSeriesFromDb } from '@/lib/db/test-series';
import { DoubtService } from '@/lib/doubts/service';
import type { AdminModule } from '@/lib/auth/permissions';
import { classifyOrder, splitByClassification, TEST_ORDER_REPORTING_NOTE } from '@/lib/admin/financial-classification';

export const REPORT_DEFS = {
  registrations: { module: 'STUDENTS', title: 'Student registrations' },
  enrolments: { module: 'ENROLLMENTS', title: 'Course enrolments' },
  orders: { module: 'ORDERS', title: 'Orders' },
  payments: { module: 'ORDERS', title: 'Payments and attempts' },
  revenue: { module: 'ORDERS', title: 'Revenue summary' },
  refunds: { module: 'ORDERS', title: 'Refunds' },
  coupons: { module: 'COUPONS', title: 'Coupon usage' },
  tests: { module: 'TEST_ATTEMPTS', title: 'Test participation' },
  doubts: { module: 'DOUBTS', title: 'Pending doubts' },
} as const satisfies Record<string, { module: AdminModule; title: string }>;
export type ReportKey = keyof typeof REPORT_DEFS;
export const isReportKey = (v: unknown): v is ReportKey => typeof v === 'string' && v in REPORT_DEFS;

export interface ReportFilters { from: string | null; to: string | null; courseId: string | null; exam: string | null }
export interface ReportColumn { key: string; label: string }
export interface ReportResult {
  report: ReportKey;
  title: string;
  filters: ReportFilters;
  range: { fromUtc: string | null; toUtc: string | null; timezone: 'Asia/Kolkata' };
  summary: Array<{ label: string; value: number | string; kind?: 'currency' | 'count' }>;
  breakdown?: Array<{ label: string; rows: Array<{ key: string; count: number; amount?: number }> }>;
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  total: number;
  notes: string[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isCalendarDate = (v: string) => {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; // rejects 2026-13-01, 2026-02-30
};
export function parseFilters(sp: URLSearchParams): { filters: ReportFilters; error?: string } {
  const from = sp.get('from') || null;
  const to = sp.get('to') || null;
  if (from && !isCalendarDate(from)) return { filters: { from: null, to: null, courseId: null, exam: null }, error: 'from must be YYYY-MM-DD.' };
  if (to && !isCalendarDate(to)) return { filters: { from: null, to: null, courseId: null, exam: null }, error: 'to must be YYYY-MM-DD.' };
  if (from && to && from > to) return { filters: { from, to, courseId: null, exam: null }, error: 'from must be on or before to.' };
  const courseId = (sp.get('courseId') || '').trim() || null;
  const exam = (sp.get('exam') || '').trim() || null;
  if (courseId && !/^[A-Za-z0-9_-]{1,64}$/.test(courseId)) return { filters: { from, to, courseId: null, exam: null }, error: 'Invalid courseId.' };
  if (exam && exam.length > 64) return { filters: { from, to, courseId: null, exam: null }, error: 'Invalid exam.' };
  return { filters: { from, to, courseId, exam } };
}

function istBounds(f: ReportFilters) {
  const fromUtc = f.from ? new Date(`${f.from}T00:00:00.000+05:30`).toISOString() : null;
  const toUtc = f.to ? new Date(`${f.to}T23:59:59.999+05:30`).toISOString() : null;
  return { fromUtc, toUtc };
}
const inRange = (isoTs: string | null | undefined, b: { fromUtc: string | null; toUtc: string | null }) => {
  if (!isoTs) return !b.fromUtc && !b.toUtc;
  const t = new Date(isoTs).getTime();
  if (Number.isNaN(t)) return false;
  if (b.fromUtc && t < new Date(b.fromUtc).getTime()) return false;
  if (b.toUtc && t > new Date(b.toUtc).getTime()) return false;
  return true;
};
const istDay = (isoTs: string) => new Date(new Date(isoTs).getTime() + 330 * 60000).toISOString().slice(0, 10);
const money = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

/** Course ids allowed by the course/exam filters, or null when unrestricted. */
function allowedCourseIds(f: ReportFilters): Set<string> | null {
  if (!f.courseId && !f.exam) return null;
  const courses = readCoursesFromDb() as any[];
  let ids = courses.map((c) => String(c.id));
  if (f.exam) ids = courses.filter((c) => norm(c.exam) === norm(f.exam) || norm(c.examTag) === norm(f.exam)).map((c) => String(c.id));
  if (f.courseId) ids = ids.filter((id) => id === f.courseId);
  return new Set(ids);
}
const courseTitles = () => new Map((readCoursesFromDb() as any[]).map((c) => [String(c.id), String(c.title)]));

/** SQL WHERE fragments for a timestamp column and an optional course column. */
function sqlWhere(col: string, b: { fromUtc: string | null; toUtc: string | null }, courseCol: string | null, courses: Set<string> | null, start = 1) {
  const parts: string[] = [];
  const params: unknown[] = [];
  let i = start;
  if (b.fromUtc) { parts.push(`${col} >= $${i++}`); params.push(b.fromUtc); }
  if (b.toUtc) { parts.push(`${col} <= $${i++}`); params.push(b.toUtc); }
  if (courseCol && courses) {
    if (courses.size === 0) parts.push('FALSE');
    else { parts.push(`${courseCol} = ANY($${i++}::text[])`); params.push([...courses]); }
  }
  return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

const countBy = (rows: any[], key: string, amountKey?: string) => {
  const m = new Map<string, { count: number; amount: number }>();
  for (const r of rows) {
    const k = String(r[key] ?? 'UNKNOWN');
    const e = m.get(k) || { count: 0, amount: 0 };
    e.count++;
    if (amountKey) e.amount += Number(r[amountKey] || 0);
    m.set(k, e);
  }
  return [...m.entries()].sort((a, b) => b[1].count - a[1].count).map(([k, v]) => ({ key: k, count: v.count, ...(amountKey ? { amount: money(v.amount) } : {}) }));
};

export async function runReport(key: ReportKey, f: ReportFilters): Promise<ReportResult> {
  const b = istBounds(f);
  const base = { report: key, title: REPORT_DEFS[key].title, filters: f, range: { ...b, timezone: 'Asia/Kolkata' as const } };
  const courses = allowedCourseIds(f);
  const titles = courseTitles();
  const notes: string[] = [];

  if (key === 'registrations') {
    const db = AuthDb.getDb();
    const clauses = ["role = 'STUDENT'"];
    const params: unknown[] = [];
    if (b.fromUtc) { clauses.push('createdAt >= ?'); params.push(b.fromUtc); }
    if (b.toUtc) { clauses.push('createdAt <= ?'); params.push(b.toUtc); }
    if (f.exam) { clauses.push('LOWER(TRIM(COALESCE(targetExam, \'\'))) = ?'); params.push(norm(f.exam)); }
    const rows = db.prepare(`SELECT id, fullName, email, targetExam, isActive, createdAt FROM users WHERE ${clauses.join(' AND ')} ORDER BY createdAt DESC`).all(...(params as any[])) as any[];
    if (f.courseId) notes.push('The course filter does not apply to registrations (students register before choosing a course).');
    return {
      ...base,
      summary: [
        { label: 'Students registered', value: rows.length, kind: 'count' },
        { label: 'Active accounts', value: rows.filter((r) => Number(r.isActive) === 1).length, kind: 'count' },
        { label: 'Deactivated accounts', value: rows.filter((r) => Number(r.isActive) !== 1).length, kind: 'count' },
      ],
      breakdown: [
        { label: 'By target exam', rows: countBy(rows.map((r) => ({ ...r, exam: r.targetExam || 'Not specified' })), 'exam') },
        { label: 'By day (IST)', rows: countBy(rows.map((r) => ({ day: istDay(r.createdAt) })), 'day').sort((x, y) => (x.key < y.key ? 1 : -1)) },
      ],
      columns: [{ key: 'id', label: 'Student ID' }, { key: 'fullName', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'targetExam', label: 'Target exam' }, { key: 'status', label: 'Status' }, { key: 'createdAt', label: 'Registered at' }],
      rows: rows.map((r) => ({ id: r.id, fullName: r.fullName, email: r.email, targetExam: r.targetExam || '', status: Number(r.isActive) === 1 ? 'Active' : 'Deactivated', createdAt: r.createdAt })),
      total: rows.length,
      notes,
    };
  }

  if (key === 'tests') {
    const papers = new Map(readTestSeriesFromDb().map((t: any) => [Number(t.id), t]));
    const split = partitionStaffAttempts(readTestAttemptsFromDb().filter((a: any) => inRange(a.startedAt, b)));
    let attempts = split.student;
    notes.push(`${STAFF_EXCLUSION_NOTE} Excluded in this period: ${split.staff.length}.`);
    notes.push(`${TEST_DATA_EXCLUSION_NOTE} Excluded in this period: ${split.test.length}.`);
    if (f.exam) attempts = attempts.filter((a: any) => norm(papers.get(Number(a.paperId))?.examTag) === norm(f.exam));
    if (f.courseId) notes.push('Test papers are not linked to courses; use the exam filter instead.');
    const byPaper = new Map<number, any[]>();
    for (const a of attempts) byPaper.set(Number(a.paperId), [...(byPaper.get(Number(a.paperId)) || []), a]);
    const rows = [...byPaper.entries()].map(([pid, list]) => {
      const done = list.filter((a) => a.status === 'COMPLETED');
      const pct = done.map((a) => (a.result && Number(a.result.maximumMarks) > 0 ? (Number(a.result.finalScore) / Number(a.result.maximumMarks)) * 100 : null)).filter((v): v is number => v !== null && Number.isFinite(v));
      return {
        paperId: pid,
        title: papers.get(pid)?.title || `Test #${pid} (deleted)`,
        examTag: papers.get(pid)?.examTag || '',
        attempts: list.length,
        students: new Set(list.map((a) => String(a.studentId))).size,
        completed: done.length,
        inProgress: list.filter((a) => a.status === 'IN_PROGRESS').length,
        abandoned: list.filter((a) => a.status === 'ABANDONED').length,
        averageScorePercent: pct.length ? Math.round((pct.reduce((s, v) => s + v, 0) / pct.length) * 10) / 10 : '',
      };
    }).sort((x, y) => y.attempts - x.attempts);
    return {
      ...base,
      summary: [
        { label: 'Attempts started', value: attempts.length, kind: 'count' },
        { label: 'Students participating', value: new Set(attempts.map((a: any) => String(a.studentId))).size, kind: 'count' },
        { label: 'Completed attempts', value: attempts.filter((a: any) => a.status === 'COMPLETED').length, kind: 'count' },
        { label: 'Papers attempted', value: rows.length, kind: 'count' },
      ],
      columns: [{ key: 'paperId', label: 'Paper ID' }, { key: 'title', label: 'Test paper' }, { key: 'examTag', label: 'Exam' }, { key: 'attempts', label: 'Attempts' }, { key: 'students', label: 'Students' }, { key: 'completed', label: 'Completed' }, { key: 'inProgress', label: 'In progress' }, { key: 'abandoned', label: 'Abandoned' }, { key: 'averageScorePercent', label: 'Avg score % (completed)' }],
      rows,
      total: rows.length,
      notes,
    };
  }

  if (key === 'doubts') {
    const { list } = await DoubtService.getAdminDoubts({});
    let open = (list as any[]).filter((d) => !['RESOLVED', 'CLOSED'].includes(String(d.status).toUpperCase()));
    open = open.filter((d) => inRange(d.createdAt || d.created_at, b));
    if (courses) open = open.filter((d) => courses.has(String(d.courseId ?? d.course_id)));
    const now = Date.now();
    const rows = open
      .map((d) => {
        const created = d.createdAt || d.created_at;
        return {
          id: d.id, title: d.title || d.subject || `Doubt #${d.id}`, status: d.status,
          course: titles.get(String(d.courseId ?? d.course_id)) || (d.courseId ?? d.course_id ? `Course #${d.courseId ?? d.course_id}` : ''),
          subject: d.subject || '', createdAt: created,
          ageDays: created ? Math.floor((now - new Date(created).getTime()) / 86400000) : '',
        };
      })
      .sort((x, y) => (String(x.createdAt) < String(y.createdAt) ? -1 : 1));
    return {
      ...base,
      summary: [
        { label: 'Pending doubts', value: rows.length, kind: 'count' },
        { label: 'Pending more than 2 days', value: rows.filter((r) => Number(r.ageDays) > 2).length, kind: 'count' },
        { label: 'Pending more than 7 days', value: rows.filter((r) => Number(r.ageDays) > 7).length, kind: 'count' },
      ],
      breakdown: [{ label: 'By status', rows: countBy(rows, 'status') }],
      columns: [{ key: 'id', label: 'Doubt ID' }, { key: 'title', label: 'Title' }, { key: 'status', label: 'Status' }, { key: 'course', label: 'Course' }, { key: 'subject', label: 'Subject' }, { key: 'createdAt', label: 'Raised at' }, { key: 'ageDays', label: 'Age (days)' }],
      rows,
      total: rows.length,
      notes,
    };
  }

  const db = await getCommerceDb();

  if (key === 'enrolments') {
    const w = sqlWhere('e.enrolled_at', b, 'e.course_id', courses);
    const rows = (await db.query(`SELECT e.id, e.user_id, e.course_id, e.access_state, e.enrollment_source, e.settlement_status, e.enrolled_at, o.order_number FROM commerce.enrollments e LEFT JOIN commerce.orders o ON o.id = e.order_id ${w.where} ORDER BY e.enrolled_at DESC`, w.params)).rows as any[];
    const withAccess = rows.filter((r) => ['ACTIVE', 'PROVISIONED'].includes(r.access_state));
    return {
      ...base,
      summary: [
        { label: 'Enrolment records', value: rows.length, kind: 'count' },
        { label: 'With course access (ACTIVE + PROVISIONED)', value: withAccess.length, kind: 'count' },
        { label: 'Distinct students', value: new Set(rows.map((r) => String(r.user_id))).size, kind: 'count' },
      ],
      breakdown: [
        { label: 'Course-wise (with access)', rows: countBy(withAccess.map((r) => ({ course: titles.get(String(r.course_id)) || `Course #${r.course_id}` })), 'course') },
        { label: 'By access state', rows: countBy(rows, 'access_state') },
        { label: 'By source', rows: countBy(rows, 'enrollment_source') },
      ],
      columns: [{ key: 'enrolledAt', label: 'Enrolled at' }, { key: 'userId', label: 'Student ID' }, { key: 'course', label: 'Course' }, { key: 'accessState', label: 'Access state' }, { key: 'source', label: 'Source' }, { key: 'settlementStatus', label: 'Settlement status' }, { key: 'orderNumber', label: 'Order' }],
      rows: rows.map((r) => ({ enrolledAt: r.enrolled_at instanceof Date ? r.enrolled_at.toISOString() : r.enrolled_at, userId: Number(r.user_id), course: titles.get(String(r.course_id)) || `Course #${r.course_id}`, accessState: r.access_state, source: r.enrollment_source, settlementStatus: r.settlement_status, orderNumber: r.order_number || '' })),
      total: rows.length,
      notes: ['Enrolments are read-only. Legacy and quarantined enrolments are shown as recorded and are never modified by reports.'],
    };
  }

  if (key === 'orders') {
    const w = sqlWhere('created_at', b, 'course_id', courses);
    const rows = (await db.query(`SELECT order_number, user_id, course_id, original_amount, discount_amount, net_payable_amount, coupon_code, status, created_at, billing_email FROM commerce.orders ${w.where} ORDER BY created_at DESC`, w.params)).rows as any[];
    const isPaid = (r: any) => r.status === 'PAID' || r.status === 'PARTIALLY_REFUNDED' || r.status === 'REFUNDED' || r.status === 'REFUND_REQUESTED';
    const paidSplit = splitByClassification(rows.filter(isPaid), (r) => r.net_payable_amount);
    const orderSplit = splitByClassification(rows, (r) => r.net_payable_amount);
    return {
      ...base,
      summary: [
        { label: 'Orders created', value: rows.length, kind: 'count' },
        { label: 'Paid orders', value: rows.filter((r) => r.status === 'PAID' || r.status === 'PARTIALLY_REFUNDED' || r.status === 'REFUNDED' || r.status === 'REFUND_REQUESTED').length, kind: 'count' },
        { label: 'Pending payment', value: rows.filter((r) => r.status === 'PENDING_PAYMENT').length, kind: 'count' },
        { label: 'Failed or cancelled', value: rows.filter((r) => r.status === 'FAILED' || r.status === 'CANCELLED').length, kind: 'count' },
        { label: 'Genuine commercial paid orders (excludes test orders)', value: paidSplit.genuine.count, kind: 'count' },
        { label: 'Test orders (designated test identities, all statuses)', value: orderSplit.test.count, kind: 'count' },
      ],
      breakdown: [
        { label: 'By status (order value)', rows: countBy(rows, 'status', 'net_payable_amount') },
        { label: 'Test-order analysis: test orders by status (order value)', rows: countBy(rows.filter((r) => classifyOrder(r) === 'TEST'), 'status', 'net_payable_amount') },
      ],
      columns: [{ key: 'createdAt', label: 'Created at' }, { key: 'orderNumber', label: 'Order' }, { key: 'userId', label: 'Student ID' }, { key: 'course', label: 'Course' }, { key: 'originalAmount', label: 'List price (INR)' }, { key: 'discountAmount', label: 'Discount (INR)' }, { key: 'netPayable', label: 'Payable, tax-inclusive (INR)' }, { key: 'couponCode', label: 'Coupon' }, { key: 'status', label: 'Status' }, { key: 'classification', label: 'Classification' }],
      rows: rows.map((r) => ({ createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at, orderNumber: r.order_number, userId: Number(r.user_id), course: titles.get(String(r.course_id)) || `Course #${r.course_id}`, originalAmount: money(r.original_amount), discountAmount: money(r.discount_amount), netPayable: money(r.net_payable_amount), couponCode: r.coupon_code || '', status: r.status, classification: classifyOrder(r) })),
      total: rows.length,
      notes: ['Order value is what was payable, not revenue. Revenue is recognised only from SETTLED payments (see the Revenue report).', TEST_ORDER_REPORTING_NOTE],
    };
  }

  if (key === 'payments' || key === 'revenue') {
    const pw = sqlWhere('p.settled_at', b, 'o.course_id', courses);
    const payments = (await db.query(`SELECT p.gateway_name, p.gateway_payment_id, p.amount, p.settlement_status, p.settled_at, o.order_number, o.course_id, o.user_id, o.billing_email FROM commerce.payments p JOIN commerce.orders o ON o.id = p.order_id ${pw.where} ORDER BY p.settled_at DESC`, pw.params)).rows as any[];
    const aw = sqlWhere('a.initiated_at', b, 'o.course_id', courses);
    const attempts = (await db.query(`SELECT a.status, a.attempted_amount FROM commerce.payment_attempts a JOIN commerce.orders o ON o.id = a.order_id ${aw.where}`, aw.params)).rows as any[];
    const rw = sqlWhere('r.created_at', b, 'o.course_id', courses);
    const refunds = (await db.query(`SELECT r.amount, r.status, o.billing_email FROM commerce.refunds r JOIN commerce.orders o ON o.id = r.order_id ${rw.where}`, rw.params)).rows as any[];
    const settled = payments.filter((p) => p.settlement_status === 'SETTLED');
    const settledAmt = money(settled.reduce((s, p) => s + Number(p.amount), 0));
    const confirmedRefunds = refunds.filter((r) => r.status === 'CONFIRMED');
    const refundAmt = money(confirmedRefunds.reduce((s, r) => s + Number(r.amount), 0));
    const unverified = payments.filter((p) => p.settlement_status === 'UNVERIFIED_HISTORICAL');
    const attemptRows = countBy(attempts, 'status', 'attempted_amount');
    // Genuine vs test split. Reconciliation totals above stay over ALL records (test orders included).
    const settledSplit = splitByClassification(settled, (p) => p.amount);
    const refundSplit = splitByClassification(confirmedRefunds, (r) => r.amount);
    if (key === 'revenue') {
      const byCourse = new Map<string, { gross: number; count: number; genuineGross: number; testGross: number; testCount: number }>();
      for (const p of settled) {
        const t = titles.get(String(p.course_id)) || `Course #${p.course_id}`;
        const e = byCourse.get(t) || { gross: 0, count: 0, genuineGross: 0, testGross: 0, testCount: 0 };
        e.gross += Number(p.amount); e.count++;
        if (classifyOrder(p) === 'TEST') { e.testGross += Number(p.amount); e.testCount++; } else e.genuineGross += Number(p.amount);
        byCourse.set(t, e);
      }
      return {
        ...base,
        summary: [
          { label: 'Settled payments (gross)', value: settledAmt, kind: 'currency' },
          { label: 'Confirmed refunds', value: refundAmt, kind: 'currency' },
          { label: 'Net recognised revenue', value: money(settledAmt - refundAmt), kind: 'currency' },
          { label: 'Settled payment count', value: settled.length, kind: 'count' },
          { label: 'Unverified historical payments (not revenue)', value: money(unverified.reduce((s, p) => s + Number(p.amount), 0)), kind: 'currency' },
          { label: 'Genuine commercial settled payments (excludes test orders)', value: settledSplit.genuine.amount, kind: 'currency' },
          { label: 'Genuine commercial confirmed refunds', value: refundSplit.genuine.amount, kind: 'currency' },
          { label: 'Genuine commercial net revenue', value: money(settledSplit.genuine.amount - refundSplit.genuine.amount), kind: 'currency' },
          { label: 'Test-order settled payments (in reconciliation, not commercial)', value: settledSplit.test.amount, kind: 'currency' },
          { label: 'Test-order settled payment count', value: settledSplit.test.count, kind: 'count' },
          { label: 'Test-order confirmed refunds', value: refundSplit.test.amount, kind: 'currency' },
        ],
        breakdown: [
          { label: 'Settled revenue by course', rows: [...byCourse.entries()].sort((x, y) => y[1].gross - x[1].gross).map(([k, v]) => ({ key: k, count: v.count, amount: money(v.gross) })) },
          { label: 'Test-order analysis: settled test-order payments by course', rows: [...byCourse.entries()].filter(([, v]) => v.testCount > 0).map(([k, v]) => ({ key: k, count: v.testCount, amount: money(v.testGross) })) },
        ],
        columns: [{ key: 'course', label: 'Course' }, { key: 'payments', label: 'Settled payments' }, { key: 'gross', label: 'Gross settled, reconciliation (INR)' }, { key: 'genuineGross', label: 'Genuine commercial (INR)' }, { key: 'testGross', label: 'Test orders (INR)' }],
        rows: [...byCourse.entries()].map(([k, v]) => ({ course: k, payments: v.count, gross: money(v.gross), genuineGross: money(v.genuineGross), testGross: money(v.testGross) })),
        total: byCourse.size,
        notes: [
          'Settled payments (gross), Confirmed refunds and Net recognised revenue are GATEWAY RECONCILIATION totals: every settled payment and confirmed refund, test orders included.',
          TEST_ORDER_REPORTING_NOTE,
          'Amounts are tax-inclusive course prices as charged. Gateway fees are not deducted here (see Settlements).',
          'Refunds are counted in the period the refund was created, payments in the period they settled.',
        ],
      };
    }
    return {
      ...base,
      summary: [
        { label: 'Successful (SETTLED) payments', value: settled.length, kind: 'count' },
        { label: 'Successful payment amount', value: settledAmt, kind: 'currency' },
        { label: 'Payment attempts', value: attempts.length, kind: 'count' },
        { label: 'Failed attempts', value: attempts.filter((a) => a.status === 'FAILED').length, kind: 'count' },
        { label: 'Expired attempts', value: attempts.filter((a) => a.status === 'EXPIRED').length, kind: 'count' },
        { label: 'Genuine commercial SETTLED payment amount (excludes test orders)', value: settledSplit.genuine.amount, kind: 'currency' },
        { label: 'Test-order SETTLED payments (in reconciliation)', value: settledSplit.test.count, kind: 'count' },
      ],
      breakdown: [
        { label: 'Payment attempts by status (attempted amount)', rows: attemptRows },
        { label: 'Payment records by settlement status', rows: countBy(payments, 'settlement_status', 'amount') },
      ],
      columns: [{ key: 'settledAt', label: 'Recorded at' }, { key: 'orderNumber', label: 'Order' }, { key: 'userId', label: 'Student ID' }, { key: 'course', label: 'Course' }, { key: 'gateway', label: 'Gateway' }, { key: 'gatewayPaymentId', label: 'Gateway payment ID' }, { key: 'amount', label: 'Amount (INR)' }, { key: 'settlementStatus', label: 'Settlement status' }, { key: 'classification', label: 'Classification' }],
      rows: payments.map((p) => ({ settledAt: p.settled_at instanceof Date ? p.settled_at.toISOString() : p.settled_at, orderNumber: p.order_number, userId: Number(p.user_id), course: titles.get(String(p.course_id)) || `Course #${p.course_id}`, gateway: p.gateway_name, gatewayPaymentId: p.gateway_payment_id, amount: money(p.amount), settlementStatus: p.settlement_status, classification: classifyOrder(p) })),
      total: payments.length,
      notes: ['An attempt is a checkout hand-off to the gateway; it is not a payment. Only SETTLED payment records are successful payments.', 'Successful payment amount is the gateway reconciliation total (test orders included).', TEST_ORDER_REPORTING_NOTE],
    };
  }

  if (key === 'refunds') {
    const w = sqlWhere('r.created_at', b, 'o.course_id', courses);
    const rows = (await db.query(`SELECT r.amount, r.status, r.created_at, o.order_number, o.course_id, o.user_id, o.billing_email FROM commerce.refunds r JOIN commerce.orders o ON o.id = r.order_id ${w.where} ORDER BY r.created_at DESC`, w.params)).rows as any[];
    return {
      ...base,
      summary: [
        { label: 'Refund records', value: rows.length, kind: 'count' },
        { label: 'Confirmed refund amount', value: money(rows.filter((r) => r.status === 'CONFIRMED').reduce((s, r) => s + Number(r.amount), 0)), kind: 'currency' },
        { label: 'Requested / processing', value: rows.filter((r) => r.status === 'REQUESTED' || r.status === 'PROCESSING').length, kind: 'count' },
        { label: 'Genuine commercial confirmed refunds (excludes test orders)', value: splitByClassification(rows.filter((r) => r.status === 'CONFIRMED'), (r) => r.amount).genuine.amount, kind: 'currency' },
        { label: 'Test-order refund records', value: rows.filter((r) => classifyOrder(r) === 'TEST').length, kind: 'count' },
      ],
      breakdown: [{ label: 'By status', rows: countBy(rows, 'status', 'amount') }],
      columns: [{ key: 'createdAt', label: 'Created at' }, { key: 'orderNumber', label: 'Order' }, { key: 'userId', label: 'Student ID' }, { key: 'course', label: 'Course' }, { key: 'amount', label: 'Amount (INR)' }, { key: 'status', label: 'Status' }, { key: 'classification', label: 'Classification' }],
      rows: rows.map((r) => ({ createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at, orderNumber: r.order_number, userId: Number(r.user_id), course: titles.get(String(r.course_id)) || `Course #${r.course_id}`, amount: money(r.amount), status: r.status, classification: classifyOrder(r) })),
      total: rows.length,
      notes: ['Confirmed refund amount is the gateway reconciliation total (test orders included).', TEST_ORDER_REPORTING_NOTE],
    };
  }

  // coupons
  const w = sqlWhere('cr.redeemed_at', b, 'o.course_id', courses);
  const rows = (await db.query(`SELECT c.code, cr.redemption_status, cr.discount_amount, cr.redeemed_at, o.order_number, o.course_id FROM commerce.coupon_redemptions cr JOIN commerce.coupons c ON c.id = cr.coupon_id JOIN commerce.orders o ON o.id = cr.order_id ${w.where} ORDER BY cr.redeemed_at DESC`, w.params)).rows as any[];
  const byCode = new Map<string, { confirmed: number; reserved: number; released: number; discount: number }>();
  for (const r of rows) {
    const e = byCode.get(r.code) || { confirmed: 0, reserved: 0, released: 0, discount: 0 };
    if (r.redemption_status === 'CONFIRMED') { e.confirmed++; e.discount += Number(r.discount_amount); }
    else if (r.redemption_status === 'RESERVED') e.reserved++;
    else e.released++;
    byCode.set(r.code, e);
  }
  const out = [...byCode.entries()].map(([code, v]) => ({ code, confirmed: v.confirmed, reserved: v.reserved, releasedOrCancelled: v.released, confirmedDiscount: money(v.discount) })).sort((x, y) => y.confirmed - x.confirmed);
  return {
    ...base,
    summary: [
      { label: 'Confirmed redemptions', value: out.reduce((s, r) => s + r.confirmed, 0), kind: 'count' },
      { label: 'Discount given (confirmed)', value: money(out.reduce((s, r) => s + r.confirmedDiscount, 0)), kind: 'currency' },
      { label: 'Coupons used', value: out.filter((r) => r.confirmed > 0).length, kind: 'count' },
      { label: 'Reserved (checkout not completed)', value: out.reduce((s, r) => s + r.reserved, 0), kind: 'count' },
    ],
    columns: [{ key: 'code', label: 'Coupon' }, { key: 'confirmed', label: 'Confirmed' }, { key: 'reserved', label: 'Reserved' }, { key: 'releasedOrCancelled', label: 'Released / cancelled' }, { key: 'confirmedDiscount', label: 'Confirmed discount (INR)' }],
    rows: out,
    total: out.length,
    notes: ['Only CONFIRMED redemptions (paid orders) count as coupon usage; reservations are held during checkout and may be released.'],
  };
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(columns: ReportColumn[], rows: Record<string, unknown>[]): string {
  const lines = [columns.map((c) => csvCell(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c.key])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n'; // BOM so Excel opens UTF-8 correctly
}
