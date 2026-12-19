// Pure Test Series selling / access rules (no database access). Full description:
// lib/commerce/test-series-access.ts.
//
// Selling model (Test Series platform, supersedes the 2026-12-14 either/or rule):
//   INDEPENDENT SALE  series.independentSale.enabled (legacy default: enabled when the series has no
//                     courseId). Sold as "TS:<id>" at series.price while sales are active.
//   COURSE BUNDLES    rows of test-series-bundles.json (seriesId, courseId, ACTIVE, optional window).
//                     A current enrolment in a bundled course opens the series.
//   BOTH              a series can be sold independently AND be included in one or more courses.
// Bundles are attached by the server as `series.__bundles` (lib/testseries/selling.ts attachSelling).
// When a series has no bundle rows at all (not migrated yet), the legacy `courseId` acts as its only
// bundle, so behaviour before and after the migration is identical.
import { testSeriesProductKey } from './product-keys';

export type TestSeriesSaleModel = 'COURSE' | 'STANDALONE' | 'FREE' | 'BOTH';
export type TestSeriesAccessBasis = 'COURSE_ENROLMENT' | 'PURCHASE' | 'FREE' | 'STAFF_PREVIEW';
export type TestSeriesDenialCode = 'NOT_PUBLISHED' | 'COURSE_ENROLMENT_REQUIRED' | 'PURCHASE_REQUIRED' | 'NOT_AVAILABLE';

export interface StudentEntitlements {
  /** Course ids (Course Master) with a current access-granting enrolment. */
  courseIds: Set<number>;
  /** Test series ids with a current access-granting "TS:<id>" enrolment. */
  testSeriesIds: Set<number>;
  /** When each "TS:<id>" enrolment started (for access-duration rules). Optional. */
  testSeriesEnrolledAt?: Map<number, number>;
}

export interface TestSeriesAccessDecision {
  allowed: boolean;
  basis: TestSeriesAccessBasis | null;
  code: TestSeriesDenialCode | null;
  saleModel: TestSeriesSaleModel;
  /** First active bundled course (display / "enrol in the course" link). */
  courseId: number | null;
  /** Every course that currently includes the series. */
  courseIds: number[];
  /** Product to buy when access is missing: "TS:<id>" when sold independently, else "<courseId>". */
  productKey: string | null;
  price: number;
  /** A TS purchase exists but its access period has ended. */
  expired?: boolean;
}

interface BundleLike { courseId: number; status: string; accessStartsAt?: string | null; accessEndsAt?: string | null }

const positiveInt = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const ts = (d: unknown) => (d ? new Date(String(d)).getTime() : NaN);

/** Legacy single-course link (kept in sync with the first active bundle for rollback compatibility). */
export function linkedCourseId(series: any): number | null {
  return positiveInt(series?.courseId);
}

/** Bundle rows for the series: attached rows, or the legacy courseId when none were ever created. */
export function bundlesOf(series: any): BundleLike[] {
  const attached = series?.__bundles;
  if (Array.isArray(attached) && attached.length > 0) return attached;
  const legacy = linkedCourseId(series);
  return legacy ? [{ courseId: legacy, status: 'ACTIVE', accessStartsAt: null, accessEndsAt: null }] : [];
}

/** Bundles that grant access right now (ACTIVE and inside their window). */
export function activeBundles(series: any, nowMs = Date.now()): BundleLike[] {
  return bundlesOf(series).filter((b) => {
    if (b.status !== 'ACTIVE' || !positiveInt(b.courseId)) return false;
    const s = ts(b.accessStartsAt), e = ts(b.accessEndsAt);
    if (Number.isFinite(s) && s > nowMs) return false;
    if (Number.isFinite(e) && e < nowMs) return false;
    return true;
  });
}

