import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { readPrograms, createProgram, reorderPrograms, readFreeEnrolments, MentorshipError } from '@/lib/mentorship/programs';
import { isExamSlugTaken, readExamsFromDb } from '@/lib/db/exams';
import { listHomepageRecords } from '@/lib/site/homepage-content';
import { getCommerceDb } from '@/lib/commerce/db';
import { ACCESS_GRANTING_ENROLMENT_SQL } from '@/lib/commerce/product-keys';

// ==============================================================================
// Admin > Mentorship Programs. COURSES module (Academic Manager / Super Admin).
//   GET              programs (with enrolment counts) + choices (exams, video testimonials)
//   POST  { ...}     create a program (Draft unless visibility is given)
//   PATCH { order }  reorder programs
// Every change is written to the admin activity log by requireAdmin.
// ==============================================================================
export const dynamic = 'force-dynamic';
const MODULE = 'COURSES';
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ success: false, error, ...extra }, { status });
const actorOf = (u: any) => String(u?.email || u?.id || 'admin');

async function paidCounts(): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  try {
    const db = await getCommerceDb();
    const r = await db.query(`SELECT e.course_id, COUNT(DISTINCT e.user_id)::int AS n FROM commerce.enrollments e WHERE e.course_id LIKE 'MP:%' AND ${ACCESS_GRANTING_ENROLMENT_SQL} GROUP BY e.course_id`);
    for (const row of r.rows as any[]) {
      const m = /^MP:(\d+)$/.exec(String(row.course_id));
      if (m) out.set(Number(m[1]), Number(row.n) || 0);
    }
  } catch (err) {
    console.error('[mentorship] paid enrolment counts unavailable:', (err as Error).message);
  }
  return out;
}

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  try {
    const paid = await paidCounts();
    const free = readFreeEnrolments().filter((e) => e.status === 'ENROLLED');
    const programs = readPrograms()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((p) => ({ ...p, enrolments: { free: free.filter((e) => e.programId === p.id).length, paid: paid.get(p.id) || 0 } }));
    return NextResponse.json({
      success: true,
      programs,
      choices: {
        exams: readExamsFromDb().map((e: any) => ({ slug: String(e.slug), name: String(e.name) })),
        testimonials: listHomepageRecords().filter((r: any) => r.kind === 'video').map((v: any) => ({ id: v.id, studentName: v.studentName, title: v.title, exam: v.exam, shown: v.approval === 'APPROVED' && v.active === true })),
      },
    });
  } catch (err) {
    console.error('[mentorship] list failed:', (err as Error).message);
    return fail(500, 'Mentorship programs could not be loaded.');
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'CREATE_MENTORSHIP_PROGRAM');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return fail(400, 'Invalid JSON body.'); }
  try {
    const { program, issues } = await createProgram(body, actorOf(auth.user), (slug) => isExamSlugTaken(slug));
    return NextResponse.json({ success: true, program, issues }, { status: 201 });
  } catch (err) {
    if (err instanceof MentorshipError) return fail(err.status, err.message, { issues: err.issues });
    console.error('[mentorship] create failed:', (err as Error).message);
    return fail(500, 'The program could not be created.');
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'REORDER_MENTORSHIP_PROGRAMS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let body: any;
  try { body = await req.json(); } catch { return fail(400, 'Invalid JSON body.'); }
  if (!Array.isArray(body?.order)) return fail(400, 'order must be a list of program ids.');
  try {
    await reorderPrograms(body.order, actorOf(auth.user));
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[mentorship] reorder failed:', (err as Error).message);
    return fail(500, 'The order could not be saved.');
  }
}
