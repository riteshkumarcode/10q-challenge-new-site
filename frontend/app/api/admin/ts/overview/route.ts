import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, serverError } from '@/lib/testseries/admin-api';
import { readTestSeriesFromDb } from '@/lib/db/test-series';
import { readCoursesFromDb } from '@/lib/db/courses';
import { readExamsFromDb } from '@/lib/db/exams';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';
import { readPapersStore } from '@/lib/testseries/papers';
import { readPatterns, readSchemes } from '@/lib/testseries/library';
import { attachSellingAll } from '@/lib/testseries/selling';
import { readPages } from '@/lib/testseries/pages';
import { bundledCourseIds, saleModelOf } from '@/lib/commerce/test-series-rules';

export const dynamic = 'force-dynamic';

/**
 * Overview counts + Test Series Library rows (name, exam, pattern version, tests, selling model, price,
 * linked courses, status, dates, attempts). The list is small, so filters / sort / paging run in the browser.
 */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'TEST_SERIES_OVERVIEW');
  if (!a.ok) return a.response;
  try {
    const series = attachSellingAll(readTestSeriesFromDb());
    const papers = readPapersStore();
    const patterns = new Map(readPatterns().map((p) => [Number(p.id), p]));
    const exams = new Map((readExamsFromDb() as any[]).map((e) => [Number(e.id), e.examName]));
    const courses = new Map((readCoursesFromDb() as any[]).map((c) => [Number(c.id), c.title]));
    const pages = new Map(readPages().map((p) => [Number(p.seriesId), p]));
    const attempts = readTestAttemptsFromDb() as any[];
    const bySeries = new Map<number, { total: number; completed: number; inProgress: number }>();
    for (const at of attempts) {
      const sid = Number(at.seriesId ?? at.paperId);
      const r = bySeries.get(sid) || { total: 0, completed: 0, inProgress: 0 };
      r.total++; if (at.status === 'COMPLETED') r.completed++; if (at.status === 'IN_PROGRESS') r.inProgress++;
      bySeries.set(sid, r);
    }
    const rows = series.map((s: any) => {
      const tests = papers.filter((t) => Number(t.seriesId) === Number(s.id));
      const pat = s.patternId ? patterns.get(Number(s.patternId)) : null;
      const courseIds = bundledCourseIds(s);
      const page = pages.get(Number(s.id));
      return {
        id: s.id, title: s.title, examTag: s.examTag, examId: s.examId ?? null, examName: s.examId ? exams.get(Number(s.examId)) ?? null : null,
        pattern: pat ? { id: pat.id, name: pat.name, version: pat.version, status: pat.status } : null,
        tests: { total: tests.length, published: tests.filter((t) => t.status === 'Published').length, draft: tests.filter((t) => t.status === 'Draft').length },
        legacyQuestions: (s.questionIds || []).length,
        saleModel: saleModelOf(s), price: s.price ?? 0, isFree: s.isFree === true,
        courses: courseIds.map((id) => ({ id, title: courses.get(id) ?? `Course #${id}` })),
        status: s.status, showOnPublicSite: s.showOnPublicSite !== false,
        page: page ? { published: !!page.published, hasDraft: true } : { published: false, hasDraft: false },
        attempts: bySeries.get(Number(s.id)) || { total: 0, completed: 0, inProgress: 0 },
        createdAt: s.createdAt, updatedAt: s.updatedAt, displayOrder: s.displayOrder ?? null,
      };
    });
    const counts = {
      series: { total: rows.length, published: rows.filter((r) => r.status === 'Published').length, draft: rows.filter((r) => r.status === 'Draft').length, archived: rows.filter((r) => r.status === 'Archived').length },
      tests: { total: papers.length, published: papers.filter((t) => t.status === 'Published').length },
      patterns: { total: patterns.size, published: [...patterns.values()].filter((p) => p.status === 'Published').length },
      schemes: readSchemes().length,
      attempts: { total: attempts.length, completed: attempts.filter((x) => x.status === 'COMPLETED').length, inProgress: attempts.filter((x) => x.status === 'IN_PROGRESS').length },
    };
    return NextResponse.json({ success: true, data: { counts, series: rows, exams: [...exams].map(([id, name]) => ({ id, name })), courses: [...courses].map(([id, title]) => ({ id, title })) } });
  } catch (err) { return serverError('GET /api/admin/ts/overview', err); }
}
