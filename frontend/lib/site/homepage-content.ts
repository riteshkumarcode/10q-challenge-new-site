// 10Q CHALLENGE — homepage content managed from the admin panel:
//   * announcement ticker items (shown below the navigation), and
//   * student video testimonials (shown before Latest Blogs).
//
// Stored as one locked JSON array store (homepage-content.json, optional: missing means "nothing
// configured"), using the same atomic / locked helpers as the academic stores.
//
// Publication rules:
//   * the ticker shows active announcements; while NO announcement has ever been saved it shows the
//     built-in default list below (an admin can copy it into the store and edit it);
//   * a video testimonial is public ONLY when it is active AND approved. Nothing else (pending,
//     rejected, inactive, internal fields) ever leaves the server through the public readers.
//   * there are no built-in testimonials: nothing is invented when the store is empty.
//   * hero courses only REFERENCE existing course records (courseId) with an optional headline /
//     short-description override; course data itself always comes from the course backend.

import { mutateJsonStores, readJsonArraySafe, readJsonArray, nextId } from '@/lib/academic/json-store';
import { parseVimeoUrl } from '@/lib/video/vimeo';
import { readCoursesFromDb } from '@/lib/db/courses';

export const HOMEPAGE_STORE = 'homepage-content.json';

export const TICKER_ICONS = ['none', 'sparkles', 'book', 'timer', 'chart', 'graduation', 'megaphone'] as const;
export type TickerIcon = (typeof TICKER_ICONS)[number];

export const APPROVAL_STATES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

