// ==============================================================================
// 10Q CHALLENGE — media library (media-library.json): metadata for images uploaded through the
// admin (alt text, caption, who uploaded it). The files themselves stay in the upload folder
// (lib/media/uploads.ts). Images uploaded before the library existed are listed too (without
// metadata) so they can be reused. Removing an entry never deletes the file: published content may
// still reference it.
// ==============================================================================
import { mutateJsonStores, readJsonArraySafe, nextId } from '@/lib/academic/json-store';
import { listUploadedImageFiles, UPLOAD_URL_PREFIX, type StoredUpload } from '@/lib/media/uploads';

export const MEDIA_STORE = 'media-library.json';

export interface MediaRecord {
  id: number;
  url: string;
  fileName: string;
  originalName: string;
  alt: string;
  caption: string;
  size: number;
  mimeType: string;
  uploadedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MediaItem {
  /** null for an uploaded file that has no library record yet. */
  id: number | null;
  url: string;
  fileName: string;
  name: string;
  alt: string;
  caption: string;
  size: number;
  createdAt: string;
  uploadedBy: string | null;
}

export class MediaError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const clean = (v: unknown, max: number) => String(v ?? '').replace(/<[^>]*>/g, '').replace(/[\u0000-\u001F]/g, ' ').trim().slice(0, max);

export async function registerMediaUpload(u: StoredUpload, alt: string, actor: string): Promise<MediaRecord> {
  const now = new Date().toISOString();
  return mutateJsonStores<MediaRecord>([MEDIA_STORE], (rows) => {
    const list = rows[MEDIA_STORE] as MediaRecord[];
    const rec: MediaRecord = {
      id: nextId(list), url: u.url, fileName: u.fileName, originalName: clean(u.originalName, 200),
      alt: clean(alt, 200), caption: '', size: u.size, mimeType: u.mimeType, uploadedBy: clean(actor, 120), createdAt: now, updatedAt: now,
    };
    return { rows: { [MEDIA_STORE]: [...list, rec] }, result: rec };
  });
}

/** Library records + unregistered image files, newest first, optionally filtered by text. */
export function listMedia(opts: { q?: string; limit?: number; offset?: number } = {}): { items: MediaItem[]; total: number } {
  const records = readJsonArraySafe<MediaRecord>(MEDIA_STORE);
  const byFile = new Map(records.map((r) => [r.fileName, r]));
  const items: MediaItem[] = records.map((r) => ({ id: r.id, url: r.url, fileName: r.fileName, name: r.originalName || r.fileName, alt: r.alt, caption: r.caption, size: r.size, createdAt: r.createdAt, uploadedBy: r.uploadedBy }));
  for (const f of listUploadedImageFiles()) {
    if (byFile.has(f.fileName)) continue;
    items.push({ id: null, url: f.url, fileName: f.fileName, name: f.fileName, alt: '', caption: '', size: f.size, createdAt: f.modifiedAt, uploadedBy: null });
  }
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const q = clean(opts.q, 80).toLowerCase();
  const filtered = q ? items.filter((i) => `${i.name} ${i.alt} ${i.caption}`.toLowerCase().includes(q)) : items;
  const offset = Math.max(0, Number(opts.offset) || 0);
  const limit = Math.min(120, Math.max(1, Number(opts.limit) || 48));
  return { items: filtered.slice(offset, offset + limit), total: filtered.length };
}

/** Set alt text / caption. Creates the record for an older upload addressed by its URL. */
export async function updateMedia(ref: { id?: number; url?: string }, patch: { alt?: unknown; caption?: unknown }, actor: string): Promise<MediaRecord> {
  const now = new Date().toISOString();
  return mutateJsonStores<MediaRecord>([MEDIA_STORE], (rows) => {
    const list = [...(rows[MEDIA_STORE] as MediaRecord[])];
    let i = ref.id ? list.findIndex((r) => r.id === Number(ref.id)) : list.findIndex((r) => r.url === ref.url);
    if (i < 0) {
      const url = String(ref.url || '');
      const fileName = url.startsWith(UPLOAD_URL_PREFIX) ? url.slice(UPLOAD_URL_PREFIX.length) : '';
      const file = fileName ? listUploadedImageFiles().find((f) => f.fileName === fileName) : null;
      if (!file) throw new MediaError('Media item not found.', 404);
      list.push({ id: nextId(list), url: file.url, fileName: file.fileName, originalName: file.fileName, alt: '', caption: '', size: file.size, mimeType: '', uploadedBy: clean(actor, 120), createdAt: file.modifiedAt, updatedAt: now });
      i = list.length - 1;
    }
    const rec = { ...list[i] };
    if (patch.alt !== undefined) rec.alt = clean(patch.alt, 200);
    if (patch.caption !== undefined) rec.caption = clean(patch.caption, 300);
    rec.updatedAt = now;
    list[i] = rec;
    return { rows: { [MEDIA_STORE]: list }, result: rec };
  });
}

/** Remove the library record only (the file stays: published content may reference it). */
export async function removeMediaRecord(id: number): Promise<MediaRecord> {
  return mutateJsonStores<MediaRecord>([MEDIA_STORE], (rows) => {
    const list = rows[MEDIA_STORE] as MediaRecord[];
    const rec = list.find((r) => r.id === Number(id));
    if (!rec) throw new MediaError('Media item not found.', 404);
    return { rows: { [MEDIA_STORE]: list.filter((r) => r !== rec) }, result: rec };
  });
}
