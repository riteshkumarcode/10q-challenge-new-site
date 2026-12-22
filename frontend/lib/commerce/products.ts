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
import { decideForUser, isStandalonePurchasable, linkedCourseId, standalonePrice } from './test-series-access';
import { isInHiddenCategory } from '../testseries/categories';
import { getProgramById, activeFreeEnrolmentCount } from '../mentorship/programs';

export { ACCESS_GRANTING_ENROLMENT_SQL, TEST_SERIES_KEY_PREFIX, MENTORSHIP_KEY_PREFIX, testSeriesProductKey, mentorshipProductKey, parseProductKey, isTestSeriesKey, isMentorshipKey, isCourseKey } from './product-keys';
export type { ProductType } from './product-keys';
import { ACCESS_GRANTING_ENROLMENT_SQL, testSeriesProductKey, mentorshipProductKey, parseProductKey, isTestSeriesKey, type ProductType } from './product-keys';

/** Price of a test paper in INR (0 or missing = free). */
export function testPaperPrice(paper: any): number {
  const p = Number(paper?.price ?? 0);
  return Number.isFinite(p) && p > 0 ? p : 0;
}

/**
 * The test paper as a catalogue entry, shaped like a Course Master record so the existing
 * pricing / purchasability rules apply unchanged. Purchasable (isActive) ONLY when the series is
 * sold on its own (lib/commerce/test-series-access.ts isStandalonePurchasable):
 *   * independent (no course: a course-linked series is bought through its course, never twice);
 *   * Published and shown on the public website (hidden / Draft / Archived -> not purchasable);
 *   * paid (free papers are never sold) and its availability window still open;
 *   * not in a Hidden exam category (lib/testseries/categories.ts).
 * `grantable` is the Super Admin manual-grant rule: any series that is not Archived (a hidden or
 * course-linked series can still be granted individually).
 */
export function testSeriesCatalogueEntry(paperId: number): any | null {
  const paper = getTestSeriesById(paperId);
  if (!paper) return null;
  const price = standalonePrice(paper);
  // A series in a Hidden exam category is not offered for NEW orders. Existing purchases and grants
  // are untouched; complimentary grants follow `grantable` below.
  const purchasable = isStandalonePurchasable(paper) && !isInHiddenCategory(paper);
  return {
    id: testSeriesProductKey(paper.id),
    productType: 'TEST_SERIES' as ProductType,
    paperId: paper.id,
    slug: testSeriesProductKey(paper.id),
    title: `Test Series: ${paper.title}`,
    price,
    discountedPrice: price,
    originalPrice: Number((paper as any).originalPrice ?? price) || price,
    isActive: purchasable,
    status: purchasable ? 'active' : 'archived',
    grantable: String(paper.status) !== 'Archived',
    linkedCourseId: linkedCourseId(paper),
    expiryDate: paper.endDate || null,
  };
}

/**
 * A paid mentorship program as a catalogue entry (shaped like a Course Master record so the
 * existing pricing / purchasability rules apply). Purchasable only while the program is
 * PUBLISHED, paid, enrolment is OPEN and free-enrolment seats have not filled it; paid seats are
 * checked at order creation (paidMentorshipSeatsTaken). Free programs are never sold.
 */
export function mentorshipCatalogueEntry(programId: number): any | null {
  const p = getProgramById(programId);
  if (!p) return null;
  const price = Number(p.fee) || 0;
  const seatsFull = p.seats ? activeFreeEnrolmentCount(p.id) >= p.seats : false;
  const purchasable = p.visibility === 'PUBLISHED' && price > 0 && p.enrollmentStatus === 'OPEN' && !seatsFull;
  return {
    id: mentorshipProductKey(p.id),
    productType: 'MENTORSHIP' as ProductType,
    programId: p.id,
    slug: mentorshipProductKey(p.id),
    title: `Mentorship: ${p.name}`,
    price,
    discountedPrice: price,
    originalPrice: Number(p.originalFee ?? price) || price,
    isActive: purchasable,
    status: purchasable ? 'active' : 'archived',
    grantable: p.visibility !== 'DRAFT',
    seats: p.seats,
    expiryDate: null,
  };
}

/** Current access-granting paid enrolments of a mentorship program (for the seat limit). */
export async function paidMentorshipSeatsTaken(programId: number): Promise<number> {
  const db = await getCommerceDb();
  const r = await db.query(
    `SELECT COUNT(DISTINCT e.user_id)::int AS n FROM commerce.enrollments e WHERE e.course_id = $1 AND ${ACCESS_GRANTING_ENROLMENT_SQL}`,
    [mentorshipProductKey(programId)]
  );
  return Number(r.rows[0]?.n || 0);
}

/** Mentorship program ids the student holds a paid / granted entitlement for. */
export async function entitledMentorshipIds(userId: number): Promise<number[]> {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return [];
  const db = await getCommerceDb();
  const r = await db.query(
    `SELECT DISTINCT e.course_id FROM commerce.enrollments e WHERE e.user_id = $1 AND e.course_id LIKE 'MP:%' AND ${ACCESS_GRANTING_ENROLMENT_SQL}`,
    [uid]
  );
  return r.rows.map((x: any) => parseProductKey(x.course_id)).filter((p: any) => p && p.type === 'MENTORSHIP').map((p: any) => p.id);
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
  | { allowed: true; basis: 'FREE' | 'ENTITLEMENT' | 'COURSE_ENROLMENT' | 'STAFF_PREVIEW' }
  | { allowed: false; code: 'PURCHASE_REQUIRED' | 'COURSE_ENROLMENT_REQUIRED' | 'NOT_PUBLISHED' | 'NOT_AVAILABLE'; price: number; productKey: string | null; courseId: number | null };

/**
 * Server-side decision: may this user START a new attempt on this paper (or open its material)?
 * Delegates to lib/commerce/test-series-access.ts (course-linked series open with the course
 * enrolment; independent series need their own TS entitlement or an explicit free flag).
 */
export async function decideTestStartAccess(
  user: { id: number; role?: string; adminRole?: string | null },
  paper: any,
  canManageTestSeries: boolean
): Promise<TestAccessDecision> {
  const d = await decideForUser(user as any, paper, canManageTestSeries);
  if (d.allowed) return { allowed: true, basis: d.basis === 'PURCHASE' ? 'ENTITLEMENT' : (d.basis as any) };
  return { allowed: false, code: d.code as any, price: d.price, productKey: d.productKey, courseId: d.courseId };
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
  if (p?.type === 'MENTORSHIP') {
    const program = getProgramById(p.id);
    return program ? `Mentorship: ${program.name}` : `Mentorship #${p.id}`;
  }
  return courseTitle(String(key)) || `Course #${key}`;
}

export function productTypeOf(key: unknown): ProductType {
  const p = parseProductKey(key);
  return p?.type === 'MENTORSHIP' ? 'MENTORSHIP' : isTestSeriesKey(key) ? 'TEST_SERIES' : 'COURSE';
}
