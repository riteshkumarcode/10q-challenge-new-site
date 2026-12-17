import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { getPublicCourse, getSiteContact, listPublicExams, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { findLegacyCoursePageCaseInsensitive, getLegacyCoursePageRecord, toPublicLegacyCoursePage } from '@/lib/site/legacy-pages';
import { CoursePage, coursePageMetadata } from '@/components/site/CoursePage';
import { LegacyCourseInfoPage } from '@/components/site/LegacyCourseInfoPage';
import { JsonLd } from '@/components/site/JsonLd';

export const dynamic = 'force-dynamic';

// /course-detail/<slug> is the legacy website's course URL and is kept exactly:
//   1. legacy slug mapped to an LMS course  -> that course's canonical public page (LMS price/enrolment)
//   2. legacy slug without an LMS course    -> the preserved information page (never purchasable)
//   3. slug of an LMS course                -> permanent redirect to the course's canonical page
//   4. anything else                        -> 404
type Props = { params: Promise<{ slug: string }> };

function resolve(slug: string) {
  const record = getLegacyCoursePageRecord(slug);
  if (record?.lmsCourseId) {
    const course = getPublicCourse(String(record.lmsCourseId));
    if (course && course.path === `/course-detail/${slug}`) return { kind: 'course' as const, course };
  }
  if (record) return { kind: 'info' as const, page: toPublicLegacyCoursePage(record) };
  const course = getPublicCourse(slug);
  if (course) return { kind: 'redirect' as const, to: course.path };
  const other = findLegacyCoursePageCaseInsensitive(slug); // same page, different letter case
  if (other) return { kind: 'redirect' as const, to: `/course-detail/${other.slug}` };
  return null;
}

function examName(slug: string | null): string | null {
  if (!slug) return null;
  return listPublicExams().find((e) => e.slug === slug)?.name || null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const r = resolve(slug);
  if (!r || r.kind === 'redirect') return { title: 'Course not found', robots: { index: false } };
  if (r.kind === 'course') return coursePageMetadata(r.course);
  const p = r.page;
  const title = p.seoTitle || p.title;
  const description = p.seoDescription || p.plainDescription.slice(0, 155) || `${p.title} — 10Q Challenge.`;
  const path = `/course-detail/${p.slug}`;
  return {
    title: { absolute: `${title} | ${SITE_NAME}` },
    description,
    alternates: { canonical: path },
    openGraph: { type: 'website', url: absoluteUrl(path), title, description, images: p.image ? [{ url: p.image, alt: p.imageAlt }] : undefined },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function LegacyCourseDetailPage({ params }: Props) {
  const { slug } = await params;
  const r = resolve(slug);
  if (!r) notFound();
  if (r.kind === 'redirect') permanentRedirect(r.to);
  if (r.kind === 'course') return <CoursePage course={r.course} />;

  const p = r.page;
  const exam = examName(p.examSlug);
  const contact = getSiteContact();
  const askHref =
    whatsappHref(contact.phone, `Hi 10Q Challenge! I would like to know about: ${p.title}`) ||
    `/contact?topic=${encodeURIComponent(p.title)}`;
  const url = absoluteUrl(`/course-detail/${p.slug}`);
  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'Course',
          name: p.title,
          description: p.seoDescription || p.plainDescription.slice(0, 300) || p.title,
          url,
          provider: { '@type': 'Organization', name: SITE_NAME, sameAs: absoluteUrl('/') },
          ...(p.image ? { image: absoluteUrl(p.image) } : {}),
        }}
      />
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: absoluteUrl('/') },
            { '@type': 'ListItem', position: 2, name: 'Courses', item: absoluteUrl('/courses') },
            ...(p.examSlug && exam ? [{ '@type': 'ListItem', position: 3, name: exam, item: absoluteUrl(`/exam/${p.examSlug}`) }] : []),
            { '@type': 'ListItem', position: p.examSlug && exam ? 4 : 3, name: p.title, item: url },
          ],
        }}
      />
      <LegacyCourseInfoPage page={p} askHref={askHref} examName={exam} />
    </>
  );
}
