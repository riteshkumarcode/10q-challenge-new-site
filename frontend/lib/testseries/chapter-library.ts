// ==============================================================================
// 10Q CHALLENGE — Test Series Chapter Library: Exam → Subject → Chapter → Topic.
//
// One reusable library, independent of any test series. It is built on the EXISTING chapter and
// topic masters (chapters.json / topics.json) so that every question's chapterId / topicId keeps its
// meaning, and the existing protections apply unchanged (getChapterDependencies / getTopicDependencies,
// archived masters "stay in place but cannot be newly assigned").
//
// Exam scope of a chapter (read-only derivation, nothing is rewritten):
//   * a library chapter stores `examKey` (the exam category key, for example BITSAT) and no course;
//   * an existing course chapter takes the exam of its course (course.exam matched to a category).
// Identity is the chapter id; matching (import) is (exam, subject, normalised name). Normalising folds
// case, Unicode width and whitespace and treats "&" as "and", so "Mechanics  &  kinematics" and
// "mechanics and kinematics" are the same chapter. Hindi and other scripts are kept (letters, marks
// and digits of every script are significant).
//
// Reuse: a chapter is shared by every test series of its exam and subject. Questions are never shared
// or copied: each question belongs to exactly one test series (question.testSeriesId).
//
// Writes hold the same in-process mutex and lock file as the chapter / topic master modules (in file
// order chapters.json → topics.json, like lib/academic/ordering.ts), so they never interleave with a
// form save in Academic → Chapters / Topics.
// ==============================================================================
import { visibleRecords } from './import-visibility';
import { readJsonArray, readJsonArraySafe, writeJsonArray, withNamedLock, nextId } from '../academic/json-store';
import { chapterMutex, getChapterDependencies } from '../db/chapters';
import { topicMutex, getTopicDependencies } from '../db/topics';
import { listCategories, type ExamCategory } from './categories';

export const CHAPTERS_STORE = 'chapters.json';
export const TOPICS_STORE = 'topics.json';
export const MAX_NAME = 150;
const MAX_DESCRIPTION = 1000;

type R<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });
const n = (v: unknown) => Number(v);

/** Matching key: case / width / whitespace / punctuation folded; letters, marks and digits of every script kept. */
export const libKey = (s: unknown) =>
  String(s ?? '').normalize('NFKC').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
/** Display form: Unicode-normalised, inner whitespace collapsed, trimmed. */
export const cleanName = (s: unknown) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------------------------------------ exam scope
/** The exam category of a course (course.exam / examTag): exact name, key or tag; else a unique prefix ("JEE" → JEE Main). */
export function examOfCourse(course: any, cats: ExamCategory[]): string | null {
  const e = libKey(course?.exam ?? course?.examTag);
  if (!e) return null;
  const exact = cats.find((c) => [c.key, c.name, ...c.examTags].some((x) => libKey(x) === e));
  if (exact) return exact.key;
  const loose = cats.filter((c) => [c.name, ...c.examTags].some((x) => libKey(x).startsWith(e)));
  return loose.length === 1 ? loose[0].key : null;
}

export interface LibTopic { id: number; chapterId: number; name: string; key: string; archived: boolean; isActive: boolean; courseId: number | null; questionCount: number; seriesCount: number }
export interface LibChapter {
  id: number; examKey: string | null; subjectId: number; subjectName: string; name: string; key: string; description: string;
  /** LIBRARY: created in the Chapter Library (no course). COURSE: an existing course chapter, reused. */
  origin: 'LIBRARY' | 'COURSE'; courseId: number | null; courseTitle: string | null;
  archived: boolean; isActive: boolean; displayOrder: number;
  questionCount: number; seriesCount: number; seriesIds: number[]; topics: LibTopic[];
  createdAt: string | null; createdBy: string | null;
}

export interface LibrarySnapshot {
  categories: ExamCategory[];
  subjects: Array<{ id: number; name: string; archived: boolean }>;
  chapters: LibChapter[];
}

