/**
 * Visibility of records written by the Excel import.
 *
 * An import writes its questions, Chapter Library entries and draft test BEFORE its commit point (the
 * journal record switching to COMMITTED); every such record carries the import's `importId`. Until the
 * import is committed those records must not be selectable by students or shown as normal Question Bank
 * content. A record is visible when it has no `importId` (everything created any other way, and every
 * record that existed before the import journal) or when its import's journal record is committed.
 * PENDING, ROLLED_BACK and ROLLBACK_FAILED imports — and an import id with no journal record at all —
 * are not visible.
 *
 * Use these readers only where records are SELECTED or LISTED. Code that rewrites a whole store, the
 * import itself, its rollback, duplicate checks, deletion protection and audit / export must keep using
 * the raw readers, so that hidden records are never dropped from a store.
 * (Depends only on the JSON store layer, so lib/db/* can use it without an import cycle.)
 */
import { readJsonArraySafe } from '../academic/json-store';

const IMPORTS = 'ts-question-imports.json';
const COMMITTED = new Set(['COMMITTED', 'COMMITTED_TEST_NOT_UPDATED']);

/** Import ids whose journal record is committed. */
export function committedImportIds(): Set<string> {
  const out = new Set<string>();
  for (const b of readJsonArraySafe<any>(IMPORTS)) if (b?.importId && (b.status === undefined || COMMITTED.has(String(b.status)))) out.add(String(b.importId));
  return out;
}

/** Lazily resolved visibility test (the journal is read only when a tagged record is met). */
export function importVisibility(): (rec: { importId?: unknown } | null | undefined) => boolean {
  let committed: Set<string> | null = null;
  return (rec) => {
    const id = rec?.importId;
    if (!id) return true;
    committed = committed || committedImportIds();
    return committed.has(String(id));
  };
}

/** The rows a student or a normal Question Bank / Chapter Library view may see (questions, chapters, topics, tests). */
export function visibleRecords<T extends object>(rows: T[]): T[] {
  if (!rows.some((r) => r && (r as { importId?: unknown }).importId)) return rows;
  const ok = importVisibility();
  return rows.filter((r) => ok(r as { importId?: unknown }));
}
