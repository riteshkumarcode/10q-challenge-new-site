import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, bad, idParam, serverError, audit } from '@/lib/testseries/admin-api';
import { createTestSeries, getTestSeriesById, updateTestSeries } from '@/lib/db/test-series';
import { duplicatePaper, papersForSeries } from '@/lib/testseries/papers';
import { getPage, saveDraft } from '@/lib/testseries/pages';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ id: string }> };

/**
 * Library actions: duplicate | archive | restore.
 * Duplicate = new Draft series with the same settings, copies of its individual tests (questions are
 * referenced, never copied) and the page draft. Course bundles and purchases are NOT copied.
 * Archive keeps every attempt, result and entitlement; students can no longer start tests.
 */
export async function POST(req: NextRequest, { params }: P) {
  const body = await readJson(req);
  const action = String(body?.action || '');
  const names: Record<string, string> = { duplicate: 'DUPLICATE_TEST_SERIES', archive: 'ARCHIVE_TEST_SERIES', restore: 'RESTORE_TEST_SERIES' };
  if (!names[action]) return bad('Unknown action.');
  const a = await adminFor(req, MODULE, names[action]);
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const src: any = getTestSeriesById(id);
  if (!src) return bad('Test series not found.', 404);
  try {
    if (action === 'archive' || action === 'restore') {
      if (action === 'archive' && src.status === 'Archived') return bad('Already archived.', 409);
      if (action === 'restore' && src.status !== 'Archived') return bad('The series is not archived.', 409);
      const r = await updateTestSeries(id, { status: action === 'archive' ? 'Archived' : 'Draft' } as any, a.actor, { allowArchivedCourse: true });
      audit(req, { userId: a.user.id, module: MODULE, action: names[action], entityType: 'test-series', entityId: id, operation: 'update', status: r.success ? 200 : 400, before: { status: src.status }, after: r.success ? { status: r.testSeries?.status } : undefined, error: r.success ? null : r.error });
      return r.success ? NextResponse.json({ success: true, data: { id, status: r.testSeries?.status } }) : bad(r.error || 'Could not change the status.', 400);
    }
    const created = await createTestSeries({
      title: `${src.title} (copy)`.slice(0, 200), examTag: src.examTag, targetYear: src.targetYear, description: src.description,
      durationMinutes: src.durationMinutes, price: src.price, status: 'Draft', courseId: null, showOnPublicSite: false,
      markingScheme: src.markingScheme, sections: src.sections, instructions: src.instructions, examId: src.examId ?? null, patternId: src.patternId ?? null,
    } as any, a.actor);
    if (!created.success || !created.testSeries) return bad(created.error || 'Could not duplicate the series.', 400);
    const nid = created.testSeries.id;
    // Keep the copy independent-off until an administrator configures selling.
    await updateTestSeries(nid, { independentSale: { enabled: false, salesActive: false, accessDays: null, accessEndsAt: null, salesEndsAt: null, rulesEffectiveFrom: null } } as any, a.actor, { sellingOnly: true } as any);
    const copied: number[] = [];
    for (const t of papersForSeries(id).filter((t) => t.status !== 'Archived')) {
      const r = await duplicatePaper(t.id, a.actor, nid);
      if (r.ok) copied.push(r.value.id);
    }
    const page = getPage(id);
    if (page) await saveDraft(nid, { ...page.draft, title: `${page.draft.title} (copy)` }, null, a.actor);
    audit(req, { userId: a.user.id, module: MODULE, action: names[action], entityType: 'test-series', entityId: nid, operation: 'create', status: 201, after: { from: id, id: nid, tests: copied } });
    return NextResponse.json({ success: true, data: { id: nid, tests: copied } }, { status: 201 });
  } catch (err) { return serverError('POST /api/admin/ts/series/[id]/actions', err); }
}
