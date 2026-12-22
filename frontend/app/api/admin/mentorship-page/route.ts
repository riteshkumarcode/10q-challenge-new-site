import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getMentorshipPage, saveMentorshipPage } from '@/lib/mentorship/programs';

// Admin > Mentorship Programs > Listing page (/mentorship). COURSES module.
export const dynamic = 'force-dynamic';
const MODULE = 'COURSES';

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  return NextResponse.json({ success: true, doc: getMentorshipPage() });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'UPDATE_MENTORSHIP_PAGE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  try {
    const { doc, issues } = await saveMentorshipPage(body?.doc, String(auth.user.email || auth.user.id));
    return NextResponse.json({ success: true, doc, issues });
  } catch (err) {
    console.error('[mentorship] page save failed:', (err as Error).message);
    return NextResponse.json({ success: false, error: 'The page could not be saved.' }, { status: 500 });
  }
}
