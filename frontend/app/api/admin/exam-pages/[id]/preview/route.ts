import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getExamForAdmin } from '@/lib/site/public-data';
import { getExamPageRecord, defaultExamPageDoc } from '@/lib/site/exam-pages';
import { previewExamLanding } from '@/lib/site/exam-page-view';

// Admin preview of an exam landing page: the posted (unsaved) document, else the saved draft,
// rendered with live catalogue data. Nothing is stored. PUT (EXAMS update) because only page editors
// use it (same convention as the course page preview); the response contains only public-page data.
export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'EXAMS', 'PREVIEW_EXAM_PAGE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const exam = getExamForAdmin(Number((await ctx.params).id));
  if (!exam) return NextResponse.json({ success: false, error: 'Exam not found.' }, { status: 404 });
  let b: any = {};
  try { b = await req.json(); } catch { b = {}; }
  const doc = b?.doc ?? getExamPageRecord(exam.id)?.draft ?? defaultExamPageDoc(exam.name);
  return NextResponse.json({ success: true, props: previewExamLanding(exam, doc) }, { headers: { 'Cache-Control': 'no-store' } });
}
