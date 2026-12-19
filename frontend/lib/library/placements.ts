// ==============================================================================
// 10Q CHALLENGE — reusable library: placements of a Video / Document Master record in courses
//
// A placement is one place where students meet a resource inside ONE course:
//   * the PRIMARY placement: the record's own course / chapter / topic fields (every existing record;
//     meaning unchanged, bound through the Chapter Master id exactly as before), key "<id>";
//   * an ASSIGNMENT placement from video-/document-assignments.json, key "<id>@a<assignmentId>".
//
// Access is always decided per placement: the placement must belong to the course the student is
// enrolled in (checked server-side on every request), so a video shared by JEE and BITSAT is only
// reachable through the course the student is entitled to.
//
// Progress is scoped per placement: the primary placement keeps the historical identifiers
// ("<id>", Vimeo id, provider id) so no existing progress changes meaning; an assignment placement
// uses its own key, so the same video in two courses / topics never shares progress.
// ==============================================================================
import { AcademicHierarchyValidator } from '../learning/validation';
import { readVideosFromDb, VideoRecord } from '../db/videos';
import { readDocumentsFromDb, DocumentRecord } from '../db/documents';
import { activeAssignments, LibraryKind, ResourceAssignment, PlacementLevel, levelOf } from './assignment-store';
import { chapterPlacementIn, topicPlacementIn } from '../academic/placements';
import { readJsonArraySafe } from '../academic/json-store';

export interface Placement<R = any> {
  key: string;
  kind: LibraryKind;
  resource: R;
  assignmentId: number | null;
  courseId: number;
  subjectId: number | null;
  /** null for a course- or subject-level placement. */
  chapterId: number | null;
  topicId: number | null;
  level: PlacementLevel;
  displayOrder: number;
  note?: string;
}

const KEY_RE = /^(\d{1,9})(?:@a(\d{1,9}))?$/;

export function placementKey(resourceId: number, assignmentId?: number | null): string {
  return assignmentId ? `${Number(resourceId)}@a${Number(assignmentId)}` : String(Number(resourceId));
}

export function parsePlacementKey(raw: unknown): { resourceId: number; assignmentId: number | null } | null {
  const m = String(raw ?? '').trim().match(KEY_RE);
  if (!m) return null;
  const resourceId = Number(m[1]);
  const assignmentId = m[2] ? Number(m[2]) : null;
  if (!(resourceId > 0) || (assignmentId !== null && !(assignmentId > 0))) return null;
  return { resourceId, assignmentId };
}

function chapterOf(item: { chapterId?: unknown; chapter?: unknown }) {
  return AcademicHierarchyValidator.resolveContentChapter(item);
}

/** The record's own placement (same binding rules as lib/learning/content-binding), or null. */
export function primaryPlacementOf(kind: LibraryKind, r: any): Omit<Placement, 'resource' | 'kind'> | null {
  if (!r) return null;
  if (kind === 'DOCUMENT' && r.libraryOnly) return null;
  const ch: any = chapterOf(r);
  if (!ch) return null;
  const own = Number(r.courseId);
  if (Number.isInteger(own) && own > 0 && own !== Number(ch.courseId)) return null;
  return {
    key: placementKey(r.id),
    assignmentId: null,
    courseId: Number(ch.courseId),
    subjectId: Number(ch.subjectId) || null,
    chapterId: Number(ch.id),
    topicId: Number(r.topicId) > 0 ? Number(r.topicId) : null,
    level: Number(r.topicId) > 0 ? 'TOPIC' : 'CHAPTER',
    displayOrder: Number(r.displayOrder || 1),
  };
}

/**
 * True when an assignment still matches the course structure (a chapter / topic may have been
 * removed from the course since): the chapter must be placed in the course, the topic placed under
 * that chapter in that course, a subject-level destination's subject assigned to the course.
 */
export function assignmentStillValid(a: Pick<ResourceAssignment, 'courseId' | 'subjectId' | 'chapterId' | 'topicId'>): boolean {
  const courseId = Number(a.courseId);
  if (!AcademicHierarchyValidator.getCourses().some((c: any) => Number(c.id) === courseId)) return false;
  if (!(Number(a.chapterId) > 0)) {
    if (!(Number(a.subjectId) > 0)) return true; // course level
    const joins = readJsonArraySafe<any>('course-subjects.json');
    if (joins.some((j) => Number(j.courseId) === courseId && Number(j.subjectId) === Number(a.subjectId))) return true;
    const course: any = AcademicHierarchyValidator.getCourses().find((c: any) => Number(c.id) === courseId);
    return Boolean(course && Array.isArray(course.subjectIds) && course.subjectIds.some((s: any) => Number(s) === Number(a.subjectId)));
  }
  if (!chapterPlacementIn(courseId, Number(a.chapterId))) return false;
  if (a.topicId) {
    const t = topicPlacementIn(courseId, Number(a.topicId));
    if (!t || t.chapterId !== Number(a.chapterId)) return false;
  }
  return true;
}

