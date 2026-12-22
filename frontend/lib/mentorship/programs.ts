// ==============================================================================
// 10Q CHALLENGE — Mentorship Programs (admin-managed), stores:
//   mentorship-programs.json      programs (one record each, visibility DRAFT | PUBLISHED | HIDDEN)
//   mentorship-page.json          the /mentorship listing page content (one record)
//   mentorship-enrollments.json   FREE program enrolments (paid ones are commerce entitlements "MP:<id>")
//
// * Every public word comes from these stores; nothing about a program is hardcoded in components.
// * Values are sanitised on save (plain text trimmed / length-limited, rich text through
//   sanitizeHtml, links and images validated) and the public mapping never exposes private
//   fields (meeting links, session resources, internal notes).
// * Slugs never collide with exam slugs: /mentorship/<slug> resolves a program first, then an exam
//   page, so an exam slug is refused for a program.
// * Storage through the locked json-store helpers (atomic writes; a corrupted store is never reset).
// ==============================================================================
import { mutateJsonStores, readJsonArray, readJsonArraySafe } from '../academic/json-store';
import { sanitizeHtml } from '../content/security';
import { safeHref, safeImageUrl } from '../db/course-pages';

export const PROGRAMS_STORE = 'mentorship-programs.json';
export const PAGE_STORE = 'mentorship-page.json';
export const ENROLMENTS_STORE = 'mentorship-enrollments.json';

export const VISIBILITIES = ['DRAFT', 'PUBLISHED', 'HIDDEN'] as const;
export type Visibility = (typeof VISIBILITIES)[number];
export const ENROLMENT_STATES = ['OPEN', 'WAITLIST', 'CLOSED', 'COMING_SOON'] as const;
export type EnrolmentState = (typeof ENROLMENT_STATES)[number];
export const FORMATS = ['ONLINE', 'OFFLINE', 'HYBRID'] as const;
export type ProgramFormat = (typeof FORMATS)[number];
export const FORMAT_LABELS: Record<ProgramFormat, string> = { ONLINE: 'Online', OFFLINE: 'In person', HYBRID: 'Online + in person' };
export const ENROLMENT_LABELS: Record<EnrolmentState, string> = { OPEN: 'Enrolment open', WAITLIST: 'Waitlist', CLOSED: 'Enrolment closed', COMING_SOON: 'Coming soon' };

/** Slugs a program can never use (they are real routes or reserved words). */
const RESERVED_SLUGS = new Set(['new', 'admin', 'api', 'enroll', 'enrol', 'programs', 'program', 'mentors']);

export interface ProgramSession { id: string; title: string; startsAt: string | null; durationMinutes: number | null; meetingUrl: string; notes: string }
export interface ProgramResource { id: string; title: string; url: string }