/** Every chapter and topic master with its exam scope and usage. Pure read (unreadable stores read as empty). */
export function readLibrary(src: { chapters?: any[]; topics?: any[]; courses?: any[]; subjects?: any[]; questions?: any[]; categories?: ExamCategory[] } = {}): LibrarySnapshot {
  const categories = src.categories || listCategories();
  // Read from the stores (listing, import matching): entries of an unfinished import are not shown. Write
  // paths pass the raw rows explicitly, so their checks still see every stored entry.
  const chapters = src.chapters || visibleRecords(readJsonArraySafe<any>(CHAPTERS_STORE));
  const topics = src.topics || visibleRecords(readJsonArraySafe<any>(TOPICS_STORE));
  const courses = src.courses || readJsonArraySafe<any>('courses.json');
  const subjects = src.subjects || readJsonArraySafe<any>('subjects.json');
  const questions = src.questions || readJsonArraySafe<any>('questions.json');
  const courseById = new Map(courses.map((c) => [n(c.id), c]));
  const subjectById = new Map(subjects.map((s) => [n(s.id), s]));
  const chUse = new Map<number, { q: number; s: Set<number> }>(), tpUse = new Map<number, { q: number; s: Set<number> }>();
  const bump = (m: typeof chUse, id: number, sid: number) => { const u = m.get(id) || { q: 0, s: new Set<number>() }; u.q++; if (sid) u.s.add(sid); m.set(id, u); };
  for (const q of questions) {
    if (n(q?.chapterId) > 0) bump(chUse, n(q.chapterId), n(q.testSeriesId));
    if (n(q?.topicId) > 0) bump(tpUse, n(q.topicId), n(q.testSeriesId));
  }
  const topicsByChapter = new Map<number, LibTopic[]>();
  for (const t of topics) {
    if (!t || !(n(t.id) > 0)) continue;
    const u = tpUse.get(n(t.id));
    const row: LibTopic = { id: n(t.id), chapterId: n(t.chapterId), name: String(t.topicName || ''), key: libKey(t.topicName), archived: !!t.archived, isActive: t.isActive !== false, courseId: n(t.courseId) > 0 ? n(t.courseId) : null, questionCount: u?.q || 0, seriesCount: u?.s.size || 0 };
    topicsByChapter.set(row.chapterId, [...(topicsByChapter.get(row.chapterId) || []), row]);
  }
  const out: LibChapter[] = [];
  for (const c of chapters) {
    if (!c || !(n(c.id) > 0)) continue;
    const course = n(c.courseId) > 0 ? courseById.get(n(c.courseId)) : null;
    const examKey = c.examKey ? String(c.examKey) : course ? examOfCourse(course, categories) : null;
    const u = chUse.get(n(c.id));
    out.push({
      id: n(c.id), examKey, subjectId: n(c.subjectId), subjectName: String(subjectById.get(n(c.subjectId))?.subjectName || `Subject #${c.subjectId}`),
      name: String(c.chapterName || ''), key: libKey(c.chapterName), description: String(c.description || ''),
      origin: n(c.courseId) > 0 ? 'COURSE' : 'LIBRARY', courseId: n(c.courseId) > 0 ? n(c.courseId) : null, courseTitle: course ? String(course.title || `Course #${c.courseId}`) : n(c.courseId) > 0 ? `Course #${c.courseId}` : null,
      archived: !!c.archived, isActive: c.isActive !== false, displayOrder: n(c.displayOrder) || 0,
      questionCount: u?.q || 0, seriesCount: u?.s.size || 0, seriesIds: [...(u?.s || [])].sort((a, b) => a - b),
      topics: (topicsByChapter.get(n(c.id)) || []).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.id - b.id),
      createdAt: c.createdAt || null, createdBy: c.createdBy ? String(c.createdBy).replace(/\s*\(.*\)$/, '') : null,
    });
  }
  out.sort((a, b) => String(a.examKey || '~').localeCompare(String(b.examKey || '~')) || a.subjectName.localeCompare(b.subjectName) || (a.displayOrder || 1e9) - (b.displayOrder || 1e9) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.id - b.id);
  return { categories, subjects: subjects.map((s) => ({ id: n(s.id), name: String(s.subjectName), archived: !!s.archived })), chapters: out };
}

