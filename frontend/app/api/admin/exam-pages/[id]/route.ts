import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import {
  getExamPageRecord, saveExamPageDraft, publishExamPage, unpublishExamPage, restoreExamPageRevision,
  defaultExamPageDoc, ExamPageError, EXAM_SECTION_KEYS, EXAM_SECTION_LABELS, BENEFIT_ICONS,
} from '@/lib/site/exam-pages';
import { getExamForAdmin, listPublicCourses, listPublicTestSeries, listPublishedBlogs } from '@/lib/site/public-data';
import { listHomepageRecords, testimonialMatchesExam } from '@/lib/site/homepage-content';

// ==============================================================================
// Exam Master > Website Content (exam landing page). EXAMS module: read to view, update to save /
// publish. Only presentation content is written (exam-pages.json); the exam record and the CBT
// exam configuration are never touched. Every change goes to the admin activity log (requireAdmin).
//   GET                         record + choices for the editor
//   PUT    { doc }              save draft
//   POST   { action: 'publish', doc } | { action: 'unpublish' } | { action: 'restore', revisionId }
// ==============================================================================
export const dynamic = 'force-dynamic';
const MODULE = 'EXAMS';
type Ctx = { params: Promise<{ id: string }> };
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ success: false, error, ...extra }, { status });
const actorOf = (u: any) => String(u?.email || u?.id || 'admin');

async function examFrom(ctx: Ctx) {
  const id = Number((await ctx.params).id);
  return Number.isInteger(id) && id > 0 ? getExamForAdmin(id) : null;
}

function view(examId: number, examName: string) {
  const r = getExamPageRecord(examId);
  return {
    status: r?.status || 'UNPUBLISHED',
    draft: r?.draft || defaultExamPageDoc(examName),
    hasPublished: Boolean(r?.published),
    draftUpdatedAt: r?.draftUpdatedAt || null,
    draftUpdatedBy: r?.draftUpdatedBy || null,
    publishedAt: r?.publishedAt || null,
    publishedBy: r?.publishedBy || null,
    revisions: (r?.revisions || []).map(({ id, at, by, action }) => ({ id, at, by, action })),
  };
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(req, MODULE);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const exam = await examFrom(ctx);
  if (!exam) return fail(404, 'Exam not found.');
  try {
    const testimonials = listHomepageRecords().filter((r: any) => r.kind === 'video').map((v: any) => ({
      id: v.id, studentName: v.studentName, title: v.title, approved: v.approval === 'APPROVED' && v.active === true, shownHere: testimonialMatchesExam(v, exam),
    }));
    return NextResponse.json({
      success: true,
      exam: { id: exam.id, slug: exam.slug, name: exam.name },
      page: view(exam.id, exam.name),
      defaults: defaultExamPageDoc(exam.name),
      sectionKeys: EXAM_SECTION_KEYS,
      sectionLabels: EXAM_SECTION_LABELS,
      icons: BENEFIT_ICONS,
      choices: {
        courses: listPublicCourses().map((c) => ({ id: c.id, title: c.title, exam: c.exam })),
        testSeries: listPublicTestSeries().map((t) => ({ id: t.id, title: t.title, examTag: t.examTag })),
        blogs: listPublishedBlogs().map((b) => ({ id: b.id, title: b.title, tags: b.tags })),
        testimonials,
      },
    });
  } catch (err) {
    console.error('[exam-pages] GET failed:', (err as Error).message);
    return fail(500, 'Could not load the exam page.');
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(req, MODULE, 'SAVE_EXAM_PAGE_DRAFT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const exam = await examFrom(ctx);
  if (!exam) return fail(404, 'Exam not found.');
  let b: any;
  try { b = await req.json(); } catch { return fail(400, 'Invalid JSON body.'); }
  try {
    const { issues } = await saveExamPageDraft(exam.id, exam.name, b?.doc, actorOf(auth.user));
    return NextResponse.json({ success: true, page: view(exam.id, exam.name), issues });
  } catch (err) {
    if (err instanceof ExamPageError) return fail(err.status, err.message, { issues: err.issues });
    console.error('[exam-pages] save failed:', (err as Error).message);
    return fail(500, 'The draft could not be saved.');
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(req, MODULE, 'PUBLISH_EXAM_PAGE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const exam = await examFrom(ctx);
  if (!exam) return fail(404, 'Exam not found.');
  let b: any;
  try { b = await req.json(); } catch { return fail(400, 'Invalid JSON body.'); }
  const actor = actorOf(auth.user);
  try {
    if (b?.action === 'publish') await publishExamPage(exam.id, exam.name, b.doc, actor);
    else if (b?.action === 'unpublish') await unpublishExamPage(exam.id, exam.name, actor);
    else if (b?.action === 'restore') await restoreExamPageRevision(exam.id, exam.name, Number(b.revisionId), actor);
    else return fail(400, 'action must be "publish", "unpublish" or "restore".');
    return NextResponse.json({ success: true, page: view(exam.id, exam.name) });
  } catch (err) {
    if (err instanceof ExamPageError) return fail(err.status, err.message, { issues: err.issues });
    console.error('[exam-pages] action failed:', (err as Error).message);
    return fail(500, 'The change could not be saved.');
  }
}
