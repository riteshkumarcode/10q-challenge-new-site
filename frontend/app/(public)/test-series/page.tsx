import type { Metadata } from 'next';
import TestSeries from '@/src/views/TestSeries';
import { listPublicTestSeries, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Test Series',
  description: 'Exam-pattern computer-based mock tests for BITSAT, JEE Main and other engineering entrance exams.',
  alternates: { canonical: '/test-series' },
  openGraph: { url: absoluteUrl('/test-series'), title: 'Test Series | 10Q Challenge' },
};

export default function TestSeriesPage() {
  // Safe catalogue fields only (no question ids, answers or content).
  return <TestSeries series={listPublicTestSeries()} />;
}
