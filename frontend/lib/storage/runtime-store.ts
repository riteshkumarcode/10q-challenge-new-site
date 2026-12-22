// ==============================================================================
// 10Q CHALLENGE — runtime (mutable) storage resolution (Phase 3.1D)
//
// Student-generated data (test attempts, doubts, doubt attachments, uploaded documents, and the
// PGlite commerce/learning database when PGlite is used) must live in persistent storage OUTSIDE
// any build or deployment directory, so a rebuild/redeploy can neither ship it nor overwrite it.
//
// Rules (all environments):
//   * DATA_STORE_DIR configured  -> ONLY that directory is used. No fallback to the repository's
//                                   data/ or storage/ folders, ever.
//   * DATA_STORE_DIR inside build output (.next/, standalone/) -> refused.
// Production (NODE_ENV=production):
//   * DATA_STORE_DIR missing or not an existing directory -> RuntimeStoreUnavailableError
//     (fail safe: nothing is created in the application folder, nothing is read from it).
// Development without DATA_STORE_DIR:
//   * null is returned and callers use their documented local-development folders.
// ==============================================================================
import fs from 'fs';
import path from 'path';

export class RuntimeStoreUnavailableError extends Error {
  constructor(message: string) {
    super(`[FAIL-SAFE RUNTIME STORAGE] ${message}`);
    this.name = 'RuntimeStoreUnavailableError';
  }
}

/** File names of student-mutable JSON stores that must never be shipped in a build. */
export const MUTABLE_STUDENT_JSON_STORES = ['test-attempts.json', 'doubts.json'] as const;

/** True when the path lies inside a Next.js build output tree. */
export function isInsideBuildOutput(p: string): boolean {
  const parts = path.resolve(p).split(/[\\/]+/);
  return parts.includes('.next') || parts.includes('standalone');
}

/**
 * The persistent root for mutable student data, or null in development without DATA_STORE_DIR.
 * Throws RuntimeStoreUnavailableError when the configuration is unsafe.
 */
export function mutableStoreRoot(store: string): string | null {
  const configured = process.env.DATA_STORE_DIR?.trim();
  const isProduction = process.env.NODE_ENV === 'production';
  if (!configured) {
    if (isProduction) {
      throw new RuntimeStoreUnavailableError(`DATA_STORE_DIR is not configured; the ${store} store cannot be used in production.`);
    }
    return null;
  }
  const root = path.resolve(configured);
  if (isInsideBuildOutput(root)) {
    throw new RuntimeStoreUnavailableError(`DATA_STORE_DIR points inside build output (${root}); the ${store} store must be outside .next/ and standalone/.`);
  }
  if (isProduction) {
    let ok = false;
    try { ok = fs.statSync(root).isDirectory(); } catch { ok = false; }
    if (!ok) throw new RuntimeStoreUnavailableError(`DATA_STORE_DIR (${root}) does not exist or is not a directory; the ${store} store is unavailable.`);
    // Phase 3.1E: never inside (or containing) the running application directory.
    const app = path.resolve(process.cwd());
    if (isWithin(root, app) || isWithin(app, root)) {
      throw new RuntimeStoreUnavailableError(`DATA_STORE_DIR (${root}) overlaps the application directory (${app}); persistent data must live outside the deployed application.`);
    }
  }
  return root;
}

