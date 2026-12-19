// ==============================================================================
// 10Q CHALLENGE — reusable Video / Document library: admin operations
//
//   listLibrary        master records with every placement (own placement + assignments), filters
//   assignResource     one resource -> many destinations in ONE all-or-nothing operation
//   updateAssignment   reassign (move) an assignment or change its order / note
//   removeAssignment   remove ONE assignment (marked REMOVED; master record and file untouched)
//
// Destination validation reuses validateVideoHierarchy (Course Master -> Subject -> Chapter -> Topic
// containment), so a subject / chapter / topic from another course is always refused.
// ==============================================================================
import { AcademicHierarchyValidator } from '../learning/validation';
import { readVideosFromDb } from '../db/videos';
import { readDocumentsFromDb } from '../db/documents';
import { readPdfAssignments } from '../db/pdf-assignments-store';
import { readAssignments, mutateAssignments, destinationKey, LibraryKind, ResourceAssignment, PlacementLevel, levelOf } from './assignment-store';
import { primaryPlacementOf, placementKey, assignmentStillValid } from './placements';
import { allChapterPlacements, allTopicPlacements, chapterPlacementIn, topicPlacementIn, sortChaptersInContext, sortTopicsInContext } from '../academic/placements';
import { readJsonArraySafe } from '../academic/json-store';

export const MAX_DESTINATIONS = 50;
/** Bulk assignment: at most this many resources x destinations in one all-or-nothing operation. */
export const MAX_BULK_PLACEMENTS = 500;

export interface DestinationInput {
  courseId: number;
  /** Optional: subject-level placement when no chapter is given. */
  subjectId?: number | null;
  /** Optional: course- or subject-level placement when absent (Academic libraries upgrade). */
  chapterId?: number | null;
  topicId?: number | null;
  displayOrder?: number;
  note?: string;
}

type Fail = { success: false; status: number; error: string; errors?: string[] };
const fail = (error: string, status = 400, errors?: string[]): Fail => ({ success: false, status, error, ...(errors ? { errors } : {}) });

const label = (kind: LibraryKind) => (kind === 'VIDEO' ? 'Video' : 'Document');
const readResources = (kind: LibraryKind): any[] => (kind === 'VIDEO' ? (readVideosFromDb() as any[]) : (readDocumentsFromDb() as any[]));

function names() {
  const courses = new Map(AcademicHierarchyValidator.getCourses().map((c: any) => [Number(c.id), c.title]));
  const subjects = new Map(AcademicHierarchyValidator.getSubjects().map((s: any) => [Number(s.id), s.subjectName]));
  const chapters = new Map(AcademicHierarchyValidator.getChapters().map((c: any) => [Number(c.id), c]));
  const topics = new Map(AcademicHierarchyValidator.getTopics().map((t: any) => [Number(t.id), t]));
  return { courses, subjects, chapters, topics };
}

function cleanNote(v: unknown): string | undefined {
  const s = String(v ?? '').replace(/<[^>]*>/g, '').trim();
  return s ? s.slice(0, 500) : undefined;
}

interface ParsedDestination {
  courseId: number;
  subjectId: number | null;
  chapterId: number | null;
  topicId: number | null;
  displayOrder: number;
  note?: string;
  level: PlacementLevel;
}

function subjectInCourse(courseId: number, subjectId: number): boolean {
  if (readJsonArraySafe<any>('course-subjects.json').some((j) => Number(j.courseId) === courseId && Number(j.subjectId) === subjectId)) return true;
  const course: any = AcademicHierarchyValidator.getCourses().find((c: any) => Number(c.id) === courseId);
  return Boolean(course && Array.isArray(course.subjectIds) && course.subjectIds.some((x: any) => Number(x) === subjectId));
}

/**
 * Validate one destination against the COURSE STRUCTURE (placements): course; optional subject
 * assigned to the course; optional chapter placed in the course (its subject comes from that
 * placement); optional topic placed under that chapter in that course. Archived masters cannot
 * receive new placements.
 */
