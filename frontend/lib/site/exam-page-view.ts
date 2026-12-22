// Server-side assembly of an exam landing page (/exam/<slug>). The public page has exactly four parts
// before the global footer: a compact hero, "Our Courses" (published courses for this exam), "Related
// Blogs" (published articles related to this exam) and the admin-managed Website Content (only what
// an admin saved AND published). Returns plain serialisable props for components/exam/ExamLanding.
// The Exam Master / CBT configuration is never read for display here.
import {
  getPublicExam, coursesForExam, listPublicCourses, relatedBlogsForExam,
  type PublicExam, type PublicCourse, type PublicBlogSummary,
} from '@/lib/site/public-data';
import { getPublishedExamPage, sanitizeExamPageDoc, type ExamPageDoc } from '@/lib/site/exam-pages';
import { sanitizeHtml } from '@/lib/content/security';
import { examsData } from '@/src/data/exams';

// Exam Master slug -> curated guide key (hero description fallback only; no years, no pattern data).
const GUIDE_KEY: Record<string, string> = { bitsat: 'BITSAT', comedk: 'Comedk', jee: 'JEE', 'jee-main': 'JEE', 'manipal-met': 'MET', viteee: 'VITEEE' };
// Extra names an article may use for the exam (tag / category matching).
const ALIASES: Record<string, string[]> = { jee: ['JEE Main', 'JEE Mains'], 'jee-main': ['JEE', 'JEE Mains'], 'manipal-met': ['MET', 'Manipal'], comedk: ['COMEDK UGET'] };

/** Maximum cards shown per listing; a "View all" link appears only when more eligible items exist. */
export const EXAM_PAGE_CARD_LIMIT = 6;
/** Website Content blocks that can appear on the public page (in the admin's order). */
export const EXAM_CONTENT_KEYS = ['intro', 'faqs'] as const;
export const isExamContentKey = (key: string) => (EXAM_CONTENT_KEYS as readonly string[]).includes(key) || key.startsWith('custom:');

export type ExamContentBlock =
  | { kind: 'html'; key: string; title: string | null; html: string }
  | { kind: 'faqs'; key: string; faqs: Array<{ question: string; answer: string }> };

export interface ExamLandingProps {
  exam: { id: number; slug: string; name: string };
  hero: { title: string; targetYear: string | null; description: string; image: string | null; imageAlt: string; primaryCta: { label: string; href: string }; secondaryCta: { label: string; href: string } };
  courses: PublicCourse[];
  coursesMore: boolean;
  blogs: PublicBlogSummary[];
  blogsMore: boolean;
  /** Admin-managed Website Content: empty unless the page was published (or is being previewed). */
  content: ExamContentBlock[];
}

const pickById = <T extends { id: number }>(all: T[], ids: number[]): T[] => ids.map((id) => all.find((x) => x.id === id)).filter((x): x is T => Boolean(x));
const uniqueById = <T extends { id: number }>(list: T[]): T[] => list.filter((x, i) => list.findIndex((y) => y.id === x.id) === i);
/** Test Series catalogue filter value for an exam (the catalogue calls JEE "jee-main"). */
export const testSeriesFilterHref = (slug: string) => `/test-series?exam=${encodeURIComponent(slug === 'jee' ? 'jee-main' : slug)}`;

/**
 * @param includeContent true when the document was published (public page) or is a draft being
 *   previewed by an admin. Unpublished drafts never reach the public page.
 */
export function buildExamLanding(exam: PublicExam, doc: ExamPageDoc, includeContent: boolean): ExamLandingProps {
  const guide: any = (examsData as any)[GUIDE_KEY[exam.slug]] || null;

  const allCourses = uniqueById(doc.courseIds ? pickById(listPublicCourses(), doc.courseIds) : coursesForExam(exam));
  const allBlogs = uniqueById(relatedBlogsForExam({ name: exam.name, slug: exam.slug, aliases: ALIASES[exam.slug] }, doc.blogIds, EXAM_PAGE_CARD_LIMIT + 1));
  const courses = allCourses.slice(0, EXAM_PAGE_CARD_LIMIT);
  const blogs = allBlogs.slice(0, EXAM_PAGE_CARD_LIMIT);

  const content: ExamContentBlock[] = [];
  if (includeContent) {
    for (const it of doc.layout) {
      if (!it.active || !isExamContentKey(it.key)) continue;
      if (it.key === 'intro') {
        const html = doc.introHtml ? sanitizeHtml(doc.introHtml).trim() : '';
        if (html) content.push({ kind: 'html', key: 'intro', title: null, html });
      } else if (it.key === 'faqs') {
        const faqs = doc.faqs.filter((f) => f.active && f.question && f.answer).map(({ question, answer }) => ({ question, answer }));
        if (faqs.length) content.push({ kind: 'faqs', key: 'faqs', faqs });
      } else {
        const c = doc.custom.find((x) => `custom:${x.id}` === it.key);
        const html = c?.bodyHtml ? sanitizeHtml(c.bodyHtml).trim() : '';
        if (c && (html || c.title)) content.push({ kind: 'html', key: it.key, title: c.title || null, html });
      }
    }
  }

  const year = doc.hero.targetYear || null;
  // Hero buttons: the courses anchor only when courses are shown; Test Series always go to the
  // filtered catalogue (the exam page has no Test Series section).
  const cta = (c: { label: string; href: string }, fallback: { label: string; href: string }) => {
    const label = c.label || fallback.label;
    const href = c.href || fallback.href;
    if (href === '#exam-test-series') return { label, href: testSeriesFilterHref(exam.slug) };
    if (href === '#exam-courses' && !courses.length) return { label, href: '/courses' };
    return { label, href };
  };

  return {
    exam: { id: exam.id, slug: exam.slug, name: exam.name },
    hero: {
      title: doc.hero.headline || `${exam.name}${year ? ` ${year}` : ''} Preparation`,
      targetYear: year,
      description: doc.hero.description || guide?.description || exam.description
        || `Prepare for ${exam.name} with structured courses, expert learning resources and exam-focused preparation.`,
      image: doc.hero.image || null,
      imageAlt: doc.hero.imageAlt || `${exam.name} preparation`,
      primaryCta: cta(doc.hero.primaryCta, { label: 'Explore Courses', href: '#exam-courses' }),
      secondaryCta: cta(doc.hero.secondaryCta, { label: 'Explore Test Series', href: '#exam-test-series' }),
    },
    courses,
    coursesMore: allCourses.length > courses.length,
    blogs,
    blogsMore: allBlogs.length > blogs.length,
    content,
  };
}

/** Public page props (published Website Content, otherwise none). */
export function publicExamLanding(slug: string): { props: ExamLandingProps; exam: PublicExam; doc: ExamPageDoc; published: boolean; canonical: boolean } | null {
  const found = getPublicExam(slug);
  if (!found) return null;
  const { doc, published } = getPublishedExamPage(found.exam.id, found.exam.name);
  return { props: buildExamLanding(found.exam, doc, published), exam: found.exam, doc, published, canonical: found.canonical };
}

/** Admin preview: an unsaved / draft document rendered with live catalogue data. */
export function previewExamLanding(exam: PublicExam, draft: unknown): ExamLandingProps {
  return buildExamLanding(exam, sanitizeExamPageDoc(draft, exam.name).doc, true);
}
