// ==============================================================================
// 10Q CHALLENGE — PUBLIC WEBSITE DATA FACADE (server-only, read-only)
//
// Every public page reads through this module. It wraps the EXISTING stores and
// services — it never writes, never invents content, and applies the same public
// filters as the existing public APIs:
//   courses     -> lib/db/courses getPublicCourses / getCourseBySlugOrId  (as /api/courses)
//   prices      -> lib/commerce/pricing PricingEngine.calculatePrice      (as checkout)
//   syllabus    -> lib/db/curriculum getCourseCurriculum                   (course→subject→chapter→topic)
//   exams       -> lib/db/exams getPublicExams / getExamBySlugOrId          (as /api/exams)
//   test series -> lib/db/test-series readTestSeriesFromDb (Published only, safe fields only)
//   blogs       -> lib/db/blogs readBlogsFromDb (Published only, as /api/blogs)
//   contact     -> lib/db/settings readPlatformSettings (only when saved by an admin)
// Server-only: import exclusively from Server Components and route handlers (it reads
// the filesystem-backed stores). No 'server-only' package is installed, so this is by
// convention; no client component imports it.
// ==============================================================================

import fs from 'fs';
import path from 'path';
import { getPublicCourses, getCourseBySlugOrId, type CourseRecord } from '@/lib/db/courses';
import { getCourseCurriculum, type CourseCurriculumStructure } from '@/lib/db/curriculum';
import { getPublicExams, getNavigationExams, getExamBySlugOrId, type ExamRecord } from '@/lib/db/exams';
import { readTestSeriesFromDb, sortTestSeries, type TestSeriesRecord } from '@/lib/db/test-series';
import { readBlogsFromDb, getCategories, getAuthors } from '@/lib/db/blogs';
import { readPlatformSettings } from '@/lib/db/settings';
import { PricingEngine } from '@/lib/commerce/pricing';
import { bundledCourseIds, independentSaleEnabled, isPubliclyListed, isStandalonePurchasable, saleModelOf } from '@/lib/commerce/test-series-rules';
import { attachSelling } from '@/lib/testseries/selling';
import { readPapersStore } from '@/lib/testseries/papers';
import { isInHiddenCategory, listCategories } from '@/lib/testseries/categories';
import { sanitizeHtml, subordinateRichText } from '@/lib/content/security';
import { publicCoursePath } from './legacy-pages';
import { slugify } from './format';

export { SITE_URL, SITE_NAME, absoluteUrl, slugify, formatDate, formatINR } from './format';

/**
 * Returns the image URL only if it can actually be served: absolute http(s) URLs pass
 * through; site-relative paths must exist in public/ (or, for course uploads, in the
 * persistent upload store served by /uploads/courses/[filename]). Missing files → null,
 * so pages show a designed placeholder instead of a broken image.
 */
export function servableImage(v: unknown): string | null {
  const url = nonEmpty(v);
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (!url.startsWith('/') || url.includes('..')) return null;
  const clean = url.split('?')[0];
  const candidates = [path.join(process.cwd(), 'public', clean), path.join(process.cwd(), 'frontend', 'public', clean)];
  const m = clean.match(/^\/uploads\/courses\/([A-Za-z0-9_.-]+)$/);
  if (m && process.env.DATA_STORE_DIR) candidates.push(path.join(process.env.DATA_STORE_DIR.trim(), 'uploads', 'courses', m[1]));
  try {
    return candidates.some((c) => fs.existsSync(c)) ? url : null;
  } catch {
    return null;
  }
}

function nonEmpty(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length ? t : null;
}

function stringList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
}

function faqList(v: unknown): Array<{ question: string; answer: string }> {
  if (!Array.isArray(v)) return [];
  return v
    .map((x: any) => ({ question: nonEmpty(x?.question || x?.q) || '', answer: nonEmpty(x?.answer || x?.a) || '' }))
    .filter((f) => f.question && f.answer);
}

// ------------------------------------------------------------------------------
// Contact details (verified = explicitly saved by an admin in Platform Settings)
// ------------------------------------------------------------------------------
const PLACEHOLDER_PHONES = new Set(['+91 98765 43210', '+919876543210', '9876543210']);

