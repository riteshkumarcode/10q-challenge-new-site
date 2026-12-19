// ==============================================================================
// 10Q CHALLENGE — Global ordering service (server-authoritative, transactional, conflict-checked)
//
// Every orderable list is a SCOPE + CONTEXT. Order lives where it is meaningful:
//   courses          courses.json displayIndex                       (global)
//   subjects         subjects.json displayIndex                      (Subject Library order)
//   course-subjects  course-subjects.json displayOrder               (per course: the relationship)
//   chapters         per course + subject: home placement -> chapters.json displayOrder,
//                    reuse placement -> chapter-placements.json displayOrder
//   topics           per course + chapter: home -> topics.json, reuse -> topic-placements.json
//   resources        per course + level target (course / subject / chapter / topic), VIDEO or
//                    DOCUMENT: own placement -> master displayOrder, assignment -> assignment row
//   exams            exams.json displayIndex                         (global)
//   test-series      test-series.json displayOrder                   (global)
//
// Save protocol: the client sends the full ordered key list it saw plus the `version` it was
// based on. Under the same locks the owning modules use, the server recomputes the current list;
// a different version (someone else reordered / added / removed) is refused with 409 and the
// current order, so a stale screen can never overwrite a newer order. The submitted keys must be
// exactly the current set. Positions are renumbered 1..n and only rows whose value changes are
// written (atomic temp-file + rename per store).
// ==============================================================================
import crypto from 'crypto';
import { readJsonArray, writeJsonArray, mutateJsonStores, withNamedLock } from './json-store';
import { allChapterPlacements, allTopicPlacements, CHAPTER_PLACEMENTS, TOPIC_PLACEMENTS, byContextOrder } from './placements';
import { courseMutex } from '../db/courses';
import { subjectMutex, courseSubjectMutex } from '../db/subjects';
import { chapterMutex } from '../db/chapters';
import { topicMutex } from '../db/topics';
import { examMutex } from '../db/exams';
import { testSeriesMutex } from '../db/test-series';
import { videoMutex } from '../db/videos';
import { documentMutex } from '../db/documents';
import { primaryPlacementOf, assignmentStillValid } from '../library/placements';
import { levelOf, STORE_FILE as ASSIGNMENT_FILE, PlacementLevel } from '../library/assignment-store';

export type OrderScope = 'courses' | 'subjects' | 'course-subjects' | 'chapters' | 'topics' | 'resources' | 'exams' | 'test-series';
export const ORDER_SCOPES: OrderScope[] = ['courses', 'subjects', 'course-subjects', 'chapters', 'topics', 'resources', 'exams', 'test-series'];

export interface OrderContext {
  courseId?: number;
  subjectId?: number;
  chapterId?: number;
  topicId?: number;
  kind?: 'VIDEO' | 'DOCUMENT';
  level?: PlacementLevel;
}

export interface OrderItem {
  key: string;
  label: string;
  detail?: string;
  displayOrder: number;
}

interface MasterDef { file: string; lock: string; mutex: { run<T>(t: () => Promise<T> | T): Promise<T> } }
const M = {
  courses: { file: 'courses.json', lock: 'courses', mutex: courseMutex },
  subjects: { file: 'subjects.json', lock: 'subjects', mutex: subjectMutex },
  courseSubjects: { file: 'course-subjects.json', lock: 'course-subjects', mutex: courseSubjectMutex },
  chapters: { file: 'chapters.json', lock: 'chapters', mutex: chapterMutex },
  topics: { file: 'topics.json', lock: 'topics', mutex: topicMutex },
  exams: { file: 'exams.json', lock: 'exams', mutex: examMutex },
  testSeries: { file: 'test-series.json', lock: 'test-series', mutex: testSeriesMutex },
  videos: { file: 'videos.json', lock: 'videos', mutex: videoMutex },
  documents: { file: 'documents.json', lock: 'documents', mutex: documentMutex },
} satisfies Record<string, MasterDef>;

type Data = Record<string, any[]>;

