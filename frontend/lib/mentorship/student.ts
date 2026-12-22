// Server-only: the signed-in student's mentorship programs (dashboard). Access comes from a FREE
// enrolment record or a current paid / granted "MP:<id>" entitlement; nothing else. Private
// program data (sessions, meeting links, resources) is returned only for those programs.
import { freeEnrolmentsFor, getProgramById, FORMAT_LABELS } from './programs';
import { entitledMentorshipIds } from '@/lib/commerce/products';

export interface StudentMentorshipProgram {
  id: number;
  slug: string;
  name: string;
  thumbnail: string;
  mentor: { name: string; title: string; photo: string };
  format: string;
  duration: string;
  scheduleText: string;
  status: 'ACTIVE' | 'UPCOMING' | 'COMPLETED';
  source: 'FREE' | 'PAID';
  enrolledAt: string | null;
  sessions: Array<{ id: string; title: string; startsAt: string | null; durationMinutes: number | null; meetingUrl: string | null; past: boolean }>;
  nextSession: { id: string; title: string; startsAt: string; durationMinutes: number | null; meetingUrl: string | null } | null;
  resources: Array<{ id: string; title: string; url: string }>;
  progress: { completed: number; total: number };
}

/** Meeting links are revealed from 30 minutes before a session until it ends. */
const LINK_WINDOW_BEFORE_MS = 30 * 60 * 1000;

export async function myMentorshipPrograms(userId: number, now = Date.now()): Promise<StudentMentorshipProgram[]> {
  const free = freeEnrolmentsFor(userId);
  let paid: number[] = [];
  try {
    paid = await entitledMentorshipIds(userId);
  } catch (err) {
    console.error('[mentorship] entitlement lookup failed:', (err as Error).message);
  }
  const ids = new Map<number, { source: 'FREE' | 'PAID'; enrolledAt: string | null }>();
  for (const id of paid) ids.set(id, { source: 'PAID', enrolledAt: null });
  for (const e of free) if (!ids.has(e.programId)) ids.set(e.programId, { source: 'FREE', enrolledAt: e.enrolledAt });

  const out: StudentMentorshipProgram[] = [];
  for (const [id, meta] of ids) {
    const p = getProgramById(id);
    if (!p || p.visibility === 'DRAFT') continue; // a Draft program has no student view yet
    const sessions = [...(p.sessions || [])]
      .sort((a, b) => String(a.startsAt || '9999').localeCompare(String(b.startsAt || '9999')))
      .map((s) => {
        const start = s.startsAt ? new Date(s.startsAt).getTime() : NaN;
        const end = Number.isFinite(start) ? start + (s.durationMinutes || 60) * 60000 : NaN;
        const past = Number.isFinite(end) && end < now;
        const linkOpen = Boolean(s.meetingUrl) && Number.isFinite(start) && now >= start - LINK_WINDOW_BEFORE_MS && now <= end;
        return { id: s.id, title: s.title, startsAt: s.startsAt, durationMinutes: s.durationMinutes, meetingUrl: linkOpen ? s.meetingUrl : null, past };
      });
    const upcoming = sessions.find((s) => !s.past && s.startsAt);
    const completed = sessions.filter((s) => s.past).length;
    const status: StudentMentorshipProgram['status'] = sessions.length && completed === sessions.length ? 'COMPLETED' : completed > 0 || (p.startDate && new Date(p.startDate).getTime() <= now) ? 'ACTIVE' : 'UPCOMING';
    out.push({
      id: p.id,
      slug: p.slug,
      name: p.name,
      thumbnail: p.thumbnail || p.banner || '',
      mentor: { name: p.mentor?.name || '', title: p.mentor?.title || '', photo: p.mentor?.photo || '' },
      format: FORMAT_LABELS[p.format] || p.format,
      duration: p.duration,
      scheduleText: p.scheduleText,
      status,
      source: meta.source,
      enrolledAt: meta.enrolledAt,
      sessions,
      nextSession: upcoming && upcoming.startsAt ? { id: upcoming.id, title: upcoming.title, startsAt: upcoming.startsAt, durationMinutes: upcoming.durationMinutes, meetingUrl: upcoming.meetingUrl } : null,
      resources: p.resources || [],
      progress: { completed, total: sessions.length || p.sessionCount || 0 },
    });
  }
  return out;
}
