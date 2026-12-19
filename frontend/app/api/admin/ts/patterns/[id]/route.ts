import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, idParam, serverError } from '@/lib/testseries/admin-api';
import { deletePattern, getPattern, newPatternVersion, patternTotals, patternUsage, publishPattern, readPatterns, setPatternArchived, updatePattern, validatePattern, normPattern } from '@/lib/testseries/library';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'GET_PATTERN');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const p = getPattern(id);
  if (!p) return bad('Pattern not found.', 404);
  const lineage = readPatterns().filter((x) => x.patternKey === p.patternKey).map((x) => ({ id: x.id, version: x.version, status: x.status, publishedAt: x.publishedAt ?? null }));
  return NextResponse.json({ success: true, data: { ...p, totals: patternTotals(p), usage: patternUsage(id), lineage, publishProblems: p.status === 'Draft' ? validatePattern(normPattern(p), true) : [] } });
}

export async function PUT(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'UPDATE_PATTERN');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    const before = getPattern(id);
    const r = await updatePattern(id, body, body.expectedUpdatedAt ? String(body.expectedUpdatedAt) : null, a.actor);
    return respond(req, a, r, { action: 'UPDATE_PATTERN', entityType: 'exam-pattern', entityId: id, operation: 'update', before });
  } catch (err) { return serverError('PUT /api/admin/ts/patterns/[id]', err); }
}

/** Actions: publish | new-version | archive | restore. */
export async function POST(req: NextRequest, { params }: P) {
  const body = await readJson(req);
  const action = String(body?.action || '');
  const names: Record<string, string> = { publish: 'PUBLISH_PATTERN', 'new-version': 'NEW_PATTERN_VERSION', archive: 'ARCHIVE_PATTERN', restore: 'RESTORE_PATTERN' };
  if (!names[action]) return bad('Unknown action.');
  const a = await adminFor(req, MODULE, names[action]);
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  try {
    const r = action === 'publish' ? await publishPattern(id, a.actor)
      : action === 'new-version' ? await newPatternVersion(id, a.actor)
      : await setPatternArchived(id, action === 'archive', a.actor);
    return respond(req, a, r, { action: names[action], entityType: 'exam-pattern', entityId: id, operation: action === 'new-version' ? 'create' : 'update' }, action === 'new-version' ? 201 : 200);
  } catch (err) { return serverError('POST /api/admin/ts/patterns/[id]', err); }
}

export async function DELETE(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'DELETE_PATTERN');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  try {
    const before = getPattern(id);
    const r = await deletePattern(id);
    return respond(req, a, r, { action: 'DELETE_PATTERN', entityType: 'exam-pattern', entityId: id, operation: 'delete', before });
  } catch (err) { return serverError('DELETE /api/admin/ts/patterns/[id]', err); }
}
