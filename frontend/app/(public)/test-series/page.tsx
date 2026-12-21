import type { Metadata } from 'next';
import TestSeries from '@/src/views/TestSeries';
import { listPublicTestSeries, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Test Series',
  description: 'Exam-pattern computer-based mock tests for BITSAT, JEE Main and other engineering entrance exams.',
  // The ?exam= filter is a view of the same catalogue: the canonical URL stays /test-series.
  alternates: { canonical: '/test-series' },
  openGraph: { url: absoluteUrl('/test-series'), title: 'Test Series | 10Q Challenge' },
};

/** Exam filters offered on the catalogue (?exam=<slug>) and the exam tag each one matches. */
const EXAM_FILTERS = [
  { slug: 'bitsat', label: 'BITSAT', tag: 'bitsat' },
  { slug: 'jee-main', label: 'JEE Main', tag: 'jee main' },
  { slug: 'viteee', label: 'VITEEE', tag: 'viteee' },
] as const;

type Props = { searchParams: Promise<{ exam?: string | string[] }> };

export default async function TestSeriesPage({ searchParams }: Props) {
  const raw = (await searchParams).exam;
  const filter = EXAM_FILTERS.find((f) => f.slug === (Array.isArray(raw) ? raw[0] : raw)) || null;
  // Safe catalogue fields only (no question ids, answers or content).
  const series = listPublicTestSeries(filter ? { exam: filter.tag } : undefined);
  return (
    <TestSeries
      series={series}
      filters={EXAM_FILTERS.map(({ slug, label }) => ({ slug, label }))}
      activeFilter={filter?.slug || null}
      activeLabel={filter?.label || null}
    />
  );
}
