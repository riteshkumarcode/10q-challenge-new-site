import { NextRequest, NextResponse } from 'next/server';
import { adminFor, audit, readJson, bad } from '@/lib/academic/api';
import { getOrder, saveOrder, parseScope, parseContext, OrderScope, OrderContext } from '@/lib/academic/ordering';

export const dynamic = 'force-dynamic';

/** Permission module of each ordering scope (a reorder is an update of that module). */
function moduleOf(scope: OrderScope, ctx: OrderContext): string {
  switch (scope) {
    case 'courses':
    case 'course-subjects':
      return 'COURSES';
    case 'subjects':
      return 'SUBJECTS';
    case 'chapters':
      return 'CHAPTERS';
    case 'topics':
      return 'TOPICS';
    case 'exams':
      return 'EXAMS';
    case 'test-series':
      return 'TEST_SERIES';
    case 'resources':
      return ctx.kind === 'DOCUMENT' ? 'DOCUMENTS' : 'VIDEOS';
  }
}

/** GET /api/admin/ordering?scope=chapters&courseId=1&subjectId=2 -> { items, version } */
export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams;
  const scope = parseScope(sp.get('scope'));
  if (!scope) return bad('Unknown ordering scope.');
  const ctx = parseContext(Object.fromEntries(sp.entries()));
  const a = await adminFor(req, moduleOf(scope, ctx), 'GET_ORDER');
  if (!a.ok) return a.response;
  try {
    const r = getOrder(scope, ctx);
    if (!r.ok) return bad(r.error, r.status);
    return NextResponse.json({ success: true, scope, context: ctx, items: r.items, version: r.version });
  } catch (err: any) {
    console.error('[GET /api/admin/ordering]', err);
    return bad(err?.message || 'The order could not be loaded.', 500);
  }
}

/** PUT { scope, context, orderedKeys, version } -> persisted order (409 on a concurrent change). */
export async function PUT(req: NextRequest) {
  const body = await readJson(req);
  if (!body || typeof body !== 'object') return bad('Invalid JSON body.');
  const scope = parseScope(body.scope);
  if (!scope) return bad('Unknown ordering scope.');
  const ctx = parseContext(body.context || {});
  const module = moduleOf(scope, ctx);
  const a = await adminFor(req, module, 'SAVE_ORDER');
  if (!a.ok) return a.response;
  try {
    const r = await saveOrder(scope, ctx, body.orderedKeys, body.version, a.actor);
    const status = r.ok ? 200 : r.status;
    audit(req, {
      userId: a.user.id, module, action: 'REORDER', entityType: `order:${scope}`, entityId: null, operation: 'update', status,
      after: r.ok ? { context: ctx, order: r.items.map((i) => i.key), changed: r.changed } : undefined, error: r.ok ? null : r.error,
    });
    if (!r.ok) return NextResponse.json({ success: false, error: r.error, items: r.items, version: r.version }, { status: r.status });
    return NextResponse.json({ success: true, items: r.items, version: r.version, changed: r.changed });
  } catch (err: any) {
    console.error('[PUT /api/admin/ordering]', err);
    return bad(err?.message || 'The order could not be saved; nothing was changed.', 500);
  }
}
