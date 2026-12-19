import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, idParam, expected, serverError } from '@/lib/testseries/admin-api';
import { deleteScheme, duplicateScheme, getScheme, schemeUsage, setSchemeStatus, updateScheme } from '@/lib/testseries/library';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'GET_MARKING_SCHEME');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const s = getScheme(id);
  if (!s) return bad('Marking scheme not found.', 404);
  return NextResponse.json({ success: true, data: { ...s, usage: schemeUsage(id) } });
}

export async function PUT(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'UPDATE_MARKING_SCHEME');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    const before = getScheme(id);
    const r = await updateScheme(id, body, expected(body.expectedVersion), a.actor);
    return respond(req, a, r, { action: 'UPDATE_MARKING_SCHEME', entityType: 'marking-scheme', entityId: id, operation: 'update', before });
  } catch (err) { return serverError('PUT /api/admin/ts/marking-schemes/[id]', err); }
}

/** Actions: duplicate | archive | restore. */
export async function POST(req: NextRequest, { params }: P) {
  const body = await readJson(req);
  const action = String(body?.action || '');
  if (!['duplicate', 'archive', 'restore'].includes(action)) return bad('Unknown action.');
  const a = await adminFor(req, MODULE, `${action.toUpperCase()}_MARKING_SCHEME`);
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  try {
    const r = action === 'duplicate' ? await duplicateScheme(id, a.actor) : await setSchemeStatus(id, action === 'archive' ? 'Archived' : 'Active', a.actor);
    return respond(req, a, r as any, { action: `${action.toUpperCase()}_MARKING_SCHEME`, entityType: 'marking-scheme', entityId: id, operation: action === 'duplicate' ? 'create' : 'update' }, action === 'duplicate' ? 201 : 200);
  } catch (err) { return serverError('POST /api/admin/ts/marking-schemes/[id]', err); }
}

export async function DELETE(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'DELETE_MARKING_SCHEME');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  try {
    const before = getScheme(id);
    const r = await deleteScheme(id);
    return respond(req, a, r, { action: 'DELETE_MARKING_SCHEME', entityType: 'marking-scheme', entityId: id, operation: 'delete', before });
  } catch (err) { return serverError('DELETE /api/admin/ts/marking-schemes/[id]', err); }
}