const isWithin = (child: string, parent: string) => {
  const r = path.relative(parent, child);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

// ==============================================================================
// Phase 3.1E — content and application data stores
//
// Every JSON store (content, configuration, learning) resolves its file through storeFilePaths():
//   * DATA_STORE_DIR configured (always in production): ONLY inside it. Two layouts exist in
//     deployed stores and both are honoured: <root>/data/<file> (canonical) and <root>/<file>
//     (legacy). If both exist with DIFFERENT content the store refuses to operate
//     (RuntimeStoreConflictError) instead of guessing which one is authoritative; if both exist with
//     the same content (formatting / line endings ignored) both are kept in sync by the writers.
//     A missing file is created in the canonical location on first write; it is NEVER seeded from
//     the application folder (use scripts/init-content-store.js, an explicit owner step).
//   * Development without DATA_STORE_DIR: the documented local folders (legacy behaviour).
// ==============================================================================
export class RuntimeStoreConflictError extends Error {
  constructor(message: string) {
    super(`[STORE CONFLICT] ${message}`);
    this.name = 'RuntimeStoreConflictError';
  }
}

function sameJsonContent(a: string, b: string): boolean {
  try {
    const ra = fs.readFileSync(a, 'utf-8');
    const rb = fs.readFileSync(b, 'utf-8');
    if (ra === rb) return true;
    if (!ra.trim() && !rb.trim()) return true;
    return JSON.stringify(JSON.parse(ra)) === JSON.stringify(JSON.parse(rb));
  } catch {
    return false;
  }
}

/** Both candidate locations of a JSON store inside a persistent root: [canonical, legacy]. */
export function persistentStoreCandidates(root: string, file: string): [string, string] {
  return [path.join(root, 'data', file), path.join(root, file)];
}

/**
 * Inspect one store inside a persistent root. Never writes.
 * state: 'missing' | 'canonical' | 'legacy' | 'both-equal' | 'conflict'
 */
export function inspectPersistentStore(root: string, file: string): { state: 'missing' | 'canonical' | 'legacy' | 'both-equal' | 'conflict'; paths: string[] } {
  const [canonical, legacy] = persistentStoreCandidates(root, file);
  const c = fs.existsSync(canonical), l = fs.existsSync(legacy);
  if (c && l) return sameJsonContent(canonical, legacy) ? { state: 'both-equal', paths: [canonical, legacy] } : { state: 'conflict', paths: [canonical, legacy] };
  if (c) return { state: 'canonical', paths: [canonical] };
  if (l) return { state: 'legacy', paths: [legacy] };
  return { state: 'missing', paths: [] };
}

/**
 * Authoritative file paths for a JSON store. Readers use the first existing path; writers write
 * every returned path. `legacyPaths` is used ONLY in development without DATA_STORE_DIR.
 */
export function storeFilePaths(file: string, legacyPaths: () => string[]): string[] {
  const root = mutableStoreRoot(file);
  if (!root) return legacyPaths();
  const s = inspectPersistentStore(root, file);
  if (s.state === 'conflict') {
    throw new RuntimeStoreConflictError(`${file} exists in both ${s.paths[0]} and ${s.paths[1]} with different content; resolve which copy is authoritative before the store can be used.`);
  }
  if (s.paths.length) return s.paths;
  const [canonical] = persistentStoreCandidates(root, file);
  return [canonical];
}

/** Directories holding the JSON stores (for code that scans several stores at once). */
export function storeBaseDirs(legacyDirs: () => string[]): string[] {
  const root = mutableStoreRoot('content');
  if (!root) return legacyDirs();
  return [path.join(root, 'data'), root];
}

/**
 * Strict read of a JSON array store inside a persistent root: missing -> [], corrupted -> throws
 * (never treated as empty, so a write can never replace recoverable data).
 */
export function readStoreArrayStrict<T = any>(paths: string[]): T[] {
  const parsed = readStoreJsonStrict(paths);
  if (parsed === undefined) return [];
  if (!Array.isArray(parsed)) throw new Error(`[DATA_INTEGRITY_ERROR] ${paths.find((p) => fs.existsSync(p))} does not contain a JSON array.`);
  return parsed as T[];
}

/**
 * Strict read of any JSON store inside a persistent root: missing / blank -> undefined, corrupted ->
 * throws. Readers and read-modify-write paths use it so that a store is NEVER reset to defaults or
 * overwritten because it could not be parsed (the file is left untouched for recovery).
 */
export function readStoreJsonStrict(paths: string[]): unknown {
  const file = paths.find((p) => fs.existsSync(p));
  if (!file) return undefined;
  const raw = fs.readFileSync(file, 'utf-8');
  if (!raw.trim()) return undefined;
  try { return JSON.parse(raw); } catch {
    throw new Error(`[DATA_INTEGRITY_ERROR] Corrupted JSON in persistent file ${file}. Refusing to overwrite potentially recoverable data.`);
  }
}

/** Content stores a production deployment cannot serve without (they must be initialised explicitly). */
export const REQUIRED_CONTENT_STORES = [
  'courses.json', 'subjects.json', 'course-subjects.json', 'chapters.json', 'topics.json', 'exams.json',
  'test-series.json', 'questions.json', 'videos.json', 'documents.json',
] as const;

/** Every JSON store the application reads or writes (for inventory / conflict checks). */
export const ALL_JSON_STORES = [
  ...REQUIRED_CONTENT_STORES,
  'blogs.json', 'blog-categories.json', 'blog-authors.json', 'blog-redirects.json', 'seo-configs.json',
  'platform-settings.json', 'coupons.json', 'notifications.json', 'compatibility-snapshots.json',
  // PDF Library assignments (PDF → video / test series); optional: missing means "no assignments".
  'pdf-assignments.json',
  // Video Master bulk-import history (optional: missing means "no imports yet").
  'video-import-history.json',
  // Video Master Vimeo embed-check results (optional: missing means "not checked yet").
  'vimeo-checks.json',
  // Pages preserved from the legacy website (optional: missing means "none imported").
  'legacy-course-pages.json',
  // Reusable library: additional placements of videos / documents (optional: missing means none).
  'video-assignments.json', 'document-assignments.json',
  // Academic libraries: reuse placements of Chapter / Topic masters (optional: missing means none).
  'chapter-placements.json', 'topic-placements.json',
  // Central admin drafts (optional: missing means no drafts).
  'admin-drafts.json',
  // Course page CMS: drafts, published sections and revisions (optional: missing means none).
  'course-pages.json',
  // Test Series platform (optional: missing means none): exam patterns, marking schemes,
  // individual tests, course bundles and public detail pages.
  'exam-patterns.json', 'marking-schemes.json', 'test-papers.json', 'test-series-bundles.json', 'test-series-pages.json',
  // Exam categories (optional: missing means the built-in BITSAT / JEE Main / VITEEE list) and the
  // question-import history (optional: missing means no imports yet).
  'exam-categories.json', 'ts-question-imports.json',
  // Homepage announcement ticker + student video testimonials (optional: missing means the built-in
  // ticker list and no testimonials).
  'homepage-content.json',
  // Exam landing-page content (Exam Master > Website Content), media library metadata and
  // mentorship programmes (optional: missing means defaults / empty).
  'exam-pages.json', 'media-library.json', 'mentorship-programs.json', 'mentorship-page.json', 'mentorship-enrollments.json',
  ...MUTABLE_STUDENT_JSON_STORES,
] as const;

/**
 * Production startup check. Returns a list of problems; an empty list means the persistent storage
 * configuration is safe. Never writes (apart from a removed write probe file).
 */
export function productionStorageProblems(): string[] {
  const problems: string[] = [];
  const configured = process.env.DATA_STORE_DIR?.trim();
  if (!configured) return ['DATA_STORE_DIR is not set. Production requires an explicit persistent storage directory outside the application.'];
  const root = path.resolve(configured);
  let isDir = false;
  try { isDir = fs.statSync(root).isDirectory(); } catch {}
  if (!isDir) return [`DATA_STORE_DIR (${root}) does not exist or is not a directory.`];
  if (isInsideBuildOutput(root)) problems.push(`DATA_STORE_DIR (${root}) is inside build output (.next/ or standalone/).`);
  const app = path.resolve(process.cwd());
  if (isWithin(root, app) || isWithin(app, root)) problems.push(`DATA_STORE_DIR (${root}) overlaps the application directory (${app}).`);
  for (const marker of ['package.json', '.next', 'server.js', 'next.config.ts']) {
    if (fs.existsSync(path.join(root, marker))) problems.push(`DATA_STORE_DIR (${root}) looks like an application directory (contains ${marker}).`);
  }
  // Write probe only for a directory already known to be outside the application (never create a
  // file — even briefly — inside the application or build output).
  if (problems.length === 0) {
    try {
      const probe = path.join(root, `.write-probe-${process.pid}`);
      fs.writeFileSync(probe, 'x');
      fs.unlinkSync(probe);
    } catch (e: any) {
      problems.push(`DATA_STORE_DIR (${root}) is not writable: ${e?.code || e?.message || 'error'}.`);
    }
  }
  const content = process.env.CONTENT_DATA_STORE_DIR?.trim();
  if (content && path.resolve(content) !== root) {
    problems.push(`CONTENT_DATA_STORE_DIR (${path.resolve(content)}) differs from DATA_STORE_DIR (${root}); production uses one authoritative storage root.`);
  }
  for (const file of ALL_JSON_STORES) {
    const s = inspectPersistentStore(root, file);
    if (s.state === 'conflict') problems.push(`${file}: both ${s.paths[0]} and ${s.paths[1]} exist with different content (conflict; resolve manually).`);
  }
  const missing = REQUIRED_CONTENT_STORES.filter((f) => inspectPersistentStore(root, f).state === 'missing');
  if (missing.length) problems.push(`required content stores missing in DATA_STORE_DIR: ${missing.join(', ')}. Initialise them explicitly with scripts/init-content-store.js.`);
  return problems;
}
