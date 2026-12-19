import { NextRequest, NextResponse } from 'next/server';
import { readTestSeriesFromDb, sortTestSeries } from '@/lib/db/test-series';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { buildStudentTestSeriesList } from '@/lib/commerce/student-test-series';

export const dynamic = 'force-dynamic';

/**
 * Student test-series listing. Access is decided here, on the server, for the signed-in user only
 * (lib/commerce/test-series-access.ts): course-linked series open with the course enrolment,
 * independent series with their own purchase / grant (or an explicit free flag).
 * Listed: every Published series the student can use, plus Published series shown on the public
 * website (to buy, or "included in course X"). Hidden series the student cannot use and Draft /
 * Archived series are never listed.
 *   group COURSE     opened by an enrolment in the series' course
 *   group PURCHASED  opened by the student's own purchase / grant of the series
 *   group FREE       explicitly free series
 *   group AVAILABLE  visible but not yet accessible (buy it, or enrol in its course)
 *   group PREVIEW    staff preview (administrators who manage test series)
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search') || searchParams.get('q') || undefined;
    const exam = searchParams.get('exam') || undefined;
    const category = searchParams.get('category') || undefined;

    let list = sortTestSeries(readTestSeriesFromDb().filter((t) => t.status === 'Published'));

    if (exam && exam !== 'ALL') {
      list = list.filter((t) => String(t.examTag || '').toLowerCase() === exam.toLowerCase());
    }
    if (category === 'FULL_MOCK') {
      list = list.filter((t) => t.title.toLowerCase().includes('full') || t.title.toLowerCase().includes('mock'));
    } else if (category === 'CHAPTER_TEST') {
      list = list.filter((t) => !t.title.toLowerCase().includes('full') && !t.title.toLowerCase().includes('mock'));
    }
    if (search && search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          String(t.examTag || '').toLowerCase().includes(q) ||
          String(t.description || '').toLowerCase().includes(q)
      );
    }

    const staffPreview = auth.user.role === 'ADMIN' && hasPermission((auth.user as any).adminRole, 'TEST_SERIES', 'update');
    const data = await buildStudentTestSeriesList(auth.user as any, list, staffPreview);

    return NextResponse.json({
      success: true,
      data,
      count: data.length,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to fetch student tests.' },
      { status: 500 }
    );
  }
}
