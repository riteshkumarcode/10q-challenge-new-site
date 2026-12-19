// ==============================================================================
// 10Q CHALLENGE — Central server-side admin drafts (admin-drafts.json)
//
// One draft per (administrator, entity type, entity key). entityKey is the record id, or "new" for
// a record that does not exist yet. A draft is a SEPARATE store: saving, restoring or discarding a
// draft never reads or writes the record itself, so a published record's status or content can
// never change because someone is editing it. The draft is deleted only after the real record
// was saved successfully (client calls DELETE after the server confirmed the save) or when the
// administrator explicitly deletes it.
//
// Optimistic concurrency: every draft carries `version` (1, 2, ...). A save must send the version
// it was based on (null for "no draft yet"); a mismatch (another tab / device saved meanwhile) is
// refused with 409 and the current draft, never overwritten. `baseVersion` records the record's
// updatedAt when editing started, so a restore can warn that the record changed since.
// ==============================================================================
import { readJsonArray, mutateJsonStores, nextId } from './json-store';

export const DRAFTS_FILE = 'admin-drafts.json';
export const MAX_DRAFT_BYTES = 512 * 1024;
export const MAX_DRAFTS_PER_ADMIN = 200;

/** Editable admin forms that can hold drafts, with the permission module of each. */
export const DRAFT_ENTITIES: Record<string, string> = {
  course: 'COURSES',
  subject: 'SUBJECTS',
  chapter: 'CHAPTERS',
  topic: 'TOPICS',
  video: 'VIDEOS',
  document: 'DOCUMENTS',
  exam: 'EXAMS',
  'test-series': 'TEST_SERIES',
  // Question list + marking of one Test Series (key = the Test Series id).
  'test-series-questions': 'TEST_SERIES',
  question: 'QUESTIONS',
  blog: 'BLOGS',
};

export interface AdminDraft {
  id: number;
  adminId: number;
  entityType: string;
  entityKey: string;
  data: unknown;
  baseVersion: string | null;
  version: number;
  label?: string;
  createdAt: string;
  updatedAt: string;
}

export type DraftMeta = Omit<AdminDraft, 'data'> & { bytes: number };

const KEY_RE = /^(new|\d{1,9})$/;

export function validEntity(type: unknown, key: unknown): { ok: true; type: string; key: string } | { ok: false; error: string } {
  const t = String(type || '');
  const k = String(key || '');
  if (!DRAFT_ENTITIES[t]) return { ok: false, error: 'Unknown draft entity type.' };
  if (!KEY_RE.test(k)) return { ok: false, error: 'Draft key must be a record id or "new".' };
  return { ok: true, type: t, key: k };
}

const meta = (d: AdminDraft): DraftMeta => {
  const { data, ...rest } = d;
  return { ...rest, bytes: Buffer.byteLength(JSON.stringify(data ?? null), 'utf-8') };
};

export function getDraft(adminId: number, type: string, key: string): AdminDraft | null {
  return readJsonArray<AdminDraft>(DRAFTS_FILE).find((d) => d.adminId === adminId && d.entityType === type && d.entityKey === key) || null;
}

export function listDrafts(adminId: number, type?: string): DraftMeta[] {
  return readJsonArray<AdminDraft>(DRAFTS_FILE)
    .filter((d) => d.adminId === adminId && (!type || d.entityType === type))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(meta);
}

type Fail = { ok: false; status: number; error: string; current?: DraftMeta | null };

