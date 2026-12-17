// ==============================================================================
// 10Q CHALLENGE — pages preserved from the legacy website (10qchallenge.in)
//
// Old course detail URLs are kept exactly: /course-detail/<original-slug>. Each record comes from
// scripts/legacy-site-import.js (store: legacy-course-pages.json, optional: missing = none).
//   * lmsCourseId set   -> the URL is the canonical public page of that EXISTING LMS course
//                          (price, enrolment and checkout come from the LMS; nothing is copied)
//   * lmsCourseId null  -> an information page with the original content; never purchasable
// Old prices are stored for the record only and are never shown or used.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import { storeFilePaths, readStoreArrayStrict } from '../storage/runtime-store';
import { sanitizeHtml } from '../content/security';

export const LEGACY_COURSE_PAGES_STORE = 'legacy-course-pages.json';

export interface LegacyCoursePageRecord {
  legacyId: number;
  slug: string;
  title: string;
  exam: string | null;
  examSlug: string | null;
  descriptionHtml: string;
  faqs: Array<{ question: string; answer: string }>;
  image: string | null;
  imageAlt: string;
  introVideoUrl: string | null;
  /** ISO date (YYYY-MM-DD) the old site showed as "Valid Till". */
  validTill: string | null;
  lmsCourseId: number | null;
  /** Listed on the legacy /mentorship/<exam> page. */
  showInMentorship?: boolean;
  seo: { title: string | null; description: string | null };
  status: 'Published' | 'Hidden';
  archivedPrice?: { original: number | null; discounted: number | null };
  source?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface PublicLegacyCoursePage {
  slug: string;
  title: string;
  exam: string | null;
  examSlug: string | null;
  descriptionHtml: string;
  faqs: Array<{ question: string; answerHtml: string }>;
  image: string | null;
  imageAlt: string;
  introVideoUrl: string | null;
  validTill: string | null;
  /** Past its "Valid Till" date: enrolment closed. */
  closed: boolean;
  showInMentorship: boolean;
  seoTitle: string | null;
  seoDescription: string | null;
  plainDescription: string;
}

function storePaths(): string[] {
  return storeFilePaths(LEGACY_COURSE_PAGES_STORE, () => {
    const cwd = process.cwd();
    return [path.join(cwd, 'data', LEGACY_COURSE_PAGES_STORE), path.join(cwd, '..', 'data', LEGACY_COURSE_PAGES_STORE)];
  });
}

/** All records as stored (strict: a corrupted store throws; a missing store is empty). */
export function readLegacyCoursePages(): LegacyCoursePageRecord[] {
  return readStoreArrayStrict<LegacyCoursePageRecord>(storePaths().filter((p) => fs.existsSync(p)));
}

function safeRead(): LegacyCoursePageRecord[] {
  try {
    return readLegacyCoursePages();
  } catch (err) {
    console.error('[legacy-pages] store unreadable:', (err as Error).message);
    return [];
  }
}

function plain(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}

/** "Today" in India — the old site's dates are Indian dates. */
function todayIst(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function isLegacyPageClosed(p: Pick<LegacyCoursePageRecord, 'validTill'>, now = new Date()): boolean {
  return Boolean(p.validTill) && String(p.validTill) < todayIst(now);
}

export function getLegacyCoursePageRecord(slug: string): LegacyCoursePageRecord | null {
  return safeRead().find((p) => p.slug === slug && p.status === 'Published') || null;
}

/** Published record whose slug differs from `slug` only by letter case (the old site ignored case). */
export function findLegacyCoursePageCaseInsensitive(slug: string): LegacyCoursePageRecord | null {
  const lower = slug.toLowerCase();
  return safeRead().find((p) => p.status === 'Published' && String(p.slug).toLowerCase() === lower) || null;
}

export function toPublicLegacyCoursePage(p: LegacyCoursePageRecord): PublicLegacyCoursePage {
  const descriptionHtml = sanitizeHtml(String(p.descriptionHtml || ''));
  return {
    slug: p.slug,
    title: p.title,
    exam: p.exam,
    examSlug: p.examSlug,
    descriptionHtml,
    faqs: (p.faqs || []).map((f) => ({ question: f.question, answerHtml: sanitizeHtml(String(f.answer || '')) })),
    image: p.image,
    imageAlt: p.imageAlt || p.title,
    introVideoUrl: p.introVideoUrl,
    validTill: p.validTill,
    closed: isLegacyPageClosed(p),
    showInMentorship: p.showInMentorship === true,
    seoTitle: p.seo?.title || null,
    seoDescription: p.seo?.description || null,
    plainDescription: plain(descriptionHtml),
  };
}

/** Published information pages (no LMS course), optionally for one exam slug. */
export function listLegacyInfoPages(options?: { examSlug?: string }): PublicLegacyCoursePage[] {
  return safeRead()
    .filter((p) => p.status === 'Published' && !p.lmsCourseId && (!options?.examSlug || p.examSlug === options.examSlug))
    .map(toPublicLegacyCoursePage);
}

/** LMS course id -> preserved legacy slug (that URL is the course's canonical public page). */
export function legacySlugForCourse(courseId: number | string): string | null {
  const id = Number(courseId);
  const hit = safeRead().find((p) => p.status === 'Published' && Number(p.lmsCourseId) === id);
  return hit ? hit.slug : null;
}

/** Canonical public path of an LMS course. */
export function publicCoursePath(course: { id: number | string; slug: string }): string {
  const legacy = legacySlugForCourse(course.id);
  return legacy ? `/course-detail/${legacy}` : `/courses/${course.slug}`;
}

export { publicBlogPath } from './paths';
