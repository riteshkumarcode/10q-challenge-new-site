// ==============================================================================
// 10Q CHALLENGE — admin recycle bin (safe deletion + recovery)
//
// Design: the existing delete operations (with their dependency guards) are unchanged and
// still remove the record from its active store, so no existing query has to learn about a
// "deleted" flag. When a delete SUCCEEDS, the full record snapshot is written to a separate
// recycle store. Restore re-inserts the exact record (same id, same relationships) only
// after re-validating that:
//   - its id is still free,
//   - unique fields (exam slug/name, subject code/name) are still free,
//   - every parent it references still exists and the hierarchy is still consistent,
//   - (documents) its PDF can be put back without overwriting another file.
// Entries are never edited except to mark them RESTORED (who/when); nothing is purged.
//
// Scope: academic records only (exams, subjects, chapters, topics, questions, test papers,
// videos, documents). Courses are never deleted (archive/deactivate only). Orders, payments,
// students, enrolments and attempts are never deleted by the admin panel.
// Storage: DATA_STORE_DIR/recycle-bin (production persistent storage). In production without
// DATA_STORE_DIR the bin is unavailable and deletions are refused instead of being lost.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { readExamsFromDb, writeExamsToDb, examMutex } from '@/lib/db/exams';
import {
  readSubjectsFromDb,
  writeSubjectsToDb,
  subjectMutex,
  isSubjectAssignedToCourse,
  normalizeSubjectCode,
  normalizeSubjectName,
} from '@/lib/db/subjects';
import { readChaptersFromDb, writeChaptersToDb, chapterMutex } from '@/lib/db/chapters';
import { readTopicsFromDb, writeTopicsToDb, topicMutex } from '@/lib/db/topics';
import { readQuestionsFromDb, writeQuestionsToDb, questionMutex, buildValidatedQuestion } from '@/lib/db/questions';
import { readTestSeriesFromDb, writeTestSeriesToDb, testSeriesMutex } from '@/lib/db/test-series';
import { readVideosFromDb, writeVideosToDb, videoMutex, validateVideoHierarchy } from '@/lib/db/videos';
import { readDocumentsFromDb, writeDocumentsToDb, documentMutex, validateDocumentHierarchy } from '@/lib/db/documents';
import { readCoursesFromDb } from '@/lib/db/courses';
import { getPrivateDocumentStorageDir } from '@/lib/documents/storage';
import { mutableStoreRoot } from '../storage/runtime-store';

export const RECYCLABLE_TYPES = ['exam', 'subject', 'chapter', 'topic', 'question', 'test_series', 'video', 'document'] as const;
export type RecyclableType = (typeof RECYCLABLE_TYPES)[number];

export interface RecycleEntry {
  id: string;
  entityType: RecyclableType;
  entityId: number;
  module: string;
  label: string;
  snapshot: Record<string, any>;
  file: { storedFilename: string; recycledName: string } | null;
  deletedAt: string;
  deletedBy: { id: number; email: string | null };
  status: 'DELETED' | 'RESTORED';
  restoredAt?: string | null;
  restoredBy?: { id: number; email: string | null } | null;
}

interface Mutex { run<T>(task: () => Promise<T> | T): Promise<T> }

const str = (v: unknown) => String(v ?? '').trim();
const sameText = (a: unknown, b: unknown) => str(a).toLowerCase() === str(b).toLowerCase();

function hierarchyError(r: any, validate: typeof validateVideoHierarchy): string | null {
  if (!r.courseId || !r.subjectId || !r.chapterId) return null;
  const v = validate({ courseId: Number(r.courseId), subjectId: Number(r.subjectId), chapterId: Number(r.chapterId), topicId: r.topicId ? Number(r.topicId) : undefined });
  return v.valid ? null : v.error || 'The academic hierarchy for this record no longer exists.';
}