export type ChapterMatch = { kind: 'existing'; chapter: LibChapter } | { kind: 'archived'; chapter: LibChapter } | { kind: 'new' };

/**
 * The library chapter an (exam, subject, name) refers to. Preference: an active chapter of the target
 * series' courses, then an active library chapter of the exam, then an active course chapter of the exam
 * (lowest id). Only archived matches → 'archived'. Nothing → 'new'.
 */
export function matchChapter(lib: LibChapter[], examKey: string, subjectId: number, name: string, preferCourseIds: number[] = []): ChapterMatch {
  const k = libKey(name);
  if (!k) return { kind: 'new' };
  const inScope = lib.filter((c) => c.subjectId === n(subjectId) && c.key === k && (c.examKey === examKey || (c.courseId !== null && preferCourseIds.includes(c.courseId))));
  const active = inScope.filter((c) => !c.archived);
  const byId = (a: LibChapter, b: LibChapter) => a.id - b.id;
  const pick = active.filter((c) => c.courseId !== null && preferCourseIds.includes(c.courseId)).sort(byId)[0]
    || active.filter((c) => c.origin === 'LIBRARY').sort(byId)[0]
    || active.sort(byId)[0];
  if (pick) return { kind: 'existing', chapter: pick };
  const archived = inScope.sort(byId)[0];
  return archived ? { kind: 'archived', chapter: archived } : { kind: 'new' };
}

export type TopicMatch = { kind: 'existing'; topic: LibTopic } | { kind: 'archived'; topic: LibTopic } | { kind: 'new' };
export function matchTopic(chapter: LibChapter, name: string): TopicMatch {
  const k = libKey(name);
  const hits = chapter.topics.filter((t) => t.key === k).sort((a, b) => a.id - b.id);
  const active = hits.find((t) => !t.archived);
  if (active) return { kind: 'existing', topic: active };
  return hits[0] ? { kind: 'archived', topic: hits[0] } : { kind: 'new' };
}

// ------------------------------------------------------------------------------------------------ writes
/** Holds the chapter and topic masters' mutexes and lock files (chapters.json, then topics.json). */
export function underLibraryLocks<T>(fn: () => Promise<T> | T): Promise<T> {
  return chapterMutex.run(() => withNamedLock(CHAPTERS_STORE, 'chapters', () => topicMutex.run(() => withNamedLock(TOPICS_STORE, 'topics', () => fn()))));
}

const slugOf = (...parts: string[]) => parts.join('-').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 120);

function checkExamSubject(examKey: unknown, subjectId: unknown): { ok: true; cat: ExamCategory; subject: any } | { ok: false; status: number; error: string } {
  const cat = listCategories().find((c) => c.key === String(examKey ?? ''));
  if (!cat) return fail(400, 'Choose an exam.');
  const subject = readJsonArray<any>('subjects.json').find((s) => n(s.id) === n(subjectId));
  if (!subject) return fail(400, 'Choose a subject.');
  if (subject.archived) return fail(409, `Subject '${subject.subjectName}' is archived. Restore it before adding chapters to it.`);
  return { ok: true, cat, subject };
}

function validName(raw: unknown, what: string): { ok: true; name: string } | { ok: false; status: number; error: string } {
  const name = cleanName(raw);
  if (!name || !libKey(name)) return fail(400, `${what} name is required.`);
  if (name.length > MAX_NAME) return fail(400, `${what} name must be at most ${MAX_NAME} characters.`);
  return { ok: true, name };
}

