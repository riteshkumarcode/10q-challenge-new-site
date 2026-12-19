// ==============================================================================
// 10Q CHALLENGE — Test Series public detail page CMS (test-series-pages.json).
// Draft / publish / revision history (last 40) / restore, optimistic concurrency (version).
// The public page uses `published` only; with no published content it keeps rendering exactly as
// before (series title / description), so existing pages and SEO never change until an admin
// publishes. Text is stored as plain text (rendered escaped); image fields accept site paths or
// https URLs only.
// ==============================================================================
import { mutateJsonStores, readJsonArraySafe } from '../academic/json-store';
import { getTestSeriesById } from '../db/test-series';
import type { SeriesPage, SeriesPageContent } from './types';

export const PAGES = 'test-series-pages.json';
export const PAGE_BLOCKS = ['overview', 'features', 'subjects', 'syllabus', 'included', 'schedule', 'pricing', 'faqs', 'testimonials'];
const MAX_REVISIONS = 40;

type R<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
const fail = (status: number, error: string) => ({ ok: false as const, status, error });
const now = () => new Date().toISOString();
const str = (v: unknown, max: number) => String(v ?? '').replace(/\u0000/g, '').trim().slice(0, max);
const list = (v: unknown, max: number, len: number) => (Array.isArray(v) ? v.map((x) => str(x, len)).filter(Boolean).slice(0, max) : []);
const price = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1_000_000 ? Math.round(Number(v) * 100) / 100 : null);
function img(v: unknown): string {
  const s = str(v, 500);
  if (!s) return '';
  if (/^\/[A-Za-z0-9/_\-.%]+$/.test(s) && !s.includes('..')) return s;
  if (/^https:\/\/[A-Za-z0-9.-]+(\/[^\s"'<>]*)?$/.test(s)) return s;
  return '';
}
function canonical(v: unknown): string {
  const s = str(v, 300);
  if (!s) return '';
  return /^https:\/\/[A-Za-z0-9.-]+(\/[^\s"'<>]*)?$/.test(s) || /^\/[A-Za-z0-9/_\-.%]*$/.test(s) ? s : '';
}

export function normContent(input: any): SeriesPageContent {
  const order = Array.isArray(input?.sectionOrder) ? input.sectionOrder.filter((k: any) => PAGE_BLOCKS.includes(k)) : [];
  return {
    title: str(input?.title, 200),
    shortDescription: str(input?.shortDescription, 400),
    fullDescription: str(input?.fullDescription, 20000),
    examName: str(input?.examName, 80),
    patternYear: str(input?.patternYear, 20),
    features: list(input?.features, 30, 300),
    subjectsCovered: list(input?.subjectsCovered, 20, 80),
    syllabus: str(input?.syllabus, 20000),
    included: list(input?.included, 30, 300),
    schedule: Array.isArray(input?.schedule) ? input.schedule.slice(0, 60).map((x: any) => ({ label: str(x?.label, 200), date: str(x?.date, 40) })).filter((x: any) => x.label) : [],
    originalPrice: price(input?.originalPrice),
    offerPrice: price(input?.offerPrice),
    faqs: Array.isArray(input?.faqs) ? input.faqs.slice(0, 40).map((x: any) => ({ q: str(x?.q, 300), a: str(x?.a, 3000) })).filter((x: any) => x.q && x.a) : [],
    testimonials: Array.isArray(input?.testimonials) ? input.testimonials.slice(0, 20).map((x: any) => ({ name: str(x?.name, 80), text: str(x?.text, 1000) })).filter((x: any) => x.name && x.text) : [],
    bannerImage: img(input?.bannerImage),
    images: Array.isArray(input?.images) ? input.images.map(img).filter(Boolean).slice(0, 12) : [],
    seo: { title: str(input?.seo?.title, 70), description: str(input?.seo?.description, 170), canonical: canonical(input?.seo?.canonical), ogImage: img(input?.seo?.ogImage) },
    sectionOrder: [...order, ...PAGE_BLOCKS.filter((b) => !order.includes(b))],
  };
}

/** Starting draft for a series that has no page yet: prefilled from the series record (nothing published). */
export function defaultContent(seriesId: number): SeriesPageContent {
  const s: any = getTestSeriesById(seriesId) || {};
  return normContent({ title: s.title, shortDescription: String(s.description || '').slice(0, 400), fullDescription: s.description, examName: s.examTag, patternYear: s.targetYear ? String(s.targetYear) : '', offerPrice: s.price || null });
}

export function validateForPublish(c: SeriesPageContent): string[] {
  const errs: string[] = [];
  if (!c.title) errs.push('Title is required.');
  if (!c.shortDescription) errs.push('Short description is required.');
  if (c.originalPrice !== null && c.offerPrice !== null && c.offerPrice > c.originalPrice) errs.push('The offer price is higher than the original price.');
  return errs;
}

export const readPages = () => readJsonArraySafe<SeriesPage>(PAGES);
export function getPage(seriesId: number): SeriesPage | null {
  return readPages().find((p) => Number(p.seriesId) === Number(seriesId)) || null;
}
export function publishedContent(seriesId: number): SeriesPageContent | null {
  return getPage(seriesId)?.published || null;
}

function upsert(seriesId: number, expectedVersion: number | null, user: string, fn: (cur: SeriesPage) => SeriesPage | { error: string; status: number }): Promise<R<SeriesPage>> {
  return mutateJsonStores<any>([PAGES], (rows) => {
    const all = rows[PAGES] as SeriesPage[];
    const i = all.findIndex((p) => Number(p.seriesId) === Number(seriesId));
    const cur: SeriesPage = i >= 0 ? all[i] : { seriesId, draft: defaultContent(seriesId), published: null, publishedAt: null, publishedBy: null, revisions: [], version: 0, updatedAt: now() };
    if (expectedVersion !== null && Number(cur.version) !== Number(expectedVersion)) return { rows: null, result: fail(409, 'This page was changed by someone else. Reload it before saving.') };
    const next = fn(cur);
    if ('error' in next) return { rows: null, result: fail(next.status, next.error) };
    next.revisions = next.revisions.slice(-MAX_REVISIONS);
    const out = [...all];
    if (i >= 0) out[i] = next; else out.push(next);
    return { rows: { [PAGES]: out }, result: { ok: true as const, value: next } };
  });
}

export async function saveDraft(seriesId: number, content: any, expectedVersion: number | null, user: string, autosave = false): Promise<R<SeriesPage>> {
  if (!getTestSeriesById(seriesId)) return fail(404, 'Test series not found.');
  const c = normContent(content);
  return upsert(seriesId, expectedVersion, user, (cur) => {
    const rev = (cur.revisions[cur.revisions.length - 1]?.rev || 0) + 1;
    // Autosaves replace the draft without filling the revision history with every keystroke.
    const revisions = autosave ? cur.revisions : [...cur.revisions, { rev, at: now(), by: user, kind: 'SAVE' as const, content: c }];
    return { ...cur, draft: c, revisions, version: Number(cur.version) + 1, updatedAt: now() };
  });
}

export async function publishPage(seriesId: number, expectedVersion: number | null, user: string): Promise<R<SeriesPage>> {
  return upsert(seriesId, expectedVersion, user, (cur) => {
    const errs = validateForPublish(cur.draft);
    if (errs.length) return { error: errs[0], status: 400 };
    const rev = (cur.revisions[cur.revisions.length - 1]?.rev || 0) + 1;
    return { ...cur, published: cur.draft, publishedAt: now(), publishedBy: user, revisions: [...cur.revisions, { rev, at: now(), by: user, kind: 'PUBLISH' as const, content: cur.draft }], version: Number(cur.version) + 1, updatedAt: now() };
  });
}

/** Restore a revision into the DRAFT (never straight to the public page). */
export async function restoreRevision(seriesId: number, rev: number, expectedVersion: number | null, user: string): Promise<R<SeriesPage>> {
  return upsert(seriesId, expectedVersion, user, (cur) => {
    const r = cur.revisions.find((x) => Number(x.rev) === Number(rev));
    if (!r) return { error: 'Revision not found.', status: 404 };
    const next = (cur.revisions[cur.revisions.length - 1]?.rev || 0) + 1;
    return { ...cur, draft: r.content, revisions: [...cur.revisions, { rev: next, at: now(), by: user, kind: 'RESTORE' as const, content: r.content }], version: Number(cur.version) + 1, updatedAt: now() };
  });
}

/** Take the page offline (the public page falls back to the previous rendering). Draft is kept. */
export async function unpublishPage(seriesId: number, expectedVersion: number | null, user: string): Promise<R<SeriesPage>> {
  return upsert(seriesId, expectedVersion, user, (cur) => ({ ...cur, published: null, publishedAt: null, publishedBy: null, version: Number(cur.version) + 1, updatedAt: now() }));
}
