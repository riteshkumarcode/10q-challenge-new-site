const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---- Phase 3.1C build hygiene ----------------------------------------------------------------
// Runtime databases must never be part of build output. next.config.ts excludes them from output
// file tracing; this script additionally (1) never copies a database artefact while mirroring,
// (2) strips any database artefact found inside a STANDALONE build directory (these are build
// copies; the real databases under <repo>/database and frontend/database are never touched), and
// (3) fails the build if any remain.
const DB_FILE_RE = /\.(db|db-wal|db-shm|db-journal|sqlite|sqlite3)$/i;
const DB_DIR_RE = /^(pg_commerce_|pg_content_)/i;
// Phase 3.1D: student-generated runtime data is treated exactly like a database: never shipped.
// (Content JSON such as courses.json / questions.json is build input and stays.) Keep this list in
// step with MUTABLE_STUDENT_JSON_STORES in frontend/lib/storage/runtime-store.ts.
const STUDENT_JSON_STORES = new Set(['test-attempts.json', 'doubts.json']);
const STUDENT_DIRS = new Set(['doubt_attachments']);
function isDatabaseArtifact(p) {
  const base = path.basename(p);
  if (DB_FILE_RE.test(base) || DB_DIR_RE.test(base)) return true;
  if (STUDENT_JSON_STORES.has(base.toLowerCase()) && path.basename(path.dirname(p)).toLowerCase() === 'data') return true;
  if (STUDENT_DIRS.has(base.toLowerCase())) return true;
  // Phase 3.1E: mutable content records (data/*.json) and private uploads (storage/) directly
  // inside a standalone root are never shipped either: production reads them from DATA_STORE_DIR.
  if (base === 'data' || base === 'storage') {
    const parent = path.basename(path.dirname(p));
    const grandParent = path.basename(path.dirname(path.dirname(p)));
    if (parent === 'standalone' || (parent === 'frontend' && grandParent === 'standalone')) return true;
  }
  // The runtime "database" folder directly inside a standalone root (standalone/database or
  // standalone/frontend/database). Route folders that happen to be named "database" elsewhere in
  // .next are not matched; the repository's own database/ folders are never inside standalone.
  if (base !== 'database') return false;
  const parent = path.basename(path.dirname(p));
  const grandParent = path.basename(path.dirname(path.dirname(p)));
  return parent === 'standalone' || (parent === 'frontend' && grandParent === 'standalone');
}
const notDatabaseArtifact = (src) => !isDatabaseArtifact(src);

function findDatabaseArtifacts(dir) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (isDatabaseArtifact(p)) { found.push(p); continue; }
      if (e.isDirectory()) walk(p);
    }
  })(dir);
  return found;
}

function stripDatabaseArtifacts(stDir, protectedPaths) {
  for (const p of findDatabaseArtifacts(stDir)) {
    const abs = path.resolve(p);
    if (protectedPaths.some((q) => abs === q || abs.startsWith(q + path.sep))) {
      throw new Error(`[sync-build] refusing to remove ${abs}: it is a real database location, not build output`);
    }
    const isFile = fs.statSync(abs).isFile();
    const detail = isFile ? ` (${fs.statSync(abs).size} bytes, sha256 ${crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex').slice(0, 16)}…)` : ' (directory)';
    fs.rmSync(abs, { recursive: true, force: true });
    console.log(`[sync-build] ✓ Removed runtime data artefact (database / student data) from build output: ${abs}${detail}`);
  }
}

function syncDirectory(src, dest) {
  if (!fs.existsSync(src)) {
    return false;
  }
  try {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    fs.cpSync(src, dest, { recursive: true, force: true, filter: notDatabaseArtifact });
    return true;
  } catch (err) {
    console.error(`[sync-build] Error copying ${src} to ${dest}:`, err.message);
    return false;
  }
}

// Determine root directory regardless of current working directory
let rootDir = process.cwd();
if (fs.existsSync(path.join(rootDir, 'frontend', 'app')) || fs.existsSync(path.join(rootDir, 'frontend', 'package.json'))) {
  // Already in root
} else if (path.basename(rootDir) === 'frontend' && fs.existsSync(path.join(rootDir, '..', 'package.json'))) {
  // Inside frontend subdirectory
  rootDir = path.resolve(rootDir, '..');
} else if (fs.existsSync(path.resolve(__dirname, '..', 'frontend'))) {
  rootDir = path.resolve(__dirname, '..');
}

const frontendNext = path.join(rootDir, 'frontend', '.next');
const rootNext = path.join(rootDir, '.next');
const frontendPublic = path.join(rootDir, 'frontend', 'public');
const rootPublic = path.join(rootDir, 'public');

console.log(`[sync-build] Synchronizing Next.js output directory...`);
console.log(`[sync-build] Source: ${frontendNext}`);
console.log(`[sync-build] Destination: ${rootNext}`);

