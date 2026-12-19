// Shared access check for the attempt report (JSON) and its PDF: authenticated owner, or staff with
// the TEST_ATTEMPTS read permission. Another student's attempt is answered 403 (no data leaked);
// unfinished attempts 409; hidden results 403 with the release rule.
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { getAttemptById } from '@/lib/db/test-attempts';
import { buildReport, type AttemptReport } from './analytics';
import { previousAttempts, visibilityFor } from './student';

export async function loadReportFor(req: NextRequest, attemptId: string): Promise<{ ok: true; report: AttemptReport; visibility: ReturnType<typeof visibilityFor> } | { ok: false; response: Response }> {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return { ok: false, response: auth.errorResponse as Response };
  const id = attemptId.trim();
  if (!/^att_[A-Za-z0-9_]+$/.test(id)) return { ok: false, response: NextResponse.json({ success: false, error: 'Invalid attempt id.' }, { status: 400 }) };
  const a = getAttemptById(id);
  const staff = auth.user.role === 'ADMIN' && hasPermission((auth.user as any).adminRole, 'TEST_ATTEMPTS', 'read');
  if (!a || (Number(a.studentId) !== Number(auth.user.id) && !staff)) {
    return { ok: false, response: NextResponse.json({ success: false, error: 'Report not found.' }, { status: a ? 403 : 404 }) };
  }
  if (a.status !== 'COMPLETED' || !a.result) return { ok: false, response: NextResponse.json({ success: false, error: 'The report is available after the test is submitted.' }, { status: 409 }) };
  const visibility = visibilityFor(a, staff);
  if (!visibility.result) return { ok: false, response: NextResponse.json({ success: false, error: visibility.reason || 'Results are not released yet.', code: 'RESULT_HIDDEN' }, { status: 403 }) };
  return { ok: true, report: buildReport(a, { showSolutions: visibility.solutions, previous: previousAttempts(a) }), visibility };
}