interface ScopeDef {
  /** Master stores written by this scope (read under their locks). */
  masters: (ctx: OrderContext) => MasterDef[];
  /** Extra stores read (not written): needed to compute the list. */
  reads?: (ctx: OrderContext) => string[];
  /** Relationship store written through mutateJsonStores (placement / assignment rows). */
  rowsFile?: (ctx: OrderContext) => string | null;
  validate: (ctx: OrderContext) => string | null;
  list: (ctx: OrderContext, d: Data) => OrderItem[];
  /** Write new positions into the in-memory data; return the files that changed. */
  apply: (ctx: OrderContext, d: Data, pos: Map<string, number>, actor: string, now: string) => Set<string>;
}

const n = (v: unknown) => Number(v);
const pos = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const posInt = (v: unknown) => Number.isInteger(Number(v)) && Number(v) > 0;

function stamp(rec: any, field: string, value: number, actor: string, now: string): boolean {
  if (n(rec[field]) === value) return false;
  rec[field] = value;
  rec.updatedAt = now;
  rec.updatedBy = actor;
  return true;
}

/** Simple id-keyed master list ordered by one numeric field. */
function simpleScope(def: MasterDef, field: string, label: (r: any) => string, detail?: (r: any) => string | undefined): ScopeDef {
  return {
    masters: () => [def],
    validate: () => null,
    list: (_c, d) =>
      [...d[def.file]]
        .sort(byContextOrder<any>((r) => label(r), (r) => n(r.id)).bind(null) as any)
        .map((r) => ({ key: String(r.id), label: label(r), detail: detail?.(r), displayOrder: pos(r[field]) })),
    apply: (_c, d, p, actor, now) => {
      const changed = new Set<string>();
      for (const r of d[def.file]) {
        const v = p.get(String(r.id));
        if (v !== undefined && stamp(r, field, v, actor, now)) changed.add(def.file);
      }
      return changed;
    },
  };
}

// byContextOrder expects displayOrder; adapt simple scopes that use other field names.
function sortByField(field: string, label: (r: any) => string) {
  return (a: any, b: any) => {
    const oa = pos(a[field]) || 1e9, ob = pos(b[field]) || 1e9;
    if (oa !== ob) return oa - ob;
    const c = String(label(a) || '').localeCompare(String(label(b) || ''), 'en', { sensitivity: 'base' });
    return c || n(a.id) - n(b.id);
  };
}
function fieldScope(def: MasterDef, field: string, label: (r: any) => string, detail?: (r: any) => string | undefined): ScopeDef {
  const base = simpleScope(def, field, label, detail);
  return {
    ...base,
    list: (_c, d) => [...d[def.file]].sort(sortByField(field, label)).map((r) => ({ key: String(r.id), label: label(r), detail: detail?.(r), displayOrder: pos(r[field]) })),
  };
}

const mastersOf = (d: Data) => ({
  courses: d['courses.json'] || [],
  subjects: d['subjects.json'] || [],
  courseSubjects: d['course-subjects.json'] || [],
  chapters: d['chapters.json'] || [],
  topics: d['topics.json'] || [],
});