export interface MentorshipProgram {
  id: number;
  slug: string;
  name: string;
  shortDescription: string;
  descriptionHtml: string;
  thumbnail: string;
  banner: string;
  examSlugs: string[];
  studentLevel: string;
  duration: string;
  mentor: { name: string; title: string; bioHtml: string; photo: string; credentials: string };
  whoShouldJoin: string[];
  objectives: string[];
  benefits: Array<{ id: string; title: string; text: string }>;
  structure: Array<{ id: string; title: string; text: string }>;
  sessionCount: number | null;
  sessionLengthMinutes: number | null;
  sessionFrequency: string;
  format: ProgramFormat;
  scheduleText: string;
  startDate: string | null;
  fee: number;
  originalFee: number | null;
  seats: number | null;
  enrollmentStatus: EnrolmentState;
  featured: boolean;
  faqs: Array<{ id: string; question: string; answer: string }>;
  termsHtml: string;
  testimonialIds: number[];
  seo: { title: string; description: string; ogImage: string };
  visibility: Visibility;
  order: number;
  /** PRIVATE: only for enrolled students (dashboard). Never in public output. */
  sessions: ProgramSession[];
  /** PRIVATE: only for enrolled students (dashboard). */
  resources: ProgramResource[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

export interface MentorshipPageDoc {
  hero: { eyebrow: string; headline: string; description: string; image: string; imageAlt: string };
  introHtml: string;
  benefits: Array<{ id: string; title: string; text: string }>;
  faqs: Array<{ id: string; question: string; answer: string }>;
  testimonialIds: number[];
  cta: { headline: string; text: string; label: string; href: string };
  seo: { title: string; description: string; ogImage: string };
  updatedAt?: string;
  updatedBy?: string;
}

export interface MentorshipEnrolment {
  id: number;
  userId: number;
  programId: number;
  status: 'ENROLLED' | 'CANCELLED';
  source: 'FREE';
  enrolledAt: string;
  updatedAt: string;
}

export class MentorshipError extends Error {
  constructor(message: string, public status = 400, public issues: Array<{ field: string; message: string }> = []) {
    super(message);
  }
}

// ------------------------------------------------------------------ sanitising helpers
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const text = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(CONTROL, '').replace(/<[^>]*>/g, '').trim().slice(0, max) : '';
const multiline = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/<[^>]*>/g, '').replace(/\r\n/g, '\n').trim().slice(0, max) : '';
function richText(v: unknown, max = 30000): string {
  if (typeof v !== 'string' || !v.trim()) return '';
  const html = sanitizeHtml(v.slice(0, max * 2)).trim();
  const visible = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  return visible || /<img\s/i.test(html) ? html.slice(0, max) : '';
}
const itemId = (v: unknown, i: number, prefix: string): string => {
  const t = text(v, 40);
  return /^[A-Za-z0-9_-]{1,40}$/.test(t) ? t : `${prefix}${i + 1}`;
};
const intOrNull = (v: unknown, min: number, max: number): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const ids = (v: unknown, max = 24): number[] =>
  Array.from(new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))).slice(0, max);
const oneOf = <T extends string>(v: unknown, list: readonly T[], dflt: T): T => (list.includes(String(v).toUpperCase() as T) ? (String(v).toUpperCase() as T) : dflt);