export async function createLibraryChapter(input: { examKey: unknown; subjectId: unknown; name: unknown; description?: unknown }, actor: string): Promise<R<LibChapter>> {
  const es = checkExamSubject(input.examKey, input.subjectId);
  if (!es.ok) return es;
  const nm = validName(input.name, 'Chapter');
  if (!nm.ok) return nm;
  const description = cleanName(input.description).slice(0, MAX_DESCRIPTION);
  return underLibraryLocks(() => {
    const chapters = readJsonArray<any>(CHAPTERS_STORE);
    const lib = readLibrary({ chapters, topics: readJsonArray<any>(TOPICS_STORE) }).chapters;
    const clash = lib.find((c) => c.examKey === es.cat.key && c.subjectId === n(es.subject.id) && c.key === libKey(nm.name));
    if (clash) return fail(409, `${es.cat.name} ${es.subject.subjectName} already has the chapter "${clash.name}" (#${clash.id})${clash.archived ? ', archived — restore it instead' : ''}.`);
    const id = nextId(chapters);
    const at = new Date().toISOString();
    const row = {
      id, subjectId: n(es.subject.id), chapterName: nm.name, slug: slugOf(es.cat.key, es.subject.subjectName, nm.name) || `chapter-${id}`,
      description, displayOrder: lib.filter((c) => c.examKey === es.cat.key && c.subjectId === n(es.subject.id)).length + 1,
      isActive: true, examKey: es.cat.key, createdAt: at, updatedAt: at, createdBy: actor, updatedBy: actor,
    };
    writeJsonArray(CHAPTERS_STORE, [...chapters, row]);
    return { ok: true as const, value: readLibrary().chapters.find((c) => c.id === id)! };
  });
}

/** Rename / describe a chapter. The (exam, subject, name) must stay unique; the id never changes. */
export async function updateLibraryChapter(id: number, input: { name?: unknown; description?: unknown }, actor: string): Promise<R<LibChapter>> {
  return underLibraryLocks(() => {
    const chapters = readJsonArray<any>(CHAPTERS_STORE);
    const i = chapters.findIndex((c) => n(c?.id) === n(id));
    if (i < 0) return fail(404, 'Chapter not found.');
    const lib = readLibrary({ chapters, topics: readJsonArray<any>(TOPICS_STORE) }).chapters;
    const me = lib.find((c) => c.id === n(id))!;
    const next = { ...chapters[i] };
    if (input.name !== undefined) {
      const nm = validName(input.name, 'Chapter');
      if (!nm.ok) return nm;
      const clash = lib.find((c) => c.id !== me.id && c.examKey === me.examKey && c.subjectId === me.subjectId && c.key === libKey(nm.name));
      if (clash) return fail(409, `This subject already has the chapter "${clash.name}" (#${clash.id}).`);
      next.chapterName = nm.name;
    }
    if (input.description !== undefined) next.description = cleanName(input.description).slice(0, MAX_DESCRIPTION);
    next.updatedAt = new Date().toISOString(); next.updatedBy = actor;
    chapters[i] = next;
    writeJsonArray(CHAPTERS_STORE, chapters);
    return { ok: true as const, value: readLibrary().chapters.find((c) => c.id === n(id))! };
  });
}

/** Archive / restore. Archived chapters stay in place: questions, tests and attempts keep reading them. */
export async function setLibraryChapterArchived(id: number, archived: boolean, actor: string): Promise<R<LibChapter>> {
  return underLibraryLocks(() => {
    const chapters = readJsonArray<any>(CHAPTERS_STORE);
    const i = chapters.findIndex((c) => n(c?.id) === n(id));
    if (i < 0) return fail(404, 'Chapter not found.');
    const at = new Date().toISOString();
    const { archivedAt: _a, archivedBy: _b, ...rest } = chapters[i];
    chapters[i] = archived ? { ...rest, archived: true, archivedAt: at, archivedBy: actor, updatedAt: at, updatedBy: actor } : { ...rest, archived: false, updatedAt: at, updatedBy: actor };
    writeJsonArray(CHAPTERS_STORE, chapters);
    return { ok: true as const, value: readLibrary().chapters.find((c) => c.id === n(id))! };
  });
}

