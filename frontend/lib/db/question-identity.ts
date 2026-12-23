// ==============================================================================
// 10Q CHALLENGE — question identity for duplicate detection (one rule, used by the Excel import
// preview and by the question-bank writer's backstop check).
//
// Two questions are duplicates when they are in the SAME test series and have the same subject,
// type, normalised text, image(s) and option set. Questions of different series are independent
// (each series is authored on its own), so the same text may exist in several series.
// ==============================================================================

/** Text used for duplicate detection: tags removed, entities decoded, Unicode / whitespace / case folded. */
export const normText = (html: unknown) => String(html ?? '').normalize('NFKC').replace(/<img\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim().toLowerCase();

const imagesOf = (html: unknown) => [...String(html ?? '').matchAll(/<img\b[^>]*?\bsrc\s*=\s*"([^"]*)"/gi)].map((m) => m[1].replace(/&amp;/g, '&').trim()).sort();

/** Structural identity of a question inside one series: subject, type, text, image(s) and the option set (order-free). */
export function duplicateKey(subjectId: number, type: string, contentHtml: unknown, options: unknown[] | null): string {
  const opts = type !== 'numerical' && options && options.some((o) => String(o ?? '').trim()) ? options.map(normText).sort().join('\u0002') : '';
  return [Number(subjectId), type, normText(contentHtml), imagesOf(contentHtml).join(' '), opts].join('\u0001');
}

/** duplicateKey scoped to a test series ('none' for a question that belongs to no series). */
export function seriesDuplicateKey(q: { testSeriesId?: unknown; subjectId: unknown; questionType: string; questionContent: unknown; optionA?: unknown; optionB?: unknown; optionC?: unknown; optionD?: unknown }): string {
  const sid = Number(q.testSeriesId) > 0 ? String(Number(q.testSeriesId)) : 'none';
  return `${sid}\u0003${duplicateKey(Number(q.subjectId), q.questionType, q.questionContent, [q.optionA, q.optionB, q.optionC, q.optionD])}`;
}

/** Label of a question's chapter: its name, `Chapter #id` for a missing record, or the subject-level label. */
export const NO_CHAPTER_LABEL = 'No chapter (subject level)';
export function chapterLabel(chapterId: unknown, name?: string | null): string {
  if (name) return name;
  return Number(chapterId) > 0 ? `Chapter #${chapterId}` : NO_CHAPTER_LABEL;
}