function parseDestination(raw: any, i: number): { ok: true; d: ParsedDestination } | { ok: false; error: string } {
  const n = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
  const courseId = n(raw?.courseId), subjectIn = n(raw?.subjectId), chapterId = n(raw?.chapterId), topicId = n(raw?.topicId);
  const where = `Destination ${i + 1}`;
  if (!(Number.isInteger(courseId) && (courseId as number) > 0)) return { ok: false, error: `${where}: select a course.` };
  for (const [k, v] of [['subject', subjectIn], ['chapter', chapterId], ['topic', topicId]] as const) {
    if (v !== null && !(Number.isInteger(v) && v > 0)) return { ok: false, error: `${where}: invalid ${k}.` };
  }
  if (topicId !== null && chapterId === null) return { ok: false, error: `${where}: select the chapter of the topic.` };
  const order = n(raw?.displayOrder);
  if (order !== null && !(Number.isInteger(order) && order >= 1 && order <= 100000)) return { ok: false, error: `${where}: display order must be a whole number from 1.` };
  const course: any = AcademicHierarchyValidator.getCourses().find((c: any) => Number(c.id) === courseId);
  if (!course) return { ok: false, error: `${where}: course #${courseId} does not exist.` };
  let subjectId: number | null = subjectIn;
  if (chapterId !== null) {
    const chp = chapterPlacementIn(courseId!, chapterId);
    if (!chp) return { ok: false, error: `${where}: chapter #${chapterId} is not part of course '${course.title}'.` };
    if (chp.chapter?.archived) return { ok: false, error: `${where}: chapter '${chp.chapter.chapterName}' is archived.` };
    if (subjectIn !== null && subjectIn !== chp.subjectId) return { ok: false, error: `${where}: the chapter is under a different subject in this course.` };
    subjectId = chp.subjectId;
    if (topicId !== null) {
      const tp = topicPlacementIn(courseId!, topicId);
      if (!tp || tp.chapterId !== chapterId) return { ok: false, error: `${where}: topic #${topicId} is not under that chapter in this course.` };
      if (tp.topic?.archived) return { ok: false, error: `${where}: topic '${tp.topic.topicName}' is archived.` };
    }
  } else if (subjectId !== null) {
    const subj: any = AcademicHierarchyValidator.getSubjects().find((x: any) => Number(x.id) === subjectId);
    if (!subj) return { ok: false, error: `${where}: subject #${subjectId} does not exist.` };
    if ((subj as any).archived) return { ok: false, error: `${where}: subject '${subj.subjectName}' is archived.` };
    if (!subjectInCourse(courseId!, subjectId)) return { ok: false, error: `${where}: subject '${subj.subjectName}' is not assigned to course '${course.title}'.` };
  }
  const d = { courseId: courseId!, subjectId, chapterId, topicId, displayOrder: order ?? 0, note: cleanNote(raw?.note) };
  return { ok: true, d: { ...d, level: levelOf(d) } };
}

// ------------------------------------------------------------------ listing
export interface PlacementView {
  key: string;
  assignmentId: number | null;
  kind: 'OWN' | 'ASSIGNMENT';
  courseId: number;
  courseTitle: string;
  subjectId: number | null;
  subjectName: string;
  chapterId: number | null;
  chapterName: string | null;
  topicId: number | null;
  topicName: string | null;
  level: PlacementLevel;
  displayOrder: number;
  note?: string;
  valid: boolean;
  createdAt?: string;
  createdBy?: string;
}

export interface LibraryFilters {
  q?: string;
  platform?: string;
  status?: string;
  courseId?: number;
  subjectId?: number;
  chapterId?: number;
  topicId?: number;
}

