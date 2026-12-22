import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { consumeRateLimit } from '@/lib/auth/rateLimiter';
import { emailVerificationStatus } from '@/lib/auth/account';
import { enrolFree, getProgramById, MentorshipError } from '@/lib/mentorship/programs';
import { hasProductEntitlement, paidMentorshipSeatsTaken, mentorshipProductKey } from '@/lib/commerce/products';

// Enrol the signed-in STUDENT in a FREE mentorship program. Paid programs go through checkout
// (access only after server-verified payment). Requires a verified e-mail address.
// Idempotent: a second request returns the existing enrolment.
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };
const fail = (status: number, code: string, error: string) => NextResponse.json({ success: false, code, error }, { status });

export async function POST(req: NextRequest, ctx: Ctx) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const user = auth.user;
  if (String(user.role || '').toUpperCase() !== 'STUDENT') return fail(403, 'STUDENTS_ONLY', 'Only student accounts can enrol in mentorship programs.');
  const rate = consumeRateLimit(`mentorship_enrol:${user.id}`, 10, 10 * 60 * 1000);
  if (!rate.allowed) return fail(429, 'RATE_LIMITED', 'Too many attempts. Please try again later.');
  const id = Number((await ctx.params).id);
  const program = Number.isInteger(id) && id > 0 ? getProgramById(id) : null;
  if (!program || program.visibility !== 'PUBLISHED') return fail(404, 'NOT_FOUND', 'This program is not available.');

  const v = emailVerificationStatus(Number(user.id));
  if (!v.schemaReady) return fail(503, 'VERIFICATION_UNAVAILABLE', 'Enrolment is temporarily unavailable. Please try again later.');
  if (!v.verified) return fail(403, 'EMAIL_NOT_VERIFIED', 'Verify your e-mail address before enrolling. Request a verification link from your profile.');

  if (program.fee > 0) {
    if (await hasProductEntitlement(Number(user.id), mentorshipProductKey(program.id))) return NextResponse.json({ success: true, alreadyEnrolled: true });
    return fail(409, 'PAYMENT_REQUIRED', 'This program is paid. Complete checkout to enrol.');
  }
  try {
    const paid = await paidMentorshipSeatsTaken(program.id).catch(() => 0);
    const { enrolment, created } = await enrolFree(Number(user.id), program.id, paid);
    return NextResponse.json({ success: true, alreadyEnrolled: !created, enrolment: { programId: enrolment.programId, enrolledAt: enrolment.enrolledAt } }, { status: created ? 201 : 200 });
  } catch (err) {
    if (err instanceof MentorshipError) return fail(err.status, 'REFUSED', err.message);
    console.error('[mentorship] enrol failed:', (err as Error).message);
    return fail(500, 'FAILED', 'Enrolment failed. Please try again.');
  }
}
