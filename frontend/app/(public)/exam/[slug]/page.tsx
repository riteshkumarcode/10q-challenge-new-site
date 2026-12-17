import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Exam from '@/src/views/Exam';
import { getPublicExam, coursesForExam, listPublicTestSeries, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { listLegacyInfoPages } from '@/lib/site/legacy-pages';
import { LEGACY_EXAM_SEO } from '@/lib/site/legacy-seo';
import Link from 'next/link';
import { LegacyProgrammes } from '@/components/site/LegacyProgrammes';

export const dynamic = 'force-dynamic';

// Official conducting-body websites: the authoritative source for date-sensitive facts.
const OFFICIAL_SITES: Record<string, { label: string; href: string }> = {
  bitsat: { label: 'bitsadmission.com', href: 'https://www.bitsadmission.com' },
  jee: { label: 'jeemain.nta.ac.in', href: 'https://jeemain.nta.ac.in' },
  comedk: { label: 'comedk.org', href: 'https://www.comedk.org' },
  'manipal-met': { label: 'manipal.edu', href: 'https://manipal.edu' },
  viteee: { label: 'viteee.vit.ac.in', href: 'https://viteee.vit.ac.in' },
};

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const found = getPublicExam(slug);
  if (!found) return { title: 'Exam not found', robots: { index: false } };
  const { exam } = found;
  // Exam Master SEO first, then the legacy website's own title/description for this exam page.
  const legacy = LEGACY_EXAM_SEO[exam.slug];
  const title = exam.metaTitle || legacy?.title || `${exam.name} Preparation | ${SITE_NAME}`;
  const description = exam.metaDescription || legacy?.description || exam.description || `${exam.name} preparation: courses, mock tests and guidance from 10Q Challenge.`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `/exam/${exam.slug}` },
    openGraph: { url: absoluteUrl(`/exam/${exam.slug}`), title, description },
  };
}

export default async function ExamPage({ params }: Props) {
  const { slug } = await params;
  const found = getPublicExam(slug);
  if (!found) notFound();
  if (!found.canonical) permanentRedirect(`/exam/${found.exam.slug}`);
  const { exam } = found;

  return (
    <>
      <Exam
        exam={exam}
        courses={coursesForExam(exam)}
        testSeries={listPublicTestSeries({ exam: exam.name })}
        official={OFFICIAL_SITES[exam.slug] || null}
        mentorshipHref={`/mentorship/${exam.slug}`}
      />
      <LegacyProgrammes pages={listLegacyInfoPages({ examSlug: exam.slug })} examName={exam.name} />
      <nav aria-label={`More ${exam.name} pages`} className="bg-slate-50 border-t border-slate-200">
        <ul className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-wrap gap-x-6 gap-y-2 text-sm font-bold">
          <li><Link href={`/testseries/${exam.slug}`} className="text-amber-700 hover:text-amber-800">{exam.name} test series &amp; mock tests</Link></li>
          <li><Link href={`/mentorship/${exam.slug}`} className="text-amber-700 hover:text-amber-800">{exam.name} mentorship</Link></li>
        </ul>
      </nav>
    </>
  );
}