function placementViews(kind: LibraryKind, r: any, rows: ResourceAssignment[], N: ReturnType<typeof names>): PlacementView[] {
  const out: PlacementView[] = [];
  const own = primaryPlacementOf(kind, r);
  const view = (p: { courseId: number; subjectId: number | null; chapterId: number | null; topicId: number | null }) => {
    const ch: any = p.chapterId ? N.chapters.get(Number(p.chapterId)) : null;
    const t: any = p.topicId ? N.topics.get(Number(p.topicId)) : null;
    return {
      courseTitle: N.courses.get(Number(p.courseId)) || `Course #${p.courseId}`,
      subjectName: (p.subjectId && N.subjects.get(Number(p.subjectId))) || '—',
      chapterName: p.chapterId ? (ch ? ch.chapterName : `Chapter #${p.chapterId}`) : null,
      topicName: t ? t.topicName : p.topicId ? `Topic #${p.topicId}` : null,
      level: levelOf(p),
      valid: assignmentStillValid({ courseId: p.courseId, subjectId: p.subjectId, chapterId: p.chapterId, topicId: p.topicId }),
    };
  };
  if (own) out.push({ key: own.key, assignmentId: null, kind: 'OWN', courseId: own.courseId, subjectId: own.subjectId, chapterId: own.chapterId, topicId: own.topicId, displayOrder: own.displayOrder, ...view(own) });
  for (const a of rows) {
    if (a.status !== 'ACTIVE' || Number(a.resourceId) !== Number(r.id)) continue;
    out.push({
      key: placementKey(r.id, a.id), assignmentId: a.id, kind: 'ASSIGNMENT', courseId: a.courseId, subjectId: a.subjectId, chapterId: a.chapterId,
      topicId: a.topicId, displayOrder: a.displayOrder, ...(a.note ? { note: a.note } : {}), createdAt: a.createdAt, createdBy: a.createdBy, ...view(a),
    });
  }
  return out;
}

export function listLibrary(kind: LibraryKind, f: LibraryFilters = {}) {
  const N = names();
  const rows = readAssignments(kind);
  const attachments = kind === 'DOCUMENT' ? readPdfAssignments() : [];
  const q = String(f.q || '').trim().toLowerCase();
  const items = readResources(kind).map((r) => {
    const placements = placementViews(kind, r, rows, N);
    const base = {
      id: Number(r.id),
      title: r.title,
      description: r.description || '',
      status: r.status || 'Published',
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      createdBy: r.createdBy || null,
      updatedBy: r.updatedBy || null,
      placements,
      assignmentCount: placements.length,
      courseIds: [...new Set(placements.map((p) => p.courseId))],
    };
    if (kind === 'VIDEO') {
      return {
        ...base,
        provider: String(r.provider || 'VIMEO').toUpperCase(),
        vimeoVideoId: r.vimeoVideoId || r.providerVideoId || '',
        sourceUrl: r.sourceUrl || r.videoUrl || '',
        vimeoHash: r.vimeoHash || null,
        thumbnailUrl: r.thumbnailUrl || null,
        durationMinutes: Number(r.durationMinutes || 0),
        isFreePreview: Boolean(r.isFreePreview),
      };
    }
    const att = attachments.filter((a) => Number(a.documentId) === Number(r.id));
    return {
      ...base,
      fileType: r.fileType || 'PDF',
      originalFilename: r.originalFilename || null,
      fileSizeBytes: r.fileSizeBytes || null,
      sizeBytes: r.sizeBytes || null,
      pageCount: r.pageCount || null,
      libraryOnly: Boolean(r.libraryOnly),
      allowDownload: r.allowDownload !== false,
      attachedToVideos: att.filter((a) => a.targetType === 'VIDEO').length,
      attachedToTestSeries: att.filter((a) => a.targetType === 'TEST_SERIES').length,
      replacements: Array.isArray(r.fileHistory) ? r.fileHistory.length : 0,
    };
  });
  const match = (it: any) => {
    if (q && !(`${it.title} ${it.description} ${it.vimeoVideoId || ''} ${it.originalFilename || ''} ${it.id}`.toLowerCase().includes(q))) return false;
    if (f.platform && kind === 'VIDEO' && it.provider !== String(f.platform).toUpperCase()) return false;
    if (f.status && it.status !== f.status) return false;
    const ps: PlacementView[] = it.placements;
    if (f.courseId && !ps.some((p) => p.courseId === Number(f.courseId))) return false;
    if (f.subjectId && !ps.some((p) => p.subjectId === Number(f.subjectId))) return false;
    if (f.chapterId && !ps.some((p) => p.chapterId === Number(f.chapterId))) return false;
    if (f.topicId && !ps.some((p) => p.topicId === Number(f.topicId))) return false;
    return true;
  };
  return items.filter(match).sort((a, b) => b.id - a.id);
}