const REGISTRY: Record<RecyclableType, {
  module: string;
  read: () => any[];
  write: (rows: any[]) => void;
  mutex: Mutex;
  label: (r: any) => string;
  validate: (r: any, all: any[]) => string | null;
}> = {
  exam: {
    module: 'EXAMS', read: readExamsFromDb, write: writeExamsToDb, mutex: examMutex,
    label: (r) => str(r.examName) || `Exam #${r.id}`,
    validate: (r, all) => {
      if (all.some((e) => sameText(e.slug, r.slug))) return `Another exam now uses the slug '${r.slug}'.`;
      if (all.some((e) => sameText(e.examName, r.examName))) return `Another exam is now named '${r.examName}'.`;
      return null;
    },
  },
  subject: {
    module: 'SUBJECTS', read: readSubjectsFromDb, write: writeSubjectsToDb, mutex: subjectMutex,
    label: (r) => str(r.subjectName) || `Subject #${r.id}`,
    validate: (r, all) => {
      if (all.some((s) => normalizeSubjectCode(s.subjectCode) === normalizeSubjectCode(r.subjectCode))) return `Another subject now uses the code '${r.subjectCode}'.`;
      if (all.some((s) => normalizeSubjectName(s.subjectName).toLowerCase() === normalizeSubjectName(r.subjectName).toLowerCase())) return `Another subject is now named '${r.subjectName}'.`;
      return null;
    },
  },
  chapter: {
    module: 'CHAPTERS', read: readChaptersFromDb, write: writeChaptersToDb, mutex: chapterMutex,
    label: (r) => str(r.chapterName) || `Chapter #${r.id}`,
    validate: (r) => {
      if (!readSubjectsFromDb().some((s) => Number(s.id) === Number(r.subjectId))) return `Its subject (#${r.subjectId}) no longer exists. Restore the subject first.`;
      if (r.courseId) {
        if (!readCoursesFromDb().some((c: any) => Number(c.id) === Number(r.courseId))) return `Its course (#${r.courseId}) no longer exists.`;
        if (!isSubjectAssignedToCourse(Number(r.courseId), Number(r.subjectId))) return `Subject #${r.subjectId} is no longer assigned to course #${r.courseId}.`;
      }
      return null;
    },
  },
  topic: {
    module: 'TOPICS', read: readTopicsFromDb, write: writeTopicsToDb, mutex: topicMutex,
    label: (r) => str(r.topicName) || `Topic #${r.id}`,
    validate: (r) => {
      const ch = readChaptersFromDb().find((c) => Number(c.id) === Number(r.chapterId));
      if (!ch) return `Its chapter (#${r.chapterId}) no longer exists. Restore the chapter first.`;
      if (r.subjectId && Number(ch.subjectId) !== Number(r.subjectId)) return `Chapter #${r.chapterId} now belongs to a different subject.`;
      if (r.courseId && (ch as any).courseId && Number((ch as any).courseId) !== Number(r.courseId)) return `Chapter #${r.chapterId} now belongs to a different course.`;
      return null;
    },
  },
  question: {
    module: 'QUESTIONS', read: readQuestionsFromDb, write: writeQuestionsToDb, mutex: questionMutex,
    label: (r) => `Question #${r.id}: ${str(r.questionContent).replace(/<[^>]*>/g, ' ').slice(0, 80)}`,
    validate: (r, all) => {
      // Same hierarchy and type rules as creating a question.
      // A restored question comes back WITHOUT a test series (it was unlinked before deletion); the
      // admin listing flags it and the next edit must select its test series.
      if (r.testSeriesId) return 'This question still names a test series; restore is only possible for unlinked questions.';
      const built = buildValidatedQuestion(r as any, all, 'restore', new Date().toISOString(), { requireSeries: false });
      return built.success ? null : built.error;
    },
  },
  test_series: {
    module: 'TEST_SERIES', read: readTestSeriesFromDb, write: writeTestSeriesToDb, mutex: testSeriesMutex,
    label: (r) => str(r.title) || `Test #${r.id}`,
    validate: (r) => {
      const ids = new Set(readQuestionsFromDb().map((q) => Number(q.id)));
      const missing = (Array.isArray(r.questionIds) ? r.questionIds : []).map(Number).filter((q: number) => !ids.has(q));
      if (missing.length) return `It references question(s) that no longer exist: #${missing.slice(0, 10).join(', #')}. Restore those questions first.`;
      // One test series per question: never re-link questions that now belong to another series.
      const owned = readQuestionsFromDb().filter((q) => (Array.isArray(r.questionIds) ? r.questionIds.map(Number) : []).includes(Number(q.id)) && q.testSeriesId && Number(q.testSeriesId) !== Number(r.id));
      return owned.length ? `Question(s) #${owned.slice(0, 10).map((q) => q.id).join(', #')} now belong to another test series; restoring would link them twice.` : null;
    },
  },
  video: {
    module: 'VIDEOS', read: readVideosFromDb, write: writeVideosToDb, mutex: videoMutex,
    label: (r) => str(r.title) || `Video #${r.id}`,
    validate: (r) => hierarchyError(r, validateVideoHierarchy),
  },
  document: {
    module: 'DOCUMENTS', read: readDocumentsFromDb, write: writeDocumentsToDb, mutex: documentMutex,
    label: (r) => str(r.title) || `Document #${r.id}`,
    validate: (r) => hierarchyError(r, validateDocumentHierarchy as typeof validateVideoHierarchy),
  },
};

