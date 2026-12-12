import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import CourseDetail from '@/src/views/CourseDetail';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import {
  getPublicCourse, getPublicCurriculum, getCourseRelatedBlogs, relatedCoursesFor, listPublicExams, getSiteContact, absoluteUrl, SITE_NAME,
} from '@/lib/site/public-data';
import { JsonLd } from '@/components/site/JsonLd';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const course = getPublicCourse(slug);
  if (!course) return { title: 'Course not found', robots: { index: false } };
  const title = course.metaTitle || course.title;
  const description = course.metaDescription || course.shortDescription || `${course.title} — course details, syllabus and pricing.`;
  return {
    title: { absolute: `${title} | ${SITE_NAME}` },
    description,
    alternates: { canonical: `/courses/${course.slug}` },
    openGraph: {
      type: 'website',
      url: absoluteUrl(`/courses/${course.slug}`),
      title,
      description,
      images: course.bannerImage || course.image ? [{ url: (course.bannerImage || course.image)!, alt: course.imageAlt }] : undefined,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function CourseDetailPage({ params }: Props) {
  const { slug } = await params;
  const course = getPublicCourse(slug);
  if (!course) notFound();
  if (course.slug !== slug) permanentRedirect(`/courses/${course.slug}`);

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

  const courseJsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Course',
    name: course.title,
    description: course.metaDescription || course.shortDescription || course.title,
    url: absoluteUrl(`/courses/${course.slug}`),
    provider: { '@type': 'Organization', name: SITE_NAME, sameAs: absoluteUrl('/') },
    ...(course.image ? { image: absoluteUrl(course.image) } : {}),
    ...(course.price
      ? { offers: { '@type': 'Offer', price: course.price.netPayable.toFixed(2), priceCurrency: 'INR', availability: 'https://schema.org/InStock', url: absoluteUrl(`/courses/${course.slug}`), category: 'Paid' } }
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