export interface SiteContact {
  phone: string | null;
  email: string | null;
  verified: boolean;
}

export function getSiteContact(): SiteContact {
  try {
    const s = readPlatformSettings();
    const adminSaved = Boolean(s.updatedBy) && s.updatedBy !== 'System';
    const phone = nonEmpty(s.supportPhone);
    const email = nonEmpty(s.supportEmail);
    return {
      phone: adminSaved && phone && !PLACEHOLDER_PHONES.has(phone.replace(/\s+/g, ' ')) ? phone : null,
      email: adminSaved ? email : null,
      verified: adminSaved,
    };
  } catch {
    return { phone: null, email: null, verified: false };
  }
}

// Official social profiles already published in the existing site footer.
export const SOCIAL_LINKS = [
  { label: 'YouTube', href: 'https://www.youtube.com/@10QChallengeBITSATJEE' },
  { label: 'Instagram', href: 'https://www.instagram.com/10q_challenge_bitsatjee' },
  { label: 'Facebook', href: 'https://www.facebook.com/10qchallenge' },
];

// ------------------------------------------------------------------------------
// Courses
// ------------------------------------------------------------------------------
export interface PublicPrice {
  netPayable: number;
  original: number;
  discount: number;
  purchasable: boolean;
}

export interface PublicCourse {
  id: number;
  slug: string;
  /** Canonical public URL path (a preserved legacy /course-detail/<slug> URL when one is mapped). */
  path: string;
  title: string;
  shortDescription: string | null;
  descriptionHtml: string | null;
  exam: string | null;
  image: string | null;
  imageAlt: string;
  bannerImage: string | null;
  mentor: string | null;
  duration: string | null;
  learningOutcomes: string[];
  faqs: Array<{ question: string; answer: string }>;
  metaTitle: string | null;
  metaDescription: string | null;
  price: PublicPrice | null;
  expiryDate: string | null;
  showOnHome: boolean;
  showInMentorship: boolean;
  /**
   * Social-proof metrics are public only when the course record marks them as verified
   * (reviewsVerified / enrolmentVerified === true), i.e. backed by a genuine review or
   * enrolment source. The stored values are never altered here; until then they are hidden.
   */
  rating: number | null;
  reviewsCount: number | null;
  enrolledCount: number | null;
  /**
   * The strike-through original price and "% OFF" badge are shown only when the reference
   * price is confirmed genuine (referencePriceVerified === true). The payable price,
   * PricingEngine and checkout are unaffected.
   */
  referencePriceVerified: boolean;
  tag: string | null;
  /** Plain-text one-liner of Additional Batch Details (course cards, hero slider). */
  additionalDetails: string | null;
  /** Sanitised rich text for the "Additional Batch Details" section of the course page. */
  additionalDetailsHtml: string | null;
  /** Admin-managed "What's Included in this Batch" items, in order. */
  batchInclusions: string[];
}

