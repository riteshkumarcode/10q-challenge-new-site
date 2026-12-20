// Student "Test Series" area: every series the student may see (server-side access decisions from
// lib/commerce/test-series-rules), grouped, with individual tests, progress and results history.
// A series without valid access is listed only when it is publicly shown (to buy / enrol) and never
// exposes its tests' content.
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { readTestSeriesFromDb } from '@/lib/db/test-series';
import { getAttemptsForStudent } from '@/lib/db/test-attempts';
import { buildStudentTestSeriesList } from '@/lib/commerce/student-test-series';
import { studentTestsForSeries, visibilityFor } from '@/lib/testseries/student';
import { categoryForTag, keepHiddenForStudent, listCategories } from '@/lib/testseries/categories';
import { readPapers } from '@/lib/testseries/library';
import { resultDisplayMax } from '@/lib/testseries/score-display';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const staffPreview = auth.user.role === 'ADMIN' && hasPermission((auth.user as any).adminRole, 'TEST_SERIES', 'update');
  try {
    const published = readTestSeriesFromDb().filter((t) => t.status === 'Published');
    const list = await buildStudentTestSeriesList(auth.user as any, published, staffPreview);
    const allCats = listCategories();
    const cats = allCats.filter((c) => c.status === 'Active');
    // A Hidden exam category is "no longer offered": its series leave discovery (never moved to "Other").
    // A student who already uses one (purchase, course, grant, or earlier attempts) keeps it, listed
    // without a category under "My series" only. Entitlements and start checks never depend on categories.
    const hiddenCategory = (tag: unknown) => categoryForTag(tag, allCats)?.status === 'Hidden';
    // test id -> series id (legacy attempts: paperId is the series id, which is also its migrated test id)
    const seriesOfTest = new Map<number, number>(readPapers().map((t) => [Number(t.id), Number(t.seriesId)]));
    const myAttempts = getAttemptsForStudent(auth.user.id);
    const attemptedSeries = new Set<number>(myAttempts.map((a) => seriesOfTest.get(Number(a.paperId)) ?? Number(a.paperId)));
    const series = list.filter((s: any) => !hiddenCategory(s.examTag) || keepHiddenForStudent(s, attemptedSeries.has(Number(s.id)))).map((s: any) => {
      const retired = hiddenCategory(s.examTag);
      const record = published.find((p) => p.id === s.id)!;
      const tests = s.access.canStart ? studentTestsForSeries(s.id, auth.user!.id) : [];
      const done = tests.filter((t) => t.lastCompletedAttemptId).length;
      const cfg: any = (record as any).independentSale || null;
      return {
        id: s.id, title: s.title, examTag: s.examTag, category: retired ? null : categoryForTag(s.examTag, cats)?.key ?? null, categoryHidden: retired, thumbnailUrl: (record as any).thumbnailUrl || null,
        targetYear: s.targetYear, group: s.group, saleModel: s.saleModel,
        access: s.access, price: s.price, courseTitle: s.courseTitle, courseSlug: s.courseSlug,
        testCount: s.access.canStart ? tests.length : null,
        completedTests: done,
        progressPct: tests.length ? Math.round((done / tests.length) * 100) : null,
        expiresAt: s.access.basis === 'PURCHASE' && cfg?.accessEndsAt ? cfg.accessEndsAt : null,
        accessDays: s.access.basis === 'PURCHASE' && cfg?.accessDays ? cfg.accessDays : null,
        tests,
      };
    });
    const allTests = series.flatMap((s) => s.tests.map((t) => ({ ...t, seriesId: s.id, seriesTitle: s.title })));
    const results = myAttempts
      .filter((a) => a.status === 'COMPLETED' && a.result)
      .map((a) => { const shown = visibilityFor(a, false).result; return { attemptId: a.id, testId: a.paperId, seriesId: seriesOfTest.get(Number(a.paperId)) ?? Number(a.paperId), title: a.paperTitle, examTag: a.examTag, submittedAt: a.submittedAt, resultHidden: !shown, score: shown ? a.result!.finalScore : null, maxMarks: shown ? resultDisplayMax(a.result as any) : null, accuracy: shown ? a.result!.accuracy : null, engineVersion: (a as any).v2 ? 2 : 1 }; })
      .sort((x, y) => String(y.submittedAt).localeCompare(String(x.submittedAt)));
    return NextResponse.json({
      success: true,
      data: {
        categories: cats.map((c) => ({ key: c.key, name: c.name })),
        series,
        groups: {
          purchased: series.filter((s) => s.group === 'PURCHASED').map((s) => s.id),
          course: series.filter((s) => s.group === 'COURSE').map((s) => s.id),
          free: series.filter((s) => s.group === 'FREE').map((s) => s.id),
          available: series.filter((s) => s.group === 'AVAILABLE').map((s) => s.id),
          preview: series.filter((s) => s.group === 'PREVIEW').map((s) => s.id),
        },
        tests: {
          available: allTests.filter((t) => t.state === 'AVAILABLE'),
          upcoming: allTests.filter((t) => t.state === 'UPCOMING'),
          inProgress: allTests.filter((t) => t.state === 'IN_PROGRESS'),
          completed: allTests.filter((t) => t.state === 'COMPLETED'),
        },
        results,
      },
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: any) {
    console.error('[GET /api/student/test-series]', err?.message);
    return NextResponse.json({ success: false, error: 'Could not load your test series.' }, { status: 500 });
  }
}
