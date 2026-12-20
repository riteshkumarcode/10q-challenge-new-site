// One series for the student: access decision, and its published tests only when access is valid.
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { getTestSeriesById } from '@/lib/db/test-series';
import { decideForUser, isStandalonePurchasable, isVisibleToStudent } from '@/lib/commerce/test-series-access';
import { isInHiddenCategory } from '@/lib/testseries/categories';
import { attachSelling } from '@/lib/testseries/selling';
import { studentTestsForSeries } from '@/lib/testseries/student';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ seriesId: string }> }) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const id = Number((await params).seriesId);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'Invalid series id.' }, { status: 400 });
  const raw = getTestSeriesById(id);
  if (!raw) return NextResponse.json({ success: false, error: 'Test series not found.' }, { status: 404 });
  const series = attachSelling(raw);
  const d = await decideForUser(auth.user as any, series, hasPermission((auth.user as any).adminRole, 'TEST_SERIES', 'update'));
  // Hidden exam category: not found unless the student already has access (never revoked).
  if (!isVisibleToStudent(series, d) || (!d.allowed && isInHiddenCategory(series))) return NextResponse.json({ success: false, error: 'Test series not found.' }, { status: 404 });
  const purchasable = !d.allowed && isStandalonePurchasable(series);
  return NextResponse.json({
    success: true,
    data: {
      id: series.id, title: series.title, examTag: series.examTag, targetYear: series.targetYear, description: series.description,
      access: { canStart: d.allowed, basis: d.basis, code: d.code, saleModel: d.saleModel, courseIds: d.courseIds, purchasable, productKey: purchasable ? d.productKey : null, price: d.price, expired: !!d.expired },
      tests: d.allowed ? studentTestsForSeries(id, auth.user.id) : [],
    },
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
