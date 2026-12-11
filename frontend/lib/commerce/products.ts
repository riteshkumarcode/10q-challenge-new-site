// ==============================================================================
// 10Q CHALLENGE — purchasable products (Student LMS completion, Workstream 3/4)
//
// The commerce engine (orders, PayU verification, commerce.settle_payment_authoritative,
// enrolments, refunds, chargebacks, reconciliation, pending-order expiry) is keyed by a product
// key stored in the existing `course_id` columns. Two product types exist:
//
//   COURSE       key = the Course Master id            e.g. "2"
//   TEST_SERIES  key = "TS:" + the test paper id       e.g. "TS:4"
//
// Using a namespaced key reuses every verified settlement / entitlement / refund / chargeback rule
// unchanged for test series, with no schema change. Course-only code (classroom, course
// listings, learning progress) only ever accepts numeric course ids, so a "TS:" key can never be
// mistaken for a course.
//
// Access rule (identical for both product types, see LearningProgressService):
//   settlement SETTLED / UNVERIFIED_HISTORICAL, or a COMPLIMENTARY_GRANT / OWNER_TEST (Super Admin
//   test enrolment, no order or payment), AND
//   access_state ACTIVE / PROVISIONED.
// ==============================================================================
import { getCommerceDb } from './db';
import { getTestSeriesById } from '../db/test-series';

export type ProductType = 'COURSE' | 'TEST_SERIES';
export const TEST_SERIES_KEY_PREFIX = 'TS:';

/** SQL predicate (on alias `e`) for an enrolment that currently grants access. */
export const ACCESS_GRANTING_ENROLMENT_SQL = `(e.settlement_status IN ('SETTLED', 'UNVERIFIED_HISTORICAL')
      OR (e.enrollment_source IN ('COMPLIMENTARY_GRANT', 'OWNER_TEST') AND e.settlement_status = 'NOT_APPLICABLE'))
  AND e.access_state IN ('ACTIVE', 'PROVISIONED')`;

export function testSeriesProductKey(paperId: number | string): string {
  const n = Number(paperId);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`INVALID_TEST_SERIES_ID: ${paperId}`);
  return `${TEST_SERIES_KEY_PREFIX}${n}`;
}

export function parseProductKey(key: unknown): { type: ProductType; id: number } | null {
  const s = String(key ?? '').trim();
  const ts = /^TS:(\d{1,9})$/.exec(s);
  if (ts) return { type: 'TEST_SERIES', id: Number(ts[1]) };
  if (/^\d{1,9}$/.test(s) && Number(s) > 0) return { type: 'COURSE', id: Number(s) };
  return null;
}

export function isTestSeriesKey(key: unknown): boolean {
  return parseProductKey(key)?.type === 'TEST_SERIES';
}

/** Price of a test paper in INR (0 or missing = free). */
export function testPaperPrice(paper: any): number {
  const p = Number(paper?.price ?? 0);
  return Number.isFinite(p) && p > 0 ? p : 0;
}

/**
 * The test paper as a purchasable catalogue entry, shaped like a Course Master record so the
 * existing pricing / purchasability rules apply unchanged:
 *   * only PUBLISHED papers are purchasable (Draft / Archived -> not purchasable);
 *   * a paper whose availability window has closed (endDate) is not purchasable;
 *   * free papers (price 0) are never sold.
 */
export function testSeriesCatalogueEntry(paperId: number): any | null {
  const paper = getTestSeriesById(paperId);
  if (!paper) return null;
  const price = testPaperPrice(paper);
  const published = String(paper.status) === 'Published';
  return {
    id: testSeriesProductKey(paper.id),
    productType: 'TEST_SERIES' as ProductType,
    paperId: paper.id,
    slug: testSeriesProductKey(paper.id),
    title: `Test Series: ${paper.title}`,
    price,
    discountedPrice: price,
    originalPrice: Number((paper as any).originalPrice ?? price) || price,
    isActive: published && price > 0,
    status: published && price > 0 ? 'active' : 'archived',
    expiryDate: paper.endDate || null,
  };
}

/** Does the student hold a current, access-granting entitlement for this product key? */
export async function hasProductEntitlement(userId: number, productKey: string): Promise<boolean> {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0 || !parseProductKey(productKey)) return false;
  const db = await getCommerceDb();
  const r = await db.query(
    `SELECT 1 FROM commerce.enrollments e WHERE e.user_id = $1 AND e.course_id = $2 AND ${ACCESS_GRANTING_ENROLMENT_SQL} LIMIT 1`,
    [uid, String(productKey)]
  );
  return r.rows.length > 0;
}

/** Test paper ids the student currently holds a purchased / granted entitlement for. */
export async function entitledTestSeriesIds(userId: number): Promise<number[]> {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return [];
  const db = await getCommerceDb();
  const r = await db.query(
    `SELECT DISTINCT e.course_id FROM commerce.enrollments e WHERE e.user_id = $1 AND e.course_id LIKE 'TS:%' AND ${ACCESS_GRANTING_ENROLMENT_SQL}`,
    [uid]
  );
  return r.rows.map((x: any) => parseProductKey(x.course_id)).filter((p: any) => p && p.type === 'TEST_SERIES').map((p: any) => p.id);
}

export type TestAccessDecision =
  | { allowed: true; basis: 'FREE' | 'ENTITLEMENT' | 'STAFF_PREVIEW' }
  | { allowed: false; code: 'PURCHASE_REQUIRED'; price: number; productKey: string };

/**
 * Server-side decision: may this user START a new attempt on this paper?
 * Never uses browser-supplied prices, ids or flags: price comes from the test-series store,
 * entitlement from commerce.enrollments, staff status from the authenticated session's role.
 *   * free papers: any authenticated user;
 *   * paid papers: an access-granting TEST_SERIES entitlement;
 *   * staff preview: ADMIN accounts whose admin role may manage test series (SUPER_ADMIN,
 *     ACADEMIC_MANAGER). Their attempts are already excluded from student statistics.
 */
export async function decideTestStartAccess(
  user: { id: number; role?: string; adminRole?: string | null },
  paper: any,
  canManageTestSeries: boolean
): Promise<TestAccessDecision> {
  const price = testPaperPrice(paper);
  if (price <= 0) return { allowed: true, basis: 'FREE' };
  const productKey = testSeriesProductKey(paper.id);
  if (user.role === 'ADMIN' && canManageTestSeries) return { allowed: true, basis: 'STAFF_PREVIEW' };
  if (await hasProductEntitlement(user.id, productKey)) return { allowed: true, basis: 'ENTITLEMENT' };
  return { allowed: false, code: 'PURCHASE_REQUIRED', price, productKey };
}

/**
 * Display title for any product key (admin listings, order history, notices).
 * Course keys use the supplied course-title lookup; test-series keys use the test-series store.
 */
export function productDisplayTitle(key: unknown, courseTitle: (id: string) => string | undefined): string {
  const p = parseProductKey(key);
  if (p?.type === 'TEST_SERIES') {
    const paper = getTestSeriesById(p.id);
    return paper ? `Test Series: ${paper.title}` : `Test Series #${p.id}`;
  }
  return courseTitle(String(key)) || `Course #${key}`;
}

export function productTypeOf(key: unknown): ProductType {
  return isTestSeriesKey(key) ? 'TEST_SERIES' : 'COURSE';
}
