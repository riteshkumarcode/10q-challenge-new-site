// ==============================================================================
// 10Q CHALLENGE — Academic libraries: reusable Chapter / Topic masters and their PLACEMENTS
//
// A Chapter Master (chapters.json) or Topic Master (topics.json) is one academic record. Where it
// appears inside courses is described by placements:
//
//   ORIGIN placement   the master's own fields (chapter.courseId/subjectId, topic.courseId/chapterId).
//                      Every existing record has exactly one; its meaning is unchanged, so every
//                      legacy reader keeps working. The migration (scripts/academic-placements-
//                      backfill.js) writes one origin row per master into the placement store, flagged
//                      `origin: true`, as the durable record of the mapping; at read time the master's
//                      fields stay authoritative for the origin context (no drift is possible).
//   REUSE placement    an additional row in chapter-placements.json / topic-placements.json that
//                      places the SAME master (same id) in another course (or, for a topic, under a
//                      chapter placed in that course). Removing a reuse placement marks it REMOVED;
//                      the master and every other placement are untouched.
//
// Uniqueness (ACTIVE and REMOVED rows alike, so re-adding reactivates the same row):
//   chapter: one placement per (courseId, chapterId)   — a chapter appears once in a course
//   topic:   one placement per (courseId, topicId)     — a topic appears once in a course, so a
//            (student, course, topic) progress lookup is always unambiguous.
// Reuse ACROSS courses is the purpose of the libraries and is always allowed.
//
// Order is contextual: a placement's displayOrder orders it among its siblings in that context only
// (chapters: course + subject; topics: course + chapter). For an origin placement the order is the
// master's displayOrder (unchanged meaning).
// ==============================================================================
import { readJsonArray, readJsonArraySafe, mutateJsonStores, nextId } from './json-store';

export const CHAPTER_PLACEMENTS = 'chapter-placements.json';
export const TOPIC_PLACEMENTS = 'topic-placements.json';

export type PlacementStatus = 'ACTIVE' | 'REMOVED';

export interface ChapterPlacementRow {
  id: number;
  courseId: number;
  subjectId: number;
  chapterId: number;
  displayOrder: number;
  status: PlacementStatus;
  /** true: mirror of the master's own placement (written by the backfill). */
  origin?: boolean;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  removedAt?: string;
  removedBy?: string;
}

export interface TopicPlacementRow {
  id: number;
  courseId: number;
  chapterId: number;
  topicId: number;
  displayOrder: number;
  status: PlacementStatus;
  origin?: boolean;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  removedAt?: string;
  removedBy?: string;
}

export interface ChapterInContext {
  /** Row id in chapter-placements.json (null for an origin placement not yet backfilled). */
  placementId: number | null;
  origin: boolean;
  courseId: number;
  subjectId: number;
  chapterId: number;
  displayOrder: number;
  chapter: any;
}

export interface TopicInContext {
  placementId: number | null;
  origin: boolean;
  courseId: number;
  subjectId: number;
  chapterId: number;
  topicId: number;
  displayOrder: number;
  topic: any;
}

const n = (v: unknown) => Number(v);
const isActiveMaster = (r: any) => r && r.isActive !== false;

export function readChapterPlacementRows(): ChapterPlacementRow[] {
  return readJsonArray<ChapterPlacementRow>(CHAPTER_PLACEMENTS);
}
export function readTopicPlacementRows(): TopicPlacementRow[] {
  return readJsonArray<TopicPlacementRow>(TOPIC_PLACEMENTS);
}

function masters() {
  return {
    courses: readJsonArraySafe<any>('courses.json'),
    subjects: readJsonArraySafe<any>('subjects.json'),
    courseSubjects: readJsonArraySafe<any>('course-subjects.json'),
    chapters: readJsonArraySafe<any>('chapters.json'),
    topics: readJsonArraySafe<any>('topics.json'),
  };
}

