// ==============================================================================
// 10Q CHALLENGE — Course structure (admin): Course -> Subjects -> Chapters -> Topics with the
// videos / documents placed at every level, and the Subject / Chapter / Topic library listings
// with usage. Read-only; every write goes through placements.ts / ordering.ts / library-service.
// ==============================================================================
import { readJsonArraySafe } from './json-store';
import { allChapterPlacements, allTopicPlacements, chapterUsage, topicUsage, sortChaptersInContext, sortTopicsInContext } from './placements';
import { placementsForCourse } from '../library/placements';
import { activeAssignments, levelOf, LibraryKind, PlacementLevel } from '../library/assignment-store';

const n = (v: unknown) => Number(v);

export interface StructureResource {
  key: string;
  kind: LibraryKind;
  resourceId: number;
  assignmentId: number | null;
  title: string;
  status: string;
  level: PlacementLevel;
  displayOrder: number;
  own: boolean;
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

const sortRes = (list: StructureResource[]) =>
  list.sort((a, b) => (a.displayOrder || 1e9) - (b.displayOrder || 1e9) || a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }) || a.resourceId - b.resourceId);

export function courseStructure(courseId: number) {
  const m = masters();
  const course = m.courses.find((c) => n(c.id) === n(courseId));
  if (!course) return null;
  const subjectsById = new Map(m.subjects.map((s) => [n(s.id), s]));
  const chapters = allChapterPlacements(m);
  const topics = allTopicPlacements(m, undefined, chapters);
  const inCourse = chapters.filter((p) => p.courseId === n(courseId));
  const topicsInCourse = topics.filter((p) => p.courseId === n(courseId));

  // Every placement of a resource in this course, whatever its status (admin sees all states).
  const resIndex: Array<StructureResource & { p: any }> = [];
  for (const kind of ['VIDEO', 'DOCUMENT'] as LibraryKind[]) {
    for (const p of placementsForCourse(kind, n(courseId), { includeUnpublished: true })) {
      resIndex.push({
        key: p.key, kind, resourceId: n(p.resource.id), assignmentId: p.assignmentId, title: p.resource.title || `#${p.resource.id}`,
        status: p.resource.status || 'Published', level: p.level, displayOrder: p.displayOrder, own: !p.assignmentId, p,
      });
    }
  }
  const at = (level: PlacementLevel, pred: (r: StructureResource & { p: any }) => boolean): StructureResource[] =>
    sortRes(resIndex.filter((r) => r.level === level && pred(r)).map(({ p: _p, ...r }) => r));

  const rows = m.courseSubjects
    .filter((j) => n(j.courseId) === n(courseId))
    .sort((a, b) => (n(a.displayOrder) || 1e9) - (n(b.displayOrder) || 1e9) || String(subjectsById.get(n(a.subjectId))?.subjectName || '').localeCompare(String(subjectsById.get(n(b.subjectId))?.subjectName || '')) || n(a.subjectId) - n(b.subjectId));
  const subjects = rows.map((j) => {
    const s = subjectsById.get(n(j.subjectId));
    const sid = n(j.subjectId);
    return {
      subjectId: sid,
      subjectName: s?.subjectName || `Subject #${sid}`,
      archived: Boolean(s?.archived),
      displayOrder: n(j.displayOrder) || 0,
      resources: at('SUBJECT', (r) => n(r.p?.subjectId) === sid),
      chapters: sortChaptersInContext(inCourse.filter((p) => p.subjectId === sid)).map((cp) => ({
        chapterId: cp.chapterId,
        chapterName: cp.chapter.chapterName,
        placementId: cp.placementId,
        origin: cp.origin,
        homeCourseId: n(cp.chapter.courseId),
        archived: Boolean(cp.chapter.archived),
        isActive: cp.chapter.isActive !== false,
        displayOrder: cp.displayOrder,
        resources: at('CHAPTER', (r) => n(r.p?.chapterId) === cp.chapterId),
        topics: sortTopicsInContext(topicsInCourse.filter((t) => t.chapterId === cp.chapterId)).map((tp) => ({
          topicId: tp.topicId,
          topicName: tp.topic.topicName,
          placementId: tp.placementId,
          origin: tp.origin,
          archived: Boolean(tp.topic.archived),
          isActive: tp.topic.isActive !== false,
          displayOrder: tp.displayOrder,
          resources: at('TOPIC', (r) => n(r.p?.topicId) === tp.topicId),
        })),
      })),
    };
  });
  // Chapters placed under a subject that is no longer assigned to the course: surfaced, not hidden.
  const assigned = new Set(rows.map((j) => n(j.subjectId)));
  const unassignedChapters = inCourse.filter((p) => !assigned.has(p.subjectId)).map((p) => ({ chapterId: p.chapterId, chapterName: p.chapter.chapterName, subjectId: p.subjectId }));
  return {
    course: { id: n(course.id), title: course.title, isActive: course.isActive !== false },
    resources: at('COURSE', () => true),
    subjects,
    unassignedChapters,
  };
}

