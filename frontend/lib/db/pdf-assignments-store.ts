// ==============================================================================
// PDF assignment store — the relationship records between a library PDF (documents.json) and the
// destinations it is attached to:
//   PDF → Video         (targetType 'VIDEO',       targetId = videos.json id)
//   PDF → Test Series   (targetType 'TEST_SERIES', targetId = test-series.json id)
//
// Content lives in JSON stores (no SQL foreign keys), so the constraints are enforced here, under a
// lock, on every write:
//   * unique (documentId, targetType, targetId) — a PDF is never assigned twice to one destination;
//   * documentId / targetId must reference existing records (checked by lib/db/pdf-library.ts);
//   * a PDF with assignments cannot be deleted (lib/db/documents.ts → deleteDocument).
// The physical file is stored ONCE (documents.json → storage/documents); assignments only reference it.
// This module deliberately imports nothing from the content stores (no import cycles).
// ==============================================================================
import fs from 'fs';
import path from 'path';
import { storeFilePaths, mutableStoreRoot, readStoreArrayStrict } from '../storage/runtime-store';

export const PDF_TARGET_TYPES = ['VIDEO', 'TEST_SERIES'] as const;
export type PdfTargetType = (typeof PDF_TARGET_TYPES)[number];

export interface PdfAssignmentRecord {
  id: number;
  documentId: number;
  targetType: PdfTargetType;
  targetId: number;
  assignedAt: string;
  assignedBy: string;
}

export function isPdfTargetType(v: unknown): v is PdfTargetType {
  return typeof v === 'string' && (PDF_TARGET_TYPES as readonly string[]).includes(v);
}

export const assignmentKey = (documentId: number, targetType: PdfTargetType, targetId: number) =>
  `${Number(documentId)}|${targetType}|${Number(targetId)}`;

const STORE = 'pdf-assignments.json';

function legacyPaths(): string[] {
  const cwd = process.cwd();
  const dirs = [path.join(cwd, 'data'), path.join(cwd, 'frontend', 'data')].filter((d) => fs.existsSync(d));
  if (dirs.length === 0) {
    fs.mkdirSync(path.join(cwd, 'data'), { recursive: true });
    dirs.push(path.join(cwd, 'data'));
  }
  return dirs.map((d) => path.join(d, STORE));
}

function storePaths(): string[] {
  return storeFilePaths(STORE, legacyPaths);
}

/** All assignment records. Missing store → []; a corrupted persistent store throws (never reset). */
export function readPdfAssignments(): PdfAssignmentRecord[] {
  const paths = storePaths();
  if (mutableStoreRoot(STORE)) return readStoreArrayStrict<PdfAssignmentRecord>(paths);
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

/** Atomic write (temp file + rename) to every store path. Throws if nothing could be written. */
function writePdfAssignments(rows: PdfAssignmentRecord[]): void {
  const json = JSON.stringify(rows, null, 2);
  let written = 0;
  let lastErr: unknown = null;
  for (const p of storePaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tmp, json, 'utf-8');
      fs.renameSync(tmp, p);
      written++;
    } catch (e) {
      lastErr = e;
    }
  }
  if (written === 0) throw new Error(`Could not save PDF assignments: ${(lastErr as any)?.message || 'write failed'}`);
}

// ------------------------------------------------------------------ locking
class Mutex {
  private q: Promise<unknown> = Promise.resolve();
  run<T>(task: () => Promise<T> | T): Promise<T> {
    const r = this.q.then(() => task());
    this.q = r.catch(() => {});
    return r;
  }
}
const mutex = new Mutex();

/** Cross-process lock file next to the store (same scheme as the other content stores). */
async function acquireFileLock(timeoutMs = 8000): Promise<() => void> {
  const lockFile = path.join(path.dirname(storePaths()[0]), '.pdf-assignments.lock');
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
  throw new Error('PDF assignments are busy (lock timeout). Please retry.');
}

/**
 * Locked read-modify-write. `fn` returns the new list (or null for "no change") plus a result.
 * Uniqueness of (documentId, targetType, targetId) is re-checked on the final list before writing.
 */
export async function mutatePdfAssignments<T>(
  fn: (rows: PdfAssignmentRecord[]) => { rows: PdfAssignmentRecord[] | null; result: T }
): Promise<T> {
  return mutex.run(async () => {
    const release = await acquireFileLock();
    try {
      const current = readPdfAssignments();
      const { rows, result } = fn(current.map((r) => ({ ...r })));
      if (rows) {
        const seen = new Set<string>();
        for (const r of rows) {
          const k = assignmentKey(r.documentId, r.targetType, r.targetId);
          if (seen.has(k)) throw new Error(`Duplicate assignment ${k} refused.`);
          seen.add(k);
        }
        writePdfAssignments(rows);
      }
      return result;
    } finally {
      release();
    }
  });
}

export function assignmentsForDocument(documentId: number): PdfAssignmentRecord[] {
  return readPdfAssignments().filter((a) => Number(a.documentId) === Number(documentId));
}

export function assignmentsForTarget(targetType: PdfTargetType, targetId: number): PdfAssignmentRecord[] {
  return readPdfAssignments().filter((a) => a.targetType === targetType && Number(a.targetId) === Number(targetId));
}
