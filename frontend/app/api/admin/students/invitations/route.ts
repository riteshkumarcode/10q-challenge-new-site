import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { listInvitations } from '@/lib/auth/invitations';

export const dynamic = 'force-dynamic';

// Invitation register with delivery status (tokens are never returned).
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'STUDENTS', 'LIST_INVITATIONS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const sp = req.nextUrl.searchParams;
  const r = listInvitations({ status: sp.get('status') || undefined, page: Number(sp.get('page')) || 1, pageSize: Number(sp.get('pageSize')) || 25 });
  return NextResponse.json({ success: true, ...r });
}