interface BaseRecord {
  id: number;
  order: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface Announcement extends BaseRecord {
  kind: 'announcement';
  text: string;
  href: string | null;
  icon: TickerIcon;
}

export interface VideoTestimonial extends BaseRecord {
  kind: 'video';
  studentName: string;
  exam: string;
  title: string;
  description: string;
  videoUrl: string;
  thumbnailUrl: string | null;
  approval: ApprovalState;
  /** Shown as "Verified student" only when an administrator confirmed the student's enrolment. */
  verifiedStudent: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  /** Exam pages (Exam Master slugs) this testimonial appears on. Absent on records saved before. */
  examSlugs?: string[];
  /** Shown on every exam page (explicit admin choice). */
  allExams?: boolean;
}

/** A course featured in the homepage hero carousel (a reference, never a copy of the course). */
export interface HeroCourse extends BaseRecord {
  kind: 'heroCourse';
  courseId: number;
  /** Optional promotional headline shown instead of the course title. */
  headline: string | null;
  /** Optional short description shown instead of the course's own short description. */
  description: string | null;
}

export type HomepageRecord = Announcement | VideoTestimonial | HeroCourse;

/** Built-in ticker copy (supplied by 10Q Challenge), used until an announcement is saved. */
export const DEFAULT_ANNOUNCEMENTS: Array<Pick<Announcement, 'text' | 'href' | 'icon'>> = [
  { text: 'BITSAT 2028 Preparation — Start Your Journey.', href: '/exam/bitsat', icon: 'graduation' },
  { text: 'Practice Smarter with Chapter-Wise Tests.', href: '/test-series', icon: 'book' },
  { text: 'Full-Length Mock Tests Available.', href: '/test-series', icon: 'timer' },
  { text: 'Prepare for JEE Main with Exam-Focused Practice.', href: '/test-series?exam=jee-main', icon: 'sparkles' },
  { text: 'VITEEE Preparation and Performance Analysis.', href: '/exam/viteee', icon: 'chart' },
  { text: 'Explore Our Latest Test Series.', href: '/test-series', icon: 'megaphone' },
];

// ---------------------------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------------------------

export class HomepageContentError extends Error {
  constructor(message: string, public status = 400, public code = 'VALIDATION_FAILED') { super(message); }
}

const clean = (v: unknown, max: number): string =>
  String(v ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** A site-relative path ("/courses", "/test-series?exam=bitsat") or an https URL; never javascript: etc. */
export function normaliseLink(v: unknown, field: string): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (s.length > 500) throw new HomepageContentError(`${field} is too long (500 characters at most).`);
  if (/^\/(?![/\\])[^\s<>"']*$/.test(s)) return s;
  let u: URL;
  try { u = new URL(s); } catch { throw new HomepageContentError(`${field} must be a site path such as /courses or a full https:// address.`); }
  if (u.protocol !== 'https:') throw new HomepageContentError(`${field} must use https://.`);
  if (u.username || u.password) throw new HomepageContentError(`${field} must not contain credentials.`);
  return u.toString();
}

export type VideoSource =
  | { provider: 'vimeo'; id: string; hash: string | null }
  | { provider: 'youtube'; id: string }
  | { provider: 'file'; src: string };

const YT_ID = /^[\w-]{11}$/;

/** Recognises Vimeo, YouTube and directly hosted MP4 / WebM files. Returns null when unsupported. */
export function resolveVideoSource(url: unknown): VideoSource | null {
  const s = String(url ?? '').trim();
  if (!s) return null;
  if (/vimeo\.com/i.test(s) || /^\d{5,15}$/.test(s)) {
    const v = parseVimeoUrl(s);
    return v.ok ? { provider: 'vimeo', id: v.id, hash: v.hash } : null;
  }
  if (/^\/(?![/\\])[^\s<>"']+\.(mp4|webm)(\?[^\s<>"']*)?$/i.test(s)) return { provider: 'file', src: s };
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^www\.|^m\./, '');
  if (host === 'youtu.be') {
    const id = u.pathname.slice(1).split('/')[0];
    return YT_ID.test(id) ? { provider: 'youtube', id } : null;
  }
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const v = u.searchParams.get('v');
    if (v && YT_ID.test(v)) return { provider: 'youtube', id: v };
    const m = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/);
    return m ? { provider: 'youtube', id: m[1] } : null;
  }
  if (/\.(mp4|webm)$/i.test(u.pathname)) return { provider: 'file', src: u.toString() };
  return null;
}

function bool(v: unknown, fallback: boolean): boolean {
  if (v === undefined || v === null || v === '') return fallback;
  return v === true || v === 'true' || v === 1 || v === '1';
}

function validateAnnouncement(input: Record<string, unknown>, prev?: Announcement): Omit<Announcement, keyof BaseRecord | 'kind'> & { active: boolean } {
  const text = clean(input.text ?? prev?.text, 140);
  if (text.length < 3) throw new HomepageContentError('Announcement text is required (3–140 characters).');
  const href = 'href' in input ? normaliseLink(input.href, 'Destination link') : prev?.href ?? null;
  const iconRaw = String(input.icon ?? prev?.icon ?? 'none');
  const icon = (TICKER_ICONS as readonly string[]).includes(iconRaw) ? (iconRaw as TickerIcon) : 'none';
  return { text, href, icon, active: bool(input.active, prev?.active ?? true) };
}

function validateVideo(input: Record<string, unknown>, prev?: VideoTestimonial) {
  const pick = (k: keyof VideoTestimonial) => (k in input ? input[k] : prev?.[k]);
  const studentName = clean(pick('studentName'), 80);
  const exam = clean(pick('exam'), 40);
  const title = clean(pick('title'), 120);
  const description = clean(pick('description'), 280);
  const videoUrl = String(pick('videoUrl') ?? '').trim();
  if (studentName.length < 2) throw new HomepageContentError('Student name is required.');
  if (exam.length < 2) throw new HomepageContentError('Exam is required.');
  if (title.length < 3) throw new HomepageContentError('Testimonial title is required.');
  if (videoUrl.length > 500) throw new HomepageContentError('Video URL is too long.');
  const source = resolveVideoSource(videoUrl);
  if (!source) throw new HomepageContentError('Video URL must be a Vimeo or YouTube link, or an https / site-hosted .mp4 or .webm file.');
  const thumbnailUrl = normaliseLink(pick('thumbnailUrl'), 'Thumbnail');
  const approvalRaw = String(pick('approval') ?? 'PENDING').toUpperCase();
  const approval = (APPROVAL_STATES as readonly string[]).includes(approvalRaw) ? (approvalRaw as ApprovalState) : 'PENDING';
  const rawSlugs = pick('examSlugs');
  const examSlugs = Array.isArray(rawSlugs)
    ? Array.from(new Set(rawSlugs.map((x) => String(x ?? '').trim().toLowerCase()).filter((x) => /^[a-z0-9][a-z0-9-]{0,59}$/.test(x)))).slice(0, 12)
    : [];
  return {
    studentName, exam, title, description, videoUrl, thumbnailUrl, approval, examSlugs,
    allExams: bool(pick('allExams'), false),
    verifiedStudent: bool(pick('verifiedStudent'), false),
    active: bool(input.active, prev?.active ?? false),
  };
}

function validateHeroCourse(input: Record<string, unknown>, list: HomepageRecord[], prev?: HeroCourse) {
  const courseId = 'courseId' in input ? Number(input.courseId) : prev?.courseId;
  if (!Number.isInteger(courseId) || (courseId as number) < 1) throw new HomepageContentError('Choose a course.');
  if (!readCoursesFromDb().some((c) => Number(c.id) === courseId)) throw new HomepageContentError('That course does not exist.', 404, 'COURSE_NOT_FOUND');
  if (list.some((r) => r?.kind === 'heroCourse' && r.courseId === courseId && r.id !== prev?.id)) {
    throw new HomepageContentError('This course is already featured in the hero.', 409, 'ALREADY_FEATURED');
  }
  const opt = (k: 'headline' | 'description', max: number) => {
    const v = k in input ? clean(input[k], max) : prev?.[k] ?? '';
    return v ? v : null;
  };
  return { courseId: courseId as number, headline: opt('headline', 90), description: opt('description', 200), active: bool(input.active, prev?.active ?? true) };
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

const byOrder = (a: BaseRecord, b: BaseRecord) => a.order - b.order || a.id - b.id;

/** Admin read: every record. A corrupted store throws (the admin must see the problem). */
export function listHomepageRecords(): HomepageRecord[] {
  return readJsonArray<HomepageRecord>(HOMEPAGE_STORE).filter((r) => r && isKind(r.kind)).sort(byOrder);
}

export interface PublicAnnouncement { key: string; text: string; href: string | null; icon: TickerIcon }

/** Public ticker items: active saved announcements, or the built-in list while none was ever saved. */
export function listPublicAnnouncements(): PublicAnnouncement[] {
  const saved = readJsonArraySafe<HomepageRecord>(HOMEPAGE_STORE).filter((r): r is Announcement => r?.kind === 'announcement');
  if (saved.length === 0) return DEFAULT_ANNOUNCEMENTS.map((a, i) => ({ key: `default-${i}`, ...a }));
  return saved.filter((a) => a.active).sort(byOrder).map((a) => ({ key: `a-${a.id}`, text: a.text, href: a.href, icon: a.icon }));
}

export interface PublicVideoTestimonial {
  id: number;
  studentName: string;
  exam: string;
  title: string;
  description: string;
  thumbnailUrl: string | null;
  verifiedStudent: boolean;
  source: VideoSource;
}

/** Thumbnail shown for a testimonial: the uploaded one, else YouTube's own still, else none. */
export function thumbnailFor(v: Pick<VideoTestimonial, 'thumbnailUrl' | 'videoUrl'>): string | null {
  if (v.thumbnailUrl) return v.thumbnailUrl;
  const source = resolveVideoSource(v.videoUrl);
  return source?.provider === 'youtube' ? `https://i.ytimg.com/vi/${source.id}/hqdefault.jpg` : null;
}

/** Public testimonials: active AND approved only, with a playable source. Internal fields are dropped. */
/**
 * Approved + active testimonials. With `forExam`, only those meant for that exam page: tagged with
 * the exam, marked "all exams", or (records saved before exam tagging existed) whose exam label is
 * the exam's name or slug.
 */
export function testimonialMatchesExam(v: Pick<VideoTestimonial, 'exam' | 'examSlugs' | 'allExams'>, forExam: { slug: string; name: string }): boolean {
  if (v.allExams === true) return true;
  const slugs = Array.isArray(v.examSlugs) ? v.examSlugs : [];
  if (slugs.length) return slugs.includes(forExam.slug);
  const norm = (x: string) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const label = norm(v.exam);
  return Boolean(label) && (label === norm(forExam.name) || label === norm(forExam.slug));
}

export function listPublicVideoTestimonials(forExam?: { slug: string; name: string }): PublicVideoTestimonial[] {
  return readJsonArraySafe<HomepageRecord>(HOMEPAGE_STORE)
    .filter((r): r is VideoTestimonial => r?.kind === 'video' && r.active === true && r.approval === 'APPROVED')
    .filter((v) => !forExam || testimonialMatchesExam(v, forExam))
    .sort(byOrder)
    .flatMap((v) => {
      const source = resolveVideoSource(v.videoUrl);
      if (!source) return [];
      return [{ id: v.id, studentName: v.studentName, exam: v.exam, title: v.title, description: v.description, thumbnailUrl: thumbnailFor(v), verifiedStudent: !!v.verifiedStudent, source }];
    });
}

// ---------------------------------------------------------------------------------------------
// Mutations (admin)
// ---------------------------------------------------------------------------------------------

type Kind = HomepageRecord['kind'];
function isKind(k: unknown): k is Kind { return k === 'announcement' || k === 'video' || k === 'heroCourse'; }

export async function createHomepageRecord(input: Record<string, unknown>, actor: string): Promise<HomepageRecord> {
  if (!isKind(input.kind)) throw new HomepageContentError('kind must be "announcement", "video" or "heroCourse".');
  const kind = input.kind;
  const now = new Date().toISOString();
  return mutateJsonStores<HomepageRecord>([HOMEPAGE_STORE], (rows) => {
    const list = rows[HOMEPAGE_STORE] as HomepageRecord[];
    const order = list.filter((r) => r?.kind === kind).reduce((m, r) => Math.max(m, Number(r.order) || 0), 0) + 1;
    const base = { id: nextId(list), order, createdAt: now, updatedAt: now, updatedBy: actor };
    let rec: HomepageRecord;
    if (kind === 'announcement') {
      rec = { ...base, kind, ...validateAnnouncement(input) };
    } else if (kind === 'heroCourse') {
      rec = { ...base, kind, ...validateHeroCourse(input, list) };
    } else {
      const v = validateVideo(input);
      rec = { ...base, kind, ...v, approvedBy: v.approval === 'APPROVED' ? actor : null, approvedAt: v.approval === 'APPROVED' ? now : null };
    }
    return { rows: { [HOMEPAGE_STORE]: [...list, rec] }, result: rec };
  });
}

/** Copies the built-in ticker list into the store so it can be edited (only when none is saved). */
export async function adoptDefaultAnnouncements(actor: string): Promise<Announcement[]> {
  const now = new Date().toISOString();
  return mutateJsonStores<Announcement[]>([HOMEPAGE_STORE], (rows) => {
    const list = rows[HOMEPAGE_STORE] as HomepageRecord[];
    if (list.some((r) => r?.kind === 'announcement')) throw new HomepageContentError('Announcements are already saved; the defaults can only be copied while none exist.', 409, 'ALREADY_CUSTOMISED');
    let id = nextId(list);
    const created: Announcement[] = DEFAULT_ANNOUNCEMENTS.map((a, i) => ({
      id: id++, kind: 'announcement', order: i + 1, active: true, text: a.text, href: a.href, icon: a.icon, createdAt: now, updatedAt: now, updatedBy: actor,
    }));
    return { rows: { [HOMEPAGE_STORE]: [...list, ...created] }, result: created };
  });
}

export async function updateHomepageRecord(id: number, input: Record<string, unknown>, actor: string): Promise<{ before: HomepageRecord; after: HomepageRecord }> {
  const now = new Date().toISOString();
  return mutateJsonStores([HOMEPAGE_STORE], (rows) => {
    const list = rows[HOMEPAGE_STORE] as HomepageRecord[];
    const idx = list.findIndex((r) => r?.id === id);
    if (idx < 0) throw new HomepageContentError('Record not found.', 404, 'NOT_FOUND');
    const before = list[idx];
    let after: HomepageRecord;
    if (before.kind === 'announcement') {
      after = { ...before, ...validateAnnouncement(input, before), updatedAt: now, updatedBy: actor };
    } else if (before.kind === 'heroCourse') {
      after = { ...before, ...validateHeroCourse(input, list, before), updatedAt: now, updatedBy: actor };
    } else {
      const v = validateVideo(input, before);
      const newlyApproved = v.approval === 'APPROVED' && before.approval !== 'APPROVED';
      after = {
        ...before, ...v, updatedAt: now, updatedBy: actor,
        approvedBy: v.approval === 'APPROVED' ? (newlyApproved ? actor : before.approvedBy) : null,
        approvedAt: v.approval === 'APPROVED' ? (newlyApproved ? now : before.approvedAt) : null,
      };
    }
    const next = [...list];
    next[idx] = after;
    return { rows: { [HOMEPAGE_STORE]: next }, result: { before, after } };
  });
}

/** Re-numbers one kind's records in the given order. Every record of that kind must be listed once. */
export async function reorderHomepageRecords(kind: unknown, ids: unknown, actor: string): Promise<HomepageRecord[]> {
  if (!isKind(kind)) throw new HomepageContentError('kind must be "announcement", "video" or "heroCourse".');
  if (!Array.isArray(ids) || !ids.every((x) => Number.isInteger(x))) throw new HomepageContentError('ids must be a list of record ids.');
  const now = new Date().toISOString();
  return mutateJsonStores([HOMEPAGE_STORE], (rows) => {
    const list = rows[HOMEPAGE_STORE] as HomepageRecord[];
    const ofKind = list.filter((r) => r?.kind === kind).map((r) => r.id).sort((a, b) => a - b);
    const wanted = [...(ids as number[])].sort((a, b) => a - b);
    if (new Set(ids as number[]).size !== ids.length || ofKind.length !== wanted.length || ofKind.some((x, i) => x !== wanted[i])) {
      throw new HomepageContentError('The new order must list every record of this kind exactly once.', 409, 'STALE_ORDER');
    }
    const pos = new Map((ids as number[]).map((x, i) => [x, i + 1]));
    const next = list.map((r) => (r?.kind === kind ? { ...r, order: pos.get(r.id)!, updatedAt: now, updatedBy: actor } : r));
    return { rows: { [HOMEPAGE_STORE]: next }, result: next.filter((r) => r.kind === kind).sort(byOrder) };
  });
}

export async function deleteHomepageRecord(id: number): Promise<HomepageRecord> {
  return mutateJsonStores([HOMEPAGE_STORE], (rows) => {
    const list = rows[HOMEPAGE_STORE] as HomepageRecord[];
    const rec = list.find((r) => r?.id === id);
    if (!rec) throw new HomepageContentError('Record not found.', 404, 'NOT_FOUND');
    return { rows: { [HOMEPAGE_STORE]: list.filter((r) => r.id !== id) }, result: rec };
  });
}
