import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import ExamLanding from '@/components/exam/ExamLanding';
import { publicExamLanding } from '@/lib/site/exam-page-view';
import { absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { LEGACY_EXAM_SEO } from '@/lib/site/legacy-seo';
import { serializeJsonLd } from '@/lib/content/json-ld';
import '@/app/home.css';
import '@/app/site-content.css';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const found = publicExamLanding(slug);
  if (!found) return { title: 'Exam not found', robots: { index: false } };
  const { exam, doc } = found;
  // Website Content SEO first, then Exam Master SEO, then the legacy website's title/description.
  const legacy = LEGACY_EXAM_SEO[exam.slug];
  const title = doc.seo.title || exam.metaTitle || legacy?.title || `${exam.name} Preparation | ${SITE_NAME}`;
  const description = doc.seo.description || exam.metaDescription || legacy?.description || exam.description || `${exam.name} preparation: courses, mock tests and guidance from 10Q Challenge.`;
  const canonical = doc.seo.canonical || `/exam/${exam.slug}`;
  const og = doc.seo.ogImage || doc.hero.image || null;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical },
    openGraph: { url: absoluteUrl(canonical), title, description, ...(og ? { images: [{ url: og.startsWith('http') ? og : absoluteUrl(og) }] } : {}) },
  };
}

export default async function ExamPage({ params }: Props) {
  const { slug } = await params;
  const found = publicExamLanding(slug);
  if (!found) notFound();
  if (!found.canonical) permanentRedirect(`/exam/${found.exam.slug}`);
  const { exam, props } = found;

  const jsonLd: unknown[] = [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: absoluteUrl('/') },
        { '@type': 'ListItem', position: 2, name: 'Exams', item: absoluteUrl('/exams') },
        { '@type': 'ListItem', position: 3, name: exam.name, item: absoluteUrl(`/exam/${exam.slug}`) },
      ],
    },
  ];
  // FAQ structured data only for FAQs an admin published on this page (and that are shown).
  const faqBlock = props.content.find((b) => b.kind === 'faqs');
  if (faqBlock && faqBlock.kind === 'faqs') {
    jsonLd.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqBlock.faqs.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    });
  }

  return (
    <>
      {jsonLd.map((d, i) => <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(d) }} />)}
      <ExamLanding {...props} />
    </>
  );
}
