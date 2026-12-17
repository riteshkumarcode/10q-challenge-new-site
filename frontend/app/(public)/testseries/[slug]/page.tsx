import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import TestSeries from '@/src/views/TestSeries';
import { getPublicExam, listPublicTestSeries, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

// /testseries/<exam> is the legacy website's per-exam Test Series page (URL kept). It lists that
// exam's published, publicly shown test series; access still follows the selling rules (course-
// linked series come with the course, independent series are sold separately). Listing a series
// here never grants access.
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const found = getPublicExam(slug);
  if (!found) return { title: 'Test series not found', robots: { index: false } };
  const { exam } = found;
  const title = `${exam.name} Test Series & Mock Tests | ${SITE_NAME}`;
  const description = `${exam.name} exam-pattern computer-based mock tests and test series from 10Q Challenge.`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `/testseries/${exam.slug}` },
    openGraph: { url: absoluteUrl(`/testseries/${exam.slug}`), title, description },
  };
}

export default async function ExamTestSeriesPage({ params }: Props) {
  const { slug } = await params;
  const found = getPublicExam(slug);
  if (!found) notFound();
  if (!found.canonical) permanentRedirect(`/testseries/${found.exam.slug}`);
  const { exam } = found;
  return <TestSeries series={listPublicTestSeries({ exam: exam.name })} heading={`${exam.name} Test Series`} />;
}