/**
 * Course / subject / chapter / topic options for the destination pickers, from the COURSE STRUCTURE:
 * one chapter entry per placement (a reused chapter appears under every course it is placed in) and
 * one topic entry per topic placement. courseSubjects lists the subjects assigned to each course.
 */
export function hierarchyOptions() {
  const chapters = allChapterPlacements();
  return {
    courses: AcademicHierarchyValidator.getCourses().map((c: any) => ({ id: Number(c.id), title: c.title, isActive: c.isActive !== false })),
    subjects: AcademicHierarchyValidator.getSubjects().map((s: any) => ({ id: Number(s.id), name: s.subjectName, archived: Boolean((s as any).archived) })),
    courseSubjects: readJsonArraySafe<any>('course-subjects.json').map((j) => ({ courseId: Number(j.courseId), subjectId: Number(j.subjectId), displayOrder: Number(j.displayOrder || 0) })),
    chapters: sortChaptersInContext(chapters).map((p) => ({ id: p.chapterId, name: p.chapter.chapterName, courseId: p.courseId, subjectId: p.subjectId, displayOrder: p.displayOrder, archived: Boolean(p.chapter.archived) })),
    topics: sortTopicsInContext(allTopicPlacements(undefined, undefined, chapters))
      .filter((p) => p.topic.isActive === undefined || p.topic.isActive === true)
      .map((p) => ({ id: p.topicId, name: p.topic.topicName, chapterId: p.chapterId, courseId: p.courseId, displayOrder: p.displayOrder, archived: Boolean(p.topic.archived) })),
  };
}

// ------------------------------------------------------------------ assign
export interface AssignOutcome {
  success: true;
  created: ResourceAssignment[];
  reactivated: ResourceAssignment[];
}

export async function assignResource(kind: LibraryKind, resourceId: unknown, destinations: unknown, actor: string): Promise<AssignOutcome | Fail> {
  return assignResources(kind, [resourceId], destinations, actor);
}

const sameAsOwn = (own: ReturnType<typeof primaryPlacementOf>, d: ParsedDestination) =>
  Boolean(own && d.chapterId !== null && own.courseId === d.courseId && own.chapterId === d.chapterId && (own.topicId || 0) === (d.topicId || 0));

/**
 * Bulk assignment: every resource in `resourceIds` is placed in every destination, in ONE
 * all-or-nothing operation (any invalid or duplicate placement refuses the whole request).
 * Without an explicit order a new placement is appended at the end of its context.
 */