export function moduleForRecyclable(type: RecyclableType): string {
  return REGISTRY[type].module;
}

export function isRecyclableType(v: unknown): v is RecyclableType {
  return typeof v === 'string' && (RECYCLABLE_TYPES as readonly string[]).includes(v);
}

// ------------------------------------------------------------------ storage
export function recycleBinDir(): string | null {
  // Phase 3.1E: same validation as every other store (never inside build output / the application).
  let persistent: string | null = null;
  try { persistent = mutableStoreRoot('recycle bin'); } catch { return null; }
  if (persistent) return path.resolve(persistent, 'recycle-bin');
  if (process.env.NODE_ENV === 'production') return null; // never fall back to ephemeral storage in production
  return path.resolve(process.cwd(), 'database', 'recycle-bin');
}

function entriesPath(dir: string) { return path.join(dir, 'entries.json'); }
function filesDir(dir: string) { return path.join(dir, 'files'); }

let storeQueue: Promise<unknown> = Promise.resolve();
function withStore<T>(task: () => Promise<T> | T): Promise<T> {
  const run = storeQueue.then(task);
  storeQueue = run.catch(() => {});
  return run;
}

function readEntries(dir: string): RecycleEntry[] {
  const p = entriesPath(dir);
  if (!fs.existsSync(p)) return [];
  const raw = fs.readFileSync(p, 'utf-8');
  if (!raw.trim()) return [];
  const parsed = JSON.parse(raw); // a corrupt bin must surface as an error, never be silently reset
  if (!Array.isArray(parsed)) throw new Error('Recycle bin store is not an array.');
  return parsed;
}

