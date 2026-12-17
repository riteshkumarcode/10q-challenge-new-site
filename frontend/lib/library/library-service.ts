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
import { readVideosFromDb, validateVideoHierarchy } from '../db/videos';
import { readDocumentsFromDb } from '../db/documents';
import { readPdfAssignments } from '../db/pdf-assignments-store';
import { readAssignments, mutateAssignments, destinationKey, LibraryKind, ResourceAssignment } from './assignment-store';
import { primaryPlacementOf, placementKey } from './placements';

export const MAX_DESTINATIONS = 50;

export interface DestinationInput {
  courseId: number;
  subjectId: number;
  chapterId: number;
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

function parseDestination(raw: any, i: number): { ok: true; d: Required<Omit<DestinationInput, 'note'>> & { note?: string } } | { ok: false; error: string } {
  const n = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
  const courseId = n(raw?.courseId), subjectId = n(raw?.subjectId), chapterId = n(raw?.chapterId), topicId = n(raw?.topicId);
  const where = `Destination ${i + 1}`;
  for (const [k, v] of [['course', courseId], ['subject', subjectId], ['chapter', chapterId]] as const) {
    if (!(Number.isInteger(v) && (v as number) > 0)) return { ok: false, error: `${where}: select a ${k}.` };
  }
  if (topicId !== null && !(Number.isInteger(topicId) && topicId > 0)) return { ok: false, error: `${where}: invalid topic.` };
  const order = n(raw?.displayOrder);
  if (order !== null && !(Number.isInteger(order) && order >= 1 && order <= 100000)) return { ok: false, error: `${where}: display order must be a whole number from 1.` };
  const h = validateVideoHierarchy({ courseId: courseId!, subjectId: subjectId!, chapterId: chapterId!, topicId: topicId || undefined });
  if (!h.valid) return { ok: false, error: `${where}: ${h.error}` };
  return { ok: true, d: { courseId: courseId!, subjectId: subjectId!, chapterId: chapterId!, topicId: topicId, displayOrder: order ?? 1, note: cleanNote(raw?.note) } };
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
  chapterId: number;
  chapterName: string;
  topicId: number | null;
  topicName: string | null;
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
  const view = (p: { courseId: number; subjectId: number | null; chapterId: number; topicId: number | null }) => {
    const ch: any = N.chapters.get(Number(p.chapterId));
    const t: any = p.topicId ? N.topics.get(Number(p.topicId)) : null;
    return {
      courseTitle: N.courses.get(Number(p.courseId)) || `Course #${p.courseId}`,
      subjectName: (p.subjectId && N.subjects.get(Number(p.subjectId))) || '—',
      chapterName: ch ? ch.chapterName : `Chapter #${p.chapterId}`,
      topicName: t ? t.topicName : p.topicId ? `Topic #${p.topicId}` : null,
      valid: Boolean(ch && Number(ch.courseId) === Number(p.courseId) && (!p.topicId || (t && Number(t.chapterId) === Number(p.chapterId)))),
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

/** Course / subject / chapter / topic options for the destination pickers (Course Master). */
export function hierarchyOptions() {
  return {
    courses: AcademicHierarchyValidator.getCourses().map((c: any) => ({ id: Number(c.id), title: c.title, isActive: c.isActive !== false })),
    subjects: AcademicHierarchyValidator.getSubjects().map((s: any) => ({ id: Number(s.id), name: s.subjectName })),
    chapters: AcademicHierarchyValidator.getChapters().map((c: any) => ({ id: Number(c.id), name: c.chapterName, courseId: Number(c.courseId), subjectId: Number(c.subjectId), displayOrder: Number(c.displayOrder || 1) })),
    topics: AcademicHierarchyValidator.getTopics()
      .filter((t: any) => t.isActive === undefined || t.isActive === true)
      .map((t: any) => ({ id: Number(t.id), name: t.topicName, chapterId: Number(t.chapterId), courseId: Number(t.courseId), displayOrder: Number(t.displayOrder || 1) })),
  };
}

// ------------------------------------------------------------------ assign
export interface AssignOutcome {
  success: true;
  created: ResourceAssignment[];
  reactivated: ResourceAssignment[];
}

export async function assignResource(kind: LibraryKind, resourceId: unknown, destinations: unknown, actor: string): Promise<AssignOutcome | Fail> {
  const id = Number(resourceId);
  if (!(Number.isInteger(id) && id > 0)) return fail(`${label(kind)} id is invalid.`);
  const resource = readResources(kind).find((r) => Number(r.id) === id);
  if (!resource) return fail(`${label(kind)} #${id} does not exist.`, 404);
  if (resource.status === 'Archived') return fail(`${label(kind)} #${id} is archived; restore it before assigning it.`, 409);
  if (!Array.isArray(destinations) || destinations.length === 0) return fail('Select at least one destination.');
  if (destinations.length > MAX_DESTINATIONS) return fail(`At most ${MAX_DESTINATIONS} destinations per operation.`);

  const errors: string[] = [];
  const parsed: Array<ReturnType<typeof parseDestination> & { ok: true }> = [];
  destinations.forEach((raw, i) => {
    const p = parseDestination(raw, i);
    if (!p.ok) errors.push(p.error);
    else parsed.push(p as any);
  });
  const own = primaryPlacementOf(kind, resource);
  const seen = new Set<string>();
  parsed.forEach((p, i) => {
    const k = destinationKey({ resourceId: id, ...p.d });
    if (seen.has(k)) errors.push(`Destination ${i + 1}: selected twice in this operation.`);
    seen.add(k);
    if (own && own.courseId === p.d.courseId && own.chapterId === p.d.chapterId && (own.topicId || 0) === (p.d.topicId || 0)) {
      errors.push(`Destination ${i + 1}: this is already the ${label(kind).toLowerCase()}'s own placement.`);
    }
  });
  if (errors.length) return fail(errors[0], 400, errors);

  return mutateAssignments(kind, (rows) => {
    const dupErrors: string[] = [];
    const now = new Date().toISOString();
    const created: ResourceAssignment[] = [];
    const reactivated: ResourceAssignment[] = [];
    let nextId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
    parsed.forEach((p, i) => {
      const k = destinationKey({ resourceId: id, ...p.d });
      const existing = rows.find((r) => destinationKey(r) === k);
      if (existing && existing.status === 'ACTIVE') {
        dupErrors.push(`Destination ${i + 1}: already assigned (assignment #${existing.id}).`);
        return;
      }
      if (existing) {
        Object.assign(existing, { status: 'ACTIVE', subjectId: p.d.subjectId, displayOrder: p.d.displayOrder, note: p.d.note, updatedAt: now, updatedBy: actor });
        delete existing.removedAt;
        delete existing.removedBy;
        if (!p.d.note) delete existing.note;
        reactivated.push({ ...existing });
        return;
      }
      const row: ResourceAssignment = {
        id: nextId++, resourceId: id, courseId: p.d.courseId, subjectId: p.d.subjectId, chapterId: p.d.chapterId, topicId: p.d.topicId,
        displayOrder: p.d.displayOrder, ...(p.d.note ? { note: p.d.note } : {}), status: 'ACTIVE', createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor,
      };
      rows.push(row);
      created.push(row);
    });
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
    subjectId: patch?.subjectId ?? current.subjectId,
    chapterId: patch?.chapterId ?? current.chapterId,
    topicId: patch && 'topicId' in patch ? patch.topicId : current.topicId,
    displayOrder: patch?.displayOrder ?? current.displayOrder,
    note: patch && 'note' in patch ? patch.note : current.note,
  };
  const p = parseDestination(merged, 0);
  if (!p.ok) return fail(p.error.replace(/^Destination 1: /, ''));
  const resource = readResources(kind).find((r) => Number(r.id) === Number(current.resourceId));
  const own = primaryPlacementOf(kind, resource);
  if (own && own.courseId === p.d.courseId && own.chapterId === p.d.chapterId && (own.topicId || 0) === (p.d.topicId || 0)) {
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
