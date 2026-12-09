import { NextRequest, NextResponse } from 'next/server';
import { getAdminChapters, createChapter } from '@/lib/db/chapters';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { withAudit } from '@/lib/admin/with-audit';
import { auditLoaders } from '@/lib/admin/audit-loaders';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'CHAPTERS', 'LIST_CHAPTERS');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const { searchParams } = new URL(req.url);
    const courseIdParam = searchParams.get('courseId');
    const subjectIdParam = searchParams.get('subjectId');
    const search = searchParams.get('search') || undefined;
    const statusParam = searchParams.get('isActive');

    const courseId = courseIdParam ? Number(courseIdParam) : undefined;
    const subjectId = subjectIdParam ? Number(subjectIdParam) : undefined;
    const isActive = statusParam !== null ? statusParam === 'true' : undefined;

    const chapters = getAdminChapters({
      courseId,
      subjectId,
      search,
      isActive,
    });

    return NextResponse.json({
      success: true,
      data: chapters,
      count: chapters.length,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('[GET /api/admin/chapters Exception]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to fetch chapters.' },
      { status: 500 }
    );
  }
}

async function POST_handler(req: NextRequest) {
  const auth = await requireAdmin(req, 'CHAPTERS', 'CREATE_CHAPTER');
  if (!auth.authenticated || !auth.user) {
    return auth.errorResponse!;
  }

  try {
    const body = await req.json();
    const adminUser = `${auth.user.fullName} (${auth.user.email})`;

    const result = await createChapter(body, adminUser);

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.error }, { status: 400 });
    }

    return NextResponse.json(
      {
        success: true,
        data: result.chapter,
        message: 'Chapter created successfully.',
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error('[POST /api/admin/chapters Exception]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to create chapter.' },
      { status: 500 }
    );
  }
}

// Detailed change audit (before/after/result) and recycle bin on delete: lib/admin/with-audit.ts
export const POST = withAudit({ module: 'CHAPTERS', action: 'CREATE_CHAPTER', entityType: 'chapter', operation: 'create', load: auditLoaders.chapter }, POST_handler);
