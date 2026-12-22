import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Mentorship from '@/src/views/Mentorship';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { getPublicExam, listPublicCourses, listPublicExams, getSiteContact, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { listLegacyInfoPages } from '@/lib/site/legacy-pages';
import { LegacyProgrammes } from '@/components/site/LegacyProgrammes';
import { getPublicProgram, testimonialsByIds, examNames } from '@/lib/mentorship/public';
import { ProgramDetail } from '@/components/mentorship/MentorshipViews';
import { serializeJsonLd } from '@/lib/content/json-ld';
import '@/app/home.css';
import '@/app/site-content.css';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

// /mentorship/<slug>: a published Mentorship Program first (program slugs can never equal an exam
// slug), otherwise the existing per-exam mentorship page.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const program = await getPublicProgram(slug);
  if (program) {
    const title = program.seo.title || `${program.name} | ${SITE_NAME}`;
    const description = program.seo.description || program.shortDescription;
    const og = program.seo.ogImage || program.banner || program.thumbnail;
    return {
      title: { absolute: title },
      description,
      alternates: { canonical: program.path },
      openGraph: { url: absoluteUrl(program.path), title, description, ...(og ? { images: [{ url: og.startsWith('http') ? og : absoluteUrl(og) }] } : {}) },
    };
  }
  const found = getPublicExam(slug);
  if (!found) return { title: 'Mentorship', robots: { index: false } };
  return {
    title: { absolute: `${found.exam.name} Mentorship | ${SITE_NAME}` },
    description: `Personal mentorship for ${found.exam.name} aspirants. Register your interest with 10Q Challenge.`,
    alternates: { canonical: `/mentorship/${found.exam.slug}` },
    openGraph: { url: absoluteUrl(`/mentorship/${found.exam.slug}`), title: `${found.exam.name} Mentorship` },
  };
}

export default async function MentorshipSlugPage({ params }: Props) {
  const { slug } = await params;
  const program = await getPublicProgram(slug);
  if (program) {
    const jsonLd: unknown[] = [
      { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: absoluteUrl('/') },
        { '@type': 'ListItem', position: 2, name: 'Mentorship', item: absoluteUrl('/mentorship') },
        { '@type': 'ListItem', position: 3, name: program.name, item: absoluteUrl(program.path) },
      ] },
      {
        '@context': 'https://schema.org',
        '@type': 'Course',
        name: program.name,
        description: program.shortDescription || program.name,
        url: absoluteUrl(program.path),
        provider: { '@type': 'Organization', name: SITE_NAME, url: absoluteUrl('/') },
        offers: { '@type': 'Offer', price: program.fee, priceCurrency: 'INR', category: program.fee > 0 ? 'Paid' : 'Free', availability: program.enrolable ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut' },
      },
    ];
    if (program.faqs.length) jsonLd.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: program.faqs.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })) });
    return (
      <>
        {jsonLd.map((d, i) => <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(d) }} />)}
        <ProgramDetail p={program} exams={examNames()} testimonials={testimonialsByIds(program.testimonialIds)} />
      </>
    );
  }

  const found = getPublicExam(slug);
  if (!found) notFound();
  if (!found.canonical) permanentRedirect(`/mentorship/${found.exam.slug}`);
  const { exam } = found;
  const contact = getSiteContact();
  // Mentorship programmes the legacy /mentorship/<exam> page listed (information pages).
  const legacyMentorship = listLegacyInfoPages({ examSlug: exam.slug }).filter((p) => p.showInMentorship);
  return (
    <>
    <Mentorship
      courses={listPublicCourses({ mentorship: true, exam: exam.name })}
      exams={listPublicExams().map((e) => ({ slug: e.slug, name: e.name }))}
      selectedExam={{ slug: exam.slug, name: exam.name }}
      consultHref={
        whatsappHref(contact.phone, `Hi 10Q Challenge! I need guidance on ${exam.name} mentorship.`) ||
        `/contact?topic=${encodeURIComponent(`Mentorship - ${exam.name}`)}`
      }
    />
      <LegacyProgrammes pages={legacyMentorship} examName={exam.name} heading={`${exam.name} mentorship programmes`} />
    </>
  );
}