function writeEntries(dir: string, entries: RecycleEntry[]) {
  fs.mkdirSync(dir, { recursive: true });
  const p = entriesPath(dir);
  const tmp = `${p}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf-8');
  fs.renameSync(tmp, p);
}

const safeBase = (name: string) => {
  const b = path.basename(String(name || ''));
  return /^[A-Za-z0-9._-]{1,200}$/.test(b) ? b : null;
};

/** Copy a document's PDF into the bin BEFORE the delete removes it. Returns the staged name. */
export function stageDocumentFile(storedFilename: string): string | null {
  const dir = recycleBinDir();
  const base = safeBase(storedFilename);
  if (!dir || !base) return null;
  const src = path.join(getPrivateDocumentStorageDir(), base);
  if (!fs.existsSync(src)) return null;
  fs.mkdirSync(filesDir(dir), { recursive: true });
  const staged = `${crypto.randomUUID()}-${base}`;
  fs.copyFileSync(src, path.join(filesDir(dir), staged));
  return staged;
}

export function discardStagedFile(staged: string | null) {
  const dir = recycleBinDir();
  const base = staged ? safeBase(staged) : null;
  if (!dir || !base) return;
  try { fs.rmSync(path.join(filesDir(dir), base), { force: true }); } catch {}
}

export async function addRecycleEntry(input: {
  entityType: RecyclableType;
  snapshot: Record<string, any>;
  actor: { id: number; email: string | null };
  stagedFile?: string | null;
}): Promise<RecycleEntry> {
  const dir = recycleBinDir();
  if (!dir) throw new Error('Recycle bin storage is not configured.');
  return withStore(() => {
    const entries = readEntries(dir);
    const entry: RecycleEntry = {
      id: crypto.randomUUID(),
      entityType: input.entityType,
      entityId: Number(input.snapshot.id),
      module: REGISTRY[input.entityType].module,
      label: REGISTRY[input.entityType].label(input.snapshot),
      snapshot: input.snapshot,
      file: input.stagedFile && input.snapshot.storedFilename ? { storedFilename: String(input.snapshot.storedFilename), recycledName: input.stagedFile } : null,
      deletedAt: new Date().toISOString(),
      deletedBy: { id: input.actor.id, email: input.actor.email },
      status: 'DELETED',
      restoredAt: null,
      restoredBy: null,
    };
    entries.push(entry);
    writeEntries(dir, entries);
    return entry;
  });
}

export function listRecycleEntries(opts: { types?: RecyclableType[]; status?: 'DELETED' | 'RESTORED' | 'ALL'; page?: number; pageSize?: number } = {}) {
  const dir = recycleBinDir();
  if (!dir) return { available: false as const, entries: [] as RecycleEntry[], total: 0, page: 1, pageSize: 25, totalPages: 1 };
  const status = opts.status || 'DELETED';
  const all = readEntries(dir)
    .filter((e) => (status === 'ALL' ? true : e.status === status))
    .filter((e) => (opts.types ? opts.types.includes(e.entityType) : true))
    .sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
  const pageSize = Math.min(100, Math.max(1, opts.pageSize || 25));
  const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, opts.page || 1));
  return { available: true as const, entries: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize, totalPages };
}

export function getRecycleEntry(id: string): RecycleEntry | null {
  const dir = recycleBinDir();
  if (!dir) return null;
  return readEntries(dir).find((e) => e.id === id) || null;
}

/**
 * Restore one entry. All checks run inside the entity's own mutex so no concurrent
 * create/update of the same store can interleave. Returns a clear reason on refusal.
 */
export async function restoreRecycleEntry(entryId: string, actor: { id: number; email: string | null }): Promise<
  { success: true; entry: RecycleEntry; record: Record<string, any> } | { success: false; status: number; error: string }
> {
  const dir = recycleBinDir();
  if (!dir) return { success: false, status: 503, error: 'Recycle bin storage is not configured.' };
  const entry = getRecycleEntry(entryId);
  if (!entry) return { success: false, status: 404, error: 'Recycle bin entry not found.' };
  if (entry.status !== 'DELETED') return { success: false, status: 409, error: 'This record has already been restored.' };
  const reg = REGISTRY[entry.entityType];

  return reg.mutex.run(async () => {
    const all = reg.read();
    if (all.some((r) => Number(r.id) === Number(entry.entityId))) {
      return { success: false as const, status: 409, error: `${entry.label} cannot be restored: ID #${entry.entityId} is now used by another record.` };
    }
    const problem = reg.validate(entry.snapshot, all);
    if (problem) return { success: false as const, status: 409, error: `${entry.label} cannot be restored: ${problem}` };

    let restoredFilePath: string | null = null;
    if (entry.file) {
      const base = safeBase(entry.file.storedFilename);
      const stagedBase = safeBase(entry.file.recycledName);
      const staged = stagedBase ? path.join(filesDir(dir), stagedBase) : null;
      if (!base || !staged || !fs.existsSync(staged)) {
        return { success: false as const, status: 409, error: `${entry.label} cannot be restored: its PDF is missing from the recycle bin.` };
      }
      const dest = path.join(getPrivateDocumentStorageDir(), base);
      if (fs.existsSync(dest)) {
        return { success: false as const, status: 409, error: `${entry.label} cannot be restored: a different file named '${base}' now exists.` };
      }
      fs.copyFileSync(staged, dest);
      restoredFilePath = dest;
    }

    try {
      reg.write([...all, entry.snapshot]);
    } catch (err) {
      if (restoredFilePath) { try { fs.rmSync(restoredFilePath, { force: true }); } catch {} }
      throw err;
    }

    const updated = await withStore(() => {
      const entries = readEntries(dir);
      const idx = entries.findIndex((e) => e.id === entry.id);
      if (idx >= 0) {
        entries[idx] = { ...entries[idx], status: 'RESTORED', restoredAt: new Date().toISOString(), restoredBy: { id: actor.id, email: actor.email } };
        writeEntries(dir, entries);
        return entries[idx];
      }
      return entry;
    });
    return { success: true as const, entry: updated, record: entry.snapshot };
  });
}
