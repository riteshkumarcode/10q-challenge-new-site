import { NextRequest, NextResponse } from 'next/server';
import { AuthDb } from '@/lib/auth/database';
import { requireAdmin, requireAuth } from '@/lib/auth/serverAuth';
import { getClientIp } from '@/lib/auth/client-ip';
import { learningAnalytics } from '@/lib/admin/learning-analytics';
import { requireLearningAnalytics, parseFilters, overview, courseAnalytics, studentList, studentDetail, toCsv } from '@/lib/admin/learning-insights';

export const dynamic = 'force-dynamic';

/**
 * Learning analytics (genuine students only).
 *   ?view=overview | courses | students | student&studentId=N   (+ from, to, courseId, subjectId, exam, q, page, pageSize)
 *   ?format=csv  for courses / students (same permission rule as the interface)
 *   no view: the WS7 summary payload (unchanged), all-course actors only.
 * Access: ADMIN with REPORTS:read AND TEST_ATTEMPTS:read (Finance / Content managers refused);
 * FACULTY limited to the courses a Super Admin assigned (lib/admin/learning-insights.ts).
 */
export async function GET(req: NextRequest) {
  // Phase 3.20: administrators pass the standard RBAC gate for BOTH modules first, so a refused
  // administrator (e.g. Finance / Content Manager) is audit-logged as PERMISSION_DENIED like on every
  // other admin route. FACULTY accounts are not administrators: they go straight to the scoped gate.
  const who = await requireAuth(req);
  if (!who.authenticated || !who.user) return who.errorResponse!;
  if (who.user.role === 'ADMIN') {
    const reports = await requireAdmin(req, 'REPORTS', 'VIEW_LEARNING_ANALYTICS');
    if (!reports.authenticated || !reports.user) return reports.errorResponse!;
    const attempts = await requireAdmin(req, 'TEST_ATTEMPTS', 'VIEW_LEARNING_ANALYTICS');
    if (!attempts.authenticated || !attempts.user) return attempts.errorResponse!;
  }
  const gate = await requireLearningAnalytics(req);
  if (!gate.ok) return gate.response;
  const { actor } = gate;
  const sp = req.nextUrl.searchParams;
  const view = sp.get('view');
  const format = sp.get('format');
  const f = parseFilters(sp);
  const audit = (action: string, details: Record<string, unknown>) => {
    try { AuthDb.logAdminActivity({ userId: actor.userId, action, module: 'REPORTS', entityId: null, ipAddress: getClientIp(req), userAgent: req.headers.get('user-agent') || 'Unknown', details: JSON.stringify(details) }); } catch {}
  };
  try {
    if (!view) {
      if (actor.scope.kind !== 'ALL') return NextResponse.json({ success: false, error: 'Use a view (overview, courses, students).' }, { status: 403 });
      return NextResponse.json({ success: true, data: await learningAnalytics() });
    }
    if (view === 'overview') return NextResponse.json({ success: true, data: await overview(actor, f) });
    if (view === 'courses') {
      const d = await courseAnalytics(actor, f);
      if (format === 'csv') {
        audit('EXPORT_LEARNING_ANALYTICS', { view, rows: d.rows.length, filters: Object.fromEntries(sp.entries()) });
        const csv = toCsv(d.rows, [
          { key: 'courseId', label: 'Course ID' }, { key: 'title', label: 'Course' }, { key: 'exam', label: 'Exam' }, { key: 'status', label: 'Status' },
          { key: 'enrolledStudents', label: 'Enrolled students' }, { key: 'activeLearners', label: 'Active learners' }, { key: 'completedChapters', label: 'Completed chapters' },
          { key: 'averageProgressPercent', label: 'Average progress %' }, { key: 'videosStarted', label: 'Videos started' }, { key: 'videosCompleted', label: 'Videos completed' },
          { key: 'testParticipants', label: 'Test participants' }, { key: 'performanceDistribution', label: 'Score distribution' },
        ]);
        return new NextResponse(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="course-learning-analytics.csv"', 'Cache-Control': 'no-store' } });
      }
      return NextResponse.json({ success: true, data: d });
    }
    if (view === 'students') {
      const d = await studentList(actor, f);
      if (format === 'csv') {
        audit('EXPORT_LEARNING_ANALYTICS', { view, rows: d.allRows.length, filters: Object.fromEntries(sp.entries()) });
        const csv = toCsv(d.allRows, [
          { key: 'studentId', label: 'Student ID' }, { key: 'name', label: 'Name' }, { key: 'email', label: 'Email' },
          { key: 'enrolledCourses', label: 'Courses', map: (r) => r.enrolledCourses.map((c: any) => c.title).join('; ') },
          { key: 'averageProgressPercent', label: 'Average progress %' }, { key: 'lastLearningActivity', label: 'Last learning activity' },
          { key: 'videosCompleted', label: 'Videos completed' }, { key: 'testsTaken', label: 'Tests taken' }, { key: 'unresolvedDoubts', label: 'Unresolved doubts' },
        ]);
        return new NextResponse(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="student-learning-analytics.csv"', 'Cache-Control': 'no-store' } });
      }
      const { allRows, ...rest } = d;
      void allRows;
      return NextResponse.json({ success: true, data: rest });
    }
    if (view === 'student') {
      const id = Number(sp.get('studentId'));
      if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'studentId is required.' }, { status: 400 });
      const d = await studentDetail(actor, f, id);
      if (!d) return NextResponse.json({ success: false, error: 'Student not found in your analytics scope.' }, { status: 404 });
      audit('VIEW_STUDENT_LEARNING_RECORD', { studentId: id });
      return NextResponse.json({ success: true, data: d });
    }
    return NextResponse.json({ success: false, error: 'Unknown view.' }, { status: 400 });
  } catch (err: any) {
    console.error('[GET /api/admin/analytics/learning]', err);
    return NextResponse.json({ success: false, error: 'Learning analytics are unavailable.' }, { status: 503 });
  }
}
