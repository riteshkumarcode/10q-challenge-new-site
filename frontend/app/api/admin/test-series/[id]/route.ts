import { NextRequest, NextResponse } from 'next/server';
import { getTestSeriesById, updateTestSeries, deleteTestSeries } from '@/lib/db/test-series';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';
import { parseSeriesUpdate } from '@/lib/testseries/series-update-input';

import { getCommerceDb } from '@/lib/commerce/db';
import { testSeriesProductKey } from '@/lib/commerce/product-keys';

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
  if (!/^\d{1,9}$/.test(String(id)) || Number(id) <= 0) return NextResponse.json({ success: false, error: 'Invalid test series id.' }, { status: 400 });
  let raw: unknown;
  try { raw = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid request body.' }, { status: 400 }); }
  // Strict allowlist: the raw body is never merged into the stored record (see series-update-input.ts).
  const parsed = parseSeriesUpdate(raw);
  if (!parsed.ok) return NextResponse.json({ success: false, error: parsed.error, ...(parsed.fields ? { fields: parsed.fields } : {}) }, { status: 400 });
  const adminUser = `${auth.user.fullName} (${auth.user.email})`;
  const result = await updateTestSeries(Number(id), parsed.value as any, adminUser);
  if (!result.success) return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  return NextResponse.json({ success: true, data: result.testSeries });
}

async function DELETE_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'TEST_SERIES', 'DELETE_TEST');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const { id } = await params;
  // Purchase / grant history keeps the series (checked fail-closed: no delete when it cannot be checked).
  try {
    const db = await getCommerceDb();
    const r = await db.query('SELECT COUNT(*)::int AS n FROM commerce.enrollments WHERE course_id = $1', [testSeriesProductKey(Number(id))]);
    const n = Number((r.rows as any[])[0]?.n || 0);
    if (n > 0) return NextResponse.json({ success: false, error: `Cannot delete Test Series #${id}: it has ${n} purchase or access record(s). Archive it instead.` }, { status: 409 });
  } catch (err) {
    console.error('[DELETE /api/admin/test-series/[id]] purchase check failed', err);
    return NextResponse.json({ success: false, error: 'Purchase history could not be checked, so the series was not deleted. Archive it instead or try again.' }, { status: 503 });
  }
  const result = await deleteTestSeries(Number(id));
  if (!result.success) return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  return NextResponse.json({ success: true, message: 'Test deleted.' });
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const PUT = withAudit({ module: 'TEST_SERIES', action: 'UPDATE_TEST', entityType: 'test_series', operation: 'update', load: auditLoaders.testSeries }, PUT_handler);
export const DELETE = withAudit({ module: 'TEST_SERIES', action: 'DELETE_TEST', entityType: 'test_series', operation: 'delete', load: auditLoaders.testSeries, recycle: 'test_series' }, DELETE_handler);