// The repository's real database locations: never removed or modified by this script.
const protectedDbPaths = [
  path.join(rootDir, 'database'), path.join(rootDir, 'frontend', 'database'),
  // Phase 3.1D: the repository's development data/ and storage/ folders are never build output.
  path.join(rootDir, 'data'), path.join(rootDir, 'frontend', 'data'),
  path.join(rootDir, 'storage'), path.join(rootDir, 'frontend', 'storage'),
].map((p) => path.resolve(p));

// 0. Strip database artefacts from the fresh standalone output before anything is mirrored.
stripDatabaseArtifacts(path.join(frontendNext, 'standalone'), protectedDbPaths);

// Phase 3.1C: the root mirrors (<root>/.next and <root>/standalone) are DERIVED output and are
// rebuilt from scratch on every build. Previously cpSync only overwrote: (a) the Next dev-server
// cache (.next/dev) contains symlinks, so every mirror attempt failed part-way with EEXIST and the
// root .next became a stale mix of old and new files (old server chunks, old manifests); (b) the
// root standalone/ was copied only when absent, so it was never refreshed. Neither the dev-server
// cache nor the compiler cache is part of a production build, so neither is mirrored. A failed
// mirror now stops the build instead of leaving stale code behind.
const MIRROR_SKIP = new Set([path.join(frontendNext, 'dev'), path.join(frontendNext, 'cache')].map((p) => path.resolve(p)));
const DERIVED_MIRRORS = new Set([rootNext, path.join(rootDir, 'standalone')].map((p) => path.resolve(p)));
function replaceMirror(src, dest) {
  const target = path.resolve(dest);
  if (!DERIVED_MIRRORS.has(target) || target === path.resolve(frontendNext) || protectedDbPaths.some((q) => q === target || q.startsWith(target + path.sep))) {
    throw new Error(`[sync-build] refusing to replace ${target}: not a derived build mirror`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(src, target, {
    recursive: true,
    force: true,
    filter: (p) => notDatabaseArtifact(p) && !MIRROR_SKIP.has(path.resolve(p)) && !mirroredAsJunction(p, src, target),
  });
}

// Windows only: a directory symlink in the build output (Next writes one into standalone/ when
// node_modules is itself a link, e.g. a junction in a local worktree) cannot be recreated by cpSync
// without the symlink privilege (EPERM). Recreate it as a junction, which needs no privilege and
// points at the same absolute target. Returns true when handled (cpSync then skips the entry).
// Other platforms (the Linux / Docker production build) are unchanged.
function mirroredAsJunction(p, srcRoot, destRoot) {
  if (process.platform !== 'win32') return false;
  let st;
  try { st = fs.lstatSync(p); } catch { return false; }
  if (!st.isSymbolicLink()) return false;
  const linkTarget = path.resolve(path.dirname(p), fs.readlinkSync(p));
  let isDir = false;
  try { isDir = fs.statSync(linkTarget).isDirectory(); } catch { return false; }
  if (!isDir) return false;
  const dest = path.join(destRoot, path.relative(srcRoot, p));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  fs.symlinkSync(linkTarget, dest, 'junction');
  return true;
}

// 1. Mirror frontend/.next to root .next (fresh copy)
if (fs.existsSync(frontendNext)) {
  try {
    replaceMirror(frontendNext, rootNext);
    console.log(`[sync-build] ✓ Successfully mirrored frontend/.next -> .next (repository root, rebuilt; dev/ and cache/ not mirrored)`);
  } catch (err) {
    console.error(`[sync-build] FAIL: could not mirror frontend/.next -> .next: ${err.message}`);
    process.exit(1);
  }
  // 1b. Root standalone/ mirrors the fresh .next/standalone (previously only created when absent).
  if (fs.existsSync(path.join(rootNext, 'standalone'))) {
    try {
      replaceMirror(path.join(rootNext, 'standalone'), path.join(rootDir, 'standalone'));
      console.log(`[sync-build] ✓ Mirrored .next/standalone -> standalone (repository root, rebuilt)`);
    } catch (err) {
      console.error(`[sync-build] FAIL: could not mirror .next/standalone -> standalone: ${err.message}`);
      process.exit(1);
    }
  }
} else {
  console.warn(`[sync-build] Warning: Source ${frontendNext} does not exist yet.`);
}

// 2. Mirror public folder to root
if (fs.existsSync(frontendPublic)) {
  syncDirectory(frontendPublic, rootPublic);
  console.log(`[sync-build] ✓ Successfully mirrored frontend/public -> public (repository root)`);
}

// 3. Process standalone output for platforms like Hostinger
const staticSrc = fs.existsSync(path.join(rootNext, 'static')) 
  ? path.join(rootNext, 'static') 
  : path.join(frontendNext, 'static');

// frontend/public is the source of truth. The repository-root public/ is only a derived mirror and may hold
// stale files (cpSync never deletes), so it is used only when frontend/public is absent.
const publicSrc = fs.existsSync(frontendPublic) ? frontendPublic : rootPublic;

// Setup standalone targets
const standaloneLocations = [
  path.join(rootNext, 'standalone'),
  path.join(frontendNext, 'standalone'),
  path.join(rootDir, 'standalone'), // also expose at root/standalone if platform checks there
];

standaloneLocations.forEach((stDir) => {
  if (fs.existsSync(stDir)) {
    // The nested copies (standalone/frontend/...) are only made for a nested server layout
    // (standalone/frontend/server.js). The standalone server at standalone/server.js serves
    // standalone/public and standalone/.next/static; nested copies beside it were never read and
    // doubled the image size (public/ alone is ~240 MB).
    const nested = fs.existsSync(path.join(stDir, 'frontend', 'server.js'));
    if (fs.existsSync(staticSrc)) {
      syncDirectory(staticSrc, path.join(stDir, '.next', 'static'));
      if (nested) syncDirectory(staticSrc, path.join(stDir, 'frontend', '.next', 'static'));
    }
    if (fs.existsSync(publicSrc)) {
      syncDirectory(publicSrc, path.join(stDir, 'public'));
      if (nested) syncDirectory(publicSrc, path.join(stDir, 'frontend', 'public'));
    }
    // Ensure a top-level server.js exists in standalone directory
    const directServer = path.join(stDir, 'server.js');
    const nestedServer = path.join(stDir, 'frontend', 'server.js');
    if (!fs.existsSync(directServer) && fs.existsSync(nestedServer)) {
      try {
        fs.writeFileSync(
          directServer,
          "const path = require('path');\nconst targetDir = path.join(__dirname, 'frontend');\nprocess.chdir(targetDir);\nrequire(path.join(targetDir, 'server.js'));\n"
        );
        console.log(`[sync-build] ✓ Created top-level standalone launcher at ${directServer}`);
      } catch (e) {
        console.error(`[sync-build] Failed to create launcher:`, e.message);
      }
    }
  }
});

// 3b. Phase 4.2: package the REGISTERED schema migrations with every standalone output. The server
// reads them at runtime (<cwd>/../migrations from standalone/frontend). Drafts and templates are never
// shipped. A missing required file stops the build: schema creation must never be skipped silently.
const REQUIRED_MIGRATIONS = [
  'commerce/01_init_commerce_schema.sql', 'commerce/02_settlement_procedure.sql',
  'commerce/03_orders_coupons_settlement_schema.sql', 'commerce/04_invoices_schema.sql',
  'commerce/05_enrolment_corrections.sql', 'commerce/06_entitlement_lifecycle.sql',
  'commerce/07_order_lifecycle.sql', 'commerce/08_student_uuid.sql', 'commerce/09_owner_test_enrollment.sql',
  'learning/01_init_learning_schema.sql', 'learning/02_doubts_and_notes_schema.sql', 'learning/03_topic_progress_context.sql',
  'content/01_blog_cms_schema.sql', 'content/02_preview_tokens_schema.sql',
];
const migrationsSrc = path.join(rootDir, 'migrations');
const missingSrc = REQUIRED_MIGRATIONS.filter((m) => !fs.existsSync(path.join(migrationsSrc, m)));
if (missingSrc.length) {
  console.error(`[sync-build] FAIL: required migrations missing from the repository: ${missingSrc.join(', ')}`);
  process.exit(1);
}
for (const stDir of [...new Set([...standaloneLocations, path.join(rootDir, 'standalone')])]) {
  if (!fs.existsSync(stDir)) continue;
  const dest = path.join(stDir, 'migrations');
  fs.rmSync(dest, { recursive: true, force: true });
  for (const m of REQUIRED_MIGRATIONS) {
    fs.mkdirSync(path.dirname(path.join(dest, m)), { recursive: true });
    fs.copyFileSync(path.join(migrationsSrc, m), path.join(dest, m));
  }
  const bad = REQUIRED_MIGRATIONS.filter((m) => !fs.existsSync(path.join(dest, m)));
  if (bad.length) { console.error(`[sync-build] FAIL: migrations not packaged into ${dest}: ${bad.join(', ')}`); process.exit(1); }
}
console.log(`[sync-build] ✓ Packaged ${REQUIRED_MIGRATIONS.length} registered migrations into standalone/migrations (drafts excluded).`);

// 4. Final guarantee: no database artefact anywhere in standalone output (stale copies included).
for (const stDir of [...standaloneLocations, path.join(rootDir, 'standalone')]) {
  stripDatabaseArtifacts(stDir, protectedDbPaths);
}
const leftover = [...new Set([...standaloneLocations, path.join(rootDir, 'standalone')])].flatMap(findDatabaseArtifacts);
if (leftover.length) {
  console.error(`[sync-build] FAIL: database artefacts remain in build output:\n  ${leftover.join('\n  ')}`);
  process.exit(1);
}
console.log('[sync-build] ✓ Build output contains no database files and no student runtime data.');

const rootValid = fs.existsSync(rootNext) && (fs.existsSync(path.join(rootNext, 'BUILD_ID')) || fs.existsSync(path.join(rootNext, 'server')));
const standaloneValid = fs.existsSync(path.join(rootNext, 'standalone')) || fs.existsSync(path.join(rootDir, 'standalone'));
console.log(`[sync-build] Root .next valid: ${rootValid}`);
console.log(`[sync-build] Standalone server bundle valid: ${standaloneValid}`);
