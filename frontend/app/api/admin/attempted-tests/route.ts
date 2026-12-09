import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { readTestAttemptsStrict } from '@/lib/db/test-attempts';
import { adminAccountIds, partitionStaffAttempts, STAFF_EXCLUSION_NOTE, TEST_DATA_EXCLUSION_NOTE } from '@/lib/admin/staff-attempts';
import { isDesignatedTestRecord } from '@/lib/identity/test-data';

export const dynamic = 'force-dynamic';


export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'TEST_ATTEMPTS', 'LIST_ATTEMPTS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { searchParams } = new URL(req.url);
  const examParam = searchParams.get('exam');
  const statusParam = searchParams.get('status');
  const search = searchParams.get('search')?.toLowerCase().trim();

  // Authoritative persistent store (same resolution as the Student LMS writer). An unreadable
  // store is reported, never shown as an empty list.
  const store = readTestAttemptsStrict();
  if (!store.ok) {
    return NextResponse.json({ success: false, storeStatus: store.reason, error: store.message }, { status: 503 });
  }
  const allAttempts: any[] = store.attempts;

  let filtered = allAttempts;

  if (examParam && examParam !== 'ALL') {
    filtered = filtered.filter((a) => a.examTag?.toLowerCase() === examParam.toLowerCase());
  }

  if (statusParam && statusParam !== 'ALL') {
    filtered = filtered.filter((a) => a.status === statusParam);
  }

  if (search) {
    filtered = filtered.filter(
      (a) =>
        a.id.toLowerCase().includes(search) ||
        (a.studentName && a.studentName.toLowerCase().includes(search)) ||
        (a.studentEmail && a.studentEmail.toLowerCase().includes(search)) ||
        (a.paperTitle && a.paperTitle.toLowerCase().includes(search))
    );
  }

  // Analytics Metrics: student performance only (ADMIN and designated test-identity attempts
  // excluded from the metrics; both are still listed below, unchanged).
  const adminIds = adminAccountIds();
  const { student: studentAttempts, staff: staffAttempts, test: testAttempts } = partitionStaffAttempts(allAttempts, adminIds);
  const total = studentAttempts.length;
  const completed = studentAttempts.filter((a) => a.status === 'COMPLETED');
  const inProgress = studentAttempts.filter((a) => a.status === 'IN_PROGRESS');

  let avgScore = 0;
  let topScore = 0;
  if (completed.length > 0) {
    const scores = completed.map((c) => c.result?.finalScore ?? c.score ?? 0);
    avgScore = Math.round((scores.reduce((a, b) => a + b, 0) / completed.length) * 10) / 10;
    topScore = Math.max(...scores);
  }

  return NextResponse.json({
    success: true,
    data: filtered.map((a) => ({
      id: a.id,
      studentId: a.studentId,
      studentName: a.studentName || `Student #${a.studentId}`,
      studentEmail: a.studentEmail || 'N/A',
      staffAttempt: adminIds.has(Number(a.studentId)),
      testDataAttempt: !adminIds.has(Number(a.studentId)) && isDesignatedTestRecord(a),
      paperId: a.paperId,
      paperTitle: a.paperTitle || `Mock Test #${a.paperId}`,
      examTag: a.examTag || 'BITSAT',
      status: a.status,
      durationMinutes: a.durationMinutes || 180,
      totalQuestions: a.totalQuestions || 5,
      totalMarks: a.totalMarks || 15,
      score: a.result?.finalScore ?? a.score ?? null,
      accuracy: a.result?.accuracy ?? null,
      startedAt: a.startedAt,
      submittedAt: a.submittedAt || null,
      submissionReason: a.submissionReason || null,
    })),
    metrics: {
      total,
      completedCount: completed.length,
      inProgressCount: inProgress.length,
      avgScore,
      topScore,
      staffAttemptsExcluded: staffAttempts.length,
      testDataAttemptsExcluded: testAttempts.length,
      note: `${STAFF_EXCLUSION_NOTE} ${TEST_DATA_EXCLUSION_NOTE}`,
    },
  });
}
