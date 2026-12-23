// ==============================================================================
// 10Q CHALLENGE — production storage startup gate (Phase 3.1E). Node.js runtime only.
//
// In production the server REFUSES TO START (exit 78, EX_CONFIG) unless persistent storage is safe
// (see productionStorageProblems in lib/storage/runtime-store.ts): DATA_STORE_DIR set, existing,
// writable, outside the application and build output, a single storage root, no conflicting store
// copies, required content stores present. Not run during `next build` or in development.
// ==============================================================================
import { productionStorageProblems } from './lib/storage/runtime-store';
import { productionEnvironmentProblems } from './lib/config/production-env';

if (process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') {
  const problems = productionStorageProblems();
  if (problems.length === 0) {
    console.log('[10Q Storage] Persistent storage verified (DATA_STORE_DIR).');
  } else {
    console.error('[10Q Storage] REFUSING TO START: unsafe persistent storage configuration.');
    for (const p of problems) console.error(`[10Q Storage]  - ${p}`);
    process.exit(78);
  }
  // Phase 4.2: required production configuration (names and rules only; values are never printed).
  // NEXT_PUBLIC_APP_URL below is the value compiled into this build.
  const envProblems = productionEnvironmentProblems(process.env, process.env.NEXT_PUBLIC_APP_URL);
  if (envProblems.length === 0) {
    console.log('[10Q Config] Production configuration verified.');
  } else {
    console.error('[10Q Config] REFUSING TO START: invalid production configuration.');
    for (const p of envProblems) console.error(`[10Q Config]  - ${p}`);
    process.exit(78);
  }
}

// Excel question imports: roll back any import a crash or restart left before its commit point
// (journal status PENDING), before this instance accepts a new import. Never blocks startup.
if (process.env.NEXT_PHASE !== 'phase-production-build') {
  void (async () => {
    try {
      const { recoverInterruptedImports } = await import('./lib/testseries/import-commit');
      const { withImportLock } = await import('./lib/testseries/question-import');
      const r = await withImportLock(() => recoverInterruptedImports('recovery at server start'));
      if (r.length) console.warn(`[import-recovery] ${r.length} unfinished import(s) handled at start: ${r.map((x) => `${x.importId} ${x.ok ? 'rolled back' : 'INCOMPLETE'}`).join(', ')}`);
    } catch (e: any) {
      console.error('[import-recovery] could not run at start:', e?.message || e);
    }
  })();
}
