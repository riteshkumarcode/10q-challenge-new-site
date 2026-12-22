import type { Metadata } from 'next';
import Mentorship from '@/src/views/Mentorship';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { listPublicCourses, listPublicExams, getSiteContact, absoluteUrl } from '@/lib/site/public-data';
import { listPublicPrograms, mentorshipPageContent, testimonialsByIds, examNames } from '@/lib/mentorship/public';
import { MentorshipListing } from '@/components/mentorship/MentorshipViews';
import { serializeJsonLd } from '@/lib/content/json-ld';
import '@/app/home.css';
import '@/app/site-content.css';

export const dynamic = 'force-dynamic';

type Search = { exam?: string | string[]; level?: string | string[]; format?: string | string[] };
type Props = { searchParams: Promise<Search> };
const one = (v: string | string[] | undefined) => String((Array.isArray(v) ? v[0] : v) || '').slice(0, 80);

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const sp = await searchParams;
  const page = mentorshipPageContent();
  const title = page.seo.title || 'Mentorship';
  const description = page.seo.description || page.hero.description || 'Personal guidance for engineering entrance aspirants from 10Q Challenge.';
  const filtered = Boolean(one(sp.exam) || one(sp.level) || one(sp.format));
  return {
    title: page.seo.title ? { absolute: page.seo.title } : title,
    description,
    alternates: { canonical: '/mentorship' },
    // Filtered views are the same catalogue: one canonical URL, filtered pages not indexed.
    ...(filtered ? { robots: { index: false, follow: true } } : {}),
    openGraph: { url: absoluteUrl('/mentorship'), title: `${page.seo.title || 'Mentorship | 10Q Challenge'}`, description, ...(page.seo.ogImage || page.hero.image ? { images: [{ url: absoluteUrl(page.seo.ogImage || page.hero.image) }] } : {}) },
  };
}

export default async function MentorshipPage({ searchParams }: Props) {
  const all = await listPublicPrograms();
  // Until a program is published, keep the previous page (courses that include mentorship).
  if (!all.length) {
    const contact = getSiteContact();
    return (
      <Mentorship
        courses={listPublicCourses({ mentorship: true })}
        exams={listPublicExams().map((e) => ({ slug: e.slug, name: e.name }))}
        consultHref={whatsappHref(contact.phone, 'Hi 10Q Challenge! I need guidance on choosing a mentorship programme.') || '/contact?topic=Mentorship'}
      />
    );
  }
  const sp = await searchParams;
  const filters = { exam: one(sp.exam), level: one(sp.level), format: one(sp.format).toUpperCase() };
  const programs = all.filter((p) =>
    (!filters.exam || p.examSlugs.includes(filters.exam)) &&
    (!filters.level || p.studentLevel === filters.level) &&
    (!filters.format || p.format === filters.format));
  const page = mentorshipPageContent();
  const jsonLd: unknown[] = [
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: absoluteUrl('/') },
      { '@type': 'ListItem', position: 2, name: 'Mentorship', item: absoluteUrl('/mentorship') },
    ] },
    { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: all.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: absoluteUrl(p.path), name: p.name })) },
  ];
  if (page.faqs.length) jsonLd.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: page.faqs.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })) });
  return (
    <>
      {jsonLd.map((d, i) => <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(d) }} />)}
      <MentorshipListing page={page} programs={programs} all={all} exams={examNames()} filters={{ ...filters, format: filters.format }} testimonials={testimonialsByIds(page.testimonialIds)} />
    </>
  );
}
