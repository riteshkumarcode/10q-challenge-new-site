// ==============================================================================
// 10Q CHALLENGE — Course Detail page CMS (course-pages.json)
//
// The course record (courses.json) stays the source of truth for basic information, pricing,
// slug and the Course Master curriculum. This store only holds the *presentation* sections of a
// course's public page, edited with a draft → publish workflow:
//
//   { courseId, draft, published, status, revisions[], ... }
//
// * Nothing here is created automatically: a course without a page record renders exactly as
//   before, and every empty section / empty SEO field falls back to the existing course values,
//   so migrated content and SEO metadata are preserved by default.
// * Every value is sanitised on save (plain text trimmed and length-limited, rich text through
//   sanitizeHtml, links and image URLs validated); public rendering sanitises again.
// * Revisions: explicit saves, publishes, unpublishes and restores add a revision (capped);
//   autosave only updates the draft.
//
// Storage: DATA_STORE_DIR (Phase 3.1E), strict reads (a corrupted store throws and is never reset),
// atomic temp-file + rename writes, process mutex + lock file.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import { storeFilePaths, mutableStoreRoot, readStoreArrayStrict } from '../storage/runtime-store';
import { sanitizeHtml } from '../content/security';

const FILE = 'course-pages.json';
export const MAX_REVISIONS = 50;

export const FEATURE_ICONS = ['check', 'video', 'book', 'test', 'doubt', 'mentor', 'calendar', 'chart', 'trophy', 'mobile', 'shield', 'star'] as const;
export type FeatureIcon = (typeof FEATURE_ICONS)[number];
export const HERO_BACKGROUNDS = ['default', 'navy', 'emerald', 'slate', 'image'] as const;
export type HeroBackground = (typeof HERO_BACKGROUNDS)[number];

export interface CoursePageSections {
  hero: {
    heading: string;
    subheading: string;
    descriptionHtml: string;
    ctaText: string;
    ctaHref: string;
    desktopImage: string;
    mobileImage: string;
    imageAlt: string;
    background: HeroBackground;
  };
  highlights: Array<{ title: string; text: string }>;
  features: Array<{ icon: FeatureIcon; title: string; text: string }>;
  curriculum: { title: string; introHtml: string; showCounts: boolean };
  inclusions: string[];
  faqs: Array<{ question: string; answer: string }>;
  testimonials: Array<{ name: string; context: string; quote: string; rating: number | null; published: boolean }>;
  seo: {
    title: string;
    description: string;
    canonical: string;
    ogTitle: string;
    ogDescription: string;
    ogImage: string;
    robotsIndex: boolean;
    robotsFollow: boolean;
    faqSchema: boolean;
  };
  related: { courseIds: number[]; examSlugs: string[]; testSeriesIds: number[]; blogIds: number[] };
}

export interface CoursePageRevision {
  id: number;
  at: string;
  by: string;
  action: 'SAVE' | 'PUBLISH' | 'UNPUBLISH' | 'RESTORE';
  note?: string;
  sections: CoursePageSections;
}

export interface CoursePageRecord {
  courseId: number;
  draft: CoursePageSections;
  published: CoursePageSections | null;
  status: 'PUBLISHED' | 'UNPUBLISHED';
  draftUpdatedAt: string;
  draftUpdatedBy: string;
  publishedAt: string | null;
  publishedBy: string | null;
  revisions: CoursePageRevision[];
  createdAt: string;
  createdBy: string;
}

export function emptySections(): CoursePageSections {
  return {
    hero: { heading: '', subheading: '', descriptionHtml: '', ctaText: '', ctaHref: '', desktopImage: '', mobileImage: '', imageAlt: '', background: 'default' },
    highlights: [],
    features: [],
    curriculum: { title: '', introHtml: '', showCounts: true },
    inclusions: [],
    faqs: [],
    testimonials: [],
    seo: { title: '', description: '', canonical: '', ogTitle: '', ogDescription: '', ogImage: '', robotsIndex: true, robotsFollow: true, faqSchema: true },
    related: { courseIds: [], examSlugs: [], testSeriesIds: [], blogIds: [] },
  };
}

// ------------------------------------------------------------------ sanitising / validation
export interface ValidationIssue { field: string; message: string }

const text = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/<[^>]*>/g, '').trim().slice(0, max) : '';

function richText(v: unknown, max = 20000): string {
  if (typeof v !== 'string' || !v.trim()) return '';
  const html = sanitizeHtml(v.slice(0, max * 2)).trim();
  const visible = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  return visible ? html.slice(0, max) : '';
}

