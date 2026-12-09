import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Exam from '@/src/views/Exam';
import { getPublicExam, coursesForExam, listPublicTestSeries, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';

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
  const description = exam.description || `${exam.name} preparation: courses, mock tests and guidance from 10Q Challenge.`;
  return {
    title: { absolute: `${exam.name} Preparation | ${SITE_NAME}` },
    description,
    alternates: { canonical: `/exam/${exam.slug}` },
    openGraph: { url: absoluteUrl(`/exam/${exam.slug}`), title: `${exam.name} Preparation`, description },
  };
}

export default async function ExamPage({ params }: Props) {
  const { slug } = await params;
  const found = getPublicExam(slug);
  if (!found) notFound();
  if (!found.canonical) permanentRedirect(`/exam/${found.exam.slug}`);
  const { exam } = found;

  return (
    <Exam
      exam={exam}
      courses={coursesForExam(exam)}
      testSeries={listPublicTestSeries({ exam: exam.name })}
      official={OFFICIAL_SITES[exam.slug] || null}
      mentorshipHref={`/mentorship/${exam.slug}`}
    />
  );
}
