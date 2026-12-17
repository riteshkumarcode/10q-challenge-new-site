// ==============================================================================
// 10Q CHALLENGE — content -> course binding and server-side completion rules
// (Student LMS completion: R8 / R10)
//
// Binding (videos and documents): an item with a Chapter Master id is bound ONLY by that id; the
// legacy chapter-NAME match applies only to items without an id and only when the name is unique
// across all chapters. An explicit courseId on the item must agree.
//
// Video completion is decided by the server, not asserted by the browser:
//   * the server must have observed the start (the playback-config route records IN_PROGRESS);
//   * at least MIN_WATCH_FRACTION of the video's duration (Video Master durationMinutes) must have
//     elapsed since that server-observed start (minimum MIN_WATCH_SECONDS when no duration is set).
// Limitation (documented): elapsed wall time is not watch time; exact watched-segment tracking and
// resume position need the draft learning migration (heartbeat events / position columns).
// ==============================================================================
import { AcademicHierarchyValidator } from './validation';
import { readVideosFromDb } from '../db/videos';
import { getDocumentById } from '../db/documents';
import { parsePlacementKey, resolvePlacement } from '../library/placements';

export const MIN_WATCH_FRACTION = 0.8;
export const MIN_WATCH_SECONDS = 30;

export function resolveChapter(item: { chapterId?: unknown; chapter?: unknown }): any | null {
  return AcademicHierarchyValidator.resolveContentChapter(item);
}

/** The course an item belongs to, or null when the binding is missing / ambiguous / conflicting. */
export function resolveContentCourseId(item: any): number | null {
  const ch = resolveChapter(item);
  if (!ch) return null;
  const chCourse = Number(ch.courseId);
  const own = Number(item?.courseId);
  if (Number.isInteger(own) && own > 0 && own !== chCourse) return null;
  return chCourse;
}

/** Video by Video Master id (preferred) or by its provider id (legacy progress identifiers). */
export function findVideo(identifier: string | number): any | null {
  const s = String(identifier).trim();
  const all = readVideosFromDb() as any[];
  return all.find((v) => String(v.id) === s) || all.find((v) => String(v.vimeoVideoId || '') === s || String(v.providerVideoId || '') === s) || null;
}

/** Every identifier under which progress for this video may be stored. */
export function videoProgressIdentifiers(video: any): string[] {
  // Assignment placement (reusable library): its own key only, so progress never merges across courses.
  if (video && video.__progressKey) return [String(video.__progressKey)];
  return [...new Set([String(video.id), video.vimeoVideoId, video.providerVideoId].filter(Boolean).map(String))];
}

export type BindingCheck =
  | { ok: true; item: any; durationSeconds: number }
  | { ok: false; status: number; code: 'CONTENT_NOT_FOUND' | 'CONTENT_NOT_IN_COURSE'; error: string };

export function checkContentInCourse(contentType: 'VIDEO' | 'PDF', identifier: string, courseId: number): BindingCheck {
  const key = parsePlacementKey(identifier);
  if (key && key.assignmentId) {
    const r = resolvePlacement(contentType === 'VIDEO' ? 'VIDEO' : 'DOCUMENT', identifier, Number(courseId));
    if (!r.ok) return { ok: false, status: r.status, code: r.code, error: r.error };
    const res = r.placement.resource;
    const minutes = Number(res.durationMinutes || 0);
    return { ok: true, item: { ...res, __progressKey: r.placement.key }, durationSeconds: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : 0 };
  }
  const item = contentType === 'VIDEO' ? findVideo(identifier) : getDocumentById(Number(identifier));
  if (!item || (item.status && item.status !== 'Published')) {
    return { ok: false, status: 404, code: 'CONTENT_NOT_FOUND', error: `${contentType === 'VIDEO' ? 'Video' : 'Document'} #${identifier} not found or unavailable.` };
  }
  if (resolveContentCourseId(item) !== Number(courseId)) {
    return { ok: false, status: 403, code: 'CONTENT_NOT_IN_COURSE', error: `This content does not belong to Course #${courseId}.` };
  }
  const minutes = Number(item.durationMinutes || 0);
  return { ok: true, item, durationSeconds: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : 0 };
}

/** Seconds that must have elapsed since the server-observed start before a video can complete. */
export function requiredWatchSeconds(durationSeconds: number): number {
  return Math.max(MIN_WATCH_SECONDS, Math.ceil(durationSeconds * MIN_WATCH_FRACTION));
}