/** Delete only an unused LIBRARY chapter (no questions, topics, videos, documents or placements). */
export async function deleteLibraryChapter(id: number): Promise<R<{ id: number }>> {
  return underLibraryLocks(() => {
    const chapters = readJsonArray<any>(CHAPTERS_STORE);
    const c = chapters.find((x) => n(x?.id) === n(id));
    if (!c) return fail(404, 'Chapter not found.');
    if (n(c.courseId) > 0) return fail(409, `"${c.chapterName}" is a course chapter; it can only be deleted under Academic → Chapters. Archive it here instead.`);
    const deps = getChapterDependencies(n(id), String(c.chapterName));
    if (deps.count > 0) return fail(409, `"${c.chapterName}" is used by ${deps.details.join(', ')}. Archive it instead: archiving keeps every question, test and result readable.`);
    writeJsonArray(CHAPTERS_STORE, chapters.filter((x) => n(x?.id) !== n(id)));
    return { ok: true as const, value: { id: n(id) } };
  });
}

export async function createLibraryTopic(input: { chapterId: unknown; name: unknown; description?: unknown }, actor: string): Promise<R<LibTopic>> {
  const nm = validName(input.name, 'Topic');
  if (!nm.ok) return nm;
  return underLibraryLocks(() => {
    const chapters = readJsonArray<any>(CHAPTERS_STORE), topics = readJsonArray<any>(TOPICS_STORE);
    const ch = readLibrary({ chapters, topics }).chapters.find((c) => c.id === n(input.chapterId));
    if (!ch) return fail(404, 'Chapter not found.');
    if (ch.archived) return fail(409, `Chapter "${ch.name}" is archived. Restore it before adding topics.`);
    const clash = ch.topics.find((t) => t.key === libKey(nm.name));
    if (clash) return fail(409, `"${ch.name}" already has the topic "${clash.name}" (#${clash.id})${clash.archived ? ', archived — restore it instead' : ''}.`);
    const id = nextId(topics);
    const at = new Date().toISOString();
    topics.push({ id, subjectId: ch.subjectId, chapterId: ch.id, topicName: nm.name, slug: slugOf(ch.name, nm.name) || `topic-${id}`, description: cleanName(input.description).slice(0, MAX_DESCRIPTION), displayOrder: ch.topics.length + 1, isActive: true, createdAt: at, updatedAt: at, createdBy: actor, updatedBy: actor });
    writeJsonArray(TOPICS_STORE, topics);
    return { ok: true as const, value: readLibrary().chapters.find((c) => c.id === ch.id)!.topics.find((t) => t.id === id)! };
  });
}

export async function updateLibraryTopic(id: number, input: { name?: unknown; archived?: unknown }, actor: string): Promise<R<LibTopic>> {
  return underLibraryLocks(() => {
    const chapters = readJsonArray<any>(CHAPTERS_STORE), topics = readJsonArray<any>(TOPICS_STORE);
    const i = topics.findIndex((t) => n(t?.id) === n(id));
    if (i < 0) return fail(404, 'Topic not found.');
    const ch = readLibrary({ chapters, topics }).chapters.find((c) => c.id === n(topics[i].chapterId));
    const at = new Date().toISOString();
    let next = { ...topics[i], updatedAt: at, updatedBy: actor };
    if (input.name !== undefined) {
      const nm = validName(input.name, 'Topic');
      if (!nm.ok) return nm;
      const clash = ch?.topics.find((t) => t.id !== n(id) && t.key === libKey(nm.name));
      if (clash) return fail(409, `This chapter already has the topic "${clash.name}" (#${clash.id}).`);
      next.topicName = nm.name;
    }
    if (input.archived !== undefined) {
      const { archivedAt: _a, archivedBy: _b, ...rest } = next;
      next = input.archived ? { ...rest, archived: true, archivedAt: at, archivedBy: actor } : { ...rest, archived: false };
    }
    topics[i] = next;
    writeJsonArray(TOPICS_STORE, topics);
    return { ok: true as const, value: readLibrary().chapters.find((c) => c.id === n(next.chapterId))!.topics.find((t) => t.id === n(id))! };
  });
}

