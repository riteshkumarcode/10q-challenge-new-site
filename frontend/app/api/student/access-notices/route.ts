import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { markNoticeRead, studentNotices } from '@/lib/admin/enrolment-corrections';

export const dynamic = 'force-dynamic';

// The signed-in student's own access notices (suspension / revocation). Never another student's.
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  try {
    return NextResponse.json({ success: true, data: await studentNotices(auth.user.id) });
  } catch (err) {
    console.error('[GET /api/student/access-notices]', err);
    return NextResponse.json({ success: false, error: 'Could not load notices.' }, { status: 500 });
  }
}

// PATCH { id } — mark one of the student's own notices as read.
export async function PATCH(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 }); }
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'Invalid notice.' }, { status: 400 });
  const ok = await markNoticeRead(auth.user.id, id);
  return NextResponse.json({ success: ok }, { status: ok ? 200 : 404 });
}