export function toProgramSlug(v: string): string {
  return String(v || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

type Issue = { field: string; message: string };

function image(v: unknown, field: string, issues: Issue[]): string {
  const s = text(v, 500);
  if (s && !safeImageUrl(s)) { issues.push({ field, message: 'Image must be an uploaded file, a site path or an https link. It was cleared.' }); return ''; }
  return s;
}
function link(v: unknown, field: string, issues: Issue[], httpsOnly = false): string {
  const s = text(v, 500);
  if (!s) return '';
  if (httpsOnly ? !/^https:\/\/[^\s"'<>]+$/i.test(s) : !safeHref(s)) { issues.push({ field, message: httpsOnly ? 'Must be an https:// link. It was cleared.' : 'Link must be a site path, an anchor or an https link. It was cleared.' }); return ''; }
  return s;
}
function textItems(v: unknown, max: number, maxLen: number): string[] {
  return (Array.isArray(v) ? v : []).map((x) => text(x, maxLen)).filter(Boolean).slice(0, max);
}
function titledItems(v: unknown, prefix: string, max: number): Array<{ id: string; title: string; text: string }> {
  return (Array.isArray(v) ? v : []).slice(0, max).map((x: any, i) => ({ id: itemId(x?.id, i, prefix), title: text(x?.title, 120), text: multiline(x?.text, 600) })).filter((x) => x.title || x.text);
}
function faqItems(v: unknown): Array<{ id: string; question: string; answer: string }> {
  return (Array.isArray(v) ? v : []).slice(0, 40).map((x: any, i) => ({ id: itemId(x?.id, i, 'f'), question: text(x?.question, 300), answer: multiline(x?.answer, 3000) })).filter((x) => x.question && x.answer);
}

/** Normalise untrusted program input. `existing` supplies server-owned fields. */
export function sanitizeProgram(input: any, existing?: MentorshipProgram | null): { program: Omit<MentorshipProgram, 'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'order'> & { order?: number }; issues: Issue[] } {
  const b = input && typeof input === 'object' ? input : {};
  const issues: Issue[] = [];
  const name = text(b.name, 140);
  const slug = toProgramSlug(text(b.slug, 80) || name);
  const fee = Number(b.fee);
  const original = b.originalFee === null || b.originalFee === '' || b.originalFee === undefined ? null : Number(b.originalFee);
  const startDate = text(b.startDate, 40);
  const program = {
    slug,
    name,
    shortDescription: multiline(b.shortDescription, 400),
    descriptionHtml: richText(b.descriptionHtml),
    thumbnail: image(b.thumbnail, 'thumbnail', issues),
    banner: image(b.banner, 'banner', issues),
    examSlugs: Array.from(new Set((Array.isArray(b.examSlugs) ? b.examSlugs : []).map((x: unknown) => text(x, 60).toLowerCase()).filter((x: string) => /^[a-z0-9][a-z0-9-]{0,59}$/.test(x)))).slice(0, 12) as string[],
    studentLevel: text(b.studentLevel, 80),
    duration: text(b.duration, 80),
    mentor: {
      name: text(b.mentor?.name, 100),
      title: text(b.mentor?.title, 140),
      bioHtml: richText(b.mentor?.bioHtml, 8000),
      photo: image(b.mentor?.photo, 'mentor.photo', issues),
      credentials: multiline(b.mentor?.credentials, 600),
    },
    whoShouldJoin: textItems(b.whoShouldJoin, 12, 240),
    objectives: textItems(b.objectives, 16, 240),
    benefits: titledItems(b.benefits, 'b', 12),
    structure: titledItems(b.structure, 's', 24),
    sessionCount: intOrNull(b.sessionCount, 1, 1000),
    sessionLengthMinutes: intOrNull(b.sessionLengthMinutes, 5, 600),
    sessionFrequency: text(b.sessionFrequency, 80),
    format: oneOf(b.format, FORMATS, 'ONLINE'),
    scheduleText: multiline(b.scheduleText, 600),
    startDate: startDate && !Number.isNaN(new Date(startDate).getTime()) ? new Date(startDate).toISOString().slice(0, 10) : null,
    fee: Number.isFinite(fee) && fee >= 0 && fee <= 1_000_000 ? Math.round(fee * 100) / 100 : 0,
    originalFee: original !== null && Number.isFinite(original) && original > 0 && original <= 1_000_000 ? Math.round(original * 100) / 100 : null,
    seats: intOrNull(b.seats, 1, 100000),
    enrollmentStatus: oneOf(b.enrollmentStatus, ENROLMENT_STATES, 'COMING_SOON'),
    featured: b.featured === true,
    faqs: faqItems(b.faqs),
    termsHtml: richText(b.termsHtml, 15000),
    testimonialIds: ids(b.testimonialIds, 12),
    seo: { title: text(b.seo?.title, 120), description: multiline(b.seo?.description, 320), ogImage: image(b.seo?.ogImage, 'seo.ogImage', issues) },
    visibility: oneOf(b.visibility, VISIBILITIES, existing?.visibility || 'DRAFT'),
    sessions: (Array.isArray(b.sessions) ? b.sessions : []).slice(0, 200).map((s: any, i: number) => {
      const at = text(s?.startsAt, 40);
      return {
        id: itemId(s?.id, i, 'sess'),
        title: text(s?.title, 140),
        startsAt: at && !Number.isNaN(new Date(at).getTime()) ? new Date(at).toISOString() : null,
        durationMinutes: intOrNull(s?.durationMinutes, 5, 600),
        meetingUrl: link(s?.meetingUrl, `sessions[${i}].meetingUrl`, issues, true),
        notes: multiline(s?.notes, 1000),
      };
    }).filter((s: ProgramSession) => s.title),
    resources: (Array.isArray(b.resources) ? b.resources : []).slice(0, 100).map((r: any, i: number) => ({
      id: itemId(r?.id, i, 'res'),
      title: text(r?.title, 140),
      url: link(r?.url, `resources[${i}].url`, issues),
    })).filter((r: ProgramResource) => r.title && r.url),
  };
  if (program.originalFee !== null && program.originalFee <= program.fee) program.originalFee = null;
  return { program, issues };
}

function validateForSave(p: ReturnType<typeof sanitizeProgram>['program'], list: MentorshipProgram[], selfId: number | null, examSlugTaken: (slug: string) => boolean) {
  const issues: Issue[] = [];
  if (p.name.length < 3) issues.push({ field: 'name', message: 'Program name is required (3–140 characters).' });
  if (!p.slug || p.slug.length < 3) issues.push({ field: 'slug', message: 'URL slug is required (at least 3 letters or digits).' });
  else if (RESERVED_SLUGS.has(p.slug)) issues.push({ field: 'slug', message: `“${p.slug}” is reserved. Choose another slug.` });
  else if (examSlugTaken(p.slug)) issues.push({ field: 'slug', message: `“${p.slug}” is used by an exam page (/mentorship/${p.slug}). Choose another slug.` });
  else if (list.some((x) => x.slug === p.slug && x.id !== selfId)) issues.push({ field: 'slug', message: 'Another program already uses this slug.' });
  if (p.visibility === 'PUBLISHED') {
    if (!p.shortDescription) issues.push({ field: 'shortDescription', message: 'A short description is required before publishing.' });
    if (p.enrollmentStatus === 'OPEN' && p.fee > 0 && p.fee < 1) issues.push({ field: 'fee', message: 'A paid program must cost at least ₹1.' });
  }
  return issues;
}

// ------------------------------------------------------------------ reads
export function readPrograms(): MentorshipProgram[] {
  return readJsonArray<MentorshipProgram>(PROGRAMS_STORE);
}
export function readProgramsSafe(): MentorshipProgram[] {
  return readJsonArraySafe<MentorshipProgram>(PROGRAMS_STORE);
}
export function getProgramById(id: number): MentorshipProgram | null {
  return readProgramsSafe().find((p) => Number(p.id) === Number(id)) || null;
}
const sortPrograms = (a: MentorshipProgram, b: MentorshipProgram) => Number(b.featured) - Number(a.featured) || (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name);

/** Programs visible to the public (PUBLISHED only), featured first. Never throws. */
export function listPublishedPrograms(): MentorshipProgram[] {
  try {
    return readProgramsSafe().filter((p) => p.visibility === 'PUBLISHED').sort(sortPrograms);
  } catch {
    return [];
  }
}
export function getPublishedProgramBySlug(slug: string): MentorshipProgram | null {
  const s = String(slug || '').toLowerCase();
  return listPublishedPrograms().find((p) => p.slug === s) || null;
}

/** Public view of a program: private fields (sessions, resources, audit) removed. */
export type PublicProgram = Omit<MentorshipProgram, 'sessions' | 'resources' | 'createdBy' | 'updatedBy'> & { path: string; seatsLeft: number | null; enrolable: boolean };
export function toPublicProgram(p: MentorshipProgram, enrolledCount = 0): PublicProgram {
  const { sessions: _s, resources: _r, createdBy: _c, updatedBy: _u, ...rest } = p;
  const seatsLeft = p.seats ? Math.max(0, p.seats - enrolledCount) : null;
  return { ...rest, path: `/mentorship/${p.slug}`, seatsLeft, enrolable: p.visibility === 'PUBLISHED' && p.enrollmentStatus === 'OPEN' && (seatsLeft === null || seatsLeft > 0) };
}

// ------------------------------------------------------------------ mutations
export async function createProgram(input: unknown, actor: string, examSlugTaken: (slug: string) => boolean): Promise<{ program: MentorshipProgram; issues: Issue[] }> {
  const { program, issues } = sanitizeProgram(input);
  return mutateJsonStores([PROGRAMS_STORE], (rows) => {
    const list = rows[PROGRAMS_STORE] as MentorshipProgram[];
    const problems = validateForSave(program, list, null, examSlugTaken);
    if (problems.length) throw new MentorshipError(problems[0].message, 422, [...problems, ...issues]);
    const now = new Date().toISOString();
    const rec: MentorshipProgram = {
      ...program,
      id: list.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1,
      order: list.length ? Math.max(...list.map((p) => Number(p.order) || 0)) + 1 : 1,
      createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor,
    };
    list.push(rec);
    return { rows: { [PROGRAMS_STORE]: list }, result: { program: rec, issues } };
  });
}

export async function updateProgram(id: number, input: unknown, actor: string, examSlugTaken: (slug: string) => boolean): Promise<{ program: MentorshipProgram; issues: Issue[] }> {
  return mutateJsonStores([PROGRAMS_STORE], (rows) => {
    const list = rows[PROGRAMS_STORE] as MentorshipProgram[];
    const idx = list.findIndex((p) => Number(p.id) === Number(id));
    if (idx < 0) throw new MentorshipError('Program not found.', 404);
    const existing = list[idx];
    const { program, issues } = sanitizeProgram(input, existing);
    const problems = validateForSave(program, list, existing.id, examSlugTaken);
    if (problems.length) throw new MentorshipError(problems[0].message, 422, [...problems, ...issues]);
    const rec: MentorshipProgram = { ...existing, ...program, order: existing.order, id: existing.id, createdAt: existing.createdAt, createdBy: existing.createdBy, updatedAt: new Date().toISOString(), updatedBy: actor };
    list[idx] = rec;
    return { rows: { [PROGRAMS_STORE]: list }, result: { program: rec, issues } };
  });
}

export async function reorderPrograms(orderedIds: number[], actor: string): Promise<MentorshipProgram[]> {
  return mutateJsonStores([PROGRAMS_STORE], (rows) => {
    const list = rows[PROGRAMS_STORE] as MentorshipProgram[];
    const pos = new Map(ids(orderedIds, 1000).map((id, i) => [id, i + 1]));
    const now = new Date().toISOString();
    const next = list.map((p) => (pos.has(Number(p.id)) && pos.get(Number(p.id)) !== p.order ? { ...p, order: pos.get(Number(p.id))!, updatedAt: now, updatedBy: actor } : p));
    return { rows: { [PROGRAMS_STORE]: next }, result: next };
  });
}

// ------------------------------------------------------------------ listing page
export function defaultMentorshipPage(): MentorshipPageDoc {
  return {
    hero: { eyebrow: 'Mentorship', headline: 'Personal guidance for your entrance exam journey', description: 'Structured mentorship programs with planned sessions, progress reviews and a mentor who follows your preparation.', image: '', imageAlt: '' },
    introHtml: '',
    benefits: [],
    faqs: [],
    testimonialIds: [],
    cta: { headline: 'Not sure which program fits you?', text: 'Talk to our team and we will help you choose.', label: 'Contact us', href: '/contact?topic=Mentorship' },
    seo: { title: '', description: '', ogImage: '' },
  };
}

export function sanitizeMentorshipPage(input: any): { doc: MentorshipPageDoc; issues: Issue[] } {
  const b = input && typeof input === 'object' ? input : {};
  const issues: Issue[] = [];
  const d = defaultMentorshipPage();
  return {
    doc: {
      hero: {
        eyebrow: text(b.hero?.eyebrow, 40),
        headline: text(b.hero?.headline, 160) || d.hero.headline,
        description: multiline(b.hero?.description, 500),
        image: image(b.hero?.image, 'hero.image', issues),
        imageAlt: text(b.hero?.imageAlt, 200),
      },
      introHtml: richText(b.introHtml, 20000),
      benefits: titledItems(b.benefits, 'b', 12),
      faqs: faqItems(b.faqs),
      testimonialIds: ids(b.testimonialIds, 12),
      cta: { headline: text(b.cta?.headline, 120), text: multiline(b.cta?.text, 300), label: text(b.cta?.label, 40), href: link(b.cta?.href, 'cta.href', issues) },
      seo: { title: text(b.seo?.title, 120), description: multiline(b.seo?.description, 320), ogImage: image(b.seo?.ogImage, 'seo.ogImage', issues) },
    },
    issues,
  };
}

export function getMentorshipPage(): MentorshipPageDoc {
  try {
    const rec = readJsonArraySafe<MentorshipPageDoc>(PAGE_STORE)[0];
    if (rec) return { ...sanitizeMentorshipPage(rec).doc, updatedAt: rec.updatedAt, updatedBy: rec.updatedBy };
  } catch {}
  return defaultMentorshipPage();
}

export async function saveMentorshipPage(input: unknown, actor: string): Promise<{ doc: MentorshipPageDoc; issues: Issue[] }> {
  const { doc, issues } = sanitizeMentorshipPage(input);
  const rec = { ...doc, updatedAt: new Date().toISOString(), updatedBy: actor };
  await mutateJsonStores([PAGE_STORE], () => ({ rows: { [PAGE_STORE]: [rec] }, result: rec }));
  return { doc: rec, issues };
}

// ------------------------------------------------------------------ free enrolments
export function readFreeEnrolments(): MentorshipEnrolment[] {
  return readJsonArraySafe<MentorshipEnrolment>(ENROLMENTS_STORE);
}
export function freeEnrolmentsFor(userId: number): MentorshipEnrolment[] {
  return readFreeEnrolments().filter((e) => Number(e.userId) === Number(userId) && e.status === 'ENROLLED');
}
export function activeFreeEnrolmentCount(programId: number): number {
  return readFreeEnrolments().filter((e) => Number(e.programId) === Number(programId) && e.status === 'ENROLLED').length;
}

/**
 * Enrol a student in a FREE, published, open program. Idempotent: an existing enrolment is
 * returned, never duplicated. Seats are checked inside the store lock.
 */
export async function enrolFree(userId: number, programId: number, paidSeatsTaken = 0): Promise<{ enrolment: MentorshipEnrolment; created: boolean }> {
  return mutateJsonStores<{ enrolment: MentorshipEnrolment; created: boolean }>([ENROLMENTS_STORE], (rows) => {
    const program = getProgramById(programId);
    if (!program || program.visibility !== 'PUBLISHED') throw new MentorshipError('This program is not available.', 404);
    if (program.fee > 0) throw new MentorshipError('This program is paid. Complete checkout to enrol.', 409);
    const list = rows[ENROLMENTS_STORE] as MentorshipEnrolment[];
    const mine = list.find((e) => Number(e.userId) === userId && Number(e.programId) === programId && e.status === 'ENROLLED');
    if (mine) return { rows: null, result: { enrolment: mine, created: false } };
    if (program.enrollmentStatus !== 'OPEN') throw new MentorshipError('Enrolment for this program is not open.', 409);
    const taken = list.filter((e) => Number(e.programId) === programId && e.status === 'ENROLLED').length + paidSeatsTaken;
    if (program.seats && taken >= program.seats) throw new MentorshipError('All seats in this program are taken.', 409);
    const now = new Date().toISOString();
    const rec: MentorshipEnrolment = { id: list.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0) + 1, userId, programId, status: 'ENROLLED', source: 'FREE', enrolledAt: now, updatedAt: now };
    list.push(rec);
    return { rows: { [ENROLMENTS_STORE]: list }, result: { enrolment: rec, created: true } };
  });
}
