import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, idParam, expected, serverError } from '@/lib/testseries/admin-api';
import { PAGE_BLOCKS, defaultContent, getPage, publishPage, restoreRevision, saveDraft, unpublishPage, validateForPublish } from '@/lib/testseries/pages';
import { getTestSeriesById } from '@/lib/db/test-series';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ id: string }> };

/** Detail page editor state: draft, published copy, revision list (contents on request: ?rev=). */
export async function GET(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'GET_TEST_PAGE');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const s = getTestSeriesById(id);
  if (!s) return bad('Test series not found.', 404);
  const p = getPage(id);
  const rev = Number(new URL(req.url).searchParams.get('rev'));
  if (rev) {
    const r = p?.revisions.find((x) => x.rev === rev);
    return r ? NextResponse.json({ success: true, data: r }) : bad('Revision not found.', 404);
  }
  const draft = p?.draft ?? defaultContent(id);
  return NextResponse.json({ success: true, data: {
    seriesId: id, seriesTitle: s.title, slug: (s as any).slug ?? null, blocks: PAGE_BLOCKS,
    exists: !!p, version: p?.version ?? 0, draft, published: p?.published ?? null, publishedAt: p?.publishedAt ?? null, publishedBy: p?.publishedBy ?? null,
    hasUnpublishedChanges: !!p && JSON.stringify(p.draft) !== JSON.stringify(p.published),
    publishProblems: validateForPublish(draft),
    revisions: (p?.revisions ?? []).map(({ content: _c, ...r }) => r).reverse(),
  } });
}

/** Save the draft ({ content, expectedVersion, autosave? }). Never changes the public page. */
export async function PUT(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'SAVE_TEST_PAGE');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const body = await readJson(req);
  if (!body || typeof body.content !== 'object') return bad('content is required.');
  try {
    const r = await saveDraft(id, body.content, expected(body.expectedVersion), a.actor, body.autosave === true);
    const out: any = r.ok ? { ok: true, value: { version: r.value.version, updatedAt: r.value.updatedAt, draft: r.value.draft } } : r;
    return respond(req, a, out, { action: body.autosave ? 'AUTOSAVE_TEST_PAGE' : 'SAVE_TEST_PAGE', entityType: 'test-series-page', entityId: id, operation: 'update' });
  } catch (err) { return serverError('PUT /api/admin/ts/series/[id]/page', err); }
}

/** Actions: publish | unpublish | restore {rev}. All need expectedVersion. */
export async function POST(req: NextRequest, { params }: P) {
  const body = await readJson(req);
  const action = String(body?.action || '');
  const names: Record<string, string> = { publish: 'PUBLISH_TEST_PAGE', unpublish: 'UNPUBLISH_TEST_PAGE', restore: 'RESTORE_TEST_PAGE_REVISION' };
  if (!names[action]) return bad('Unknown action.');
  const a = await adminFor(req, MODULE, names[action]);
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  if (!getTestSeriesById(id)) return bad('Test series not found.', 404);
  try {
    const before = getPage(id)?.published ?? null;
    const ev = expected(body.expectedVersion);
    const r = action === 'publish' ? await publishPage(id, ev, a.actor) : action === 'unpublish' ? await unpublishPage(id, ev, a.actor) : await restoreRevision(id, Number(body.rev), ev, a.actor);
    const out: any = r.ok ? { ok: true, value: { version: r.value.version, publishedAt: r.value.publishedAt, draft: r.value.draft } } : r;
    return respond(req, a, out, { action: names[action], entityType: 'test-series-page', entityId: id, operation: 'update', before });
  } catch (err) { return serverError('POST /api/admin/ts/series/[id]/page', err); }
}
