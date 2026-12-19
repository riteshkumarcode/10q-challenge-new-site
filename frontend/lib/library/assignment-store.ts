// ==============================================================================
// 10Q CHALLENGE — reusable resource library: assignment stores (Video / Document Master)
//
// One master record (videos.json / documents.json) can be placed in many destinations:
//   * its OWN placement (the course / subject / chapter / topic fields stored on the master record,
//     unchanged; this is the "primary" placement every existing record already has), and
//   * any number of ADDITIONAL assignments stored here:
//       video-assignments.json      { id, resourceId: videoId, courseId, subjectId, chapterId, topicId, ... }
//       document-assignments.json   { id, resourceId: documentId, ... }
//
// Uniqueness: (resourceId, courseId, chapterId, topicId|0) — over ACTIVE and REMOVED rows alike, so
// re-assigning a removed destination reactivates the same row (and the same progress identifier).
// Removing an assignment only marks it REMOVED: the master record, its file and other assignments
// are untouched, and historical student progress keeps a resolvable reference.
//
// Storage follows the other content stores: DATA_STORE_DIR (Phase 3.1E), strict reads (a corrupted
// store throws and is never reset), atomic temp-file + rename writes, process mutex + lock file.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import { storeFilePaths, mutableStoreRoot, readStoreArrayStrict } from '../storage/runtime-store';

export type LibraryKind = 'VIDEO' | 'DOCUMENT';
export type AssignmentStatus = 'ACTIVE' | 'REMOVED';

export interface ResourceAssignment {
  id: number;
  resourceId: number;
  courseId: number;
  /** null: course-level placement. */
  subjectId: number | null;
  /** null: course- or subject-level placement (Academic libraries upgrade). */
  chapterId: number | null;
  /** null: the resource is placed at chapter level (or above). */
  topicId: number | null;
  displayOrder: number;
  /** Optional topic-specific note shown with this placement only (plain text). */
  note?: string;
  status: AssignmentStatus;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  removedAt?: string;
  removedBy?: string;
}

export const STORE_FILE: Record<LibraryKind, string> = {
  VIDEO: 'video-assignments.json',
  DOCUMENT: 'document-assignments.json',
};

/** Level of a placement: where in the course structure the resource appears. */
export type PlacementLevel = 'COURSE' | 'SUBJECT' | 'CHAPTER' | 'TOPIC';
export const levelOf = (a: { subjectId?: number | null; chapterId?: number | null; topicId?: number | null }): PlacementLevel =>
  Number(a.topicId) > 0 ? 'TOPIC' : Number(a.chapterId) > 0 ? 'CHAPTER' : Number(a.subjectId) > 0 ? 'SUBJECT' : 'COURSE';

/**
 * Uniqueness key of a destination: one placement of a resource per course + (chapter | subject when
 * no chapter | course when neither) + topic. Chapter-level keys are equivalent to the original
 * format (resource, course, chapter, topic).
 */
export const destinationKey = (a: { resourceId: number; courseId: number; subjectId?: number | null; chapterId?: number | null; topicId?: number | null }) =>
  `${Number(a.resourceId)}|${Number(a.courseId)}|${Number(a.chapterId) > 0 ? `c${Number(a.chapterId)}` : `s${Number(a.subjectId) || 0}`}|${Number(a.topicId || 0)}`;

function legacyPaths(file: string): () => string[] {
  return () => {
    const cwd = process.cwd();
    const dirs = [path.join(cwd, 'data'), path.join(cwd, 'frontend', 'data')].filter((d) => fs.existsSync(d));
    if (dirs.length === 0) {
      fs.mkdirSync(path.join(cwd, 'data'), { recursive: true });
      dirs.push(path.join(cwd, 'data'));
    }
    return dirs.map((d) => path.join(d, file));
  };
}

function storePaths(kind: LibraryKind): string[] {
  return storeFilePaths(STORE_FILE[kind], legacyPaths(STORE_FILE[kind]));
}

/** All assignment rows (ACTIVE and REMOVED). Missing store → []; corrupted store throws. */
export function readAssignments(kind: LibraryKind): ResourceAssignment[] {
  const paths = storePaths(kind);
  if (mutableStoreRoot(STORE_FILE[kind])) return readStoreArrayStrict<ResourceAssignment>(paths);
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, 'utf-8');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error(`[DATA_INTEGRITY_ERROR] ${p} does not contain a JSON array.`);
    return parsed;
  }
  return [];
}

/** Active rows only; never throws (public / student readers degrade to "no extra placements"). */
export function activeAssignments(kind: LibraryKind): ResourceAssignment[] {
  try {
    return readAssignments(kind).filter((a) => a.status === 'ACTIVE');
  } catch (err) {
    console.error(`[library] ${STORE_FILE[kind]} unreadable:`, (err as any)?.message);
    return [];
  }
}

function writeAssignments(kind: LibraryKind, rows: ResourceAssignment[]): void {
  const json = JSON.stringify(rows, null, 2);
  let written = 0;
  let lastErr: unknown = null;
  for (const p of storePaths(kind)) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try { fs.writeFileSync(fd, json, 'utf-8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, p);
      written++;
    } catch (e) {
      lastErr = e;
    }
  }
  if (written === 0) throw new Error(`Could not save ${STORE_FILE[kind]}: ${(lastErr as any)?.message || 'write failed'}`);
}

class Mutex {
  private q: Promise<unknown> = Promise.resolve();
  run<T>(task: () => Promise<T> | T): Promise<T> {
    const r = this.q.then(() => task());
    this.q = r.catch(() => {});
    return r;
  }
}
const mutexes: Record<LibraryKind, Mutex> = { VIDEO: new Mutex(), DOCUMENT: new Mutex() };

async function acquireFileLock(kind: LibraryKind, timeoutMs = 8000): Promise<() => void> {
  const lockFile = path.join(path.dirname(storePaths(kind)[0]), `.${STORE_FILE[kind]}.lock`);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, `${process.pid}\n${Date.now()}`, 'utf-8');
      return () => {
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(lockFile); } catch {}
      };
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > 10000) { try { fs.unlinkSync(lockFile); } catch {} continue; }
      } catch {}
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  throw new Error('Assignments are busy (lock timeout). Please retry.');
}

/**
 * Locked read-modify-write. `fn` returns the new list (or null for "no change") and a result.
 * Destination uniqueness is re-checked on the final list before anything is written.
 */
export async function mutateAssignments<T>(
  kind: LibraryKind,
  fn: (rows: ResourceAssignment[]) => { rows: ResourceAssignment[] | null; result: T }
): Promise<T> {
  return mutexes[kind].run(async () => {
    const release = await acquireFileLock(kind);
    try {
      const current = readAssignments(kind);
      const { rows, result } = fn(current.map((r) => ({ ...r })));
      if (rows) {
        const seen = new Set<string>();
        for (const r of rows) {
          const k = destinationKey(r);
          if (seen.has(k)) throw new Error(`Duplicate assignment ${k} refused; nothing was changed.`);
          seen.add(k);
        }
        writeAssignments(kind, rows);
      }
      return result;
    } finally {
      release();
    }
  });
}
