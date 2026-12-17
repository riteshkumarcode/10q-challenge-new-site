import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { sanitizeSections, getCoursePageRecord } from '@/lib/db/course-pages';
import { buildCoursePageProps } from '@/lib/site/course-page-view';
import { getCourseForAdminPreview, listPublicExams, getSiteContact } from '@/lib/site/public-data';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { readJson } from '@/lib/library/api-helpers';

// Admin live preview of a course page: renders the posted (unsaved) sections, or the saved draft,
// exactly as the public page would. Nothing is stored. PUT (COURSES update) because only page
// editors use it; the response contains only public-page data.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'COURSES', 'PREVIEW_COURSE_PAGE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const courseId = Number((await params).id);
  if (!Number.isInteger(courseId) || courseId <= 0) return NextResponse.json({ success: false, error: 'Invalid course id.' }, { status: 400 });
  const course = getCourseForAdminPreview(courseId);
  if (!course) return NextResponse.json({ success: false, error: 'Course not found.' }, { status: 404 });
  const body = await readJson(req);
  let raw = body?.sections;
  if (!raw || typeof raw !== 'object') raw = getCoursePageRecord(courseId)?.draft ?? null;
  const { sections, issues } = raw ? sanitizeSections(raw) : { sections: null, issues: [] };
  const props = buildCoursePageProps(course, sections);
  const exam = course.exam
    ? listPublicExams().find((e) => e.name.toLowerCase() === course.exam!.toLowerCase() || e.slug === course.exam!.toLowerCase())
    : undefined;
  const contact = getSiteContact();
  const askHref = whatsappHref(contact.phone, `Hi 10Q Challenge! I have a question about the course: ${course.title}`) || `/contact?topic=${encodeURIComponent(course.title)}`;
  return NextResponse.json(
    { success: true, props: { ...props, examHref: exam ? `/exam/${exam.slug}` : null, askHref }, issues },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
