import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { reviewQueue } from '@/lib/admin/enrolment-corrections';

export const dynamic = 'force-dynamic';

// Quarantine review queue: unverified historical enrolments with payment evidence.
// Read-only: existing access is preserved until investigated; nothing is granted automatically.
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'ENROLLMENTS', 'VIEW_ENROLMENT_REVIEW');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const sp = req.nextUrl.searchParams;
  try {
    const r = await reviewQueue({ page: Number(sp.get('page')) || 1, pageSize: Number(sp.get('pageSize')) || 25 });
    return NextResponse.json({ success: true, ...r });
  } catch (err) {
    console.error('[GET /api/admin/enrollments/review]', err);
    return NextResponse.json({ success: false, error: 'Could not load the review queue.' }, { status: 500 });
  }
}
