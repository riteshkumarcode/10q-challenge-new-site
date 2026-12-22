// ==============================================================================
// 10Q CHALLENGE — Course Detail page: published CMS sections → render-ready view
//
// Combines the course record (PublicCourse) with its published course-pages.json sections.
// Every empty CMS value falls back to the existing course value; a course without a published
// page renders exactly as before (view.page === null). Related items are validated here: only
// publicly available courses (enrolment open), exams, listed Test Series and Published blogs.
// ==============================================================================
import type { Metadata } from 'next';
import { sanitizeHtml } from '@/lib/content/security';
import { getPublishedCoursePage, type CoursePageSections } from '@/lib/db/course-pages';
import {
  servableImage, getPublicCurriculum, getCourseRelatedBlogs, relatedCoursesFor, listPublicCourses, listPublicExams,
  listPublicTestSeries, blogsByIds, absoluteUrl, SITE_NAME,
  type PublicCourse, type PublicBlogSummary, type PublicTestSeries,
} from '@/lib/site/public-data';

export interface CoursePageView {
  hero: {
    heading: string | null;
    subheading: string | null;
    descriptionHtml: string | null;
    ctaText: string | null;
    ctaHref: string | null;
    desktopImage: string | null;
    mobileImage: string | null;
    imageAlt: string | null;
    background: CoursePageSections['hero']['background'];
  };
  highlights: CoursePageSections['highlights'];
  features: CoursePageSections['features'];
  curriculum: { title: string | null; introHtml: string | null; showCounts: boolean };
  /** null → use the course record's batchInclusions. */
  inclusions: string[] | null;
  faqs: CoursePageSections['faqs'];
  testimonials: Array<{ name: string; context: string; quote: string; rating: number | null }>;
  relatedExams: Array<{ slug: string; name: string }>;
  relatedTestSeries: Array<Pick<PublicTestSeries, 'id' | 'slug' | 'title' | 'examTag' | 'description'>>;
}

export interface CoursePageProps {
  course: PublicCourse;
  curriculum: { subjectsCount: number; chaptersCount: number; topicsCount: number } | null;
  related: PublicCourse[];
  relatedBlogs: PublicBlogSummary[];
  page: CoursePageView | null;
  seo: CoursePageSections['seo'] | null;
}

const orNull = (s: string | undefined | null) => (s && s.trim() ? s : null);
// Admin rich text sits under the page title: its headings start at h2 (one h1 per page), and an
// image saved without alt text is marked decorative instead of being announced by its file name.
const pageSafe = (h: string) => h
  .replace(/<(\/?)h1(\s|>)/gi, '<$1h2$2')
  .replace(/<img\b(?![^>]*\balt=)([^>]*)>/gi, '<img alt=""$1>');
const html = (s: string) => {
  if (!s) return null;
  const clean = pageSafe(sanitizeHtml(s));
  return clean.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() ? clean : null;
};

/** Build the page view from sanitised sections (published, or a draft for the admin preview). */
export function buildCoursePageProps(course: PublicCourse, sections: CoursePageSections | null): CoursePageProps {
  const tree = getPublicCurriculum(course.id);
  const curriculum = tree ? { subjectsCount: tree.subjectsCount, chaptersCount: tree.chaptersCount, topicsCount: tree.topicsCount } : null;

  if (!sections) {
    return { course, curriculum, related: relatedCoursesFor(course, 3), relatedBlogs: getCourseRelatedBlogs(course.id), page: null, seo: null };
  }

  // Related courses: explicitly chosen ones that are publicly available, else the automatic list.
  let related: PublicCourse[];
  if (sections.related.courseIds.length) {
    const open = new Map(listPublicCourses().filter((c) => c.id !== course.id && c.price !== null).map((c) => [c.id, c]));
    related = sections.related.courseIds.map((id) => open.get(id)).filter(Boolean) as PublicCourse[];
  } else {
    related = relatedCoursesFor(course, 3);
  }
  const relatedBlogs = sections.related.blogIds.length ? blogsByIds(sections.related.blogIds) : getCourseRelatedBlogs(course.id);
  const exams = new Map(listPublicExams().map((e) => [e.slug, e]));
  const relatedExams = sections.related.examSlugs.map((s) => exams.get(s)).filter(Boolean).map((e) => ({ slug: e!.slug, name: e!.name }));
  const series = new Map(listPublicTestSeries().map((t) => [t.id, t]));
  const relatedTestSeries = sections.related.testSeriesIds
    .map((id) => series.get(id))
    .filter(Boolean)
    .map((t) => ({ id: t!.id, slug: t!.slug, title: t!.title, examTag: t!.examTag, description: t!.description }));

  const h = sections.hero;
  const desktopImage = servableImage(h.desktopImage);
  const page: CoursePageView = {
    hero: {
      heading: orNull(h.heading),
      subheading: orNull(h.subheading),
      descriptionHtml: html(h.descriptionHtml),
      ctaText: orNull(h.ctaText),
      ctaHref: orNull(h.ctaHref),
      desktopImage,
      mobileImage: servableImage(h.mobileImage),
      imageAlt: orNull(h.imageAlt),
      background: h.background === 'image' && !desktopImage ? 'default' : h.background,
    },
    highlights: sections.highlights,
    features: sections.features,
    curriculum: { title: orNull(sections.curriculum.title), introHtml: html(sections.curriculum.introHtml), showCounts: sections.curriculum.showCounts },
    inclusions: sections.inclusions.length ? sections.inclusions : null,
    faqs: sections.faqs,
    testimonials: sections.testimonials.filter((t) => t.published).map(({ name, context, quote, rating }) => ({ name, context, quote, rating })),
    relatedExams,
    relatedTestSeries,
  };
  return { course, curriculum, related, relatedBlogs, page, seo: sections.seo };
}

export function publishedCoursePageProps(course: PublicCourse): CoursePageProps {
  return buildCoursePageProps(course, getPublishedCoursePage(course.id));
}

/** Page metadata: CMS SEO overrides where set, otherwise the existing course SEO (unchanged). */
export function courseMetadataFor(course: PublicCourse, seo: CoursePageSections['seo'] | null): Metadata {
  const title = orNull(seo?.title) || course.metaTitle || course.title;
  const description = orNull(seo?.description) || course.metaDescription || course.shortDescription || `${course.title} — course details, syllabus and pricing.`;
  const canonical = orNull(seo?.canonical) || course.path;
  const ogImage = servableImage(seo?.ogImage) || course.bannerImage || course.image;
  const ogTitle = orNull(seo?.ogTitle) || title;
  const ogDescription = orNull(seo?.ogDescription) || description;
  const meta: Metadata = {
    title: { absolute: `${title} | ${SITE_NAME}` },
    description,
    alternates: { canonical },
    openGraph: {
      type: 'website',
      url: absoluteUrl(canonical),
      title: ogTitle,
      description: ogDescription,
      images: ogImage ? [{ url: ogImage, alt: course.imageAlt }] : undefined,
    },
    twitter: { card: 'summary_large_image', title: ogTitle, description: ogDescription },
  };
  if (seo && (!seo.robotsIndex || !seo.robotsFollow)) meta.robots = { index: seo.robotsIndex, follow: seo.robotsFollow };
  return meta;
}
