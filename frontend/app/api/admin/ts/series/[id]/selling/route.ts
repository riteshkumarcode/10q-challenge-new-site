import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, idParam, posId, serverError } from '@/lib/testseries/admin-api';
import { addBundle, attachSelling, bundlesForSeries, setIndependentSale, updateBundle } from '@/lib/testseries/selling';
import { bundledCourseIds, independentSaleEnabled, isStandalonePurchasable, saleModelOf } from '@/lib/commerce/test-series-rules';
import { getTestSeriesById } from '@/lib/db/test-series';
import { readCoursesFromDb } from '@/lib/db/courses';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ id: string }> };

function view(id: number) {
  const s = getTestSeriesById(id)!;
  const sold = attachSelling(s);
  const courses = new Map((readCoursesFromDb() as any[]).map((c) => [Number(c.id), c]));
  return {
    seriesId: id, title: s.title, status: s.status, price: s.price ?? 0, isFree: (s as any).isFree === true,
    saleModel: saleModelOf(sold), standalonePurchasable: isStandalonePurchasable(sold), independentSaleEnabled: independentSaleEnabled(sold),
    independentSale: (s as any).independentSale ?? null, activeCourseIds: bundledCourseIds(sold),
    bundles: bundlesForSeries(id).map((b) => ({ ...b, courseTitle: courses.get(Number(b.courseId))?.title ?? null, courseArchived: !!courses.get(Number(b.courseId))?.archived })),
    // Purchase / enrolment history: GET /api/admin/test-series/{id}/access (needs Enrolments read).
  };
}

/** Selling configuration (Model A independent, B course bundle, C both). */
export async function GET(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'GET_TEST_SELLING');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  if (!getTestSeriesById(id)) return bad('Test series not found.', 404);
  return NextResponse.json({ success: true, data: view(id) });
}

/**
 * Actions: add-bundle {courseId, accessStartsAt?, accessEndsAt?, note?} | update-bundle {bundleId, status?, ...}
 * | independent {enabled, salesActive, accessDays, accessEndsAt, salesEndsAt, price?, isFree?}.
 * Bundles are never deleted (INACTIVE instead); existing enrolments/purchases are never touched.
 */
export async function PUT(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'UPDATE_TEST_SELLING');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  if (!getTestSeriesById(id)) return bad('Test series not found.', 404);
  const before = view(id);
  try {
    let r: any;
    if (body.action === 'add-bundle') r = await addBundle(id, body, a.actor);
    else if (body.action === 'update-bundle') {
      const bid = posId(body.bundleId);
      if (!bid) return bad('bundleId is required.');
      r = await updateBundle(id, bid, body, a.actor);
    } else if (body.action === 'independent') r = await setIndependentSale(id, body, a.actor);
    else return bad('Unknown action.');
    if (r.ok) r = { ok: true, value: view(id) };
    return respond(req, a, r, { action: `TEST_SELLING_${String(body.action).toUpperCase().replace('-', '_')}`, entityType: 'test-series', entityId: id, operation: 'update', before });
  } catch (err) { return serverError('PUT /api/admin/ts/series/[id]/selling', err); }
}