export async function assignResources(kind: LibraryKind, resourceIds: unknown, destinations: unknown, actor: string): Promise<AssignOutcome | Fail> {
  if (!Array.isArray(resourceIds) || resourceIds.length === 0) return fail(`Select at least one ${label(kind).toLowerCase()}.`);
  const ids = [...new Set(resourceIds.map((x) => Number(x)))];
  if (ids.some((id) => !(Number.isInteger(id) && id > 0))) return fail(`${label(kind)} id is invalid.`);
  const all = readResources(kind);
  const resources: any[] = [];
  for (const id of ids) {
    const r = all.find((x) => Number(x.id) === id);
    if (!r) return fail(`${label(kind)} #${id} does not exist.`, 404);
    if (r.status === 'Archived') return fail(`${label(kind)} #${id} is archived; restore it before assigning it.`, 409);
    resources.push(r);
  }
  if (!Array.isArray(destinations) || destinations.length === 0) return fail('Select at least one destination.');
  if (destinations.length > MAX_DESTINATIONS) return fail(`At most ${MAX_DESTINATIONS} destinations per operation.`);
  if (ids.length * destinations.length > MAX_BULK_PLACEMENTS) return fail(`At most ${MAX_BULK_PLACEMENTS} placements per operation.`);
  const errors: string[] = [];
  const parsed: ParsedDestination[] = [];
  destinations.forEach((raw, i) => {
    const p = parseDestination(raw, i);
    if (!p.ok) errors.push(p.error);
    else parsed.push(p.d);
  });
  if (errors.length) return fail(errors[0], 400, errors);
  const seen = new Set<string>();
  for (const r of resources) {
    const own = primaryPlacementOf(kind, r);
    parsed.forEach((d, i) => {
      const k = destinationKey({ resourceId: Number(r.id), ...d });
      if (seen.has(k)) errors.push(`Destination ${i + 1}: selected twice in this operation.`);
      seen.add(k);
      if (sameAsOwn(own, d)) errors.push(`${label(kind)} #${r.id}, destination ${i + 1}: this is already its own placement.`);
    });
  }
  if (errors.length) return fail(errors[0], 400, [...new Set(errors)]);
  return mutateAssignments(kind, (rows) => {
    const dupErrors: string[] = [];
    const now = new Date().toISOString();
    const created: ResourceAssignment[] = [];
    const reactivated: ResourceAssignment[] = [];
    let nextId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
    // Next free order per context (course + level target), counting active rows and own placements.
    const ctxKey = (d: { courseId: number; subjectId: number | null; chapterId: number | null; topicId: number | null }) =>
      `${d.courseId}|${levelOf(d)}|${d.topicId || d.chapterId || d.subjectId || 0}`;
    const maxOrder = new Map<string, number>();
    for (const r of rows) if (r.status === 'ACTIVE') maxOrder.set(ctxKey(r), Math.max(maxOrder.get(ctxKey(r)) || 0, Number(r.displayOrder) || 0));
    for (const res of all) {
      const own = primaryPlacementOf(kind, res);
      if (own) maxOrder.set(ctxKey(own), Math.max(maxOrder.get(ctxKey(own)) || 0, Number(own.displayOrder) || 0));
    }
    const orderFor = (d: ParsedDestination) => {
      if (d.displayOrder > 0) return d.displayOrder;
      const k = ctxKey(d);
      const v = (maxOrder.get(k) || 0) + 1;
      maxOrder.set(k, v);
      return v;
    };
    for (const r of resources) {
      parsed.forEach((d, i) => {
        const k = destinationKey({ resourceId: Number(r.id), ...d });
        const existing = rows.find((x) => destinationKey(x) === k);
        if (existing && existing.status === 'ACTIVE') {
          dupErrors.push(`${label(kind)} #${r.id}, destination ${i + 1}: already assigned (assignment #${existing.id}).`);
          return;
        }
        const displayOrder = orderFor(d);
        if (existing) {
          Object.assign(existing, { status: 'ACTIVE', subjectId: d.subjectId, displayOrder, note: d.note, updatedAt: now, updatedBy: actor });
          delete existing.removedAt;
          delete existing.removedBy;
          if (!d.note) delete existing.note;
          reactivated.push({ ...existing });
          return;
        }
        const row: ResourceAssignment = {
          id: nextId++, resourceId: Number(r.id), courseId: d.courseId, subjectId: d.subjectId, chapterId: d.chapterId, topicId: d.topicId,
          displayOrder, ...(d.note ? { note: d.note } : {}), status: 'ACTIVE', createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor,
        };
        rows.push(row);
        created.push(row);
      });
    }
    if (dupErrors.length) return { rows: null, result: fail(dupErrors[0], 409, dupErrors) as AssignOutcome | Fail };
    return { rows, result: { success: true as const, created, reactivated } };
  });
}

