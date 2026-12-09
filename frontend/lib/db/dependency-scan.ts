// ==============================================================================
// 10Q CHALLENGE — referential-integrity dependency scan for JSON stores
//
// Delete guards must see references wherever a store actually lives. The JSON stores
// resolve DATA_STORE_DIR first (production persistent storage) and then cwd-relative
// mirrors, so a guard that reads only cwd paths can miss real references in production.
// This helper reads EVERY candidate location and returns the union (deduplicated by id,
// or by full JSON when a row has no id). Any reference found anywhere blocks deletion.
// It reads raw JSON (no store modules imported) so it is safe to use inside the store
// modules without circular imports.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import { storeFilePaths } from '../storage/runtime-store';

export function dependencyCandidatePaths(filename: string): string[] {
  // Phase 3.1E: with persistent storage only the authoritative store is scanned.
  return storeFilePaths(filename, () => legacyDependencyCandidatePaths(filename));
}

function legacyDependencyCandidatePaths(filename: string): string[] {
  const cwd = process.cwd();
  const persistentDir = process.env.DATA_STORE_DIR?.trim();
  const candidates = [
    ...(persistentDir ? [path.resolve(persistentDir, 'data', filename), path.resolve(persistentDir, filename)] : []),
    path.resolve(cwd, 'data', filename),
    path.resolve(cwd, 'frontend', 'data', filename),
    path.resolve(cwd, '..', 'data', filename),
  ];
  return [...new Set(candidates)];
}

export function readJsonArrayUnion<T = any>(filename: string): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const p of dependencyCandidatePaths(filename)) {
    try {
      if (!fs.existsSync(p)) continue;
      const raw = fs.readFileSync(p, 'utf-8');
      if (!raw.trim()) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      for (const row of parsed) {
        const key = row && typeof row === 'object' && row.id !== undefined && row.id !== null ? `id:${String(row.id)}` : `json:${JSON.stringify(row)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(row);
      }
    } catch (err) {
      // A corrupt mirror must not hide references held in another location.
      console.error(`[dependency-scan] Could not read ${filename} candidate`, (err as Error)?.message);
    }
  }
  return out;
}

/** Count rows in `filename` whose `field` equals `id`. */
export function countReferences(filename: string, field: string, id: number): { count: number; sample?: any } {
  const rows = readJsonArrayUnion(filename).filter((r: any) => r && Number(r[field]) === Number(id));
  return { count: rows.length, sample: rows[0] };
}
