import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { AuthDb } from '@/lib/auth/database';
import {
  listHomepageRecords, createHomepageRecord, updateHomepageRecord, reorderHomepageRecords, deleteHomepageRecord,
  adoptDefaultAnnouncements, DEFAULT_ANNOUNCEMENTS, TICKER_ICONS, HomepageContentError, thumbnailFor,
} from '@/lib/site/homepage-content';
import { readCoursesFromDb } from '@/lib/db/courses';
import { listPublicCourses } from '@/lib/site/public-data';
import { listHeroCourses } from '@/lib/site/hero-courses';
import { readExamsFromDb } from '@/lib/db/exams';

// Homepage content (announcement ticker, hero featured courses, student video testimonials).
// Website content is managed under the SEO module (Content Manager: read / create / update;
// deleting a record needs the delete permission, i.e. Super Admin). Authentication, CSRF and
// Origin checks are enforced by requireAdmin for every state-changing method.

export const dynamic = 'force-dynamic';

const MODULE = 'SEO';

function fail(err: unknown) {
  if (err instanceof HomepageContentError) return NextResponse.json({ success: false, error: err.message, code: err.code }, { status: err.status });
  console.error('[admin/homepage]', err);
  return NextResponse.json({ success: false, error: 'Homepage content could not be saved. Please retry.' }, { status: 500 });
}

function audit(userId: number | string, action: string, entityId: string, details: unknown) {
  try {
    AuthDb.logAdminActivity({ userId: userId as any, action, module: MODULE, entityId, details: JSON.stringify(details).slice(0, 8000) });
  } catch {}
}

async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  } catch {
    throw new HomepageContentError('Request body must be JSON.');
  }
}

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'VIEW_HOMEPAGE_CONTENT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  try {
    const records = listHomepageRecords();
    return NextResponse.json({
      success: true,
      data: {
        announcements: records.filter((r) => r.kind === 'announcement'),
        videos: records.filter((r) => r.kind === 'video').map((v) => ({ ...v, previewThumbnailUrl: v.kind === 'video' ? thumbnailFor(v) : null })),
        heroCourses: records.filter((r) => r.kind === 'heroCourse'),
        // Course choices for the hero (existing course records only; "public" = shown to visitors).
        courses: (() => {
          const pub = new Set(listPublicCourses().map((c) => c.id));
          return readCoursesFromDb()
            .map((c) => ({ id: Number(c.id), title: String(c.title || `Course ${c.id}`), exam: c.exam || null, public: pub.has(Number(c.id)) }))
            .sort((a, b) => Number(b.public) - Number(a.public) || a.title.localeCompare(b.title));
        })(),
        // What the hero shows right now (featured list, or the automatic homepage list).
        heroPreview: listHeroCourses().map((c) => ({ id: c.id, heading: c.heading })),
        // Exam choices for tagging testimonials to exam pages (Exam Master records).
        exams: (() => { try { return readExamsFromDb().map((e: any) => ({ slug: String(e.slug), name: String(e.name), active: e.isActive !== false })); } catch { return []; } })(),
        defaults: DEFAULT_ANNOUNCEMENTS,
        icons: TICKER_ICONS,
      },
    });
  } catch (err) {
    return fail(err);
  }
}

/** Create a record ({ kind, ...fields }) or copy the default ticker list ({ action: 'adopt-defaults' }). */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'CREATE_HOMEPAGE_CONTENT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const actor = `${auth.user.fullName} (${auth.user.email})`;
  try {
    const b = await body(req);
    if (b.action === 'adopt-defaults') {
      const created = await adoptDefaultAnnouncements(actor);
      audit(auth.user.id, 'ADOPT_DEFAULT_ANNOUNCEMENTS', 'announcements', { count: created.length });
      return NextResponse.json({ success: true, data: created }, { status: 201 });
    }
    const rec = await createHomepageRecord(b, actor);
    audit(auth.user.id, rec.kind === 'video' ? 'CREATE_VIDEO_TESTIMONIAL' : rec.kind === 'heroCourse' ? 'FEATURE_HERO_COURSE' : 'CREATE_ANNOUNCEMENT', String(rec.id), { after: rec });
    return NextResponse.json({ success: true, data: rec }, { status: 201 });
  } catch (err) {
    return fail(err);
  }
}

/** Update one record ({ id, ...fields }). */
export async function PUT(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'UPDATE_HOMEPAGE_CONTENT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const actor = `${auth.user.fullName} (${auth.user.email})`;
  try {
    const b = await body(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id < 1) throw new HomepageContentError('id is required.');
    const { before, after } = await updateHomepageRecord(id, b, actor);
    audit(auth.user.id, after.kind === 'video' ? 'UPDATE_VIDEO_TESTIMONIAL' : after.kind === 'heroCourse' ? 'UPDATE_HERO_COURSE' : 'UPDATE_ANNOUNCEMENT', String(id), { before, after });
    return NextResponse.json({ success: true, data: after });
  } catch (err) {
    return fail(err);
  }
}

/** Reorder one kind ({ kind, ids: [...] }). */
export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'REORDER_HOMEPAGE_CONTENT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const actor = `${auth.user.fullName} (${auth.user.email})`;
  try {
    const b = await body(req);
    const rows = await reorderHomepageRecords(b.kind, b.ids, actor);
    audit(auth.user.id, 'REORDER_HOMEPAGE_CONTENT', String(b.kind), { ids: b.ids });
    return NextResponse.json({ success: true, data: rows });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'DELETE_HOMEPAGE_CONTENT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  try {
    const id = Number(new URL(req.url).searchParams.get('id'));
    if (!Number.isInteger(id) || id < 1) throw new HomepageContentError('id is required.');
    const rec = await deleteHomepageRecord(id);
    audit(auth.user.id, rec.kind === 'video' ? 'DELETE_VIDEO_TESTIMONIAL' : rec.kind === 'heroCourse' ? 'REMOVE_HERO_COURSE' : 'DELETE_ANNOUNCEMENT', String(id), { before: rec });
    return NextResponse.json({ success: true, data: { id } });
  } catch (err) {
    return fail(err);
  }
}