/** Stable sibling order: display order, then name, then id (never depends on file order). */
export function byContextOrder<T extends { displayOrder?: number; id?: number }>(nameOf: (x: T) => string, idOf: (x: T) => number) {
  return (a: T, b: T) => {
    const oa = Number.isFinite(Number(a.displayOrder)) && Number(a.displayOrder) > 0 ? Number(a.displayOrder) : 1e9;
    const ob = Number.isFinite(Number(b.displayOrder)) && Number(b.displayOrder) > 0 ? Number(b.displayOrder) : 1e9;
    if (oa !== ob) return oa - ob;
    const c = String(nameOf(a) || '').localeCompare(String(nameOf(b) || ''), 'en', { sensitivity: 'base' });
    if (c !== 0) return c;
    return idOf(a) - idOf(b);
  };
}

export const sortChaptersInContext = (list: ChapterInContext[]) =>
  list.sort(byContextOrder<ChapterInContext>((x) => x.chapter?.chapterName, (x) => x.chapterId));
export const sortTopicsInContext = (list: TopicInContext[]) =>
  list.sort(byContextOrder<TopicInContext>((x) => x.topic?.topicName, (x) => x.topicId));

// ------------------------------------------------------------------ projections (read side)

/** Every chapter placement (origin + active reuse). Unreadable placement store -> origin only. */
export function allChapterPlacements(m = masters(), rows: ChapterPlacementRow[] = readJsonArraySafe<ChapterPlacementRow>(CHAPTER_PLACEMENTS)): ChapterInContext[] {
  const out: ChapterInContext[] = [];
  const chapterById = new Map(m.chapters.map((c: any) => [n(c.id), c]));
  const originRowOf = new Map<number, ChapterPlacementRow>();
  for (const r of rows) if (r.origin) originRowOf.set(n(r.chapterId), r);
  for (const ch of m.chapters) {
    const cid = n(ch.courseId);
    if (!(cid > 0)) continue;
    out.push({
      placementId: originRowOf.get(n(ch.id))?.id ?? null,
      origin: true,
      courseId: cid,
      subjectId: n(ch.subjectId),
      chapterId: n(ch.id),
      displayOrder: n(ch.displayOrder) || 0,
      chapter: ch,
    });
  }
  for (const r of rows) {
    if (r.origin || r.status !== 'ACTIVE') continue;
    const ch = chapterById.get(n(r.chapterId));
    if (!ch) continue;
    if (n(ch.courseId) === n(r.courseId)) continue; // the origin context wins (never two in one course)
    out.push({ placementId: r.id, origin: false, courseId: n(r.courseId), subjectId: n(r.subjectId), chapterId: n(r.chapterId), displayOrder: n(r.displayOrder) || 0, chapter: ch });
  }
  return out;
}

export function chapterPlacementsForCourse(courseId: number, m = masters()): ChapterInContext[] {
  return sortChaptersInContext(allChapterPlacements(m).filter((p) => p.courseId === n(courseId)));
}

export function chapterPlacementIn(courseId: number, chapterId: number, m = masters()): ChapterInContext | null {
  return allChapterPlacements(m).find((p) => p.courseId === n(courseId) && p.chapterId === n(chapterId)) || null;
}

/** Every topic placement (origin + active reuse whose chapter is placed in the same course). */
export function allTopicPlacements(
  m = masters(),
  rows: TopicPlacementRow[] = readJsonArraySafe<TopicPlacementRow>(TOPIC_PLACEMENTS),
  chapters: ChapterInContext[] = allChapterPlacements(m)
): TopicInContext[] {
  const chapterIn = new Map(chapters.map((p) => [`${p.courseId}|${p.chapterId}`, p]));
  const topicById = new Map(m.topics.map((t: any) => [n(t.id), t]));
  const originRowOf = new Map<number, TopicPlacementRow>();
  for (const r of rows) if (r.origin) originRowOf.set(n(r.topicId), r);
  const out: TopicInContext[] = [];
  const taken = new Set<string>();
  for (const t of m.topics) {
    const cid = n(t.courseId);
    const chp = chapterIn.get(`${cid}|${n(t.chapterId)}`);
    out.push({
      placementId: originRowOf.get(n(t.id))?.id ?? null,
      origin: true,
      courseId: cid,
      subjectId: chp ? chp.subjectId : n(t.subjectId),
      chapterId: n(t.chapterId),
      topicId: n(t.id),
      displayOrder: n(t.displayOrder) || 0,
      topic: t,
    });
    taken.add(`${cid}|${n(t.id)}`);
  }
  for (const r of rows) {
    if (r.origin || r.status !== 'ACTIVE') continue;
    const t = topicById.get(n(r.topicId));
    const chp = chapterIn.get(`${n(r.courseId)}|${n(r.chapterId)}`);
    if (!t || !chp) continue; // chapter no longer placed in that course: hidden, row kept
    const k = `${n(r.courseId)}|${n(r.topicId)}`;
    if (taken.has(k)) continue;
    taken.add(k);
    out.push({ placementId: r.id, origin: false, courseId: n(r.courseId), subjectId: chp.subjectId, chapterId: n(r.chapterId), topicId: n(r.topicId), displayOrder: n(r.displayOrder) || 0, topic: t });
  }
  return out;
}