const SCOPES: Record<OrderScope, ScopeDef> = {
  courses: fieldScope(M.courses, 'displayIndex', (r) => r.title, (r) => (r.isActive === false ? 'Inactive' : r.exam)),
  subjects: fieldScope(M.subjects, 'displayIndex', (r) => r.subjectName, (r) => (r.archived ? 'Archived' : r.subjectCode)),
  exams: fieldScope(M.exams, 'displayIndex', (r) => r.examName || `Exam #${r.id}`, (r) => (r.isActive === false ? 'Inactive' : r.slug)),
  'test-series': fieldScope(M.testSeries, 'displayOrder', (r) => r.title, (r) => r.examTag),

  'course-subjects': {
    masters: () => [M.courseSubjects],
    reads: () => ['subjects.json'],
    validate: (c) => (posInt(c.courseId) ? null : 'courseId is required.'),
    list: (c, d) => {
      const names = new Map(d['subjects.json'].map((s: any) => [n(s.id), s.subjectName]));
      return d['course-subjects.json']
        .filter((r: any) => n(r.courseId) === n(c.courseId))
        .sort(sortByField('displayOrder', (r) => names.get(n(r.subjectId)) || ''))
        .map((r: any) => ({ key: String(r.subjectId), label: names.get(n(r.subjectId)) || `Subject #${r.subjectId}`, displayOrder: pos(r.displayOrder) }));
    },
    apply: (c, d, p, _actor, now) => {
      const changed = new Set<string>();
      for (const r of d['course-subjects.json']) {
        if (n(r.courseId) !== n(c.courseId)) continue;
        const v = p.get(String(r.subjectId));
        if (v !== undefined && n(r.displayOrder) !== v) { r.displayOrder = v; r.updatedAt = now; changed.add('course-subjects.json'); }
      }
      return changed;
    },
  },

  chapters: {
    masters: () => [M.chapters],
    reads: () => ['courses.json', 'subjects.json', 'course-subjects.json', 'topics.json'],
    rowsFile: () => CHAPTER_PLACEMENTS,
    validate: (c) => (posInt(c.courseId) && posInt(c.subjectId) ? null : 'courseId and subjectId are required.'),
    list: (c, d) =>
      allChapterPlacements(mastersOf(d), d[CHAPTER_PLACEMENTS])
        .filter((p) => p.courseId === n(c.courseId) && p.subjectId === n(c.subjectId))
        .sort(byContextOrder<any>((x) => x.chapter?.chapterName, (x) => x.chapterId))
        .map((p) => ({ key: p.origin ? `m${p.chapterId}` : `p${p.placementId}`, label: p.chapter.chapterName, detail: p.origin ? undefined : 'Reused chapter', displayOrder: p.displayOrder })),
    apply: (_c, d, p, actor, now) => {
      const changed = new Set<string>();
      for (const ch of d['chapters.json']) {
        const v = p.get(`m${ch.id}`);
        if (v !== undefined && stamp(ch, 'displayOrder', v, actor, now)) changed.add('chapters.json');
      }
      for (const r of d[CHAPTER_PLACEMENTS]) {
        const v = p.get(`p${r.id}`);
        if (v !== undefined && stamp(r, 'displayOrder', v, actor, now)) changed.add(CHAPTER_PLACEMENTS);
      }
      return changed;
    },
  },

  topics: {
    masters: () => [M.topics],
    reads: () => ['courses.json', 'subjects.json', 'course-subjects.json', 'chapters.json', CHAPTER_PLACEMENTS],
    rowsFile: () => TOPIC_PLACEMENTS,
    validate: (c) => (posInt(c.courseId) && posInt(c.chapterId) ? null : 'courseId and chapterId are required.'),
    list: (c, d) => {
      const m = mastersOf(d);
      return allTopicPlacements(m, d[TOPIC_PLACEMENTS], allChapterPlacements(m, d[CHAPTER_PLACEMENTS]))
        .filter((p) => p.courseId === n(c.courseId) && p.chapterId === n(c.chapterId))
        .sort(byContextOrder<any>((x) => x.topic?.topicName, (x) => x.topicId))
        .map((p) => ({ key: p.origin ? `m${p.topicId}` : `p${p.placementId}`, label: p.topic.topicName, detail: p.origin ? undefined : 'Reused topic', displayOrder: p.displayOrder }));
    },
    apply: (_c, d, p, actor, now) => {
      const changed = new Set<string>();
      for (const t of d['topics.json']) {
        const v = p.get(`m${t.id}`);
        if (v !== undefined && stamp(t, 'displayOrder', v, actor, now)) changed.add('topics.json');
      }
      for (const r of d[TOPIC_PLACEMENTS]) {
        const v = p.get(`p${r.id}`);
        if (v !== undefined && stamp(r, 'displayOrder', v, actor, now)) changed.add(TOPIC_PLACEMENTS);
      }
      return changed;
    },
  },

  resources: {
    masters: (c) => [c.kind === 'DOCUMENT' ? M.documents : M.videos],
    rowsFile: (c) => ASSIGNMENT_FILE[c.kind === 'DOCUMENT' ? 'DOCUMENT' : 'VIDEO'],
    validate: (c) => {
      if (c.kind !== 'VIDEO' && c.kind !== 'DOCUMENT') return 'kind must be VIDEO or DOCUMENT.';
      if (!posInt(c.courseId)) return 'courseId is required.';
      const level = c.level || levelOf(c);
      if (level === 'SUBJECT' && !posInt(c.subjectId)) return 'subjectId is required.';
      if ((level === 'CHAPTER' || level === 'TOPIC') && !posInt(c.chapterId)) return 'chapterId is required.';
      if (level === 'TOPIC' && !posInt(c.topicId)) return 'topicId is required.';
      return null;
    },
    list: (c, d) => {
      const kind = c.kind === 'DOCUMENT' ? 'DOCUMENT' : 'VIDEO';
      const masterFile = kind === 'DOCUMENT' ? 'documents.json' : 'videos.json';
      const level = c.level || levelOf(c);
      const courseId = n(c.courseId);
      const target = level === 'TOPIC' ? n(c.topicId) : level === 'CHAPTER' ? n(c.chapterId) : level === 'SUBJECT' ? n(c.subjectId) : 0;
      const matches = (x: { courseId: number; subjectId?: number | null; chapterId?: number | null; topicId?: number | null }) => {
        if (n(x.courseId) !== courseId || levelOf(x) !== level) return false;
        if (level === 'TOPIC') return n(x.topicId) === target && n(x.chapterId) === n(c.chapterId);
        if (level === 'CHAPTER') return n(x.chapterId) === target;
        if (level === 'SUBJECT') return n(x.subjectId) === target;
        return true;
      };
      const items: Array<OrderItem & { id: number }> = [];
      const byId = new Map(d[masterFile].map((r: any) => [n(r.id), r]));
      for (const r of d[masterFile]) {
        const own = primaryPlacementOf(kind, r);
        if (own && matches(own)) items.push({ id: n(r.id), key: `m${r.id}`, label: r.title || `#${r.id}`, detail: r.status && r.status !== 'Published' ? r.status : undefined, displayOrder: pos(r.displayOrder) });
      }
      for (const a of d[ASSIGNMENT_FILE[kind]]) {
        if (a.status !== 'ACTIVE' || !matches(a) || !assignmentStillValid(a)) continue;
        const r: any = byId.get(n(a.resourceId));
        if (!r) continue;
        items.push({ id: n(r.id), key: `a${a.id}`, label: r.title || `#${r.id}`, detail: [r.status && r.status !== 'Published' ? r.status : '', 'Library assignment'].filter(Boolean).join(' · '), displayOrder: pos(a.displayOrder) });
      }
      return items
        .sort((x, y) => (x.displayOrder || 1e9) - (y.displayOrder || 1e9) || x.label.localeCompare(y.label, 'en', { sensitivity: 'base' }) || x.id - y.id || x.key.localeCompare(y.key))
        .map(({ id: _id, ...rest }) => rest);
    },
    apply: (c, d, p, actor, now) => {
      const kind = c.kind === 'DOCUMENT' ? 'DOCUMENT' : 'VIDEO';
      const masterFile = kind === 'DOCUMENT' ? 'documents.json' : 'videos.json';
      const changed = new Set<string>();
      for (const r of d[masterFile]) {
        const v = p.get(`m${r.id}`);
        if (v !== undefined && stamp(r, 'displayOrder', v, actor, now)) changed.add(masterFile);
      }
      for (const a of d[ASSIGNMENT_FILE[kind]]) {
        const v = p.get(`a${a.id}`);
        if (v !== undefined && stamp(a, 'displayOrder', v, actor, now)) changed.add(ASSIGNMENT_FILE[kind]);
      }
      return changed;
    },
  },
};

