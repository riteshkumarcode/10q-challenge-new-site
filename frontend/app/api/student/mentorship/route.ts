import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { myMentorshipPrograms } from '@/lib/mentorship/student';

// The signed-in student's mentorship programs (free enrolments + paid / granted entitlements),
// including the private schedule, meeting links and resources of those programs only.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  try {
    const programs = await myMentorshipPrograms(Number(auth.user.id));
    return NextResponse.json({ success: true, programs }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[mentorship] student list failed:', (err as Error).message);
    return NextResponse.json({ success: false, error: 'Your mentorship programs could not be loaded.' }, { status: 500 });
  }
}