export async function saveDraft(
  adminId: number,
  input: { entityType: unknown; entityKey: unknown; data: unknown; baseVersion?: unknown; expectedVersion?: unknown; label?: unknown }
): Promise<{ ok: true; draft: DraftMeta } | Fail> {
  const e = validEntity(input.entityType, input.entityKey);
  if (!e.ok) return { ok: false, status: 400, error: e.error };
  if (input.data === undefined || input.data === null || typeof input.data !== 'object') return { ok: false, status: 400, error: 'Draft data must be an object.' };
  const bytes = Buffer.byteLength(JSON.stringify(input.data), 'utf-8');
  if (bytes > MAX_DRAFT_BYTES) return { ok: false, status: 413, error: `Draft is too large (${Math.round(bytes / 1024)} KB; limit ${MAX_DRAFT_BYTES / 1024} KB).` };
  const expected = input.expectedVersion === null || input.expectedVersion === undefined ? null : Number(input.expectedVersion);
  if (expected !== null && !(Number.isInteger(expected) && expected > 0)) return { ok: false, status: 400, error: 'expectedVersion must be a draft version or null.' };
  const baseVersion = input.baseVersion === undefined || input.baseVersion === null ? null : String(input.baseVersion).slice(0, 64);
  const label = input.label ? String(input.label).replace(/[<>]/g, '').slice(0, 200) : undefined;

  return mutateJsonStores<{ ok: true; draft: DraftMeta } | Fail>([DRAFTS_FILE], (stores) => {
    const rows = stores[DRAFTS_FILE] as AdminDraft[];
    const now = new Date().toISOString();
    const existing = rows.find((d) => d.adminId === adminId && d.entityType === e.type && d.entityKey === e.key);
    if (existing) {
      if (expected !== existing.version) {
        return { rows: null, result: { ok: false, status: 409, error: 'This draft was saved from another tab or device since you loaded it. Reload the draft before saving again.', current: meta(existing) } as Fail };
      }
      existing.data = input.data;
      existing.version += 1;
      existing.updatedAt = now;
      if (baseVersion !== null) existing.baseVersion = baseVersion;
      if (label) existing.label = label;
      return { rows: { [DRAFTS_FILE]: rows }, result: { ok: true as const, draft: meta(existing) } };
    }
    if (expected !== null) {
      return { rows: null, result: { ok: false, status: 409, error: 'This draft no longer exists (it was published or deleted elsewhere). Save again to create a new draft.', current: null } as Fail };
    }
    if (rows.filter((d) => d.adminId === adminId).length >= MAX_DRAFTS_PER_ADMIN) {
      return { rows: null, result: { ok: false, status: 409, error: `You already have ${MAX_DRAFTS_PER_ADMIN} saved drafts. Publish or delete some first.` } as Fail };
    }
    const row: AdminDraft = { id: nextId(rows), adminId, entityType: e.type, entityKey: e.key, data: input.data, baseVersion, version: 1, ...(label ? { label } : {}), createdAt: now, updatedAt: now };
    rows.push(row);
    return { rows: { [DRAFTS_FILE]: rows }, result: { ok: true as const, draft: meta(row) } };
  });
}

/** Delete one's own draft. `expectedVersion` (optional) guards against deleting a newer save. */
export async function deleteDraft(adminId: number, type: unknown, key: unknown, expectedVersion?: unknown): Promise<{ ok: true; deleted: boolean } | Fail> {
  const e = validEntity(type, key);
  if (!e.ok) return { ok: false, status: 400, error: e.error };
  const expected = expectedVersion === undefined || expectedVersion === null || expectedVersion === '' ? null : Number(expectedVersion);
  return mutateJsonStores<{ ok: true; deleted: boolean } | Fail>([DRAFTS_FILE], (stores) => {
    const rows = stores[DRAFTS_FILE] as AdminDraft[];
    const i = rows.findIndex((d) => d.adminId === adminId && d.entityType === e.type && d.entityKey === e.key);
    if (i < 0) return { rows: null, result: { ok: true as const, deleted: false } };
    if (expected !== null && rows[i].version !== expected) {
      return { rows: null, result: { ok: false, status: 409, error: 'The draft changed since you loaded it; it was not deleted.', current: meta(rows[i]) } as Fail };
    }
    rows.splice(i, 1);
    return { rows: { [DRAFTS_FILE]: rows }, result: { ok: true as const, deleted: true } };
  });
}
