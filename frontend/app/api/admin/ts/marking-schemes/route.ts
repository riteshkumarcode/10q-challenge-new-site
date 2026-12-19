import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, serverError } from '@/lib/testseries/admin-api';
import { createScheme, readPapers, readPatterns, readSchemes, schemeUsage } from '@/lib/testseries/library';

export const dynamic = 'force-dynamic';

/** Marking Scheme Library: every scheme with where it is used. */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'LIST_MARKING_SCHEMES');
  if (!a.ok) return a.response;
  try {
    const patterns = readPatterns(), papers = readPapers();
    const data = readSchemes().map((s) => ({ ...s, usage: schemeUsage(s.id, patterns, papers) }));
    return NextResponse.json({ success: true, data });
  } catch (err) { return serverError('GET /api/admin/ts/marking-schemes', err); }
}

export async function POST(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'CREATE_MARKING_SCHEME');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    const r = await createScheme(body, a.actor);
    return respond(req, a, r, { action: 'CREATE_MARKING_SCHEME', entityType: 'marking-scheme', entityId: r.ok ? r.value.id : null, operation: 'create' }, 201);
  } catch (err) { return serverError('POST /api/admin/ts/marking-schemes', err); }
}
