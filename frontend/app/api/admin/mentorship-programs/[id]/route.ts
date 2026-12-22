import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getProgramById, updateProgram, MentorshipError } from '@/lib/mentorship/programs';
import { isExamSlugTaken } from '@/lib/db/exams';

// Admin > Mentorship Programs > one program. COURSES module. Programs are never deleted here
// (enrolments refer to them): set visibility to Hidden to withdraw one from the website.
export const dynamic = 'force-dynamic';
const MODULE = 'COURSES';
type Ctx = { params: Promise<{ id: string }> };
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ success: false, error, ...extra }, { status });

async function idFrom(ctx: Ctx) {
  const id = Number((await ctx.params).id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(req, MODULE);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const id = await idFrom(ctx);
  const program = id ? getProgramById(id) : null;
  if (!program) return fail(404, 'Program not found.');
  return NextResponse.json({ success: true, program });
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(req, MODULE, 'UPDATE_MENTORSHIP_PROGRAM');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const id = await idFrom(ctx);
  if (!id) return fail(404, 'Program not found.');
  let body: any;
  try { body = await req.json(); } catch { return fail(400, 'Invalid JSON body.'); }
  try {
    const { program, issues } = await updateProgram(id, body, String(auth.user.email || auth.user.id), (slug) => isExamSlugTaken(slug));
    return NextResponse.json({ success: true, program, issues });
  } catch (err) {
    if (err instanceof MentorshipError) return fail(err.status, err.message, { issues: err.issues });
    console.error('[mentorship] update failed:', (err as Error).message);
    return fail(500, 'The program could not be saved.');
  }
}
