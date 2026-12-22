// Server-only public view of mentorship programs (listing + detail pages). Private fields
// (sessions, meeting links, resources) are never included.
import { listPublishedPrograms, getPublishedProgramBySlug, toPublicProgram, readFreeEnrolments, getMentorshipPage, FORMAT_LABELS, type PublicProgram, type MentorshipPageDoc } from './programs';
import { listPublicVideoTestimonials, type PublicVideoTestimonial } from '@/lib/site/homepage-content';
import { getCommerceDb } from '@/lib/commerce/db';
import { ACCESS_GRANTING_ENROLMENT_SQL } from '@/lib/commerce/product-keys';
import { readExamsFromDb } from '@/lib/db/exams';

export type { PublicProgram, MentorshipPageDoc };
export { FORMAT_LABELS };

/** Seats taken per program: free enrolments + current paid entitlements (DB failures => free only). */
async function seatsTaken(): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const e of readFreeEnrolments()) if (e.status === 'ENROLLED') out.set(e.programId, (out.get(e.programId) || 0) + 1);
  try {
    const db = await getCommerceDb();
    const r = await db.query(`SELECT e.course_id, COUNT(DISTINCT e.user_id)::int AS n FROM commerce.enrollments e WHERE e.course_id LIKE 'MP:%' AND ${ACCESS_GRANTING_ENROLMENT_SQL} GROUP BY e.course_id`);
    for (const row of r.rows as any[]) {
      const m = /^MP:(\d+)$/.exec(String(row.course_id));
      if (m) out.set(Number(m[1]), (out.get(Number(m[1])) || 0) + (Number(row.n) || 0));
    }
  } catch (err) {
    console.error('[mentorship] paid seat counts unavailable:', (err as Error).message);
  }
  return out;
}

export function examNames(): Map<string, string> {
  try {
    return new Map(readExamsFromDb().map((e: any) => [String(e.slug), String(e.name)]));
  } catch {
    return new Map();
  }
}

export async function listPublicPrograms(): Promise<PublicProgram[]> {
  const programs = listPublishedPrograms();
  if (!programs.length) return [];
  const taken = await seatsTaken();
  return programs.map((p) => toPublicProgram(p, taken.get(p.id) || 0));
}

export async function getPublicProgram(slug: string): Promise<PublicProgram | null> {
  const p = getPublishedProgramBySlug(slug);
  if (!p) return null;
  const taken = await seatsTaken();
  return toPublicProgram(p, taken.get(p.id) || 0);
}

/** Approved, active video testimonials with these ids (admin selection order). Never invents any. */
export function testimonialsByIds(ids: number[]): PublicVideoTestimonial[] {
  if (!ids.length) return [];
  const all = listPublicVideoTestimonials();
  return ids.map((id) => all.find((t) => t.id === id)).filter((t): t is PublicVideoTestimonial => Boolean(t));
}

export function mentorshipPageContent(): MentorshipPageDoc {
  return getMentorshipPage();
}
