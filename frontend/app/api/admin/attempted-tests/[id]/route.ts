import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { readTestAttemptsStrict } from '@/lib/db/test-attempts';

export const dynamic = 'force-dynamic';


export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req, 'TEST_ATTEMPTS', 'VIEW_ATTEMPT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) {
    return NextResponse.json({ success: false, error: 'Invalid attempt ID.' }, { status: 400 });
  }
  const store = readTestAttemptsStrict();
  if (!store.ok) {
    return NextResponse.json({ success: false, storeStatus: store.reason, error: store.message }, { status: 503 });
  }
  const found = store.attempts.find((a: any) => a.id === id);

  if (!found) {
    return NextResponse.json({ success: false, error: 'Attempt record not found.' }, { status: 404 });
  }

  return NextResponse.json({
    success: true,
    data: found,
  });
}
