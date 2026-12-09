import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { listEnquiries } from '@/lib/site/enquiries';

export const dynamic = 'force-dynamic';

/** Contact enquiries submitted through the public Contact page (paginated, filterable). */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'ENQUIRIES', 'VIEW_ENQUIRIES');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const sp = new URL(req.url).searchParams;
  const limit = Math.max(1, Math.min(100, parseInt(sp.get('limit') || '25', 10) || 25));
  const offset = Math.max(0, parseInt(sp.get('offset') || '0', 10) || 0);
  const status = (sp.get('status') || '').toUpperCase() || undefined;
  const search = (sp.get('search') || '').trim().slice(0, 100) || undefined;
  try {
    const { items, total } = await listEnquiries(limit, offset, { status, search });
    return NextResponse.json({ success: true, data: items, total, limit, offset });
  } catch (err) {
    console.error('[Admin Enquiries] list failed:', (err as Error).message);
    return NextResponse.json({ success: false, error: 'Failed to load enquiries.' }, { status: 500 });
  }
}
