import { NextRequest, NextResponse } from 'next/server';
import { adminFor, readJson, bad } from '@/lib/academic/api';
import { DRAFT_ENTITIES, getDraft, listDrafts, saveDraft, deleteDraft, validEntity } from '@/lib/academic/drafts';

export const dynamic = 'force-dynamic';

const moduleOf = (type: unknown) => DRAFT_ENTITIES[String(type || '')] || null;

/**
 * GET ?entityType=chapter&entityKey=12  -> { draft | null }  (own drafts only)
 * GET ?entityType=chapter               -> { drafts: meta[] }
 */
export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  const type = sp.get('entityType');
  const module = moduleOf(type);
  if (!module) return bad('Unknown draft entity type.');
  const a = await adminFor(req, module, 'GET_DRAFT');
  if (!a.ok) return a.response;
  try {
    const key = sp.get('entityKey');
    if (key === null) return NextResponse.json({ success: true, drafts: listDrafts(a.user.id, String(type)) });
    const e = validEntity(type, key);
    if (!e.ok) return bad(e.error);
    return NextResponse.json({ success: true, draft: getDraft(a.user.id, e.type, e.key) });
  } catch (err: any) {
    console.error('[GET /api/admin/drafts]', err);
    return bad(err?.message || 'Drafts could not be loaded.', 500);
  }
}

/** PUT { entityType, entityKey, data, baseVersion, expectedVersion, label? } -> saved draft meta. */
export async function PUT(req: NextRequest) {
  const body = await readJson(req);
  if (!body || typeof body !== 'object') return bad('Invalid JSON body.');
  const module = moduleOf(body.entityType);
  if (!module) return bad('Unknown draft entity type.');
  const a = await adminFor(req, module, 'SAVE_DRAFT');
  if (!a.ok) return a.response;
  try {
    const r = await saveDraft(a.user.id, body);
    if (!r.ok) return NextResponse.json({ success: false, error: r.error, current: r.current ?? null }, { status: r.status });
    return NextResponse.json({ success: true, draft: r.draft });
  } catch (err: any) {
    console.error('[PUT /api/admin/drafts]', err);
    return bad(err?.message || 'The draft could not be saved.', 500);
  }
}

/** DELETE ?entityType&entityKey[&version] -> own draft removed (the record itself is never touched). */
export async function DELETE(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  const module = moduleOf(sp.get('entityType'));
  if (!module) return bad('Unknown draft entity type.');
  const a = await adminFor(req, module, 'DELETE_DRAFT');
  if (!a.ok) return a.response;
  try {
    const r = await deleteDraft(a.user.id, sp.get('entityType'), sp.get('entityKey'), sp.get('version'));
    if (!r.ok) return NextResponse.json({ success: false, error: r.error, current: r.current ?? null }, { status: r.status });
    return NextResponse.json({ success: true, deleted: r.deleted });
  } catch (err: any) {
    console.error('[DELETE /api/admin/drafts]', err);
    return bad(err?.message || 'The draft could not be deleted.', 500);
  }
}