export function topicPlacementsForCourse(courseId: number, m = masters()): TopicInContext[] {
  return sortTopicsInContext(allTopicPlacements(m).filter((p) => p.courseId === n(courseId)));
}

export function topicPlacementsForChapter(courseId: number, chapterId: number, m = masters()): TopicInContext[] {
  return sortTopicsInContext(allTopicPlacements(m).filter((p) => p.courseId === n(courseId) && p.chapterId === n(chapterId)));
}

export function topicPlacementIn(courseId: number, topicId: number, m = masters()): TopicInContext | null {
  return allTopicPlacements(m).find((p) => p.courseId === n(courseId) && p.topicId === n(topicId)) || null;
}

/** A course-level projection of a chapter master (legacy shape: courseId / subjectId / displayOrder of the placement). */
export function projectChapter(p: ChapterInContext): any {
  return { ...p.chapter, courseId: p.courseId, subjectId: p.subjectId, displayOrder: p.displayOrder, placementId: p.placementId, placementOrigin: p.origin };
}
export function projectTopic(p: TopicInContext): any {
  return { ...p.topic, courseId: p.courseId, subjectId: p.subjectId, chapterId: p.chapterId, displayOrder: p.displayOrder, placementId: p.placementId, placementOrigin: p.origin };
}

/** Usage summary of every chapter / topic master (library screens). */
export function chapterUsage(m = masters()) {
  const by = new Map<number, ChapterInContext[]>();
  for (const p of allChapterPlacements(m)) {
    const list = by.get(p.chapterId) || [];
    list.push(p);
    by.set(p.chapterId, list);
  }
  return by;
}
export function topicUsage(m = masters()) {
  const by = new Map<number, TopicInContext[]>();
  for (const p of allTopicPlacements(m)) {
    const list = by.get(p.topicId) || [];
    list.push(p);
    by.set(p.topicId, list);
  }
  return by;
}

// ------------------------------------------------------------------ mutations

type Fail = { success: false; status: number; error: string };
const fail = (error: string, status = 400): Fail => ({ success: false, status, error });
const posInt = (v: unknown) => Number.isInteger(Number(v)) && Number(v) > 0;

function subjectAssigned(m: ReturnType<typeof masters>, courseId: number, subjectId: number): boolean {
  if (m.courseSubjects.some((j: any) => n(j.courseId) === courseId && n(j.subjectId) === subjectId)) return true;
  const c = m.courses.find((x: any) => n(x.id) === courseId);
  return Boolean(c && Array.isArray(c.subjectIds) && c.subjectIds.some((s: any) => n(s) === subjectId));
}

const placementUniqueness = (file: string, rows: any[]) => {
  const seen = new Set<string>();
  const ids = new Set<number>();
  for (const r of rows) {
    const k = file === CHAPTER_PLACEMENTS ? `${n(r.courseId)}|${n(r.chapterId)}` : `${n(r.courseId)}|${n(r.topicId)}`;
    if (seen.has(k)) throw new Error(`Duplicate placement ${file}:${k} refused; nothing was changed.`);
    seen.add(k);
    if (ids.has(n(r.id))) throw new Error(`Duplicate placement id ${r.id} in ${file}; nothing was changed.`);
    ids.add(n(r.id));
  }
};

export interface AddChapterPlacementInput {
  courseId: unknown;
  subjectId: unknown;
  chapterId: unknown;
  displayOrder?: unknown;
  /** Also place the chapter's own topics (from its origin context) under the new placement. */
  includeTopics?: boolean;
}

