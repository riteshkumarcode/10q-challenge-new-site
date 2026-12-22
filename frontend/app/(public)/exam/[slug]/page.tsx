import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Link from 'next/link';
import ExamLanding from '@/components/exam/ExamLanding';
import { publicExamLanding } from '@/lib/site/exam-page-view';
import { absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { listLegacyInfoPages } from '@/lib/site/legacy-pages';
import { LEGACY_EXAM_SEO } from '@/lib/site/legacy-seo';
import { LegacyProgrammes } from '@/components/site/LegacyProgrammes';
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
  if (props.faqs.length && props.sections.some((s) => s.key === 'faqs')) {
    jsonLd.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: props.faqs.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    });
  }

  return (
    <>
      {jsonLd.map((d, i) => <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(d) }} />)}
      <ExamLanding {...props} />
      <LegacyProgrammes pages={listLegacyInfoPages({ examSlug: exam.slug })} examName={exam.name} />
      <nav aria-label={`More ${exam.name} pages`} className="border-t border-slate-200 bg-slate-50">
        <ul className="mx-auto flex max-w-7xl flex-wrap gap-x-6 gap-y-2 px-4 py-6 text-sm font-bold sm:px-6 lg:px-8">
          <li><Link href={`/testseries/${exam.slug}`} className="text-amber-700 hover:text-amber-800">{exam.name} test series &amp; mock tests</Link></li>
          <li><Link href={`/mentorship/${exam.slug}`} className="text-amber-700 hover:text-amber-800">{exam.name} mentorship</Link></li>
        </ul>
      </nav>
    </>
  );
}
