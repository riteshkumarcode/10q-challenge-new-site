import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { AuthDb } from '@/lib/auth/database';
import { ENQUIRY_STATUSES, updateEnquiryStatus, type EnquiryStatus } from '@/lib/site/enquiries';

export const dynamic = 'force-dynamic';

/** Updates the handling status of a contact enquiry (NEW -> IN_PROGRESS -> CLOSED). */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'ENQUIRIES', 'UPDATE_ENQUIRY_STATUS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'Invalid enquiry ID.' }, { status: 400 });

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 }); }
  const status = String(body?.status || '').toUpperCase();
  if (!(ENQUIRY_STATUSES as readonly string[]).includes(status)) {
    return NextResponse.json({ success: false, error: `Status must be one of: ${ENQUIRY_STATUSES.join(', ')}.` }, { status: 400 });
  }

  try {
    const result = await updateEnquiryStatus(id, status as EnquiryStatus);
    if (!result) return NextResponse.json({ success: false, error: 'Enquiry not found.' }, { status: 404 });
    AuthDb.logAdminActivity({
      userId: auth.user.id, action: 'UPDATE_ENQUIRY_STATUS', module: 'ENQUIRIES', entityId: String(id),
      details: JSON.stringify({ before: result.before, after: status }),
    });
    return NextResponse.json({ success: true, data: { id, status } });
  } catch (err) {
    console.error('[Admin Enquiries] update failed:', (err as Error).message);
    return NextResponse.json({ success: false, error: 'Could not update the enquiry.' }, { status: 500 });
  }
}
