// Product keys of the commerce engine (see lib/commerce/products.ts for the full description).
// Kept dependency-free so lib/commerce/test-series-access.ts and products.ts can both use it.
export type ProductType = 'COURSE' | 'TEST_SERIES' | 'MENTORSHIP';
export const TEST_SERIES_KEY_PREFIX = 'TS:';
/** Paid mentorship programs (lib/mentorship/programs.ts): "MP:<programId>". */
export const MENTORSHIP_KEY_PREFIX = 'MP:';

/** SQL predicate (on alias `e`) for an enrolment that currently grants access. */
export const ACCESS_GRANTING_ENROLMENT_SQL = `(e.settlement_status IN ('SETTLED', 'UNVERIFIED_HISTORICAL')
      OR (e.enrollment_source IN ('COMPLIMENTARY_GRANT', 'OWNER_TEST') AND e.settlement_status = 'NOT_APPLICABLE'))
  AND e.access_state IN ('ACTIVE', 'PROVISIONED')`;

export function testSeriesProductKey(paperId: number | string): string {
  const n = Number(paperId);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`INVALID_TEST_SERIES_ID: ${paperId}`);
  return `${TEST_SERIES_KEY_PREFIX}${n}`;
}

export function mentorshipProductKey(programId: number | string): string {
  const n = Number(programId);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`INVALID_MENTORSHIP_ID: ${programId}`);
  return `${MENTORSHIP_KEY_PREFIX}${n}`;
}

export function parseProductKey(key: unknown): { type: ProductType; id: number } | null {
  const s = String(key ?? '').trim();
  const ts = /^TS:(\d{1,9})$/.exec(s);
  if (ts) return { type: 'TEST_SERIES', id: Number(ts[1]) };
  const mp = /^MP:(\d{1,9})$/.exec(s);
  if (mp && Number(mp[1]) > 0) return { type: 'MENTORSHIP', id: Number(mp[1]) };
  if (/^\d{1,9}$/.test(s) && Number(s) > 0) return { type: 'COURSE', id: Number(s) };
  return null;
}

export function isTestSeriesKey(key: unknown): boolean {
  return parseProductKey(key)?.type === 'TEST_SERIES';
}

export function isMentorshipKey(key: unknown): boolean {
  return parseProductKey(key)?.type === 'MENTORSHIP';
}

/** True only for Course Master course keys (numeric ids). */
export function isCourseKey(key: unknown): boolean {
  return parseProductKey(key)?.type === 'COURSE';
}