/** Delete only an unused topic created outside a course (no questions, videos, documents or placements). */
export async function deleteLibraryTopic(id: number): Promise<R<{ id: number }>> {
  return underLibraryLocks(() => {
    const topics = readJsonArray<any>(TOPICS_STORE);
    const t = topics.find((x) => n(x?.id) === n(id));
    if (!t) return fail(404, 'Topic not found.');
    if (n(t.courseId) > 0) return fail(409, `"${t.topicName}" is a course topic; it can only be deleted under Academic → Topics. Archive it here instead.`);
    const deps = getTopicDependencies(n(id), String(t.topicName));
    if (deps.count > 0) return fail(409, `"${t.topicName}" is used by ${deps.details.join(', ')}. Archive it instead.`);
    writeJsonArray(TOPICS_STORE, topics.filter((x) => n(x?.id) !== n(id)));
    return { ok: true as const, value: { id: n(id) } };
  });
}

// ------------------------------------------------------------------------------------------------ import support
export interface PlannedChapter { ref: string; examKey: string; subjectId: number; name: string }
export interface PlannedTopic { ref: string; chapterId: number | null; chapterRef: string | null; name: string }
export interface CreatedEntries { chapterIds: Record<string, number>; topicIds: Record<string, number>; createdChapterIds: number[]; createdTopicIds: number[] }

/**
 * Creates the chapters and topics an import needs, in one locked operation. An entry that appeared in
 * the meantime (same exam, subject and normalised name) is reused, never duplicated. If writing the
 * topics fails, the chapter store is put back as it was.
 */
export async function createImportEntries(plan: { chapters: PlannedChapter[]; topics: PlannedTopic[] }, actor: string, importId?: string): Promise<CreatedEntries> {
  const tag = importId ? { importId } : {};
  return underLibraryLocks(() => {
    const chapters = readJsonArray<any>(CHAPTERS_STORE), topics = readJsonArray<any>(TOPICS_STORE);
    const beforeChapters = chapters.slice();
    const lib = readLibrary({ chapters, topics }).chapters;
    const at = new Date().toISOString();
    const out: CreatedEntries = { chapterIds: {}, topicIds: {}, createdChapterIds: [], createdTopicIds: [] };
    for (const p of plan.chapters) {
      const m = matchChapter(lib, p.examKey, p.subjectId, p.name);
      if (m.kind === 'existing') { out.chapterIds[p.ref] = m.chapter.id; continue; }
      if (m.kind === 'archived') throw new Error(`Chapter "${m.chapter.name}" was archived after the file was checked. Validate the file again.`);
      const id = nextId(chapters);
      chapters.push({ id, subjectId: p.subjectId, chapterName: p.name, slug: slugOf(p.examKey, String(p.subjectId), p.name) || `chapter-${id}`, description: '', displayOrder: lib.filter((c) => c.examKey === p.examKey && c.subjectId === p.subjectId).length + out.createdChapterIds.length + 1, isActive: true, examKey: p.examKey, ...tag, createdAt: at, updatedAt: at, createdBy: actor, updatedBy: actor });
      out.chapterIds[p.ref] = id; out.createdChapterIds.push(id);
    }
    const libAfter = readLibrary({ chapters, topics }).chapters;
    for (const p of plan.topics) {
      const chapterId = p.chapterId ?? (p.chapterRef ? out.chapterIds[p.chapterRef] : undefined);
      const ch = libAfter.find((c) => c.id === n(chapterId));
      if (!ch) throw new Error(`The chapter of topic "${p.name}" could not be resolved.`);
      const m = matchTopic(ch, p.name);
      if (m.kind === 'existing') { out.topicIds[p.ref] = m.topic.id; continue; }
      if (m.kind === 'archived') throw new Error(`Topic "${m.topic.name}" was archived after the file was checked. Validate the file again.`);
      const id = nextId(topics);
      topics.push({ id, subjectId: ch.subjectId, chapterId: ch.id, topicName: p.name, slug: slugOf(ch.name, p.name) || `topic-${id}`, description: '', displayOrder: ch.topics.length + 1, isActive: true, ...tag, createdAt: at, updatedAt: at, createdBy: actor, updatedBy: actor });
      ch.topics.push({ id, chapterId: ch.id, name: p.name, key: libKey(p.name), archived: false, isActive: true, courseId: null, questionCount: 0, seriesCount: 0 });
      out.topicIds[p.ref] = id; out.createdTopicIds.push(id);
    }
    if (out.createdChapterIds.length) writeJsonArray(CHAPTERS_STORE, chapters);
    if (out.createdTopicIds.length) {
      try { writeJsonArray(TOPICS_STORE, topics); }
      catch (e) { if (out.createdChapterIds.length) writeJsonArray(CHAPTERS_STORE, beforeChapters); throw e; }
    }
    return out;
  });
}

