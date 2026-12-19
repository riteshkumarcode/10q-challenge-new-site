import { NextRequest, NextResponse } from 'next/server';
import { adminFor, bad } from '@/lib/academic/api';
import { courseStructure } from '@/lib/academic/structure';
import { hierarchyOptions } from '@/lib/library/library-service';

export const dynamic = 'force-dynamic';

/** Course structure: subjects -> chapters -> topics, with videos / documents at every level. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ courseId: string }> }) {
  const a = await adminFor(req, 'COURSES', 'GET_COURSE_STRUCTURE');
  if (!a.ok) return a.response;
  const courseId = Number((await params).courseId);
  if (!(Number.isInteger(courseId) && courseId > 0)) return bad('Valid course id required.');
  try {
    const data = courseStructure(courseId);
    if (!data) return bad(`Course #${courseId} not found.`, 404);
    return NextResponse.json({ success: true, data, options: hierarchyOptions() });
  } catch (err: any) {
    console.error('[GET /api/admin/academic/structure]', err);
    return bad(err?.message || 'The course structure could not be loaded.', 500);
  }
}
