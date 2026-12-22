// ==============================================================================
// 10Q CHALLENGE — strict input for PUT /api/admin/test-series/{id} (series details).
//
// updateTestSeries() merges what it is given into the stored record, so the API must never pass the
// raw request body. Only the fields the series editors send are accepted, each with a type and range
// check; anything else is refused with 400 (nothing is written). Fields owned by other workflows are
// named in the error so the administrator knows where they are changed:
//   * questions               → Question Management / test builder (question.testSeriesId, sections)
//   * independent sale window → Sales & access (PUT /api/admin/ts/series/{id}/selling)
//   * versions, audit fields  → maintained by the server only
// Deeper business rules (course validity, selling rules, thumbnail format, publish preconditions)
// stay in updateTestSeries().
// ==============================================================================

export const SERIES_UPDATE_FIELDS = [
  'title', 'description', 'examTag', 'targetYear', 'durationMinutes', 'totalQuestions', 'totalMarks',
  'price', 'isFree', 'courseId', 'showOnPublicSite', 'featured', 'status', 'instructions', 'thumbnailUrl',
] as const;
export type SeriesUpdateField = (typeof SERIES_UPDATE_FIELDS)[number];

const OWNED_ELSEWHERE: Record<string, string> = {
  questionIds: 'Questions are added to or moved between test series from Question Management (each question selects its test series).',
  independentSale: 'The independent-sale window is changed under Sales & access.',
  bundles: 'Course access is changed under Sales & access.',
  sections: 'Sections belong to individual tests: edit them in the test builder.',
  markingScheme: 'Marking is set by the exam configuration and the test builder.',
};

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
type Out = { ok: true; value: Partial<Record<SeriesUpdateField, unknown>> } | { ok: false; error: string; fields?: string[] };
const bad = (error: string, fields?: string[]): Out => ({ ok: false, error, ...(fields ? { fields } : {}) });

const text = (v: unknown, min: number, max: number, multiline: boolean) => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (t.length < min || t.length > max) return null;
  if (!multiline && /[\r\n]/.test(t)) return null;
  if (CONTROL.test(t)) return null;
  return t;
};
const int = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null);
const numIn = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);

/** Validate a series update body. Returns only allowlisted, type-checked fields. */
export function parseSeriesUpdate(body: unknown): Out {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('The request body must be a JSON object.');
  const keys = Object.keys(body as object);
  if (!keys.length) return bad('Nothing to update.');
  for (const k of keys) if (OWNED_ELSEWHERE[k]) return bad(OWNED_ELSEWHERE[k], [k]);
  const unknown = keys.filter((k) => !(SERIES_UPDATE_FIELDS as readonly string[]).includes(k));
  if (unknown.length) return bad(`Unknown or read-only field(s): ${unknown.slice(0, 10).join(', ')}. Nothing was changed.`, unknown);

  const b = body as Record<string, unknown>;
  const v: Partial<Record<SeriesUpdateField, unknown>> = {};
  const fail = (f: SeriesUpdateField, why: string) => bad(`${f}: ${why}`, [f]);

  if ('title' in b) { const t = text(b.title, 1, 200, false); if (t === null) return fail('title', 'must be 1–200 characters on one line.'); v.title = t; }
  if ('description' in b) { const t = typeof b.description === 'string' ? text(b.description, 0, 5000, true) : null; if (t === null) return fail('description', 'must be text of at most 5000 characters.'); v.description = t; }
  if ('examTag' in b) { const t = text(b.examTag, 1, 60, false); if (t === null) return fail('examTag', 'must be 1–60 characters.'); v.examTag = t; }
  if ('targetYear' in b) { const n = int(b.targetYear, 2000, 2100); if (n === null) return fail('targetYear', 'must be a year between 2000 and 2100.'); v.targetYear = n; }
  if ('durationMinutes' in b) { const n = int(b.durationMinutes, 1, 600); if (n === null) return fail('durationMinutes', 'must be a whole number of minutes, 1–600.'); v.durationMinutes = n; }
  if ('totalQuestions' in b) { const n = int(b.totalQuestions, 0, 10000); if (n === null) return fail('totalQuestions', 'must be a whole number, 0–10000.'); v.totalQuestions = n; }
  if ('totalMarks' in b) { const n = numIn(b.totalMarks, 0, 100000); if (n === null) return fail('totalMarks', 'must be a number, 0–100000.'); v.totalMarks = n; }
  if ('price' in b) { const n = numIn(b.price, 0, 1_000_000); if (n === null) return fail('price', 'must be a number between 0 and 10,00,000.'); v.price = n; }
  for (const f of ['isFree', 'showOnPublicSite', 'featured'] as const) if (f in b) { if (typeof b[f] !== 'boolean') return fail(f, 'must be true or false.'); v[f] = b[f]; }
  if ('courseId' in b) {
    const c = b.courseId;
    if (c === null || c === '') v.courseId = null;
    else { const n = typeof c === 'string' && /^\d{1,9}$/.test(c) ? Number(c) : c; const i = int(n, 0, 999_999_999); if (i === null) return fail('courseId', 'must be a course number or empty.'); v.courseId = i === 0 ? null : i; }
  }
  if ('status' in b) { if (!['Draft', 'Published', 'Archived'].includes(b.status as string)) return fail('status', 'must be Draft, Published or Archived.'); v.status = b.status; }
  if ('instructions' in b) {
    const ins = b.instructions;
    if (typeof ins === 'string') { const t = text(ins, 0, 10000, true); if (t === null) return fail('instructions', 'must be at most 10000 characters.'); v.instructions = t; }
    else if (Array.isArray(ins) && ins.length <= 100 && ins.every((x) => typeof x === 'string' && x.length <= 1000 && !CONTROL.test(x))) v.instructions = ins.map((x) => (x as string).trim()).filter(Boolean);
    else return fail('instructions', 'must be text or a list of up to 100 lines of at most 1000 characters.');
  }
  if ('thumbnailUrl' in b) { if (b.thumbnailUrl !== null && typeof b.thumbnailUrl !== 'string') return fail('thumbnailUrl', 'must be an image path, a https link or empty.'); v.thumbnailUrl = b.thumbnailUrl; }
  return { ok: true, value: v };
}