export async function addChapterPlacement(input: AddChapterPlacementInput, actor: string): Promise<{ success: true; placement: ChapterPlacementRow; reactivated: boolean; topicsPlaced: number } | Fail> {
  const courseId = n(input.courseId), subjectId = n(input.subjectId), chapterId = n(input.chapterId);
  if (!posInt(courseId)) return fail('Select a course.');
  if (!posInt(subjectId)) return fail('Select a subject.');
  if (!posInt(chapterId)) return fail('Select a chapter.');
  const order = input.displayOrder === undefined || input.displayOrder === null || input.displayOrder === '' ? null : n(input.displayOrder);
  if (order !== null && !(Number.isInteger(order) && order >= 1 && order <= 100000)) return fail('Display order must be a whole number from 1.');
  const m = masters();
  const course = m.courses.find((c: any) => n(c.id) === courseId);
  if (!course) return fail(`Course #${courseId} does not exist.`, 404);
  const subject = m.subjects.find((s: any) => n(s.id) === subjectId);
  if (!subject) return fail(`Subject #${subjectId} does not exist.`, 404);
  const chapter = m.chapters.find((c: any) => n(c.id) === chapterId);
  if (!chapter) return fail(`Chapter #${chapterId} does not exist.`, 404);
  if (chapter.archived) return fail(`Chapter '${chapter.chapterName}' is archived; restore it before assigning it.`, 409);
  if (subject.archived) return fail(`Subject '${subject.subjectName}' is archived; restore it before using it.`, 409);
  if (!subjectAssigned(m, courseId, subjectId)) return fail(`Subject '${subject.subjectName}' is not assigned to course '${course.title}'. Assign the subject to the course first.`, 409);
  if (n(chapter.courseId) === courseId) return fail(`Chapter '${chapter.chapterName}' already belongs to course '${course.title}' (its home course).`, 409);

  return mutateJsonStores([CHAPTER_PLACEMENTS, TOPIC_PLACEMENTS], (stores) => {
    const rows = stores[CHAPTER_PLACEMENTS] as ChapterPlacementRow[];
    const trows = stores[TOPIC_PLACEMENTS] as TopicPlacementRow[];
    const now = new Date().toISOString();
    const existing = rows.find((r) => !r.origin && n(r.courseId) === courseId && n(r.chapterId) === chapterId);
    if (existing && existing.status === 'ACTIVE') {
      return { rows: null, result: fail(`Chapter '${chapter.chapterName}' is already in course '${course.title}'.`, 409) as any };
    }
    const siblings = allChapterPlacements(m, rows).filter((p) => p.courseId === courseId && p.subjectId === subjectId);
    const displayOrder = order ?? siblings.reduce((mx, p) => Math.max(mx, p.displayOrder || 0), 0) + 1;
    let row: ChapterPlacementRow;
    let reactivated = false;
    if (existing) {
      Object.assign(existing, { status: 'ACTIVE', subjectId, displayOrder, updatedAt: now, updatedBy: actor });
      delete existing.removedAt;
      delete existing.removedBy;
      row = existing;
      reactivated = true;
    } else {
      row = { id: nextId(rows), courseId, subjectId, chapterId, displayOrder, status: 'ACTIVE', createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor };
      rows.push(row);
    }
    let topicsPlaced = 0;
    if (input.includeTopics) {
      const own = m.topics
        .filter((t: any) => n(t.chapterId) === chapterId && n(t.courseId) === n(chapter.courseId) && !t.archived)
        .sort(byContextOrder<any>((t) => t.topicName, (t) => n(t.id)));
      const placedInCourse = new Set(allTopicPlacements(m, trows, allChapterPlacements(m, rows)).filter((p) => p.courseId === courseId).map((p) => p.topicId));
      let idCursor = nextId(trows);
      own.forEach((t: any, i: number) => {
        if (placedInCourse.has(n(t.id))) return;
        const prev = trows.find((r) => !r.origin && n(r.courseId) === courseId && n(r.topicId) === n(t.id));
        if (prev) {
          Object.assign(prev, { status: 'ACTIVE', chapterId, displayOrder: i + 1, updatedAt: now, updatedBy: actor });
          delete prev.removedAt;
          delete prev.removedBy;
        } else {
          trows.push({ id: idCursor++, courseId, chapterId, topicId: n(t.id), displayOrder: i + 1, status: 'ACTIVE', createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor });
        }
        topicsPlaced++;
      });
    }
    return {
      rows: { [CHAPTER_PLACEMENTS]: rows, [TOPIC_PLACEMENTS]: topicsPlaced ? trows : null },
      result: { success: true as const, placement: { ...row }, reactivated, topicsPlaced },
    };
  }, placementUniqueness);
}

