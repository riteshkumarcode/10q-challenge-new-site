// ==============================================================================
// 10Q CHALLENGE — Test Series selling relationships: course bundles (test-series-bundles.json) and the
// series' independent-sale settings. Access decisions: lib/commerce/test-series-rules.ts.
//
// Bundle rows are never hard-deleted (status INACTIVE keeps the history). The series' legacy
// `courseId` is kept equal to the first ACTIVE bundle so the previous release reads the same link.
// ==============================================================================
import { mutateJsonStores, nextId, readJsonArraySafe } from '../academic/json-store';
import { readCoursesFromDb } from '../db/courses';
import { getTestSeriesById, updateTestSeries } from '../db/test-series';
import type { SeriesBundle } from './types';

export const BUNDLES = 'test-series-bundles.json';

type R<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
const fail = (status: number, error: string) => ({ ok: false as const, status, error });
const now = () => new Date().toISOString();

export const readBundles = () => readJsonArraySafe<SeriesBundle>(BUNDLES);
export const bundlesForSeries = (seriesId: number, rows = readBundles()) => rows.filter((b) => Number(b.seriesId) === Number(seriesId));

/** Read-only copy of a series with its bundle rows attached for the access rules. Never write it back. */
export function attachSelling<T extends { id: number }>(series: T, rows = readBundles()): T & { __bundles: SeriesBundle[] } {
  return { ...series, __bundles: bundlesForSeries(series.id, rows) };
}
export function attachSellingAll<T extends { id: number }>(list: T[]): Array<T & { __bundles: SeriesBundle[] }> {
  const rows = readBundles();
  return list.map((s) => attachSelling(s, rows));
}

const iso = (v: unknown) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};

function validCourse(courseId: number): string | null {
  const c: any = readCoursesFromDb().find((x: any) => Number(x.id) === Number(courseId));
  if (!c) return `Course #${courseId} does not exist.`;
  return null;
}

/** Keep series.courseId equal to the first ACTIVE bundle (rollback compatibility with the previous release). */
async function syncLegacyCourseId(seriesId: number, user: string, independentSale?: any) {
  const active = bundlesForSeries(seriesId).filter((b) => b.status === 'ACTIVE');
  const series = getTestSeriesById(seriesId);
  if (!series) return;
  const want = active[0] ? Number(active[0].courseId) : null;
  // Materialise the independent-sale setting before the legacy link changes, so the legacy default
  // ("independent when no course") can never silently switch the selling model.
  const indepNow = independentSale ?? series.independentSale ?? { enabled: !series.courseId, salesActive: true };
  const data: any = { independentSale: indepNow };
  if ((series.courseId ? Number(series.courseId) : null) !== want) data.courseId = want;
  const r = await updateTestSeries(seriesId, data, user, { allowArchivedCourse: true, sellingOnly: true } as any);
  if (!r.success) throw new Error(r.error || 'Could not update the series.');
}

export async function addBundle(seriesId: number, input: any, user: string): Promise<R<SeriesBundle>> {
  if (!getTestSeriesById(seriesId)) return fail(404, 'Test series not found.');
  const courseId = Number(input?.courseId);
  if (!Number.isInteger(courseId) || courseId <= 0) return fail(400, 'Choose a course.');
  const ce = validCourse(courseId);
  if (ce) return fail(400, ce);
  const s = iso(input?.accessStartsAt), e = iso(input?.accessEndsAt);
  if (s === undefined || e === undefined) return fail(400, 'Access dates must be valid dates.');
  if (s && e && s >= e) return fail(400, 'The access window ends before it starts.');
  const r = await mutateJsonStores<any>([BUNDLES], (rows) => {
    const list = rows[BUNDLES] as SeriesBundle[];
    const existing = list.find((b) => Number(b.seriesId) === seriesId && Number(b.courseId) === courseId);
    if (existing && existing.status === 'ACTIVE') return { rows: null, result: fail(409, 'This course already includes the test series.') };
    if (existing) {
      const next = list.map((b) => (b === existing ? { ...b, status: 'ACTIVE' as const, accessStartsAt: s, accessEndsAt: e, note: String(input?.note ?? b.note ?? '').slice(0, 300), updatedAt: now(), updatedBy: user } : b));
      return { rows: { [BUNDLES]: next }, result: { ok: true as const, value: next.find((b) => b.id === existing.id)! } };
    }
    const rec: SeriesBundle = { id: nextId(list), seriesId, courseId, status: 'ACTIVE', accessStartsAt: s, accessEndsAt: e, origin: 'admin', note: String(input?.note ?? '').slice(0, 300), createdAt: now(), updatedAt: now(), createdBy: user, updatedBy: user };
    return { rows: { [BUNDLES]: [...list, rec] }, result: { ok: true as const, value: rec } };
  });
  if (r.ok) await syncLegacyCourseId(seriesId, user);
  return r;
}

