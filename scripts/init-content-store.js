#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — explicit content-store initialisation (Phase 3.1E). OWNER-RUN, DRY-RUN BY DEFAULT.
//
// Since Phase 3.1E the application never seeds a persistent store from its own folder. A new
// DATA_STORE_DIR is initialised once, explicitly, with this tool:
//
//   node scripts/init-content-store.js --source <content dir> --target <DATA_STORE_DIR> \
//        [--compare-source <second content dir>] [--documents-source <pdf dir>] --operator "<name>"
//   ... --confirm      (after reviewing the dry run)
//
// Rules:
//   * Only CONTENT / configuration stores are copied. Student data (test-attempts.json, doubts.json)
//     is never copied: learning history is never transplanted between environments. Retired stores
//     (coupons.json: coupons are PostgreSQL-only since Phase 4.3) are never copied either.
//   * Nothing in the target is ever overwritten: a store already present in either layout
//     (<target>/data/<file> or <target>/<file>) is SKIPPED and reported.
//   * --compare-source: if a file exists in both sources with different content (formatting and
//     line endings ignored) the tool REFUSES — it never guesses which copy is authoritative.
//   * The target must exist, be writable, and lie outside the repository, build output and source.
//   * Each copy is written to a temp file, renamed, then verified by SHA-256 against the source.
//     A manifest with every fingerprint is written to <target>/content-store-init-<ts>.manifest.json.
// Exit codes: 0 ok, 2 refused, 1 error.
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const STUDENT_STORES = new Set(['test-attempts.json', 'doubts.json']);
// Phase 4.3 (D-8 option A / P9): coupons live only in PostgreSQL commerce.coupons; the legacy JSON
// admin list is retired and must never seed a new data store (it holds unapproved test offers).
const RETIRED_STORES = new Set(['coupons.json']);
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const within = (c, p) => { const r = path.relative(p, c); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

class RefusedError extends Error {}
const refuse = (m) => { throw new RefusedError(m); };

function sameJson(a, b) {
  const ra = fs.readFileSync(a, 'utf8'), rb = fs.readFileSync(b, 'utf8');
  if (ra === rb) return true;
  try { return JSON.stringify(JSON.parse(ra)) === JSON.stringify(JSON.parse(rb)); } catch { return false; }
}

function plan(opts) {
  if (!opts.source || !opts.target) refuse('--source <content dir> and --target <DATA_STORE_DIR> are required (no defaults).');
  const source = path.resolve(opts.source), target = path.resolve(opts.target);
  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) refuse(`source is not a directory: ${source}`);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) refuse(`target does not exist (create the persistent directory first): ${target}`);
  if (within(target, REPO) || within(REPO, target)) refuse('target must be outside the repository / application.');
  if (/[\\/](\.next|standalone)([\\/]|$)/.test(target)) refuse('target must not be build output.');
  for (const m of ['package.json', '.next', 'server.js']) if (fs.existsSync(path.join(target, m))) refuse(`target looks like an application directory (contains ${m}).`);
  const compare = opts.compareSource ? path.resolve(opts.compareSource) : null;

  const files = fs.readdirSync(source).filter((f) => f.endsWith('.json') && fs.statSync(path.join(source, f)).isFile()).sort();
  const entries = [];
  const conflicts = [];
  for (const f of files) {
    const src = path.join(source, f);
    if (STUDENT_STORES.has(f)) { entries.push({ file: f, action: 'EXCLUDED_STUDENT_DATA' }); continue; }
    if (RETIRED_STORES.has(f)) { entries.push({ file: f, action: 'EXCLUDED_RETIRED_STORE' }); continue; }
    try { JSON.parse(fs.readFileSync(src, 'utf8')); } catch { conflicts.push(`${f}: source is not valid JSON`); continue; }
    if (compare && fs.existsSync(path.join(compare, f)) && !sameJson(src, path.join(compare, f))) {
      conflicts.push(`${f}: ${src} and ${path.join(compare, f)} differ in content`);
      continue;
    }
    const canonical = path.join(target, 'data', f), legacy = path.join(target, f);
    const existing = [canonical, legacy].filter((p) => fs.existsSync(p));
    if (existing.length) {
      entries.push({ file: f, action: 'SKIP_EXISTS', existing, existingSha256: existing.map(sha), sourceSha256: sha(src), sameAsSource: existing.every((p) => sameJson(p, src)) });
    } else {
      entries.push({ file: f, action: 'COPY', from: src, to: canonical, sourceSha256: sha(src) });
    }
  }
  const docs = [];
  if (opts.documentsSource) {
    const ds = path.resolve(opts.documentsSource);
    if (!fs.existsSync(ds)) refuse(`documents source not found: ${ds}`);
    for (const f of fs.readdirSync(ds).filter((x) => /\.pdf$/i.test(x)).sort()) {
      const to = path.join(target, 'storage', 'documents', f);
      docs.push(fs.existsSync(to) ? { file: f, action: 'SKIP_EXISTS', sha256: sha(to) } : { file: f, action: 'COPY', from: path.join(ds, f), to, sourceSha256: sha(path.join(ds, f)) });
    }
  }
  return { source, target, compareSource: compare, entries, documents: docs, conflicts };
}

