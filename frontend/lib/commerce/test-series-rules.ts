// Pure Test Series selling / access rules (no database access). Full description:
// lib/commerce/test-series-access.ts.
import { testSeriesProductKey } from './product-keys';

export type TestSeriesSaleModel = 'COURSE' | 'STANDALONE' | 'FREE';
export type TestSeriesAccessBasis = 'COURSE_ENROLMENT' | 'PURCHASE' | 'FREE' | 'STAFF_PREVIEW';
export type TestSeriesDenialCode = 'NOT_PUBLISHED' | 'COURSE_ENROLMENT_REQUIRED' | 'PURCHASE_REQUIRED' | 'NOT_AVAILABLE';

export interface StudentEntitlements {
  /** Course ids (Course Master) with a current access-granting enrolment. */
  courseIds: Set<number>;
  /** Test series ids with a current access-granting "TS:<id>" enrolment. */
  testSeriesIds: Set<number>;
}

export interface TestSeriesAccessDecision {
  allowed: boolean;
  basis: TestSeriesAccessBasis | null;
  code: TestSeriesDenialCode | null;
  saleModel: TestSeriesSaleModel;
  courseId: number | null;
  /** Product to buy when access is missing: "<courseId>" for linked series, "TS:<id>" for independent ones. */
  productKey: string | null;
  price: number;
}

const positiveInt = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export function linkedCourseId(series: any): number | null {
  return positiveInt(series?.courseId);
}

export function isPublished(series: any): boolean {
  return String(series?.status) === 'Published';
}

/** Public catalogue visibility (missing = visible, the behaviour before the setting existed). */
export function isShownOnPublicSite(series: any): boolean {
  return series?.showOnPublicSite !== false;
}

export function standalonePrice(series: any): number {
  const p = Number(series?.price ?? 0);
  return Number.isFinite(p) && p > 0 ? p : 0;
}

export function saleModelOf(series: any): TestSeriesSaleModel {
  if (linkedCourseId(series)) return 'COURSE';
  return standalonePrice(series) > 0 ? 'STANDALONE' : series?.isFree === true ? 'FREE' : 'STANDALONE';
}

function windowClosed(series: any): boolean {
  if (!series?.endDate) return false;
  const end = new Date(series.endDate).getTime();
  return Number.isFinite(end) && end < Date.now();
}

/** Listed in the public catalogue: Published and shown on the public website. */
export function isPubliclyListed(series: any): boolean {
  return isPublished(series) && isShownOnPublicSite(series);
}

/**
 * May a NEW standalone order be created for "TS:<id>"? Only an independent, published, publicly shown,
 * paid series whose availability window is open. Course-linked series are bought through their course.
 */
export function isStandalonePurchasable(series: any): boolean {
  return !!series && !linkedCourseId(series) && isPublished(series) && isShownOnPublicSite(series) && standalonePrice(series) > 0 && !windowClosed(series);
}

/**
 * Entitlement part of the decision (publication handled separately): does this student hold the
 * right to use this series? Pure function of the series record and the loaded entitlements.
 */
export function entitlementBasis(series: any, ent: StudentEntitlements): TestSeriesAccessBasis | null {
  const id = positiveInt(series?.id);
  if (!id) return null;
  const courseId = linkedCourseId(series);
  // A linked series is shown under its course when the student holds the course, even if it was
  // also granted individually; an individual ("TS:<id>") grant is always honoured on its own.
  if (courseId && ent.courseIds.has(courseId)) return 'COURSE_ENROLMENT';
  if (ent.testSeriesIds.has(id)) return 'PURCHASE';
  if (courseId) return null;
  if (saleModelOf(series) === 'FREE') return 'FREE';
  return null;
}

/**
 * May this user START (or open) this series now?
 *   * must be Published (Draft / Archived refused, also for entitled students);
 *   * staff who may manage test series may preview any published series;
 *   * otherwise a course enrolment (linked), a TS entitlement, or an explicitly free series.
 */
export function decideTestSeriesAccess(
  user: { id: number; role?: string | null },
  series: any,
  ent: StudentEntitlements,
  canManageTestSeries: boolean
): TestSeriesAccessDecision {
  const courseId = linkedCourseId(series);
  const saleModel = saleModelOf(series);
  const price = courseId ? 0 : standalonePrice(series);
  const productKey = courseId ? String(courseId) : positiveInt(series?.id) ? testSeriesProductKey(series.id) : null;
  const base = { saleModel, courseId, productKey, price };
  if (!series || !isPublished(series)) return { ...base, allowed: false, basis: null, code: 'NOT_PUBLISHED' };
  if (user?.role === 'ADMIN' && canManageTestSeries) return { ...base, allowed: true, basis: 'STAFF_PREVIEW', code: null };
  const basis = entitlementBasis(series, ent);
  if (basis) return { ...base, allowed: true, basis, code: null };
  if (courseId) return { ...base, allowed: false, basis: null, code: 'COURSE_ENROLMENT_REQUIRED' };
  return { ...base, allowed: false, basis: null, code: price > 0 ? 'PURCHASE_REQUIRED' : 'NOT_AVAILABLE' };
}

/**
 * May the student SEE this series in the student area (listing / detail)? Never reveals a hidden
 * series to a student who has no access to it, and never reveals Draft series to students.
 */
export function isVisibleToStudent(series: any, decision: TestSeriesAccessDecision): boolean {
  if (!isPublished(series)) return false;
  if (decision.allowed) return true;
  return isShownOnPublicSite(series);
}

/** Validation of the selling fields an administrator saves (create / edit). */
export function validateSellingFields(input: { courseId?: number | null; price?: unknown; isFree?: unknown; status?: string }): string | null {
  const price = Number(input.price ?? 0);
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000) return 'Price must be a number between 0 and 10,00,000.';
  if (Math.round(price * 100) !== price * 100) return 'Price can have at most two decimal places.';
  if (input.courseId) return null; // linked: priced and sold through the course
  if (input.status === 'Published' && price <= 0 && input.isFree !== true) {
    return 'An independent test series needs a price before it can be published, or tick "Free for every signed-in student" to make it free on purpose.';
  }
  if (price > 0 && input.isFree === true) return 'A free test series cannot also have a price. Set the price to 0 or untick "Free".';
  return null;
}