export async function updateBundle(seriesId: number, bundleId: number, input: any, user: string): Promise<R<SeriesBundle>> {
  const s = iso(input?.accessStartsAt), e = iso(input?.accessEndsAt);
  if (s === undefined || e === undefined) return fail(400, 'Access dates must be valid dates.');
  if (s && e && s >= e) return fail(400, 'The access window ends before it starts.');
  const status = input?.status === 'INACTIVE' ? 'INACTIVE' : input?.status === 'ACTIVE' ? 'ACTIVE' : null;
  const r = await mutateJsonStores<any>([BUNDLES], (rows) => {
    const list = rows[BUNDLES] as SeriesBundle[];
    const cur = list.find((b) => Number(b.id) === Number(bundleId) && Number(b.seriesId) === Number(seriesId));
    if (!cur) return { rows: null, result: fail(404, 'Bundle not found.') };
    const rec: SeriesBundle = { ...cur, ...(status ? { status } : {}), accessStartsAt: s, accessEndsAt: e, note: input?.note !== undefined ? String(input.note).slice(0, 300) : cur.note, updatedAt: now(), updatedBy: user };
    return { rows: { [BUNDLES]: list.map((b) => (b === cur ? rec : b)) }, result: { ok: true as const, value: rec } };
  });
  if (r.ok) await syncLegacyCourseId(seriesId, user);
  return r;
}

/** Independent-sale settings. Access-period rules apply only to purchases made from now on. */
export async function setIndependentSale(seriesId: number, input: any, user: string): Promise<R<any>> {
  const series = getTestSeriesById(seriesId);
  if (!series) return fail(404, 'Test series not found.');
  const prev: any = series.independentSale || {};
  const days = input?.accessDays === null || input?.accessDays === '' || input?.accessDays === undefined ? null : Number(input.accessDays);
  if (days !== null && (!Number.isInteger(days) || days <= 0 || days > 3650)) return fail(400, 'Access duration must be 1–3650 days, or empty for no limit.');
  const end = iso(input?.accessEndsAt), salesEnd = iso(input?.salesEndsAt);
  if (end === undefined || salesEnd === undefined) return fail(400, 'Dates must be valid dates.');
  const rulesChanged = days !== (prev.accessDays ?? null) || end !== (prev.accessEndsAt ?? null);
  const cfg = {
    enabled: input?.enabled === true,
    salesActive: input?.salesActive !== false,
    accessDays: days,
    accessEndsAt: end,
    salesEndsAt: salesEnd,
    rulesEffectiveFrom: rulesChanged ? now() : prev.rulesEffectiveFrom ?? null,
  };
  const data: any = { independentSale: cfg };
  if (input?.price !== undefined) data.price = Number(input.price);
  if (input?.isFree !== undefined) data.isFree = input.isFree === true;
  const r = await updateTestSeries(seriesId, data, user, { allowArchivedCourse: true, sellingOnly: true } as any);
  if (!r.success) return fail(400, r.error || 'Could not save the selling settings.');
  return { ok: true, value: cfg };
}

/** Legacy migration planner: one bundle row per series that has a courseId and no bundle rows yet. */
export function planLegacyBundles(series: Array<{ id: number; courseId?: number | null; createdAt?: string }>, bundles: SeriesBundle[]) {
  const create: SeriesBundle[] = [];
  let id = nextId(bundles);
  for (const s of series) {
    const c = Number(s.courseId);
    if (!Number.isInteger(c) || c <= 0) continue;
    if (bundles.some((b) => Number(b.seriesId) === Number(s.id))) continue;
    create.push({ id: id++, seriesId: Number(s.id), courseId: c, status: 'ACTIVE', accessStartsAt: null, accessEndsAt: null, origin: 'legacy-courseId', note: 'Migrated from the series course link.', createdAt: now(), updatedAt: now(), createdBy: 'migration', updatedBy: 'migration' });
  }
  return create;
}
