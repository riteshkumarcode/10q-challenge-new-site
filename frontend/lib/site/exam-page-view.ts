// Server-side assembly of an exam landing page: exam record + published (or draft, for preview)
// Website Content + live catalogue data (public courses, public test series, approved testimonials,
// related published blogs). Returns plain serialisable props for components/exam/ExamLanding.
import {
  getPublicExam, coursesForExam, listPublicCourses, listPublicTestSeries, relatedBlogsForExam,
  type PublicExam, type PublicCourse, type PublicTestSeries, type PublicBlogSummary,
} from '@/lib/site/public-data';
import { listPublicVideoTestimonials, type PublicVideoTestimonial } from '@/lib/site/homepage-content';
import { getPublishedExamPage, sanitizeExamPageDoc, EXAM_SECTION_KEYS, type ExamPageDoc } from '@/lib/site/exam-pages';
import { sanitizeHtml } from '@/lib/content/security';
import { examsData } from '@/src/data/exams';

// Exam Master slug -> curated guide key (headline / description fallbacks only; no pattern data is used).
const GUIDE_KEY: Record<string, string> = { bitsat: 'BITSAT', comedk: 'Comedk', jee: 'JEE', 'jee-main': 'JEE', 'manipal-met': 'MET', viteee: 'VITEEE' };
// Extra names an article may use for the exam (tag / category matching).
const ALIASES: Record<string, string[]> = { jee: ['JEE Main', 'JEE Mains'], 'jee-main': ['JEE', 'JEE Mains'], 'manipal-met': ['MET', 'Manipal'], comedk: ['COMEDK UGET'] };

export interface ExamLandingSection { key: string; title?: string; bodyHtml?: string }

export interface ExamLandingProps {
  exam: { id: number; slug: string; name: string };
  hero: { title: string; targetYear: string | null; description: string | null; image: string | null; imageAlt: string; primaryCta: { label: string; href: string }; secondaryCta: { label: string; href: string } };
  introHtml: string | null;
  benefits: Array<{ id: string; icon: string; title: string; text: string }>;
  resources: Array<{ id: string; title: string; bodyHtml: string }>;
  courses: PublicCourse[];
  testSeries: PublicTestSeries[];
  testimonials: PublicVideoTestimonial[];
  blogs: PublicBlogSummary[];
  faqs: Array<{ question: string; answer: string }>;
  cta: { headline: string; text: string; label: string; href: string };
  /** Active sections in display order (custom sections carry their content). */
  sections: ExamLandingSection[];
  official: { label: string; href: string } | null;
  mentorshipHref: string;
}

export const OFFICIAL_SITES: Record<string, { label: string; href: string }> = {
  bitsat: { label: 'bitsadmission.com', href: 'https://www.bitsadmission.com' },
  jee: { label: 'jeemain.nta.ac.in', href: 'https://jeemain.nta.ac.in' },
  comedk: { label: 'comedk.org', href: 'https://www.comedk.org' },
  'manipal-met': { label: 'manipal.edu', href: 'https://manipal.edu' },
  viteee: { label: 'viteee.vit.ac.in', href: 'https://viteee.vit.ac.in' },
};

const pickById = <T extends { id: number }>(all: T[], ids: number[]): T[] => ids.map((id) => all.find((x) => x.id === id)).filter((x): x is T => Boolean(x));
const plainToHtml = (t: string) => t.split(/\n{2,}/).map((p) => `<p>${p.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string)).replace(/\n/g, '<br>')}</p>`).join('');

export function buildExamLanding(exam: PublicExam, doc: ExamPageDoc): ExamLandingProps {
  const guide: any = (examsData as any)[GUIDE_KEY[exam.slug]] || null;

  const courses = doc.courseIds ? pickById(listPublicCourses(), doc.courseIds) : coursesForExam(exam);
  const testSeries = doc.testSeriesIds ? pickById(listPublicTestSeries(), doc.testSeriesIds) : listPublicTestSeries({ exam: exam.name });
  const testimonials = listPublicVideoTestimonials({ slug: exam.slug, name: exam.name });
  const blogs = relatedBlogsForExam({ name: exam.name, slug: exam.slug, aliases: ALIASES[exam.slug] }, doc.blogIds, 6);
  const docFaqs = doc.faqs.filter((f) => f.active).map(({ question, answer }) => ({ question, answer }));
  const faqs = docFaqs.length ? docFaqs : exam.faqs;

  const introFallback = exam.overview || guide?.description || exam.description;
  const introHtml = doc.introHtml ? sanitizeHtml(doc.introHtml) : introFallback ? plainToHtml(introFallback) : null;

  const sections: ExamLandingSection[] = [];
  for (const it of doc.layout) {
    if (!it.active) continue;
    if (it.key.startsWith('custom:')) {
      const c = doc.custom.find((x) => `custom:${x.id}` === it.key);
      if (c && (c.title || c.bodyHtml)) sections.push({ key: it.key, title: c.title, bodyHtml: sanitizeHtml(c.bodyHtml) });
    } else if ((EXAM_SECTION_KEYS as readonly string[]).includes(it.key)) {
      sections.push({ key: it.key });
    }
  }

  // In-page anchors only when that section is actually shown; otherwise the matching listing page.
  const shown = (k: string) => sections.some((x) => x.key === k);
  const filterHref = `/test-series?exam=${encodeURIComponent(exam.slug === 'jee' ? 'jee-main' : exam.slug)}`;
  const anchorSafe = (c: { label: string; href: string }) =>
    c.href === '#exam-test-series' && (!shown('testSeries') || !testSeries.length) ? { ...c, href: filterHref }
      : c.href === '#exam-courses' && !shown('courses') ? { ...c, href: '/courses' }
        : c;

  return {
    exam: { id: exam.id, slug: exam.slug, name: exam.name },
    hero: {
      title: doc.hero.headline || guide?.heroTitle || `${exam.name} Preparation`,
      targetYear: doc.hero.targetYear || null,
      description: doc.hero.description || guide?.description || exam.description || null,
      image: doc.hero.image || null,
      imageAlt: doc.hero.imageAlt || `${exam.name} preparation`,
      primaryCta: anchorSafe(doc.hero.primaryCta),
      secondaryCta: anchorSafe(doc.hero.secondaryCta),
    },
    introHtml,
    benefits: doc.benefits.filter((b) => b.active).map(({ id, icon, title, text }) => ({ id, icon, title, text })),
    resources: doc.resources.filter((r) => r.active).map(({ id, title, bodyHtml }) => ({ id, title, bodyHtml: sanitizeHtml(bodyHtml) })),
    courses,
    testSeries,
    testimonials,
    blogs,
    faqs,
    cta: doc.cta,
    sections,
    official: OFFICIAL_SITES[exam.slug] || null,
    mentorshipHref: `/mentorship/${exam.slug}`,
  };
}

/** Public page props (published content or defaults). */
export function publicExamLanding(slug: string): { props: ExamLandingProps; exam: PublicExam; doc: ExamPageDoc; canonical: boolean } | null {
  const found = getPublicExam(slug);
  if (!found) return null;
  const { doc } = getPublishedExamPage(found.exam.id, found.exam.name);
  return { props: buildExamLanding(found.exam, doc), exam: found.exam, doc, canonical: found.canonical };
}

/** Admin preview: an unsaved / draft document rendered with live catalogue data. */
export function previewExamLanding(exam: PublicExam, draft: unknown): ExamLandingProps {
  return buildExamLanding(exam, sanitizeExamPageDoc(draft, exam.name).doc);
}