export function orderVersion(items: OrderItem[]): string {
  return crypto.createHash('sha256').update(items.map((i) => `${i.key}:${i.displayOrder}`).join('|')).digest('hex').slice(0, 24);
}

function readAll(files: string[]): Data {
  const d: Data = {};
  for (const f of [...new Set(files)]) d[f] = readJsonArray<any>(f).map((r) => ({ ...r }));
  return d;
}

function filesOf(def: ScopeDef, ctx: OrderContext): { masters: MasterDef[]; reads: string[]; rows: string | null } {
  return { masters: def.masters(ctx), reads: def.reads?.(ctx) || [], rows: def.rowsFile?.(ctx) || null };
}

export function parseScope(raw: unknown): OrderScope | null {
  const s = String(raw || '') as OrderScope;
  return ORDER_SCOPES.includes(s) ? s : null;
}

export function parseContext(raw: any): OrderContext {
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
  const kind = String(raw?.kind || '').toUpperCase();
  const level = String(raw?.level || '').toUpperCase();
  return {
    courseId: num(raw?.courseId),
    subjectId: num(raw?.subjectId),
    chapterId: num(raw?.chapterId),
    topicId: num(raw?.topicId),
    kind: kind === 'VIDEO' || kind === 'DOCUMENT' ? (kind as any) : undefined,
    level: ['COURSE', 'SUBJECT', 'CHAPTER', 'TOPIC'].includes(level) ? (level as PlacementLevel) : undefined,
  };
}

