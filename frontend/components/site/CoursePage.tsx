import type { Metadata } from 'next';
import CourseDetail from '@/src/views/CourseDetail';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import {
  getPublicCurriculum, getCourseRelatedBlogs, relatedCoursesFor, listPublicExams, getSiteContact, absoluteUrl, SITE_NAME,
  type PublicCourse,
} from '@/lib/site/public-data';
import { JsonLd } from '@/components/site/JsonLd';

// Public page of an LMS course. Rendered at its canonical path (course.path): /courses/<slug>, or
// the preserved legacy URL /course-detail/<old-slug> when that URL is mapped to the course.

export function coursePageMetadata(course: PublicCourse): Metadata {
  const title = course.metaTitle || course.title;
  const description = course.metaDescription || course.shortDescription || `${course.title} — course details, syllabus and pricing.`;
  return {
    title: { absolute: `${title} | ${SITE_NAME}` },
    description,
    alternates: { canonical: course.path },
    openGraph: {
      type: 'website',
      url: absoluteUrl(course.path),
      title,
      description,
      images: course.bannerImage || course.image ? [{ url: (course.bannerImage || course.image)!, alt: course.imageAlt }] : undefined,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export function CoursePage({ course }: { course: PublicCourse }) {
  // Only the counts are sent to the page (hero metrics); the chapter/topic breakdown is not shown publicly.
  const tree = getPublicCurriculum(course.id);
  const curriculum = tree
    ? { subjectsCount: tree.subjectsCount, chaptersCount: tree.chaptersCount, topicsCount: tree.topicsCount }
    : null;
  // Other active courses open for enrolment, same exam first (archived/inactive/closed excluded).
  const related = relatedCoursesFor(course, 3);
  const relatedBlogs = getCourseRelatedBlogs(course.id);
  const exam = course.exam
    ? listPublicExams().find((e) => e.name.toLowerCase() === course.exam!.toLowerCase() || e.slug === course.exam!.toLowerCase())
    : undefined;
  const contact = getSiteContact();
  const askHref =
    whatsappHref(contact.phone, `Hi 10Q Challenge! I have a question about the course: ${course.title}`) ||
    `/contact?topic=${encodeURIComponent(course.title)}`;

  const url = absoluteUrl(course.path);
  const courseJsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Course',
    name: course.title,
    description: course.metaDescription || course.shortDescription || course.title,
    url,
    provider: { '@type': 'Organization', name: SITE_NAME, sameAs: absoluteUrl('/') },
    ...(course.image ? { image: absoluteUrl(course.image) } : {}),
    ...(course.price
      ? { offers: { '@type': 'Offer', price: course.price.netPayable.toFixed(2), priceCurrency: 'INR', availability: 'https://schema.org/InStock', url, category: 'Paid' } }
      : {}),
  };

  return (
    <>
      <JsonLd data={courseJsonLd} />
      <CourseDetail
        course={course}
        curriculum={curriculum}
        related={related}
        relatedBlogs={relatedBlogs}
        examHref={exam ? `/exam/${exam.slug}` : null}
        askHref={askHref}
      />
    </>
  );
}
