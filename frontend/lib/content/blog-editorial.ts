// ==============================================================================
// 10Q CHALLENGE — Blog editorial fields: server-side validation and sanitising.
//
// All values are plain text (tags removed, control characters removed, length-limited). Image
// URLs must be site paths or https URLs. Dates must be real calendar dates, not in the future.
// An empty editorial object is stored as undefined so existing records stay unchanged.
// ==============================================================================
import type { BlogCallout, BlogCalloutType, BlogEditorial, BlogPersonProfile } from './types';

export const CALLOUT_TYPES: BlogCalloutType[] = ['info', 'warning', 'tip', 'exam-update', 'highlight'];
export const CALLOUT_LABELS: Record<BlogCalloutType, string> = {
  info: 'Important',
  warning: 'Warning',
  tip: 'Tip',
  'exam-update': 'Exam update',
  highlight: 'Highlight',
};
export const DEFAULT_AUTHOR_NAME = '10Q Challenge Editorial Team';

const clean = (v: unknown, max: number): string =>
  typeof v === 'string'
    ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/<[^>]*>/g, '').trim().slice(0, max)
    : '';

export function safeImagePath(v: string): boolean {
  if (!v) return true;
  if (/^\/(?!\/)[A-Za-z0-9/_.\-]+$/.test(v) && !v.includes('..')) return true;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Accepts YYYY-MM-DD or a full ISO timestamp; returns a normalised ISO string or null. */
export function parseEditorialDate(v: unknown): string | null {
  const s = clean(v, 40);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00.000Z` : s);
  if (Number.isNaN(d.getTime())) return null;
  // Reject impossible dates that Date silently rolls over (e.g. 2026-02-31).
  if (/^\d{4}-\d{2}-\d{2}/.test(s) && d.toISOString().slice(0, 10) !== s.slice(0, 10)) return null;
  return d.toISOString();
}

export interface EditorialIssue { field: string; message: string }

function person(v: any, field: string, issues: EditorialIssue[]): BlogPersonProfile | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const name = clean(v.name, 120);
  const designation = clean(v.designation, 160);
  const bio = clean(v.bio, 1200);
  const image = clean(v.image, 500);
  if (!name) {
    if (designation || bio || image) issues.push({ field: `${field}.name`, message: 'Enter a name before adding a designation, bio or image.' });
    return undefined;
  }
  if (image && !safeImagePath(image)) {
    issues.push({ field: `${field}.image`, message: 'Use an uploaded image (/uploads/…) or an https:// image URL.' });
  }
  return {
    name,
    ...(designation ? { designation } : {}),
    ...(bio ? { bio } : {}),
    ...(image && safeImagePath(image) ? { image } : {}),
  };
}

/**
 * Validate and normalise an untrusted editorial payload.
 * Returns { editorial: undefined } when nothing was entered (the field is then removed).
 */
export function sanitizeEditorial(input: unknown, now: Date = new Date()): { editorial: BlogEditorial | undefined; issues: EditorialIssue[] } {
  const issues: EditorialIssue[] = [];
  if (input === null || input === undefined) return { editorial: undefined, issues };
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { editorial: undefined, issues: [{ field: 'editorial', message: 'Editorial data must be an object.' }] };
  }
  const e = input as any;
  const out: BlogEditorial = {};

  const takeaways = (Array.isArray(e.keyTakeaways) ? e.keyTakeaways : []).map((t: unknown) => clean(t, 400)).filter(Boolean);
  if (takeaways.length > 10) issues.push({ field: 'keyTakeaways', message: 'Use at most 10 key takeaways.' });
  if (takeaways.length) out.keyTakeaways = takeaways.slice(0, 10);

  const author = person(e.author, 'author', issues);
  if (author) out.author = author;
  const reviewer = person(e.reviewer, 'reviewer', issues);
  if (reviewer) out.reviewer = reviewer;

  const tomorrow = now.getTime() + 24 * 3600 * 1000;
  for (const key of ['publishedAtOverride', 'contentUpdatedAt'] as const) {
    if (!clean(e[key], 40)) continue;
    const iso = parseEditorialDate(e[key]);
    if (!iso) { issues.push({ field: key, message: 'Enter a valid date (YYYY-MM-DD).' }); continue; }
    if (new Date(iso).getTime() > tomorrow) { issues.push({ field: key, message: 'The date cannot be in the future.' }); continue; }
    out[key] = iso;
  }

  const callouts: BlogCallout[] = [];
  (Array.isArray(e.callouts) ? e.callouts : []).forEach((c: any, i: number) => {
    const text = clean(c?.text, 1500);
    const title = clean(c?.title, 120);
    const type = CALLOUT_TYPES.includes(c?.type) ? (c.type as BlogCalloutType) : null;
    const afterHeadingId = clean(c?.afterHeadingId, 120);
    if (!text && !title && !afterHeadingId) return; // empty row
    if (!type) { issues.push({ field: `callouts.${i}.type`, message: `Callout ${i + 1}: choose a type.` }); return; }
    if (!text) { issues.push({ field: `callouts.${i}.text`, message: `Callout ${i + 1}: enter the text.` }); return; }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(afterHeadingId)) { issues.push({ field: `callouts.${i}.afterHeadingId`, message: `Callout ${i + 1}: choose the section it follows.` }); return; }
    callouts.push({ type, ...(title ? { title } : {}), text, afterHeadingId });
  });
  if (callouts.length > 12) issues.push({ field: 'callouts', message: 'Use at most 12 callouts.' });
  if (callouts.length) out.callouts = callouts.slice(0, 12);

  return { editorial: Object.keys(out).length ? out : undefined, issues };
}