function apply(p, operator) {
  if (p.conflicts.length) refuse(`source conflicts — resolve which copy is authoritative first:\n  ${p.conflicts.join('\n  ')}`);
  if (!operator || String(operator).trim().length < 2) refuse('--operator "<name>" is required with --confirm.');
  const copied = [];
  for (const e of [...p.entries, ...p.documents].filter((x) => x.action === 'COPY')) {
    if (fs.existsSync(e.to)) refuse(`${e.to} appeared since the plan; nothing is ever overwritten.`);
    fs.mkdirSync(path.dirname(e.to), { recursive: true });
    const tmp = `${e.to}.tmp-${process.pid}`;
    fs.copyFileSync(e.from, tmp);
    fs.renameSync(tmp, e.to);
    const got = sha(e.to);
    if (got !== e.sourceSha256) throw new Error(`verification failed for ${e.to}`);
    copied.push({ file: e.file, to: e.to, sha256: got });
  }
  const manifest = {
    kind: '10q-content-store-init', at: new Date().toISOString(), operator: String(operator).trim(),
    source: p.source, target: p.target, copied,
    skipped: [...p.entries, ...p.documents].filter((x) => x.action !== 'COPY'),
  };
  const mf = path.join(p.target, `content-store-init-${manifest.at.replace(/[:.]/g, '-')}.manifest.json`);
  fs.writeFileSync(mf, JSON.stringify(manifest, null, 2));
  return { manifestPath: mf, copied: copied.length };
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--confirm') o.confirm = true;
    else if (a.startsWith('--')) { o[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[i + 1]; i++; }
  }
  return o;
}

function main(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  try {
    const p = plan(a);
    console.log(`${a.confirm ? 'APPLY' : 'DRY RUN (nothing written)'}: ${p.source} -> ${p.target}`);
    for (const e of p.entries) console.log(`  ${e.action.padEnd(22)} ${e.file}${e.action === 'SKIP_EXISTS' ? (e.sameAsSource ? ' (same content)' : ' (DIFFERENT content kept untouched)') : ''}`);
    for (const d of p.documents) console.log(`  ${d.action.padEnd(22)} storage/documents/${d.file}`);
    if (p.conflicts.length) console.log(`  CONFLICTS:\n    ${p.conflicts.join('\n    ')}`);
    if (!a.confirm) return p.conflicts.length ? 2 : 0;
    const r = apply(p, a.operator);
    console.log(`Copied ${r.copied} file(s); manifest ${r.manifestPath}`);
    return 0;
  } catch (e) {
    if (e instanceof RefusedError) { console.error(`[REFUSED] ${e.message}`); return 2; }
    console.error(`[ERROR] ${e.message}`);
    return 1;
  }
}

module.exports = { main, plan, apply, RefusedError };
if (require.main === module) process.exit(main());
