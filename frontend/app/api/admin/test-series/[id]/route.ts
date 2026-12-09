import { NextRequest, NextResponse } from 'next/server';
import { getTestSeriesById, updateTestSeries, deleteTestSeries } from '@/lib/db/test-series';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'TEST_SERIES', 'GET_TEST');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  const test = getTestSeriesById(Number(id));
  if (!test) return NextResponse.json({ success: false, error: 'Test not found.' }, { status: 404 });
  return NextResponse.json({ success: true, data: test });
}

async function PUT_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'TEST_SERIES', 'UPDATE_TEST');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  const body = await req.json();
  const adminUser = `${auth.user.fullName} (${auth.user.email})`;
  const result = await updateTestSeries(Number(id), body, adminUser);
  if (!result.success) return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  return NextResponse.json({ success: true, data: result.testSeries });
}

async function DELETE_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'TEST_SERIES', 'DELETE_TEST');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  const result = await deleteTestSeries(Number(id));
  if (!result.success) return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  return NextResponse.json({ success: true, message: 'Test deleted.' });
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const PUT = withAudit({ module: 'TEST_SERIES', action: 'UPDATE_TEST', entityType: 'test_series', operation: 'update', load: auditLoaders.testSeries }, PUT_handler);
export const DELETE = withAudit({ module: 'TEST_SERIES', action: 'DELETE_TEST', entityType: 'test_series', operation: 'delete', load: auditLoaders.testSeries, recycle: 'test_series' }, DELETE_handler);