/** Rollback of createImportEntries: removes exactly the entries it created (nothing else). */
/**
 * Rollback of an unfinished import: remove the chapters / topics it created (tagged with its import
 * id) that nothing references. An entry already used by a question (or a topic of another import /
 * admin under a tagged chapter) is kept and reported. Idempotent.
 */
export async function removeTaggedEntries(importId: string): Promise<{ removedChapters: number[]; removedTopics: number[]; kept: string[] }> {
  return underLibraryLocks(() => {
    const questions = readJsonArraySafe<any>('questions.json');
    const usedCh = new Set(questions.map((q) => n(q?.chapterId)).filter((x) => x > 0));
    const usedTp = new Set(questions.map((q) => n(q?.topicId)).filter((x) => x > 0));
    const topics = readJsonArray<any>(TOPICS_STORE), chapters = readJsonArray<any>(CHAPTERS_STORE);
    const kept: string[] = [];
    const dropT = new Set(topics.filter((t) => t?.importId === importId).filter((t) => { if (usedTp.has(n(t.id))) { kept.push(`topic #${t.id} (in use)`); return false; } return true; }).map((t) => n(t.id)));
    const left = topics.filter((t) => !dropT.has(n(t?.id)));
    const dropC = new Set(chapters.filter((c) => c?.importId === importId).filter((c) => {
      if (usedCh.has(n(c.id)) || left.some((t) => n(t?.chapterId) === n(c.id))) { kept.push(`chapter #${c.id} (in use)`); return false; }
      return true;
    }).map((c) => n(c.id)));
    if (dropT.size) writeJsonArray(TOPICS_STORE, left);
    if (dropC.size) writeJsonArray(CHAPTERS_STORE, chapters.filter((c) => !dropC.has(n(c?.id))));
    return { removedChapters: [...dropC], removedTopics: [...dropT], kept };
  });
}

export async function removeImportEntries(created: Pick<CreatedEntries, 'createdChapterIds' | 'createdTopicIds'>): Promise<void> {
  if (!created.createdChapterIds.length && !created.createdTopicIds.length) return;
  await underLibraryLocks(() => {
    const tIds = new Set(created.createdTopicIds.map(n)), cIds = new Set(created.createdChapterIds.map(n));
    if (tIds.size) writeJsonArray(TOPICS_STORE, readJsonArray<any>(TOPICS_STORE).filter((t) => !tIds.has(n(t?.id))));
    if (cIds.size) writeJsonArray(CHAPTERS_STORE, readJsonArray<any>(CHAPTERS_STORE).filter((c) => !cIds.has(n(c?.id))));
  });
}