function positiveNumber(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Server-authoritative price — the same calculation checkout uses (no coupon). */
export function getCoursePrice(courseId: number | string): PublicPrice | null {
  try {
    const p = PricingEngine.calculatePrice(String(courseId), 0);
    return { netPayable: p.netPayableAmount, original: p.originalAmount, discount: p.discountAmount, purchasable: true };
  } catch {
    return null; // not purchasable (inactive/expired) or not found
  }
}

const HTML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function htmlText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Admin rich text -> sanitised HTML, or null when there is no visible text (e.g. "<p><br></p>").
 * Plain text saved before the rich-text editor existed is escaped and keeps its line breaks.
 */
function richTextHtml(v: unknown): string | null {
  const raw = nonEmpty(v);
  if (!raw) return null;
  const html = /<[a-z][^>]*>/i.test(raw)
    ? subordinateRichText(sanitizeHtml(raw))
    : raw
        .split(/\r?\n\s*\r?\n/)
        .map((para) => `<p>${para.replace(/[&<>"']/g, (ch) => HTML_ENTITIES[ch]).replace(/\r?\n/g, '<br>')}</p>`)
        .join('');
  return htmlText(html) ? html : null;
}

function toPublicCourse(c: CourseRecord & Record<string, any>): PublicCourse {
  const image = servableImage(c.thumbnailUrl) || servableImage(c.image);
  const shortDescription = nonEmpty(c.shortDescription);
  let descriptionHtml = nonEmpty(c.description) ? subordinateRichText(sanitizeHtml(String(c.description))) : null;
  // Hide an empty long description, and one that only repeats the short description
  // (course creation copies the short description when no long one is given).
  if (descriptionHtml) {
    const text = htmlText(descriptionHtml);
    if (!text || (shortDescription && text.toLowerCase() === htmlText(shortDescription).toLowerCase())) descriptionHtml = null;
  }
  const additionalDetailsHtml = richTextHtml(c.additionalDetails);
  return {
    id: Number(c.id),
    slug: String(c.slug),
    path: publicCoursePath({ id: c.id, slug: String(c.slug) }),
    title: String(c.title),
    shortDescription,
    descriptionHtml,
    exam: nonEmpty(c.examTag) || nonEmpty(c.exam),
    image,
    imageAlt: nonEmpty(c.altCourseImage) || String(c.title),
    bannerImage: servableImage(c.bannerUrl) || servableImage(c.bannerImage),
    mentor: nonEmpty(c.mentor),
    duration: nonEmpty(c.duration),
    learningOutcomes: stringList(c.learningOutcomes ?? c.whatYouWillLearn),
    faqs: faqList(c.faqs),
    metaTitle: nonEmpty(c.metaTitle),
    metaDescription: nonEmpty(c.metaDescription),
    price: getCoursePrice(c.id),
    expiryDate: nonEmpty(c.expiryDate),
    showOnHome: Boolean(c.isShowInIndex),
    showInMentorship: Boolean(c.isShowInMentorship),
    rating: c.reviewsVerified === true ? positiveNumber(c.rating) : null,
    reviewsCount: c.reviewsVerified === true ? positiveNumber(c.reviewsCount) : null,
    enrolledCount: c.enrolmentVerified === true ? positiveNumber(c.enrolledStudent ?? c.studentsCount) : null,
    referencePriceVerified: c.referencePriceVerified === true,
    tag: nonEmpty(c.tag),
    additionalDetails: additionalDetailsHtml ? htmlText(additionalDetailsHtml) : null,
    additionalDetailsHtml,
    batchInclusions: stringList(c.batchInclusions),
  };
}

export function listPublicCourses(options?: { exam?: string; showInIndex?: boolean; mentorship?: boolean }): PublicCourse[] {
  try {
    return getPublicCourses(options).map((c) => toPublicCourse(c as any));
  } catch (err) {
    console.error('[public-data] listPublicCourses failed:', (err as Error).message);
    return [];
  }
}

export function getPublicCourse(slug: string): PublicCourse | null {
  try {
    const c = getCourseBySlugOrId(slug, false);
    return c ? toPublicCourse(c as any) : null;
  } catch {
    return null;
  }
}

/** Published blogs the admin linked to this course ("Related Blogs"), in order. */
export function getCourseRelatedBlogs(courseId: number): PublicBlogSummary[] {
  try {
    const c = getCourseBySlugOrId(String(courseId), false);
    return c ? blogsByIds(c.relatedBlogIds) : [];
  } catch {
    return [];
  }
}

/**
 * Related Courses: other active, purchasable courses (enrolment open), same exam first.
 * Archived, inactive and closed courses are never recommended.
 */
export function relatedCoursesFor(course: PublicCourse, limit = 3): PublicCourse[] {
  const exam = (course.exam || '').toLowerCase();
  return listPublicCourses()
    .filter((c) => c.id !== course.id && c.price !== null)
    .sort((a, b) => Number((b.exam || '').toLowerCase() === exam) - Number((a.exam || '').toLowerCase() === exam))
    .slice(0, limit);
}

export function getPublicCurriculum(courseId: number): CourseCurriculumStructure | null {
  try {
    const c = getCourseCurriculum(courseId);
    return c && c.subjects && c.subjects.length ? c : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------
// Exams (only fields an admin has actually provided are shown)
// ------------------------------------------------------------------------------
export interface PublicExam {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  overview: string | null;
  eligibility: string | null;
  pattern: string | null;
  syllabus: string | null;
  strategy: string | null;
  importantDates: Array<{ label: string; date: string }>;
  faqs: Array<{ question: string; answer: string }>;
  /** Exam Master SEO fields (null when not set). */
  metaTitle: string | null;
  metaDescription: string | null;
}

function toPublicExam(e: ExamRecord & Record<string, any>): PublicExam {
  const dates = Array.isArray(e.importantDates)
    ? e.importantDates
        .map((d: any) => ({ label: nonEmpty(d?.label) || '', date: nonEmpty(d?.date) || '' }))
        .filter((d: any) => d.label && d.date)
    : [];
  return {
    id: Number(e.id),
    slug: String(e.slug),
    name: String(e.examName),
    description: nonEmpty(e.description),
    overview: nonEmpty(e.overview),
    eligibility: nonEmpty(e.eligibility),
    pattern: nonEmpty(e.examPattern ?? e.pattern),
    syllabus: nonEmpty(e.syllabus),
    strategy: nonEmpty(e.preparationStrategy ?? e.strategy),
    importantDates: dates,
    faqs: faqList(e.faqs),
    metaTitle: nonEmpty(e.metaTitle),
    metaDescription: nonEmpty(e.metaDescription),
  };
}

export function listPublicExams(): PublicExam[] {
  try {
    return getPublicExams().map((e) => toPublicExam(e as any));
  } catch {
    return [];
  }
}

/** Exam dropdown / menus: active exams marked "Display in Website Exam Dropdown: Visible". */
export function listNavigationExams(): PublicExam[] {
  try {
    return getNavigationExams().map((e) => toPublicExam(e as ExamRecord & Record<string, unknown>));
  } catch {
    return [];
  }
}

/** Resolves current and previous slugs. `canonical` is false when a redirect is due. */
export function getPublicExam(slug: string): { exam: PublicExam; canonical: boolean } | null {
  try {
    const e: any = getExamBySlugOrId(slug, false);
    if (!e) return null;
    return { exam: toPublicExam(e), canonical: e.isCanonicalSlug !== false && String(e.slug) === slug };
  } catch {
    return null;
  }
}

/** Admin (preview / Website Content): any exam by id, including inactive ones. */
export function getExamForAdmin(id: number): PublicExam | null {
  try {
    const e: any = getExamBySlugOrId(String(id), true);
    return e && Number(e.id) === Number(id) ? toPublicExam(e) : null;
  } catch {
    return null;
  }
}

/** Matches the existing exam→course association (course.exam text). */
export function coursesForExam(exam: PublicExam): PublicCourse[] {
  return listPublicCourses({ exam: exam.name });
}

// ------------------------------------------------------------------------------
// Test series (Published only; never question ids, answers or content)
// ------------------------------------------------------------------------------
export interface PublicTestSeries {
  id: number;
  slug: string;
  title: string;
  examTag: string | null;
  targetYear: string | null;
  description: string | null;
  durationMinutes: number | null;
  totalQuestions: number | null;
  totalMarks: number | null;
  sections: Array<{ name: string; questionCount: number | null }>;
  price: number | null;
  isFree: boolean;
  /** Course-linked series: included with this course (bought through the course, never separately). */
  includedInCourse: { id: number; title: string; slug: string | null; path: string | null } | null;
  /** Independent paid series that can be bought on its own right now. */
  purchasable: boolean;
  /** Optional card image (only when the file / link is servable). */
  thumbnailUrl: string | null;
  /** Published tests in the series (null when the series has no separately published tests). */
  testCount: number | null;
  /** Admin "featured" flag on the series record (false when absent). */
  featured: boolean;
  createdAt: string | null;
}

export function testSeriesSlug(t: { id: number; title: string }): string {
  return `${slugify(t.title) || 'test-series'}-${t.id}`;
}

function toPublicTestSeries(t: TestSeriesRecord & Record<string, any>, publishedTests?: Map<number, number>): PublicTestSeries {
  const sections = Array.isArray(t.sections)
    ? t.sections
        .map((s: any) => ({
          name: nonEmpty(s?.name) || nonEmpty(s?.subjectName) || nonEmpty(s?.title) || '',
          questionCount: Number.isFinite(Number(s?.questionCount)) ? Number(s.questionCount) : null,
        }))
        .filter((s: any) => s.name)
    : [];
  const sold = attachSelling(t as any);
  const courseId = bundledCourseIds(sold)[0] ?? null;
  let includedInCourse: PublicTestSeries['includedInCourse'] = null;
  if (courseId) {
    // Course name for display; the link is given only when the course itself is publicly available.
    const c = getCourseBySlugOrId(String(courseId), { includeInactive: true }) as any;
    const pub = getCourseBySlugOrId(String(courseId), false) as any;
    includedInCourse = {
      id: courseId,
      title: String(c?.title || `Course #${courseId}`),
      slug: pub?.slug ? String(pub.slug) : null,
      path: pub?.slug ? publicCoursePath({ id: courseId, slug: String(pub.slug) }) : null,
    };
  }
  const saleModel = saleModelOf(sold);
  const price = !independentSaleEnabled(sold) ? null : saleModel === 'FREE' ? 0 : Number.isFinite(Number(t.price)) ? Number(t.price) : null;
  return {
    id: Number(t.id),
    slug: testSeriesSlug({ id: Number(t.id), title: String(t.title) }),
    title: String(t.title).trim(),
    examTag: nonEmpty(t.examTag),
    targetYear: t.targetYear != null ? String(t.targetYear) : null,
    description: nonEmpty(t.description),
    durationMinutes: Number(t.durationMinutes) > 0 ? Number(t.durationMinutes) : null,
    totalQuestions: Number(t.totalQuestions) > 0 ? Number(t.totalQuestions) : null,
    totalMarks: Number(t.totalMarks) > 0 ? Number(t.totalMarks) : null,
    sections,
    price,
    isFree: saleModel === 'FREE',
    includedInCourse,
    purchasable: isStandalonePurchasable(t),
    thumbnailUrl: servableImage(t.thumbnailUrl),
    testCount: publishedTests?.get(Number(t.id)) || null,
    featured: t.featured === true || t.isFeatured === true,
    createdAt: nonEmpty(t.createdAt),
  };
}

/** Published tests per series id (one read of the papers store). */
function publishedTestCounts(): Map<number, number> {
  const m = new Map<number, number>();
  try {
    for (const p of readPapersStore()) if (p && p.status === 'Published') m.set(Number(p.seriesId), (m.get(Number(p.seriesId)) || 0) + 1);
  } catch { /* papers store optional */ }
  return m;
}

export function listPublicTestSeries(options?: { exam?: string }): PublicTestSeries[] {
  try {
    // Published AND "Show on Public Website" AND not in a Hidden exam category (hidden series never
    // appear publicly, even by direct URL).
    const cats = listCategories();
    const counts = publishedTestCounts();
    let list = sortTestSeries(readTestSeriesFromDb().filter((t) => isPubliclyListed(t) && !isInHiddenCategory(t, cats))).map((t) => toPublicTestSeries(t as any, counts));
    if (options?.exam) {
      const want = options.exam.toLowerCase();
      list = list.filter((t) => {
        const tag = (t.examTag || '').toLowerCase().trim();
        return Boolean(tag) && (tag.includes(want) || want.includes(tag));
      });
    }
    return list;
  } catch {
    return [];
  }
}

export function getPublicTestSeries(slug: string): PublicTestSeries | null {
  const id = Number(String(slug).split('-').pop());
  if (!Number.isInteger(id) || id <= 0) return null;
  return listPublicTestSeries().find((t) => t.id === id) || null;
}

// ------------------------------------------------------------------------------
// Blogs (Published only)
// ------------------------------------------------------------------------------
export interface PublicBlog {
  id: number;
  slug: string;
  title: string;
  excerpt: string;
  contentHtml: string;
  author: string | null;
  authorSlug: string | null;
  category: string | null;
  categorySlug: string | null;
  tags: string[];
  coverImage: string | null;
  publishedAt: string;
  updatedAt: string;
  readingMinutes: number;
  seoTitle: string | null;
  seoDescription: string | null;
  toc: Array<{ id: string; text: string; level: 2 | 3 }>;
  /** Admin-entered editorial fields (absent on migrated articles). */
  editorial: import('@/lib/content/types').BlogEditorial | null;
  coverImageAlt: string | null;
  coverImageCaption: string | null;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Adds stable ids to h2/h3 (for the table of contents) on already-sanitised HTML. */
function withHeadingIds(html: string): { html: string; toc: PublicBlog['toc'] } {
  const toc: PublicBlog['toc'] = [];
  const used = new Set<string>();
  // Headings may carry editor attributes (e.g. style="text-align: center"); any existing id is replaced.
  const out = html.replace(/<h([23])((?:\s[^>]*)?)>([\s\S]*?)<\/h\1>/g, (_m, level, attrs, inner) => {
    const text = stripTags(inner);
    let id = slugify(text) || `section-${toc.length + 1}`;
    while (used.has(id)) id = `${id}-${toc.length + 1}`;
    used.add(id);
    toc.push({ id, text, level: Number(level) as 2 | 3 });
    const kept = String(attrs || "").replace(/\sid="[^"]*"/g, "");
    return `<h${level} id="${id}"${kept}>${inner}</h${level}>`;
  });
  return { html: out, toc };
}

/** Public view model of a blog record (also used, unpublished, by the private preview). */
export function toPublicBlog(b: any): PublicBlog {
  const safe = sanitizeHtml(String(b.content || ''));
  const { html, toc } = withHeadingIds(safe);
  const words = stripTags(safe).split(' ').filter(Boolean).length;
  const author = nonEmpty(b.author);
  const category = nonEmpty(b.category);
  return {
    id: Number(b.id),
    slug: String(b.slug),
    title: String(b.title),
    excerpt: nonEmpty(b.excerpt) || '',
    contentHtml: html,
    author,
    authorSlug: author ? slugify(author) : null,
    category,
    categorySlug: category ? slugify(category) : null,
    tags: stringList(b.tags),
    coverImage: servableImage(b.coverImage),
    publishedAt: String(b.publishedAt || b.createdAt || ''),
    updatedAt: String(b.updatedAt || b.createdAt || ''),
    readingMinutes: Math.max(1, Math.round(words / 200)),
    seoTitle: nonEmpty(b.seo?.metaTitle) || nonEmpty(b.seo?.seoTitle) || nonEmpty(b.seo?.title),
    seoDescription: nonEmpty(b.seo?.metaDescription) || nonEmpty(b.seo?.description),
    toc,
    editorial: b.editorial && typeof b.editorial === 'object' ? b.editorial : null,
    coverImageAlt: nonEmpty(b.coverImageAlt),
    coverImageCaption: nonEmpty(b.coverImageCaption),
  };
}

export function listPublishedBlogs(): PublicBlog[] {
  try {
    return readBlogsFromDb()
      .filter((b: any) => b.status === 'Published')
      .map(toPublicBlog)
      .sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
  } catch {
    return [];
  }
}

/** Card-only fields (no article body) for listings rendered by client components. */
export type PublicBlogSummary = Omit<PublicBlog, 'contentHtml' | 'toc' | 'editorial'>;
export function blogSummary(b: PublicBlog): PublicBlogSummary {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { contentHtml, toc, editorial, ...rest } = b;
  return rest;
}

/**
 * Published blogs related to an exam, from real relationships only: an explicit admin selection
 * (in that order) first, then articles whose tags, category or title name the exam. Never pads the
 * list with unrelated articles.
 */
export function relatedBlogsForExam(exam: { name: string; slug: string; aliases?: string[] }, explicitIds: number[] = [], limit = 6): PublicBlogSummary[] {
  const all = listPublishedBlogs();
  const picked: PublicBlog[] = [];
  for (const id of explicitIds) {
    const b = all.find((x) => x.id === Number(id));
    if (b && !picked.includes(b)) picked.push(b);
  }
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const terms = Array.from(new Set([exam.name, exam.slug.replace(/-/g, ' '), ...(exam.aliases || [])].map(norm).filter((t) => t.length >= 3)));
  const has = (text: string | null | undefined) => {
    const t = ` ${norm(text || '')} `;
    return terms.some((term) => t.includes(` ${term} `));
  };
  for (const b of all) {
    if (picked.length >= limit) break;
    if (picked.includes(b)) continue;
    if (b.tags.some((tag) => has(tag)) || has(b.category) || has(b.title)) picked.push(b);
  }
  return picked.slice(0, limit).map(blogSummary);
}

export function getPublishedBlog(slug: string): PublicBlog | null {
  return listPublishedBlogs().find((b) => b.slug === slug) || null;
}

export interface PublicBlogCategory { slug: string; name: string; description: string | null; count: number }
export interface PublicBlogAuthor { slug: string; name: string; role: string | null; bio: string | null; avatar: string | null; count: number }

/**
 * Categories actually used by published articles (so every category link resolves),
 * enriched with the description from the admin category registry when names match.
 */
export function listBlogCategories(): PublicBlogCategory[] {
  const blogs = listPublishedBlogs();
  let registry: any[] = [];
  try { registry = getCategories(); } catch { registry = []; }
  const bySlug = new Map<string, PublicBlogCategory>();
  for (const b of blogs) {
    if (!b.category || !b.categorySlug) continue;
    const existing = bySlug.get(b.categorySlug);
    if (existing) { existing.count++; continue; }
    const reg = registry.find((c) => slugify(String(c.name)) === b.categorySlug);
    bySlug.set(b.categorySlug, { slug: b.categorySlug, name: b.category, description: reg ? nonEmpty(reg.description) : null, count: 1 });
  }
  return [...bySlug.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Authors of published articles, enriched with the admin author profile when names match. */
export function listBlogAuthors(): PublicBlogAuthor[] {
  const blogs = listPublishedBlogs();
  let registry: any[] = [];
  try { registry = getAuthors(); } catch { registry = []; }
  const bySlug = new Map<string, PublicBlogAuthor>();
  for (const b of blogs) {
    if (!b.author || !b.authorSlug) continue;
    const existing = bySlug.get(b.authorSlug);
    if (existing) { existing.count++; continue; }
    const reg = registry.find((a) => slugify(String(a.name)) === b.authorSlug);
    bySlug.set(b.authorSlug, {
      slug: b.authorSlug, name: b.author,
      role: reg ? nonEmpty(reg.role) : null, bio: reg ? nonEmpty(reg.bio) : null, avatar: reg ? servableImage(reg.avatar) : null, count: 1,
    });
  }
  return [...bySlug.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Blogs the admin linked to a course, in the chosen order. Only Published posts whose publish
 * time has passed are returned (drafts, scheduled and deleted posts are skipped).
 */
export function blogsByIds(ids: unknown): PublicBlogSummary[] {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const now = Date.now();
  const published = new Map(
    listPublishedBlogs()
      .filter((b) => {
        const t = Date.parse(b.publishedAt);
        return Number.isNaN(t) || t <= now;
      })
      .map((b) => [b.id, b])
  );
  const out: PublicBlogSummary[] = [];
  for (const raw of ids) {
    const b = published.get(Number(raw));
    if (b && !out.some((o) => o.id === b.id)) out.push(blogSummary(b));
  }
  return out;
}

export function relatedBlogs(blog: PublicBlog, limit = 3): PublicBlog[] {
  const others = listPublishedBlogs().filter((b) => b.id !== blog.id);
  const same = others.filter((b) => b.categorySlug && b.categorySlug === blog.categorySlug);
  return [...same, ...others.filter((b) => !same.includes(b))].slice(0, limit);
}

/**
 * Admin preview only (Course Page CMS): the public view model of a course by id, including an
 * inactive or archived course. Never used by public routes.
 */
export function getCourseForAdminPreview(courseId: number): PublicCourse | null {
  try {
    const c = getCourseBySlugOrId(String(courseId), { includeInactive: true } as any);
    return c ? toPublicCourse(c as any) : null;
  } catch {
    return null;
  }
}
