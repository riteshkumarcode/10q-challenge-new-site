import { NextRequest, NextResponse } from 'next/server';
import { listPublicTestSeries } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

/**
 * Public test-series catalogue.
 * Returns PUBLISHED test series only, with safe catalogue fields only
 * (title, exam, year, duration, question/mark counts, section names, price).
 * Never returns question ids, answers, marking keys or any examination content.
 */
export async function GET(req: NextRequest) {
  try {
    const exam = new URL(req.url).searchParams.get('exam')?.trim() || undefined;
    const data = listPublicTestSeries(exam ? { exam } : undefined);
    return NextResponse.json({ success: true, data, count: data.length });
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to load test series.' }, { status: 500 });
  }
}
