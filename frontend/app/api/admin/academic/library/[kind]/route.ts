import { NextRequest, NextResponse } from 'next/server';
import { adminFor, bad } from '@/lib/academic/api';
import { academicLibrary } from '@/lib/academic/structure';
import { hierarchyOptions } from '@/lib/library/library-service';

export const dynamic = 'force-dynamic';

const MODULE: Record<string, string> = { subjects: 'SUBJECTS', chapters: 'CHAPTERS', topics: 'TOPICS' };

/** Subject / Chapter / Topic library: masters with usage. Query: q, status=all|active|archived. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  const kind = (await params).kind;
  if (!MODULE[kind]) return bad('Unknown library (use subjects, chapters or topics).', 404);
  const a = await adminFor(req, MODULE[kind], 'LIST_ACADEMIC_LIBRARY');
  if (!a.ok) return a.response;
  const sp = new URL(req.url).searchParams;
  const status = ['active', 'archived'].includes(String(sp.get('status'))) ? String(sp.get('status')) : 'all';
  try {
    return NextResponse.json({ success: true, data: academicLibrary(kind as any, String(sp.get('q') || '').slice(0, 200), status), options: hierarchyOptions() });
  } catch (err: any) {
    console.error('[GET /api/admin/academic/library]', err);
    return bad(err?.message || 'The library could not be loaded.', 500);
  }
}