/** Subject / Chapter / Topic library listing with usage (courses, placements, resources). */
export function academicLibrary(kind: 'subjects' | 'chapters' | 'topics', q = '', status = 'all') {
  const m = masters();
  const courseTitle = new Map(m.courses.map((c) => [n(c.id), c.title]));
  const subjectName = new Map(m.subjects.map((s) => [n(s.id), s.subjectName]));
  const chapterName = new Map(m.chapters.map((c) => [n(c.id), c.chapterName]));
  const needle = q.trim().toLowerCase();
  const keep = (r: any, text: string) => {
    if (needle && !text.toLowerCase().includes(needle)) return false;
    if (status === 'active') return !r.archived;
    if (status === 'archived') return Boolean(r.archived);
    return true;
  };
  const resourceRefs = (field: 'subjectId' | 'chapterId' | 'topicId', id: number) => {
    let videos = 0, documents = 0;
    for (const v of readJsonArraySafe<any>('videos.json')) if (n(v[field]) === id) videos++;
    for (const d of readJsonArraySafe<any>('documents.json')) if (n(d[field]) === id && !d.libraryOnly) documents++;
    for (const a of activeAssignments('VIDEO')) if (n((a as any)[field]) === id && (field !== 'subjectId' || levelOf(a) === 'SUBJECT')) videos++;
    for (const a of activeAssignments('DOCUMENT')) if (n((a as any)[field]) === id && (field !== 'subjectId' || levelOf(a) === 'SUBJECT')) documents++;
    return { videos, documents };
  };
  if (kind === 'subjects') {
    return m.subjects
      .filter((s) => keep(s, `${s.subjectName} ${s.subjectCode || ''} ${s.id}`))
      .sort((a, b) => (n(a.displayIndex) || 1e9) - (n(b.displayIndex) || 1e9) || String(a.subjectName).localeCompare(String(b.subjectName)) || n(a.id) - n(b.id))
      .map((s) => {
        const courses = m.courseSubjects.filter((j) => n(j.subjectId) === n(s.id)).map((j) => ({ id: n(j.courseId), title: courseTitle.get(n(j.courseId)) || `Course #${j.courseId}` }));
        return {
          id: n(s.id), name: s.subjectName, code: s.subjectCode || '', description: s.description || '', isActive: s.isActive !== false, archived: Boolean(s.archived),
          updatedAt: s.updatedAt, usageCount: courses.length, courses,
          chapters: m.chapters.filter((c) => n(c.subjectId) === n(s.id)).length, ...resourceRefs('subjectId', n(s.id)),
        };
      });
  }
  if (kind === 'chapters') {
    const usage = chapterUsage(m);
    return m.chapters
      .filter((c) => keep(c, `${c.chapterName} ${c.chapterCode || ''} ${subjectName.get(n(c.subjectId)) || ''} ${c.id}`))
      .sort((a, b) => String(a.chapterName).localeCompare(String(b.chapterName), 'en', { sensitivity: 'base' }) || n(a.id) - n(b.id))
      .map((c) => {
        const places = usage.get(n(c.id)) || [];
        return {
          id: n(c.id), name: c.chapterName, code: c.chapterCode || '', description: c.description || '', isActive: c.isActive !== false, archived: Boolean(c.archived),
          subjectId: n(c.subjectId), subjectName: subjectName.get(n(c.subjectId)) || '—', homeCourseId: n(c.courseId), updatedAt: c.updatedAt,
          usageCount: places.length,
          placements: places.map((p) => ({ placementId: p.placementId, origin: p.origin, courseId: p.courseId, courseTitle: courseTitle.get(p.courseId) || `Course #${p.courseId}`, subjectId: p.subjectId, subjectName: subjectName.get(p.subjectId) || '—' })),
          topics: m.topics.filter((t) => n(t.chapterId) === n(c.id)).length, ...resourceRefs('chapterId', n(c.id)),
        };
      });
  }
  const usage = topicUsage(m);
  return m.topics
    .filter((t) => keep(t, `${t.topicName} ${t.topicCode || ''} ${chapterName.get(n(t.chapterId)) || ''} ${t.id}`))
    .sort((a, b) => String(a.topicName).localeCompare(String(b.topicName), 'en', { sensitivity: 'base' }) || n(a.id) - n(b.id))
    .map((t) => {
      const places = usage.get(n(t.id)) || [];
      return {
        id: n(t.id), name: t.topicName, code: t.topicCode || '', description: t.description || '', isActive: t.isActive !== false, archived: Boolean(t.archived),
        chapterId: n(t.chapterId), chapterName: chapterName.get(n(t.chapterId)) || '—', homeCourseId: n(t.courseId), updatedAt: t.updatedAt,
        usageCount: places.length,
        placements: places.map((p) => ({ placementId: p.placementId, origin: p.origin, courseId: p.courseId, courseTitle: courseTitle.get(p.courseId) || `Course #${p.courseId}`, chapterId: p.chapterId, chapterName: chapterName.get(p.chapterId) || '—' })),
        ...resourceRefs('topicId', n(t.id)),
      };
    });
}