function assignmentPlacement(kind: LibraryKind, resource: any, a: ResourceAssignment): Placement {
  return {
    key: placementKey(resource.id, a.id),
    kind,
    resource,
    assignmentId: a.id,
    courseId: Number(a.courseId),
    subjectId: Number(a.subjectId) || null,
    chapterId: Number(a.chapterId) > 0 ? Number(a.chapterId) : null,
    topicId: a.topicId ? Number(a.topicId) : null,
    level: levelOf(a),
    displayOrder: Number(a.displayOrder || 1),
    ...(a.note ? { note: a.note } : {}),
  };
}

function readResources(kind: LibraryKind): any[] {
  return kind === 'VIDEO' ? (readVideosFromDb() as any[]) : (readDocumentsFromDb() as any[]);
}

const isPublished = (r: any) => !r?.status || r.status === 'Published';

/**
 * Every published placement of `kind` in a course: primary placements first-class, then assignment
 * placements. Ordered by display order within the caller's grouping.
 */
export function placementsForCourse(kind: LibraryKind, courseId: number, opts: { includeUnpublished?: boolean } = {}): Placement[] {
  const cid = Number(courseId);
  const resources = opts.includeUnpublished ? readResources(kind) : readResources(kind).filter(isPublished);
  const byId = new Map(resources.map((r) => [Number(r.id), r]));
  const out: Placement[] = [];
  for (const r of resources) {
    const p = primaryPlacementOf(kind, r);
    if (p && p.courseId === cid) out.push({ ...p, kind, resource: r });
  }
  for (const a of activeAssignments(kind)) {
    if (Number(a.courseId) !== cid) continue;
    const r = byId.get(Number(a.resourceId));
    if (!r || !assignmentStillValid(a)) continue;
    out.push(assignmentPlacement(kind, r, a));
  }
  return out;
}

export type PlacementResolution<R = any> =
  | { ok: true; placement: Placement<R> }
  | { ok: false; status: 404 | 403; code: 'CONTENT_NOT_FOUND' | 'CONTENT_NOT_IN_COURSE'; error: string };

/**
 * Resolve a student-supplied key for a course. The resource must be published and the placement
 * must belong to `courseId`; anything else is refused (no cross-course reuse of ids).
 */
export function resolvePlacement(kind: LibraryKind, rawKey: unknown, courseId: number): PlacementResolution {
  const label = kind === 'VIDEO' ? 'Video' : 'Document';
  const parsed = parsePlacementKey(rawKey);
  if (!parsed) return { ok: false, status: 404, code: 'CONTENT_NOT_FOUND', error: `${label} not found or unavailable.` };
  const resource = readResources(kind).find((r) => Number(r.id) === parsed.resourceId);
  if (!resource || !isPublished(resource)) {
    return { ok: false, status: 404, code: 'CONTENT_NOT_FOUND', error: `${label} #${parsed.resourceId} not found or unavailable.` };
  }
  if (parsed.assignmentId === null) {
    const p = primaryPlacementOf(kind, resource);
    if (!p || p.courseId !== Number(courseId)) {
      return { ok: false, status: 403, code: 'CONTENT_NOT_IN_COURSE', error: `This content does not belong to Course #${courseId}.` };
    }
    return { ok: true, placement: { ...p, kind, resource } };
  }
  const a = activeAssignments(kind).find((x) => Number(x.id) === parsed.assignmentId);
  if (!a || Number(a.resourceId) !== parsed.resourceId || Number(a.courseId) !== Number(courseId) || !assignmentStillValid(a)) {
    return { ok: false, status: 403, code: 'CONTENT_NOT_IN_COURSE', error: `This content does not belong to Course #${courseId}.` };
  }
  return { ok: true, placement: assignmentPlacement(kind, resource, a) };
}

/** Identifiers under which progress for this placement is stored (see header). */
export function placementProgressIdentifiers(p: Placement): string[] {
  if (p.assignmentId) return [p.key];
  const r = p.resource || {};
  if (p.kind === 'VIDEO') return [...new Set([String(r.id), r.vimeoVideoId, r.providerVideoId].filter(Boolean).map(String))];
  return [...new Set([String(r.id), r.fileUrl].filter(Boolean).map(String))];
}

export type { VideoRecord, DocumentRecord };
