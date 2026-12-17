import type { Metadata } from 'next';
import CourseDetail from '@/src/views/CourseDetail';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { listPublicExams, getSiteContact, absoluteUrl, SITE_NAME, type PublicCourse } from '@/lib/site/public-data';
import { publishedCoursePageProps, courseMetadataFor, type CoursePageProps } from '@/lib/site/course-page-view';
import { getPublishedCoursePage } from '@/lib/db/course-pages';
import { JsonLd } from '@/components/site/JsonLd';

// Public page of an LMS course. Rendered at its canonical path (course.path): /courses/<slug>, or
// the preserved legacy URL /course-detail/<old-slug> when that URL is mapped to the course.

export function coursePageMetadata(course: PublicCourse): Metadata {
  // Published Course Page CMS SEO overrides; every empty field keeps the existing course SEO.
  return courseMetadataFor(course, getPublishedCoursePage(course.id)?.seo ?? null);
}

export function CoursePage({ course, preview }: { course: PublicCourse; preview?: CoursePageProps }) {
  // Only the counts are sent to the page (hero metrics); the chapter/topic breakdown is not shown publicly.
  // Related courses: chosen in the Course Page CMS, else other active courses open for enrolment.
  const { curriculum, related, relatedBlogs, page, seo } = preview || publishedCoursePageProps(course);
  const exam = course.exam
    ? listPublicExams().find((e) => e.name.toLowerCase() === course.exam!.toLowerCase() || e.slug === course.exam!.toLowerCase())
    : undefined;
  const contact = getSiteContact();
  const askHref =
    whatsappHref(contact.phone, `Hi 10Q Challenge! I have a question about the course: ${course.title}`) ||
    `/contact?topic=${encodeURIComponent(course.title)}`;

  const url = absoluteUrl(seo?.canonical || course.path);
  const courseJsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Course',
    name: course.title,
    description: seo?.description || course.metaDescription || course.shortDescription || course.title,
    url,
    provider: { '@type': 'Organization', name: SITE_NAME, sameAs: absoluteUrl('/') },
    ...(course.image ? { image: absoluteUrl(course.image) } : {}),
    ...(course.price
      ? { offers: { '@type': 'Offer', price: course.price.netPayable.toFixed(2), priceCurrency: 'INR', availability: 'https://schema.org/InStock', url, category: 'Paid' } }
      : {}),
  };

  // FAQ structured data only for FAQs actually shown on the page (Course Page CMS, published).
  const faqJsonLd = page && page.faqs.length && seo?.faqSchema !== false
    ? {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: page.faqs.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
      }
    : null;

  return (
    <>
      <JsonLd data={courseJsonLd} />
      {faqJsonLd && <JsonLd data={faqJsonLd} />}
      <CourseDetail
        course={course}
        page={page}
        curriculum={curriculum}
        related={related}
        relatedBlogs={relatedBlogs}
        examHref={exam ? `/exam/${exam.slug}` : null}
        askHref={askHref}
      />
    </>
  );
}
