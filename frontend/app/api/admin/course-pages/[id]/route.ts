import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getCourseBySlugOrId } from '@/lib/db/courses';
import {
  getCoursePageRecord, emptySections, saveCoursePageDraft, publishCoursePage, unpublishCoursePage, restoreCoursePageRevision,
  FEATURE_ICONS, HERO_BACKGROUNDS,
} from '@/lib/db/course-pages';
import { listPublicCourses, listPublicExams, listPublicTestSeries, listPublishedBlogs } from '@/lib/site/public-data';
import { publicCoursePath } from '@/lib/site/legacy-pages';
import { audit, readJson } from '@/lib/library/api-helpers';

// Course Page CMS (presentation sections of a course's public page). The course record itself
// (basic info, price, slug, curriculum) is edited through /api/admin/courses/[id] and is never
// changed here. Permissions: COURSES read (GET) / update (PUT).

const parseId = (raw: string) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

function summary(rec: ReturnType<typeof getCoursePageRecord>) {
  if (!rec) return null;
  return {
    status: rec.status,
    draft: rec.draft,
    published: rec.published,
    draftUpdatedAt: rec.draftUpdatedAt,
    draftUpdatedBy: rec.draftUpdatedBy,
    publishedAt: rec.publishedAt,
    publishedBy: rec.publishedBy,
    revisions: rec.revisions.map(({ id, at, by, action, note }) => ({ id, at, by, action, note })),
  };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'COURSES', 'GET_COURSE_PAGE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const courseId = parseId((await params).id);
  if (!courseId) return NextResponse.json({ success: false, error: 'Invalid course id.' }, { status: 400 });
  const course = getCourseBySlugOrId(String(courseId), { includeInactive: true }) as any;
  if (!course || Number(course.id) !== courseId) return NextResponse.json({ success: false, error: 'Course not found.' }, { status: 404 });
  try {
    const rec = getCoursePageRecord(courseId);
    return NextResponse.json({
      success: true,
      course: {
        id: courseId,
        title: course.title,
        slug: course.slug,
        path: publicCoursePath({ id: courseId, slug: String(course.slug) }),
        isActive: course.isActive !== false,
        shortDescription: course.shortDescription || '',
        metaTitle: course.metaTitle || '',
        metaDescription: course.metaDescription || '',
        image: course.image || '',
        bannerImage: course.bannerImage || '',
        batchInclusions: Array.isArray(course.batchInclusions) ? course.batchInclusions : [],
        highlights: Array.isArray(course.highlights) ? course.highlights : [],
        faqs: Array.isArray(course.faqs) ? course.faqs.map((f: any) => ({ question: f?.question || f?.q || '', answer: f?.answer || f?.a || '' })).filter((f: any) => f.question && f.answer) : [],
        relatedBlogIds: Array.isArray(course.relatedBlogIds) ? course.relatedBlogIds : [],
      },
      page: summary(rec),
      empty: emptySections(),
      options: {
        featureIcons: FEATURE_ICONS,
        heroBackgrounds: HERO_BACKGROUNDS,
        courses: listPublicCourses().filter((c) => c.id !== courseId && c.price !== null).map((c) => ({ id: c.id, title: c.title })),
        exams: listPublicExams().map((e) => ({ slug: e.slug, name: e.name })),
        testSeries: listPublicTestSeries().map((t) => ({ id: t.id, title: t.title })),
        blogs: listPublishedBlogs().map((b) => ({ id: b.id, title: b.title })),
      },
    });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message || 'The course page could not be loaded.' }, { status: 500 });
  }
}

/**
 * Body: { action: 'autosave' | 'save' | 'publish', sections } | { action: 'unpublish' } | { action: 'restore', revisionId }
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req, 'COURSES', 'UPDATE_COURSE_PAGE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const courseId = parseId((await params).id);
  if (!courseId) return NextResponse.json({ success: false, error: 'Invalid course id.' }, { status: 400 });
  const course = getCourseBySlugOrId(String(courseId), { includeInactive: true }) as any;
  if (!course || Number(course.id) !== courseId) return NextResponse.json({ success: false, error: 'Course not found.' }, { status: 404 });
  const body = await readJson(req);
  const action = String(body?.action || '');
  const actor = `${auth.user.fullName} (${auth.user.email})`;
  const before = getCoursePageRecord(courseId);

  let result;
  try {
    if (action === 'autosave' || action === 'save') {
      if (!body?.sections || typeof body.sections !== 'object') return NextResponse.json({ success: false, error: 'sections are required.' }, { status: 400 });
      result = await saveCoursePageDraft(courseId, body.sections, actor, action === 'save' ? 'SAVE' : 'AUTOSAVE');
    } else if (action === 'publish') {
      if (!body?.sections || typeof body.sections !== 'object') return NextResponse.json({ success: false, error: 'sections are required.' }, { status: 400 });
      result = await publishCoursePage(courseId, body.sections, actor);
    } else if (action === 'unpublish') {
      result = await unpublishCoursePage(courseId, actor);
    } else if (action === 'restore') {
      result = await restoreCoursePageRevision(courseId, Number(body?.revisionId), actor);
    } else {
      return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
    }
  } catch (err: any) {
    result = { success: false as const, status: 500, error: err?.message || 'The course page could not be saved.' };
  }

  // Autosaves are not audited individually (they would flood the log); explicit actions are.
  if (action !== 'autosave' || !result.success) {
    audit(req, {
      userId: auth.user.id, module: 'COURSES', action: `COURSE_PAGE_${action.toUpperCase()}`, entityType: 'course_page', entityId: courseId,
      operation: 'update', status: result.success ? 200 : result.status,
      before: before ? { status: before.status, publishedAt: before.publishedAt } : null,
      after: result.success ? { status: result.record.status, publishedAt: result.record.publishedAt } : undefined,
      error: result.success ? null : result.error,
    });
  }

  if (!result.success) {
    return NextResponse.json({ success: false, error: result.error, issues: result.issues || [] }, { status: result.status });
  }
  return NextResponse.json({ success: true, page: summary(result.record), issues: result.issues });
}