export function getOrder(scope: OrderScope, ctx: OrderContext): { ok: true; items: OrderItem[]; version: string } | { ok: false; status: number; error: string } {
  const def = SCOPES[scope];
  const bad = def.validate(ctx);
  if (bad) return { ok: false, status: 400, error: bad };
  const f = filesOf(def, ctx);
  const d = readAll([...f.masters.map((m) => m.file), ...f.reads, ...(f.rows ? [f.rows] : [])]);
  const items = def.list(ctx, d);
  return { ok: true, items, version: orderVersion(items) };
}

export type SaveOrderResult =
  | { ok: true; items: OrderItem[]; version: string; changed: number }
  | { ok: false; status: 400 | 409; error: string; items?: OrderItem[]; version?: string };

/** Run `fn` holding every master's in-process mutex and lock file (sorted, so no deadlock). */
async function underMasters<T>(masters: MasterDef[], fn: () => Promise<T>): Promise<T> {
  const list = [...new Map(masters.map((m) => [m.file, m])).values()].sort((a, b) => a.file.localeCompare(b.file));
  const step = (i: number): Promise<T> =>
    i >= list.length ? fn() : list[i].mutex.run(() => withNamedLock(list[i].file, list[i].lock, () => step(i + 1)));
  return step(0);
}

export async function saveOrder(scope: OrderScope, ctx: OrderContext, orderedKeys: unknown, version: unknown, actor: string): Promise<SaveOrderResult> {
  const def = SCOPES[scope];
  const bad = def.validate(ctx);
  if (bad) return { ok: false, status: 400, error: bad };
  if (!Array.isArray(orderedKeys) || orderedKeys.some((k) => typeof k !== 'string' || !k || k.length > 40)) {
    return { ok: false, status: 400, error: 'orderedKeys must be a list of item keys.' };
  }
  if (typeof version !== 'string' || !version) return { ok: false, status: 400, error: 'version is required (reload the list).' };
  const keys = orderedKeys as string[];
  if (new Set(keys).size !== keys.length) return { ok: false, status: 400, error: 'An item appears twice in the submitted order.' };
  const f = filesOf(def, ctx);
  const masterFiles = f.masters.map((m) => m.file);

  return underMasters(f.masters, async () => {
    const run = (rowsData: any[] | null): { result: SaveOrderResult; rows: any[] | null } => {
      const d = readAll([...masterFiles, ...f.reads]);
      if (f.rows) d[f.rows] = rowsData || [];
      const current = def.list(ctx, d);
      const currentVersion = orderVersion(current);
      if (currentVersion !== version) {
        return { result: { ok: false, status: 409, error: 'This list was changed by someone else since you opened it. The current order has been reloaded; review it and save again.', items: current, version: currentVersion }, rows: null };
      }
      const currentKeys = new Set(current.map((i) => i.key));
      if (keys.length !== current.length || keys.some((k) => !currentKeys.has(k))) {
        return { result: { ok: false, status: 409, error: 'The submitted items do not match the current list. Reload and try again.', items: current, version: currentVersion }, rows: null };
      }
      const p = new Map(keys.map((k, i) => [k, i + 1]));
      const now = new Date().toISOString();
      const changed = def.apply(ctx, d, p, actor, now);
      for (const file of masterFiles) if (changed.has(file)) writeJsonArray(file, d[file]);
      const after = def.list(ctx, d);
      return {
        result: { ok: true, items: after, version: orderVersion(after), changed: [...changed].length },
        rows: f.rows && changed.has(f.rows) ? d[f.rows] : null,
      };
    };
    if (!f.rows) return run(null).result;
    const rowsFile = f.rows;
    return mutateJsonStores<SaveOrderResult>([rowsFile], (stores) => {
      const { result, rows } = run(stores[rowsFile]);
      return { rows: rows ? { [rowsFile]: rows } : null, result };
    });
  });
}