// ------------------------------------------------------------------ reassign / order
export async function updateAssignment(kind: LibraryKind, assignmentId: unknown, patch: any, actor: string): Promise<{ success: true; assignment: ResourceAssignment; before: ResourceAssignment } | Fail> {
  const aid = Number(assignmentId);
  if (!(Number.isInteger(aid) && aid > 0)) return fail('Assignment id is invalid.');
  const current = readAssignments(kind).find((r) => Number(r.id) === aid);
  if (!current || current.status !== 'ACTIVE') return fail(`Assignment #${aid} does not exist or was removed.`, 404);
  const merged = {
    courseId: patch?.courseId ?? current.courseId,
    // Explicit null moves a placement up a level (e.g. chapter -> subject level).
    subjectId: patch && 'subjectId' in patch ? patch.subjectId : current.subjectId,
    chapterId: patch && 'chapterId' in patch ? patch.chapterId : current.chapterId,
    topicId: patch && 'topicId' in patch ? patch.topicId : current.topicId,
    displayOrder: patch?.displayOrder ?? current.displayOrder,
    note: patch && 'note' in patch ? patch.note : current.note,
  };
  const p = parseDestination(merged, 0);
  if (!p.ok) return fail(p.error.replace(/^Destination 1: /, ''));
  if (!p.d.displayOrder) p.d.displayOrder = Number(current.displayOrder) || 1;
  const resource = readResources(kind).find((r) => Number(r.id) === Number(current.resourceId));
  const own = primaryPlacementOf(kind, resource);
  if (sameAsOwn(own, p.d)) {
    return fail(`That destination is already the ${label(kind).toLowerCase()}'s own placement.`, 409);
  }
  return mutateAssignments(kind, (rows) => {
    const row = rows.find((r) => Number(r.id) === aid);
    if (!row || row.status !== 'ACTIVE') return { rows: null, result: fail(`Assignment #${aid} does not exist or was removed.`, 404) as any };
    const before = { ...row };
    const k = destinationKey({ resourceId: row.resourceId, ...p.d });
    const clash = rows.find((r) => r.id !== row.id && destinationKey(r) === k);
    if (clash) {
      return { rows: null, result: fail(clash.status === 'ACTIVE' ? `Already assigned there (assignment #${clash.id}).` : `A removed assignment #${clash.id} exists for that destination; assign it again from the library instead.`, 409) as any };
    }
    Object.assign(row, { courseId: p.d.courseId, subjectId: p.d.subjectId, chapterId: p.d.chapterId, topicId: p.d.topicId, displayOrder: p.d.displayOrder, updatedAt: new Date().toISOString(), updatedBy: actor });
    if (p.d.note) row.note = p.d.note; else delete row.note;
    return { rows, result: { success: true as const, assignment: { ...row }, before } };
  });
}

// ------------------------------------------------------------------ remove
export async function removeAssignment(kind: LibraryKind, assignmentId: unknown, actor: string): Promise<{ success: true; assignment: ResourceAssignment } | Fail> {
  const aid = Number(assignmentId);
  if (!(Number.isInteger(aid) && aid > 0)) return fail('Assignment id is invalid.');
  return mutateAssignments(kind, (rows) => {
    const row = rows.find((r) => Number(r.id) === aid);
    if (!row || row.status !== 'ACTIVE') return { rows: null, result: fail(`Assignment #${aid} does not exist or was already removed.`, 404) as any };
    const now = new Date().toISOString();
    Object.assign(row, { status: 'REMOVED', removedAt: now, removedBy: actor, updatedAt: now, updatedBy: actor });
    return { rows, result: { success: true as const, assignment: { ...row } } };
  });
}

/** Rows (active or removed) that reference a resource: a resource with history is archived, never deleted. */
export function assignmentHistoryCount(kind: LibraryKind, resourceId: number): { active: number; removed: number } {
  let rows: ResourceAssignment[] = [];
  try { rows = readAssignments(kind); } catch { return { active: 1, removed: 0 }; } // unreadable store: refuse deletion
  const mine = rows.filter((r) => Number(r.resourceId) === Number(resourceId));
  return { active: mine.filter((r) => r.status === 'ACTIVE').length, removed: mine.filter((r) => r.status === 'REMOVED').length };
}