export function bundledCourseIds(series: any, nowMs = Date.now()): number[] {
  return [...new Set(activeBundles(series, nowMs).map((b) => Number(b.courseId)))];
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

/** Independent sale switched on (legacy default: on for series without a course link). */
export function independentSaleEnabled(series: any): boolean {
  const cfg = series?.independentSale;
  if (cfg && typeof cfg.enabled === 'boolean') return cfg.enabled;
  return !linkedCourseId(series);
}

/** Independent sales active (new orders accepted). Missing = active. */
export function salesActive(series: any): boolean {
  return series?.independentSale?.salesActive !== false;
}

function isExplicitlyFree(series: any): boolean {
  return independentSaleEnabled(series) && standalonePrice(series) === 0 && series?.isFree === true;
}

export function saleModelOf(series: any): TestSeriesSaleModel {
  const indep = independentSaleEnabled(series);
  const bundled = bundlesOf(series).some((b) => b.status === 'ACTIVE');
  if (indep && isExplicitlyFree(series)) return 'FREE';
  if (indep && bundled) return 'BOTH';
  if (bundled) return 'COURSE';
  return 'STANDALONE';
}

function windowClosed(series: any): boolean {
  const end = ts(series?.endDate);
  if (Number.isFinite(end) && end < Date.now()) return true;
  const salesEnd = ts(series?.independentSale?.salesEndsAt);
  return Number.isFinite(salesEnd) && salesEnd < Date.now();
}

/** Listed in the public catalogue: Published and shown on the public website. */
export function isPubliclyListed(series: any): boolean {
  return isPublished(series) && isShownOnPublicSite(series);
}

/**
 * May a NEW standalone order be created for "TS:<id>"? Independent sale on, sales active, published,
 * publicly shown, paid, availability window open. Course bundles never block an independent sale.
 */
export function isStandalonePurchasable(series: any): boolean {
  return !!series && independentSaleEnabled(series) && salesActive(series) && isPublished(series) && isShownOnPublicSite(series) && standalonePrice(series) > 0 && !windowClosed(series);
}

/**
 * Has a "TS:<id>" purchase run out? Only when the administrator configured an access duration or end
 * date, and only for purchases made on/after `rulesEffectiveFrom` (earlier purchasers keep the access
 * they bought: changing the rule never takes access away retroactively).
 */
export function purchaseExpired(series: any, enrolledAtMs: number | undefined, nowMs = Date.now()): boolean {
  const cfg = series?.independentSale;
  if (!cfg) return false;
  if (!Number.isFinite(enrolledAtMs as number)) return false;
  const from = ts(cfg.rulesEffectiveFrom);
  if (Number.isFinite(from) && (enrolledAtMs as number) < from) return false;
  const days = Number(cfg.accessDays);
  if (Number.isFinite(days) && days > 0 && (enrolledAtMs as number) + days * 86_400_000 < nowMs) return true;
  const end = ts(cfg.accessEndsAt);
  return Number.isFinite(end) && end < nowMs;
}

/** Entitlement part of the decision (publication handled separately). */
export function entitlementBasis(series: any, ent: StudentEntitlements, nowMs = Date.now()): TestSeriesAccessBasis | null {
  const id = positiveInt(series?.id);
  if (!id) return null;
  // A bundled course held by the student wins (shown under the course); an individual grant is always
  // honoured on its own, unless its configured access period has ended.
  if (bundledCourseIds(series, nowMs).some((c) => ent.courseIds.has(c))) return 'COURSE_ENROLMENT';
  if (ent.testSeriesIds.has(id) && !purchaseExpired(series, ent.testSeriesEnrolledAt?.get(id), nowMs)) return 'PURCHASE';
  if (isExplicitlyFree(series)) return 'FREE';
  return null;
}

/**
 * May this user START (or open) this series now?
 *   * must be Published (Draft / Archived refused, also for entitled students);
 *   * staff who may manage test series may preview any published series;
 *   * otherwise an active course bundle, a TS entitlement, or an explicitly free independent series.
 */
export function decideTestSeriesAccess(
  user: { id: number; role?: string | null },
  series: any,
  ent: StudentEntitlements,
  canManageTestSeries: boolean
): TestSeriesAccessDecision {
  const courseIds = bundledCourseIds(series);
  const courseId = courseIds[0] ?? null;
  const saleModel = saleModelOf(series);
  const indep = independentSaleEnabled(series);
  const price = indep ? standalonePrice(series) : 0;
  const productKey = indep && positiveInt(series?.id) ? testSeriesProductKey(series.id) : courseId ? String(courseId) : null;
  const base = { saleModel, courseId, courseIds, productKey, price };
  if (!series || !isPublished(series)) return { ...base, allowed: false, basis: null, code: 'NOT_PUBLISHED' };
  if (user?.role === 'ADMIN' && canManageTestSeries) return { ...base, allowed: true, basis: 'STAFF_PREVIEW', code: null };
  const basis = entitlementBasis(series, ent);
  if (basis) return { ...base, allowed: true, basis, code: null };
  const id = positiveInt(series?.id);
  const expired = !!id && ent.testSeriesIds.has(id);
  if (indep && isStandalonePurchasable(series)) return { ...base, allowed: false, basis: null, code: 'PURCHASE_REQUIRED', expired };
  if (courseIds.length) return { ...base, allowed: false, basis: null, code: 'COURSE_ENROLMENT_REQUIRED', expired };
  return { ...base, allowed: false, basis: null, code: price > 0 ? 'PURCHASE_REQUIRED' : 'NOT_AVAILABLE', expired };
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
export function validateSellingFields(input: { courseId?: number | null; price?: unknown; isFree?: unknown; status?: string; independentSaleEnabled?: boolean }): string | null {
  const price = Number(input.price ?? 0);
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000) return 'Price must be a number between 0 and 10,00,000.';
  if (Math.round(price * 100) !== price * 100) return 'Price can have at most two decimal places.';
  const indep = typeof input.independentSaleEnabled === 'boolean' ? input.independentSaleEnabled : !input.courseId;
  if (!indep) return null; // sold only through course bundles
  if (input.status === 'Published' && price <= 0 && input.isFree !== true) {
    return 'An independently sold test series needs a price before it can be published, or tick "Free for every signed-in student" to make it free on purpose.';
  }
  if (price > 0 && input.isFree === true) return 'A free test series cannot also have a price. Set the price to 0 or untick "Free".';
  return null;
}