/**
 * Remove a reuse placement (marked REMOVED; master untouched). Refused for the origin placement
 * (edit the master to move it) and while topics or resources are still placed under it, so nothing
 * becomes silently unreachable.
 */
export async function removeChapterPlacement(placementId: unknown, actor: string, dependents: (courseId: number, chapterId: number) => string[] = () => []): Promise<{ success: true; placement: ChapterPlacementRow } | Fail> {
  const id = n(placementId);
  if (!posInt(id)) return fail('Placement id is invalid.');
  return mutateJsonStores([CHAPTER_PLACEMENTS, TOPIC_PLACEMENTS], (stores) => {
    const rows = stores[CHAPTER_PLACEMENTS] as ChapterPlacementRow[];
    const trows = stores[TOPIC_PLACEMENTS] as TopicPlacementRow[];
    const row = rows.find((r) => n(r.id) === id);
    if (!row || row.status !== 'ACTIVE') return { rows: null, result: fail(`Chapter placement #${id} does not exist or was already removed.`, 404) as any };
    if (row.origin) return { rows: null, result: fail('This is the chapter\'s home placement. Edit the Chapter Master to move it, or archive the chapter.', 409) as any };
    const liveTopics = trows.filter((t) => !t.origin && t.status === 'ACTIVE' && n(t.courseId) === n(row.courseId) && n(t.chapterId) === n(row.chapterId));
    const deps = [...(liveTopics.length ? [`${liveTopics.length} topic placement(s)`] : []), ...dependents(n(row.courseId), n(row.chapterId))];
    if (deps.length) return { rows: null, result: fail(`Remove what is placed under this chapter in this course first: ${deps.join(', ')}.`, 409) as any };
    const now = new Date().toISOString();
    Object.assign(row, { status: 'REMOVED', removedAt: now, removedBy: actor, updatedAt: now, updatedBy: actor });
    return { rows: { [CHAPTER_PLACEMENTS]: rows, [TOPIC_PLACEMENTS]: null }, result: { success: true as const, placement: { ...row } } };
  }, placementUniqueness);
}

export interface AddTopicPlacementInput {
  courseId: unknown;
  chapterId: unknown;
  topicId: unknown;
  displayOrder?: unknown;
}