/** Site-relative path, in-page anchor or https URL. Rejects javascript:, data:, protocol-relative, "..". */
export function safeHref(v: string): boolean {
  if (!v) return true;
  if (/^#[A-Za-z][\w-]{0,60}$/.test(v)) return true;
  if (/^\/(?!\/)[^\s"'<>\\]*$/.test(v) && !v.includes('..')) return true;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Uploaded image (/uploads/…), a file under public/ ("/images/…") or an https URL. */
export function safeImageUrl(v: string): boolean {
  if (!v) return true;
  if (/^\/(?!\/)[A-Za-z0-9/_.\-]+$/.test(v) && !v.includes('..')) return true;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

const idList = (v: unknown, max = 12): number[] =>
  Array.isArray(v) ? Array.from(new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))).slice(0, max) : [];

/**
 * Normalise an untrusted sections payload. Returns cleaned sections plus validation issues
 * (unsafe links / images are reported and cleared, never stored).
 */
export function sanitizeSections(input: any): { sections: CoursePageSections; issues: ValidationIssue[] } {
  const base = emptySections();
  const issues: ValidationIssue[] = [];
  const s = input && typeof input === 'object' ? input : {};
  const h = s.hero || {};

  const href = (field: string, v: unknown): string => {
    const t = text(v, 500);
    if (t && !safeHref(t)) { issues.push({ field, message: 'Use a site path (/courses/…), an in-page anchor (#faq) or an https:// link.' }); return ''; }
    return t;
  };
  const img = (field: string, v: unknown): string => {
    const t = text(v, 500);
    if (t && !safeImageUrl(t)) { issues.push({ field, message: 'Use an uploaded image or an https:// image URL.' }); return ''; }
    return t;
  };

  base.hero = {
    heading: text(h.heading, 160),
    subheading: text(h.subheading, 300),
    descriptionHtml: richText(h.descriptionHtml, 6000),
    ctaText: text(h.ctaText, 60),
    ctaHref: href('hero.ctaHref', h.ctaHref),
    desktopImage: img('hero.desktopImage', h.desktopImage),
    mobileImage: img('hero.mobileImage', h.mobileImage),
    imageAlt: text(h.imageAlt, 200),
    background: (HERO_BACKGROUNDS as readonly string[]).includes(h.background) ? h.background : 'default',
  };
  if (base.hero.background === 'image' && !base.hero.desktopImage) {
    issues.push({ field: 'hero.background', message: 'An image background needs a desktop image.' });
  }
  if ((base.hero.desktopImage || base.hero.mobileImage) && !base.hero.imageAlt) {
    issues.push({ field: 'hero.imageAlt', message: 'Add alternative text for the hero image.' });
  }

  base.highlights = (Array.isArray(s.highlights) ? s.highlights : []).slice(0, 12)
    .map((x: any) => ({ title: text(x?.title, 120), text: text(x?.text, 400) }))
    .filter((x: any) => x.title || x.text);
  base.features = (Array.isArray(s.features) ? s.features : []).slice(0, 12)
    .map((x: any) => ({ icon: (FEATURE_ICONS as readonly string[]).includes(x?.icon) ? x.icon : 'check', title: text(x?.title, 120), text: text(x?.text, 400) }))
    .filter((x: any) => x.title);
  const c = s.curriculum || {};
  base.curriculum = { title: text(c.title, 160), introHtml: richText(c.introHtml, 6000), showCounts: c.showCounts !== false };
  base.inclusions = (Array.isArray(s.inclusions) ? s.inclusions : []).map((x: unknown) => text(x, 300)).filter(Boolean).slice(0, 30);
  base.faqs = (Array.isArray(s.faqs) ? s.faqs : []).slice(0, 40)
    .map((x: any) => ({ question: text(x?.question, 300), answer: text(x?.answer, 3000) }));
  base.faqs.forEach((f, i) => {
    if (!f.question || !f.answer) issues.push({ field: `faqs.${i}`, message: `FAQ ${i + 1} needs both a question and an answer.` });
  });
  base.faqs = base.faqs.filter((f) => f.question && f.answer);
  base.testimonials = (Array.isArray(s.testimonials) ? s.testimonials : []).slice(0, 30)
    .map((x: any) => {
      const r = Number(x?.rating);
      return { name: text(x?.name, 100), context: text(x?.context, 160), quote: text(x?.quote, 1500), rating: Number.isFinite(r) && r >= 1 && r <= 5 ? Math.round(r * 2) / 2 : null, published: x?.published === true };
    });
  base.testimonials.forEach((t, i) => {
    if (!t.name || !t.quote) issues.push({ field: `testimonials.${i}`, message: `Testimonial ${i + 1} needs a name and a quote.` });
  });
  base.testimonials = base.testimonials.filter((t) => t.name && t.quote);

  const seo = s.seo || {};
  base.seo = {
    title: text(seo.title, 120),
    description: text(seo.description, 320),
    canonical: '',
    ogTitle: text(seo.ogTitle, 120),
    ogDescription: text(seo.ogDescription, 320),
    ogImage: img('seo.ogImage', seo.ogImage),
    robotsIndex: seo.robotsIndex !== false,
    robotsFollow: seo.robotsFollow !== false,
    faqSchema: seo.faqSchema !== false,
  };
  const canonical = text(seo.canonical, 300);
  if (canonical) {
    if (/^\/(?!\/)[A-Za-z0-9/_.\-]*$/.test(canonical) && !canonical.includes('..')) base.seo.canonical = canonical;
    else issues.push({ field: 'seo.canonical', message: 'The canonical URL must be a path on this site, e.g. /courses/my-course.' });
  }
  const rel = s.related || {};
  base.related = {
    courseIds: idList(rel.courseIds),
    examSlugs: Array.isArray(rel.examSlugs) ? Array.from(new Set(rel.examSlugs.map((x: unknown) => text(x, 120)).filter((x: string) => /^[a-z0-9-]+$/.test(x)))).slice(0, 12) as string[] : [],
    testSeriesIds: idList(rel.testSeriesIds),
    blogIds: idList(rel.blogIds),
  };
  return { sections: base, issues };
}

// ------------------------------------------------------------------ storage
function legacyPaths(): string[] {
  const cwd = process.cwd();
  const dirs = [path.join(cwd, 'data'), path.join(cwd, 'frontend', 'data')].filter((d) => fs.existsSync(d));
  if (dirs.length === 0) {
    fs.mkdirSync(path.join(cwd, 'data'), { recursive: true });
    dirs.push(path.join(cwd, 'data'));
  }
  return dirs.map((d) => path.join(d, FILE));
}
const storePaths = () => storeFilePaths(FILE, legacyPaths);

/** All page records. Missing store → []; corrupted store throws. */
export function readCoursePages(): CoursePageRecord[] {
  const paths = storePaths();
  if (mutableStoreRoot(FILE)) return readStoreArrayStrict<CoursePageRecord>(paths);
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, 'utf-8');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error(`[DATA_INTEGRITY_ERROR] ${p} does not contain a JSON array.`);
    return parsed;
  }
  return [];
}

export function getCoursePageRecord(courseId: number): CoursePageRecord | null {
  return readCoursePages().find((r) => Number(r.courseId) === Number(courseId)) || null;
}

/** Published sections for the public page, or null. Never throws (public pages fall back to the course record). */
export function getPublishedCoursePage(courseId: number): CoursePageSections | null {
  try {
    const r = getCoursePageRecord(courseId);
    return r && r.status === 'PUBLISHED' && r.published ? sanitizeSections(r.published).sections : null;
  } catch (err) {
    console.error('[course-pages] unreadable:', (err as any)?.message);
    return null;
  }
}

function writeAll(rows: CoursePageRecord[]): void {
  const json = JSON.stringify(rows, null, 2);
  let written = 0;
  let lastErr: unknown = null;
  for (const p of storePaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try { fs.writeFileSync(fd, json, 'utf-8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, p);
      written++;
    } catch (e) {
      lastErr = e;
    }
  }
  if (written === 0) throw new Error(`Could not save ${FILE}: ${(lastErr as any)?.message || 'write failed'}`);
}

let queue: Promise<unknown> = Promise.resolve();
async function withLock<T>(task: () => T): Promise<T> {
  const run = queue.then(async () => {
    const lockFile = path.join(path.dirname(storePaths()[0]), `.${FILE}.lock`);
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    const start = Date.now();
    let fd: number | null = null;
    while (fd === null) {
      try {
        fd = fs.openSync(lockFile, 'wx');
      } catch (err: any) {
        if (err?.code !== 'EEXIST') throw err;
        try { if (Date.now() - fs.statSync(lockFile).mtimeMs > 10000) { fs.unlinkSync(lockFile); continue; } } catch {}
        if (Date.now() - start > 8000) throw new Error('The course page store is busy; please retry.');
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    try {
      return task();
    } finally {
      try { fs.closeSync(fd); } catch {}
      try { fs.unlinkSync(lockFile); } catch {}
    }
  });
  queue = run.catch(() => {});
  return run;
}

function pushRevision(rec: CoursePageRecord, action: CoursePageRevision['action'], by: string, sections: CoursePageSections, note?: string) {
  const id = rec.revisions.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
  rec.revisions.unshift({ id, at: new Date().toISOString(), by, action, ...(note ? { note } : {}), sections: JSON.parse(JSON.stringify(sections)) });
  if (rec.revisions.length > MAX_REVISIONS) rec.revisions.length = MAX_REVISIONS;
}

type Mut = { success: true; record: CoursePageRecord; issues: ValidationIssue[] } | { success: false; status: number; error: string; issues?: ValidationIssue[] };

function mutate(courseId: number, actor: string, fn: (rec: CoursePageRecord, isNew: boolean) => Mut | null): Promise<Mut> {
  return withLock(() => {
    const rows = readCoursePages();
    let rec = rows.find((r) => Number(r.courseId) === courseId);
    const isNew = !rec;
    if (!rec) {
      const now = new Date().toISOString();
      rec = { courseId, draft: emptySections(), published: null, status: 'UNPUBLISHED', draftUpdatedAt: now, draftUpdatedBy: actor, publishedAt: null, publishedBy: null, revisions: [], createdAt: now, createdBy: actor };
    }
    if (!Array.isArray(rec.revisions)) rec.revisions = [];
    const result = fn(rec, isNew);
    if (!result || !result.success) return result || { success: false, status: 500, error: 'Nothing changed.' };
    if (isNew) rows.push(rec);
    writeAll(rows);
    return result;
  });
}

/** Save the draft. mode AUTOSAVE: draft only; SAVE: draft + revision. */
export function saveCoursePageDraft(courseId: number, input: unknown, actor: string, mode: 'AUTOSAVE' | 'SAVE'): Promise<Mut> {
  const { sections, issues } = sanitizeSections(input);
  return mutate(courseId, actor, (rec) => {
    rec.draft = sections;
    rec.draftUpdatedAt = new Date().toISOString();
    rec.draftUpdatedBy = actor;
    if (mode === 'SAVE') pushRevision(rec, 'SAVE', actor, sections);
    return { success: true, record: rec, issues };
  });
}

/** Publish the given sections (also saved as the draft). Refused while validation issues remain. */
export function publishCoursePage(courseId: number, input: unknown, actor: string): Promise<Mut> {
  const { sections, issues } = sanitizeSections(input);
  if (issues.length) return Promise.resolve({ success: false, status: 422, error: 'Fix the highlighted problems before publishing.', issues });
  return mutate(courseId, actor, (rec) => {
    const now = new Date().toISOString();
    rec.draft = sections;
    rec.published = JSON.parse(JSON.stringify(sections));
    rec.status = 'PUBLISHED';
    rec.draftUpdatedAt = now;
    rec.draftUpdatedBy = actor;
    rec.publishedAt = now;
    rec.publishedBy = actor;
    pushRevision(rec, 'PUBLISH', actor, sections);
    return { success: true, record: rec, issues: [] };
  });
}

/** Stop using the CMS sections on the public page (the page falls back to the course record). */
export function unpublishCoursePage(courseId: number, actor: string): Promise<Mut> {
  return mutate(courseId, actor, (rec, isNew) => {
    if (isNew || rec.status !== 'PUBLISHED') return { success: false, status: 409, error: 'This page is not published.' };
    rec.status = 'UNPUBLISHED';
    pushRevision(rec, 'UNPUBLISH', actor, rec.published || rec.draft);
    return { success: true, record: rec, issues: [] };
  });
}

/** Copy a revision into the draft (publishing it is a separate, explicit step). */
export function restoreCoursePageRevision(courseId: number, revisionId: number, actor: string): Promise<Mut> {
  return mutate(courseId, actor, (rec, isNew) => {
    const rev = isNew ? null : rec.revisions.find((r) => Number(r.id) === Number(revisionId));
    if (!rev) return { success: false, status: 404, error: `Revision #${revisionId} was not found.` };
    const { sections } = sanitizeSections(rev.sections);
    rec.draft = sections;
    rec.draftUpdatedAt = new Date().toISOString();
    rec.draftUpdatedBy = actor;
    pushRevision(rec, 'RESTORE', actor, sections, `Restored revision #${rev.id}`);
    return { success: true, record: rec, issues: [] };
  });
}
