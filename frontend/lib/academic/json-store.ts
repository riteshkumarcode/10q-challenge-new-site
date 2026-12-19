// ==============================================================================
// 10Q CHALLENGE — generic locked JSON array store (academic placements, ordering, drafts)
//
// Same guarantees as the library assignment stores (lib/library/assignment-store.ts):
//   * resolution through storeFilePaths (DATA_STORE_DIR only in production, never the app folder);
//   * strict reads: a missing file is [], a corrupted file THROWS and is never overwritten;
//   * atomic writes: temp file + fsync + rename, every authoritative path kept in sync;
//   * process mutex + cross-process lock file around every read-modify-write.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import { storeFilePaths, mutableStoreRoot, readStoreArrayStrict } from '../storage/runtime-store';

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

export function jsonStorePaths(file: string): string[] {
  return storeFilePaths(file, legacyPaths(file));
}

/** All rows. Missing store -> []; corrupted store throws. */
export function readJsonArray<T>(file: string): T[] {
  const paths = jsonStorePaths(file);
  if (mutableStoreRoot(file)) return readStoreArrayStrict<T>(paths);
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, 'utf-8');
    if (!raw.trim()) return [];
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch {
      throw new Error(`[DATA_INTEGRITY_ERROR] Corrupted JSON in ${p}. Refusing to overwrite potentially recoverable data.`);
    }
    if (!Array.isArray(parsed)) throw new Error(`[DATA_INTEGRITY_ERROR] ${p} does not contain a JSON array.`);
    return parsed as T[];
  }
  return [];
}

/** Rows for readers that must degrade (public / student views): an unreadable store reads as []. */
export function readJsonArraySafe<T>(file: string): T[] {
  try {
    return readJsonArray<T>(file);
  } catch (err) {
    console.error(`[json-store] ${file} unreadable:`, (err as any)?.message);
    return [];
  }
}

export function writeJsonArray<T>(file: string, rows: T[]): void {
  const json = JSON.stringify(rows, null, 2);
  let written = 0;
  let lastErr: unknown = null;
  for (const p of jsonStorePaths(file)) {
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
  if (written === 0) throw new Error(`Could not save ${file}: ${(lastErr as any)?.message || 'write failed'}`);
}

class Mutex {
  private q: Promise<unknown> = Promise.resolve();
  run<T>(task: () => Promise<T> | T): Promise<T> {
    const r = this.q.then(() => task());
    this.q = r.catch(() => {});
    return r;
  }
}
const g = globalThis as any;
const mutexes: Map<string, Mutex> = g.__tenqJsonStoreMutexes || (g.__tenqJsonStoreMutexes = new Map());
const mutexFor = (key: string) => {
  let m = mutexes.get(key);
  if (!m) { m = new Mutex(); mutexes.set(key, m); }
  return m;
};

async function acquireFileLock(files: string[], timeoutMs = 10000): Promise<() => void> {
  const releases: Array<() => void> = [];
  try {
    for (const file of [...files].sort()) {
      const lockFile = path.join(path.dirname(jsonStorePaths(file)[0]), `.${file}.lock`);
      fs.mkdirSync(path.dirname(lockFile), { recursive: true });
      const start = Date.now();
      let got = false;
      while (Date.now() - start < timeoutMs) {
        try {
          const fd = fs.openSync(lockFile, 'wx');
          fs.writeFileSync(fd, `${process.pid}\n${Date.now()}`, 'utf-8');
          releases.push(() => {
            try { fs.closeSync(fd); } catch {}
            try { fs.unlinkSync(lockFile); } catch {}
          });
          got = true;
          break;
        } catch (err: any) {
          if (err?.code !== 'EEXIST') throw err;
          try {
            if (Date.now() - fs.statSync(lockFile).mtimeMs > 15000) { try { fs.unlinkSync(lockFile); } catch {} continue; }
          } catch {}
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      if (!got) throw new Error(`${file} is busy (lock timeout). Please retry.`);
    }
  } catch (e) {
    releases.reverse().forEach((r) => r());
    throw e;
  }
  return () => releases.reverse().forEach((r) => r());
}

/**
 * Locked read-modify-write over one or more stores. `fn` receives copies of every store's rows and
 * returns, per store, the new rows (or null for "unchanged") plus a result. `validate` runs on the
 * final rows of each store before anything is written; a throw aborts the whole operation.
 * Writes happen store by store after all validation passed (atomic per file).
 */
export async function mutateJsonStores<T>(
  files: string[],
  fn: (rows: Record<string, any[]>) => { rows: Record<string, any[] | null> | null; result: T },
  validate?: (file: string, rows: any[]) => void
): Promise<T> {
  const key = [...files].sort().join('+');
  // One mutex per file set; to serialize across overlapping sets we chain on every member file.
  const chain = [...files].sort().map(mutexFor);
  const runIn = (i: number, task: () => Promise<T>): Promise<T> => (i >= chain.length ? task() : chain[i].run(() => runIn(i + 1, task)));
  void key;
  return runIn(0, async () => {
    const release = await acquireFileLock(files);
    try {
      const current: Record<string, any[]> = {};
      for (const f of files) current[f] = readJsonArray<any>(f).map((r) => (r && typeof r === 'object' ? { ...r } : r));
      const { rows, result } = fn(current);
      if (rows) {
        for (const [f, next] of Object.entries(rows)) {
          if (next && validate) validate(f, next);
        }
        for (const [f, next] of Object.entries(rows)) {
          if (next) writeJsonArray(f, next);
        }
      }
      return result;
    } finally {
      release();
    }
  });
}

export const nextId = (rows: Array<{ id?: unknown }>) => rows.reduce((m, r) => Math.max(m, Number(r?.id) || 0), 0) + 1;

/**
 * Run `fn` holding the SAME advisory lock file a master module uses for its own writes
 * (`.<lockName>.lock` next to the store, e.g. `.chapters.lock`), so a write made here can never
 * interleave with a form save of that module. Times out with an error instead of writing unlocked.
 */
export async function withNamedLock<T>(storeFile: string, lockName: string, fn: () => Promise<T> | T, timeoutMs = 10000): Promise<T> {
  const lockFile = path.join(path.dirname(jsonStorePaths(storeFile)[0]), `.${lockName}.lock`);
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const start = Date.now();
  let fd: number | null = null;
  while (Date.now() - start < timeoutMs) {
    try {
      fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, `${process.pid}\n${Date.now()}`, 'utf-8');
      break;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > 10000) { try { fs.unlinkSync(lockFile); } catch {} continue; }
      } catch {}
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  if (fd === null) throw new Error(`${storeFile} is busy (lock timeout). Please retry.`);
  try {
    return await fn();
  } finally {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lockFile); } catch {}
  }
}