export async function addTopicPlacement(input: AddTopicPlacementInput, actor: string): Promise<{ success: true; placement: TopicPlacementRow; reactivated: boolean } | Fail> {
  const courseId = n(input.courseId), chapterId = n(input.chapterId), topicId = n(input.topicId);
  if (!posInt(courseId)) return fail('Select a course.');
  if (!posInt(chapterId)) return fail('Select a chapter.');
  if (!posInt(topicId)) return fail('Select a topic.');
  const order = input.displayOrder === undefined || input.displayOrder === null || input.displayOrder === '' ? null : n(input.displayOrder);
  if (order !== null && !(Number.isInteger(order) && order >= 1 && order <= 100000)) return fail('Display order must be a whole number from 1.');
  const m = masters();
  const topic = m.topics.find((t: any) => n(t.id) === topicId);
  if (!topic) return fail(`Topic #${topicId} does not exist.`, 404);
  if (topic.archived) return fail(`Topic '${topic.topicName}' is archived; restore it before assigning it.`, 409);
  return mutateJsonStores([CHAPTER_PLACEMENTS, TOPIC_PLACEMENTS], (stores) => {
    const crows = stores[CHAPTER_PLACEMENTS] as ChapterPlacementRow[];
    const rows = stores[TOPIC_PLACEMENTS] as TopicPlacementRow[];
    const chapters = allChapterPlacements(m, crows);
    const chp = chapters.find((p) => p.courseId === courseId && p.chapterId === chapterId);
    if (!chp) return { rows: null, result: fail(`Chapter #${chapterId} is not part of course #${courseId}. Add the chapter to the course first.`, 409) as any };
    const current = allTopicPlacements(m, rows, chapters).find((p) => p.courseId === courseId && p.topicId === topicId);
    if (current) {
      const where = m.chapters.find((c: any) => n(c.id) === current.chapterId)?.chapterName || `Chapter #${current.chapterId}`;
      return { rows: null, result: fail(`Topic '${topic.topicName}' is already in this course (under '${where}'). A topic appears once per course.`, 409) as any };
    }
    if (n(topic.courseId) === courseId) {
      return { rows: null, result: fail(`Topic '${topic.topicName}' belongs to this course already (its home placement); edit the Topic Master to move it.`, 409) as any };
    }
    const now = new Date().toISOString();
    const siblings = allTopicPlacements(m, rows, chapters).filter((p) => p.courseId === courseId && p.chapterId === chapterId);
    const displayOrder = order ?? siblings.reduce((mx, p) => Math.max(mx, p.displayOrder || 0), 0) + 1;
    const existing = rows.find((r) => !r.origin && n(r.courseId) === courseId && n(r.topicId) === topicId);
    let row: TopicPlacementRow;
    let reactivated = false;
    if (existing) {
      Object.assign(existing, { status: 'ACTIVE', chapterId, displayOrder, updatedAt: now, updatedBy: actor });
      delete existing.removedAt;
      delete existing.removedBy;
      row = existing;
      reactivated = true;
    } else {
      row = { id: nextId(rows), courseId, chapterId, topicId, displayOrder, status: 'ACTIVE', createdAt: now, createdBy: actor, updatedAt: now, updatedBy: actor };
      rows.push(row);
    }
    return { rows: { [CHAPTER_PLACEMENTS]: null, [TOPIC_PLACEMENTS]: rows }, result: { success: true as const, placement: { ...row }, reactivated } };
  }, placementUniqueness);
}

export async function removeTopicPlacement(placementId: unknown, actor: string, dependents: (courseId: number, topicId: number) => string[] = () => []): Promise<{ success: true; placement: TopicPlacementRow } | Fail> {
  const id = n(placementId);
  if (!posInt(id)) return fail('Placement id is invalid.');
  return mutateJsonStores([TOPIC_PLACEMENTS], (stores) => {
    const rows = stores[TOPIC_PLACEMENTS] as TopicPlacementRow[];
    const row = rows.find((r) => n(r.id) === id);
    if (!row || row.status !== 'ACTIVE') return { rows: null, result: fail(`Topic placement #${id} does not exist or was already removed.`, 404) as any };
    if (row.origin) return { rows: null, result: fail('This is the topic\'s home placement. Edit the Topic Master to move it, or archive the topic.', 409) as any };
    const deps = dependents(n(row.courseId), n(row.topicId));
    if (deps.length) return { rows: null, result: fail(`Remove what is placed under this topic in this course first: ${deps.join(', ')}.`, 409) as any };
    const now = new Date().toISOString();
    Object.assign(row, { status: 'REMOVED', removedAt: now, removedBy: actor, updatedAt: now, updatedBy: actor });
    return { rows: { [TOPIC_PLACEMENTS]: rows }, result: { success: true as const, placement: { ...row } } };
  }, placementUniqueness);
}

/** Write new displayOrder values for reuse placement rows (origin placements are ordered on the master). */
export async function writePlacementOrders(file: typeof CHAPTER_PLACEMENTS | typeof TOPIC_PLACEMENTS, orders: Map<number, number>, actor: string, guard?: (rows: any[]) => string | null): Promise<{ ok: true; changed: number } | { ok: false; error: string }> {
  type R = { ok: true; changed: number } | { ok: false; error: string };
  return mutateJsonStores<R>([file], (stores) => {
    const rows = stores[file] as Array<ChapterPlacementRow | TopicPlacementRow>;
    const g = guard ? guard(rows) : null;
    if (g) return { rows: null, result: { ok: false, error: g } as R };
    const now = new Date().toISOString();
    let changed = 0;
    for (const r of rows) {
      const o = orders.get(n(r.id));
      if (o === undefined || n(r.displayOrder) === o) continue;
      r.displayOrder = o;
      r.updatedAt = now;
      r.updatedBy = actor;
      changed++;
    }
    return { rows: changed ? { [file]: rows } : null, result: { ok: true, changed } as R };
  }, placementUniqueness);
}
