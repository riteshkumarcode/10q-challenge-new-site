// ==============================================================================
// Video Master bulk import (PDF -> preview -> confirm).
//
//   preview  : validates the selected Course / Subject / Chapter, matches every row's topic against
//              the chapter's existing Topic Master records (exact -> normalised -> manual), parses the
//              Vimeo link (id without query parameters), and flags duplicates (same Vimeo id already in
//              Video Master, or twice in the file). Nothing is written.
//   commit   : re-runs the whole preview on the server (the browser's preview is never trusted) and
//              then, row by row: creates a video on the matched topic, updates an existing video only
//              when the admin explicitly chose "update" AND confirmed the shown change AND the video
//              has not changed since the preview, or skips. Every run is recorded in the import history
//              (video-import-history.json) with per-row results.
//
// Rules: topics are never created or renamed here; a video is never assigned to a topic outside the
// selected chapter; an existing video is never overwritten silently; the import PDF itself is not
// stored and never becomes student material.
// ==============================================================================
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { readVideosFromDb, createVideo, updateVideo, validateVideoHierarchy, type VideoRecord } from '@/lib/db/videos';
import { readTopicsFromDb } from '@/lib/db/topics';
import { storeFilePaths, mutableStoreRoot, readStoreArrayStrict } from '@/lib/storage/runtime-store';
import { parseVimeoUrl } from './vimeo';
import { resolveVimeoPlayback } from '../video/vimeo';

export const MAX_IMPORT_ROWS = 300;

export interface ImportRowInput {
  rowNo: number;
  topic?: string;
  title?: string;
  url?: string;
  description?: string;
  sequence?: string | number;
  course?: string;
  subject?: string;
  chapter?: string;
  /** Admin's manual topic choice (must be a topic of the selected chapter). */
  topicId?: number | null;
  /** Commit only. */
  action?: 'create' | 'update' | 'skip';
  updateVideoId?: number | null;
  confirmUpdate?: boolean;
  /** Commit only: updatedAt of the existing video as shown in the preview (stale-update guard). */
  expectedUpdatedAt?: string | null;
}

export interface ImportScope { courseId: number; subjectId: number; chapterId: number }

export type RowStatus =
  | 'READY'
  | 'DUPLICATE_EXISTING'
  | 'DUPLICATE_IN_FILE'
  | 'INVALID_URL'
  | 'UNMATCHED_TOPIC'
  | 'AMBIGUOUS_TOPIC'
  | 'MISSING_TITLE'
  | 'HIERARCHY_MISMATCH';

export interface PreviewRow {
  rowNo: number;
  input: { topic: string; title: string; url: string; description: string; sequence: string; course: string; subject: string; chapter: string };
  /** canonicalUrl: share link kept for the record; embedUrl: the exact player URL students will get. */
  vimeo: { ok: boolean; id: string | null; hash: string | null; canonicalUrl: string | null; embedUrl: string | null; error: string | null };
  match: { topicId: number | null; topicName: string | null; method: 'EXACT' | 'NORMALIZED' | 'MANUAL' | null; candidates: Array<{ id: number; topicName: string }>; inactive: boolean };
  hierarchy: { courseTitle: string; subjectName: string; chapterName: string };
  duplicates: Array<{ videoId: number; title: string; topicId: number | null; topicName: string | null; chapter: string; description: string; status: string; updatedAt: string; displayOrder: number; hash: string | null; embedUrl: string | null }>;
  duplicateOfRow: number | null;
  sequence: number | null;
  status: RowStatus;
  problems: string[];
}

export function normalizeName(s: unknown): string {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—.:;,]+|[\s\-–—.:;,]+$/g, '')
    .trim();
}

const clean = (v: unknown, max = 500) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function similarity(a: string, b: string): number {
  const A = new Set(normalizeName(a).split(' ').filter(Boolean));
  const B = new Set(normalizeName(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return common / Math.max(A.size, B.size);
}

export function resolveScope(scope: Partial<ImportScope>): { ok: true; scope: ImportScope; names: PreviewRow['hierarchy'] } | { ok: false; error: string } {
  const courseId = Number(scope.courseId), subjectId = Number(scope.subjectId), chapterId = Number(scope.chapterId);
  if (![courseId, subjectId, chapterId].every((n) => Number.isInteger(n) && n > 0)) {
    return { ok: false, error: 'Select the Course, Subject and Chapter the videos belong to.' };
  }
  const h = validateVideoHierarchy({ courseId, subjectId, chapterId });
  if (!h.valid) return { ok: false, error: h.error || 'Invalid course / subject / chapter.' };
  return { ok: true, scope: { courseId, subjectId, chapterId }, names: { courseTitle: h.courseTitle, subjectName: h.subjectName, chapterName: h.chapterName } };
}

/** Server-side preview (no writes). Throws only on invalid scope (returned as error). */
export function previewImport(scopeIn: Partial<ImportScope>, rowsIn: ImportRowInput[]): { ok: true; scope: ImportScope; hierarchy: PreviewRow['hierarchy']; rows: PreviewRow[]; topics: Array<{ id: number; topicName: string; isActive: boolean }> } | { ok: false; error: string } {
  const sc = resolveScope(scopeIn);
  if (!sc.ok) return sc;
  if (!Array.isArray(rowsIn) || rowsIn.length === 0) return { ok: false, error: 'There are no rows to import.' };
  if (rowsIn.length > MAX_IMPORT_ROWS) return { ok: false, error: `At most ${MAX_IMPORT_ROWS} rows can be imported at once.` };

  const chapterTopics = readTopicsFromDb().filter((t) => Number(t.chapterId) === sc.scope.chapterId);
  const videos = readVideosFromDb();
  const byVimeo = new Map<string, VideoRecord[]>();
  for (const v of videos) {
    if (String(v.provider || 'VIMEO').toUpperCase() !== 'VIMEO') continue;
    const id = String(v.vimeoVideoId || v.providerVideoId || '').trim();
    if (id) byVimeo.set(id, [...(byVimeo.get(id) || []), v]);
  }
  const seenInFile = new Map<string, number>();
  const names = sc.names;

  const rows: PreviewRow[] = rowsIn.map((r, i) => {
    const input = {
      topic: clean(r.topic, 200), title: clean(r.title, 200), url: clean(r.url, 500).replace(/\s+/g, ''), description: clean(r.description, 2000),
      sequence: clean(r.sequence, 10), course: clean(r.course, 200), subject: clean(r.subject, 200), chapter: clean(r.chapter, 200),
    };
    const rowNo = Number.isInteger(Number(r.rowNo)) && Number(r.rowNo) > 0 ? Number(r.rowNo) : i + 1;
    const problems: string[] = [];
    let status: RowStatus = 'READY';
    const setStatus = (s: RowStatus, msg: string) => { if (status === 'READY') status = s; problems.push(msg); };

    // Row-level hierarchy names from the PDF must agree with the selected scope (never reassigned silently).
    const mism: string[] = [];
    if (input.course && normalizeName(input.course) !== normalizeName(names.courseTitle) && String(sc.scope.courseId) !== input.course) mism.push(`course "${input.course}"`);
    if (input.subject && normalizeName(input.subject) !== normalizeName(names.subjectName) && String(sc.scope.subjectId) !== input.subject) mism.push(`subject "${input.subject}"`);
    if (input.chapter && normalizeName(input.chapter) !== normalizeName(names.chapterName) && String(sc.scope.chapterId) !== input.chapter) mism.push(`chapter "${input.chapter}"`);
    if (mism.length) setStatus('HIERARCHY_MISMATCH', `The PDF names ${mism.join(', ')}, but the import is for ${names.courseTitle} › ${names.subjectName} › ${names.chapterName}. Clear or correct those cells, or choose the right chapter.`);

    // Vimeo
    const vp = parseVimeoUrl(input.url);
    const vimeo = vp.ok ? { ok: true, id: vp.id, hash: vp.hash, canonicalUrl: vp.canonicalUrl, embedUrl: vp.embedUrl, error: null } : { ok: false, id: null, hash: null, canonicalUrl: null, embedUrl: null, error: vp.error };
    if (!vp.ok) setStatus('INVALID_URL', vp.error);

    // Title
    const title = input.title || input.topic;
    if (!title) setStatus('MISSING_TITLE', 'Video title is missing.');

    // Topic match
    const match: PreviewRow['match'] = { topicId: null, topicName: null, method: null, candidates: [], inactive: false };
    const manual = r.topicId !== undefined && r.topicId !== null && String(r.topicId) !== '' ? Number(r.topicId) : null;
    if (manual !== null) {
      const t = chapterTopics.find((x) => Number(x.id) === manual);
      if (t) Object.assign(match, { topicId: t.id, topicName: t.topicName, method: 'MANUAL', inactive: t.isActive === false });
      else setStatus('UNMATCHED_TOPIC', `Topic #${manual} is not a topic of the chapter "${names.chapterName}".`);
    } else if (input.topic) {
      const exact = chapterTopics.filter((t) => String(t.topicName).trim() === input.topic);
      const normal = exact.length ? exact : chapterTopics.filter((t) => normalizeName(t.topicName) === normalizeName(input.topic));
      if (normal.length === 1) Object.assign(match, { topicId: normal[0].id, topicName: normal[0].topicName, method: exact.length ? 'EXACT' : 'NORMALIZED', inactive: normal[0].isActive === false });
      else if (normal.length > 1) {
        match.candidates = normal.map((t) => ({ id: t.id, topicName: t.topicName }));
        setStatus('AMBIGUOUS_TOPIC', `${normal.length} topics in this chapter are named "${input.topic}". Choose the right one.`);
      } else {
        match.candidates = chapterTopics
          .map((t) => ({ id: t.id, topicName: t.topicName, score: similarity(t.topicName, input.topic) }))
          .filter((t) => t.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 3)
          .map(({ id, topicName }) => ({ id, topicName }));
        setStatus('UNMATCHED_TOPIC', `No topic named "${input.topic}" exists in "${names.chapterName}". Choose a topic, create it in Topic Master first, or skip this row.`);
      }
    } else {
      setStatus('UNMATCHED_TOPIC', 'Topic is missing. Choose a topic or skip this row.');
    }
    if (match.inactive) problems.push(`Topic "${match.topicName}" is inactive in Topic Master.`);

    // Duplicates
    const duplicates = vp.ok ? (byVimeo.get(vp.id) || []).map((v) => {
      const src = resolveVimeoPlayback(v as any);
      return {
        videoId: v.id, title: v.title, topicId: v.topicId ?? null, topicName: v.topicName ?? null, chapter: v.chapter,
        description: v.description || '', status: v.status, updatedAt: v.updatedAt, displayOrder: v.displayOrder,
        hash: src.hash, embedUrl: src.embedUrl,
      };
    }) : [];
    let duplicateOfRow: number | null = null;
    if (vp.ok) {
      if (seenInFile.has(vp.id)) {
        duplicateOfRow = seenInFile.get(vp.id)!;
        setStatus('DUPLICATE_IN_FILE', `The same Vimeo video (${vp.id}) is already in row ${duplicateOfRow} of this file.`);
      } else seenInFile.set(vp.id, rowNo);
      if (duplicates.length) {
        // Same Vimeo video = same id, whatever the privacy hash. A different hash is shown explicitly
        // (a regenerated share link, or a hash the stored record lacks) and is only applied by a confirmed update.
        const hashNotes = duplicates.map((d) =>
          vp.hash && d.hash && vp.hash !== d.hash ? ` #${d.videoId} has a DIFFERENT privacy hash.`
          : vp.hash && !d.hash ? ` #${d.videoId} has no privacy hash stored; Update would add this one.`
          : !vp.hash && d.hash ? ` #${d.videoId} keeps its stored privacy hash.` : '').join('');
        setStatus('DUPLICATE_EXISTING', `Vimeo video ${vp.id} already exists in Video Master (${duplicates.map((d) => `#${d.videoId} "${d.title}"`).join(', ')}). Skip it, or choose Update to change the existing video.${hashNotes}`);
      }
    }

    const seqN = Number(input.sequence);
    return {
      rowNo, input, vimeo, match, hierarchy: names, duplicates, duplicateOfRow,
      sequence: Number.isInteger(seqN) && seqN > 0 && seqN < 100000 ? seqN : null,
      status, problems,
    };
  });

  return {
    ok: true, scope: sc.scope, hierarchy: names, rows,
    topics: chapterTopics.map((t) => ({ id: t.id, topicName: t.topicName, isActive: t.isActive !== false })),
  };
}

// ------------------------------------------------------------------ history store
export interface ImportHistoryRecord {
  id: string;
  importToken: string;
  fileName: string;
  fileSha256: string | null;
  importedAt: string;
  admin: { id: number; name: string; email: string };
  scope: ImportScope & { courseTitle: string; subjectName: string; chapterName: string };
  videoStatus: 'Published' | 'Draft';
  totals: { detected: number; created: number; updated: number; skipped: number; failed: number };
  rows: Array<{ rowNo: number; result: 'CREATED' | 'UPDATED' | 'SKIPPED' | 'FAILED'; videoId: number | null; vimeoId: string | null; topicId: number | null; title: string; message: string; changes?: Record<string, { from: unknown; to: unknown }> }>;
}

const HISTORY = 'video-import-history.json';
function historyPaths(): string[] {
  return storeFilePaths(HISTORY, () => {
    const cwd = process.cwd();
    const dirs = [path.join(cwd, 'data'), path.join(cwd, 'frontend', 'data')].filter((d) => fs.existsSync(d));
    if (dirs.length === 0) dirs.push(path.join(cwd, 'data'));
    return dirs.map((d) => path.join(d, HISTORY));
  });
}

export function readImportHistory(): ImportHistoryRecord[] {
  const paths = historyPaths();
  if (mutableStoreRoot(HISTORY)) return readStoreArrayStrict<ImportHistoryRecord>(paths);
  const p = paths.find((x) => fs.existsSync(x));
  if (!p) return [];
  const raw = fs.readFileSync(p, 'utf-8');
  return raw.trim() ? JSON.parse(raw) : [];
}

function writeImportHistory(rows: ImportHistoryRecord[]) {
  const json = JSON.stringify(rows, null, 2);
  let written = 0; let lastErr: any = null;
  for (const p of historyPaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tmp, json, 'utf-8');
      fs.renameSync(tmp, p);
      written++;
    } catch (e) { lastErr = e; }
  }
  if (!written) throw new Error(`Could not save the import history: ${lastErr?.message || 'write failed'}`);
}

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const r = chain.then(task);
  chain = r.catch(() => {});
  return r;
}

// ------------------------------------------------------------------ commit
export interface CommitInput {
  importToken: string;
  fileName: string;
  fileSha256?: string | null;
  scope: Partial<ImportScope>;
  videoStatus?: 'Published' | 'Draft';
  rows: ImportRowInput[];
}

export async function commitImport(
  input: CommitInput,
  admin: { id: number; name: string; email: string }
): Promise<{ ok: true; duplicateRequest: boolean; record: ImportHistoryRecord } | { ok: false; status: number; error: string }> {
  const token = String(input.importToken || '');
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) return { ok: false, status: 400, error: 'A unique import token (16–80 characters) is required.' };
  const fileName = clean(input.fileName, 200) || 'import.pdf';
  const sha = input.fileSha256 && /^[0-9a-f]{64}$/i.test(String(input.fileSha256)) ? String(input.fileSha256).toLowerCase() : null;
  const videoStatus = input.videoStatus === 'Draft' ? 'Draft' : 'Published';

  return serial(async () => {
    // Idempotency: the same confirmation submitted twice returns the first result.
    const prior = readImportHistory().find((h) => h.importToken === token);
    if (prior) return { ok: true as const, duplicateRequest: true, record: prior };

    const pv = previewImport(input.scope, input.rows);
    if (!pv.ok) return { ok: false as const, status: 400, error: pv.error };

    const byRow = new Map(input.rows.map((r, i) => [Number.isInteger(Number(r.rowNo)) && Number(r.rowNo) > 0 ? Number(r.rowNo) : i + 1, r]));
    const adminLabel = `${admin.name} (${admin.email})`;
    const chapterVideos = readVideosFromDb().filter((v) => Number(v.chapterId) === pv.scope.chapterId);
    let nextOrder = chapterVideos.reduce((m, v) => Math.max(m, Number(v.displayOrder) || 0), 0);
    const results: ImportHistoryRecord['rows'] = [];

    for (const row of pv.rows) {
      const req = byRow.get(row.rowNo) || ({} as ImportRowInput);
      const action = req.action || (row.status === 'READY' ? 'create' : 'skip');
      const base = { rowNo: row.rowNo, vimeoId: row.vimeo.id, topicId: row.match.topicId, title: row.input.title || row.input.topic };
      const fail = (message: string) => results.push({ ...base, result: 'FAILED', videoId: null, message });

      if (action === 'skip') { results.push({ ...base, result: 'SKIPPED', videoId: null, message: row.problems[0] || 'Skipped by the administrator.' }); continue; }

      if (action === 'create') {
        if (row.status !== 'READY') { fail(row.problems[0] || 'Row is not ready to import.'); continue; }
        const displayOrder = row.sequence ?? ++nextOrder;
        if (row.sequence) nextOrder = Math.max(nextOrder, row.sequence);
        try {
          const res = await createVideo({
            title: base.title,
            provider: 'VIMEO',
            providerVideoId: row.vimeo.id!,
            vimeoVideoId: row.vimeo.id!,
            videoUrl: row.vimeo.canonicalUrl!,
            sourceUrl: row.input.url,
            courseId: pv.scope.courseId,
            subjectId: pv.scope.subjectId,
            chapterId: pv.scope.chapterId,
            topicId: row.match.topicId!,
            description: row.input.description,
            displayOrder,
            status: videoStatus,
            isFreePreview: false,
          } as any, adminLabel);
          if (res.success && res.video) results.push({ ...base, result: 'CREATED', videoId: res.video.id, message: `Created video #${res.video.id} on topic "${row.match.topicName}".` });
          else fail(res.error || 'Video could not be created.');
        } catch (e: any) { fail(e?.message || 'Video could not be created.'); }
        continue;
      }

      if (action === 'update') {
        // Allowed only for an existing duplicate the admin picked, confirmed, and that is unchanged since the preview.
        const target = row.duplicates.find((d) => d.videoId === Number(req.updateVideoId));
        const blocking = row.problems.filter((p) => !/already exists in Video Master/.test(p));
        if (row.status !== 'DUPLICATE_EXISTING' || !target) { fail('Update is only possible for a row whose Vimeo video already exists; choose that video.'); continue; }
        if (blocking.length) { fail(blocking[0]); continue; }
        if (req.confirmUpdate !== true) { fail('Update not confirmed: review the shown changes and confirm them.'); continue; }
        if (!req.expectedUpdatedAt || req.expectedUpdatedAt !== target.updatedAt) { fail(`Video #${target.videoId} changed after the preview. Run the preview again before updating it.`); continue; }
        const next = { title: base.title, topicId: row.match.topicId, description: row.input.description || target.description };
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        // Playback link: changed only when the row carries a privacy hash that differs from the stored one
        // (an existing hash is never removed by a row without one).
        const hashChange = !!row.vimeo.hash && row.vimeo.hash !== target.hash;
        if (hashChange) changes.playbackUrl = { from: target.embedUrl, to: row.vimeo.embedUrl };
        if (next.title !== target.title) changes.title = { from: target.title, to: next.title };
        if (Number(next.topicId) !== Number(target.topicId)) changes.topic = { from: target.topicName, to: row.match.topicName };
        if (next.description !== target.description) changes.description = { from: target.description, to: next.description };
        if (!Object.keys(changes).length) { results.push({ ...base, result: 'SKIPPED', videoId: target.videoId, message: `Video #${target.videoId} already matches this row; nothing to update.` }); continue; }
        try {
          const res = await updateVideo(target.videoId, {
            title: next.title, courseId: pv.scope.courseId, subjectId: pv.scope.subjectId, chapterId: pv.scope.chapterId,
            topicId: next.topicId!, description: next.description,
            ...(hashChange ? { videoUrl: row.vimeo.canonicalUrl!, sourceUrl: row.input.url } : {}),
          } as any, adminLabel);
          if (res.success) results.push({ ...base, result: 'UPDATED', videoId: target.videoId, message: `Updated video #${target.videoId}.`, changes });
          else fail(res.error || 'Video could not be updated.');
        } catch (e: any) { fail(e?.message || 'Video could not be updated.'); }
        continue;
      }
      fail(`Unknown action "${String(action)}".`);
    }

    const count = (k: string) => results.filter((r) => r.result === k).length;
    const record: ImportHistoryRecord = {
      id: `vimp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      importToken: token,
      fileName,
      fileSha256: sha,
      importedAt: new Date().toISOString(),
      admin,
      scope: { ...pv.scope, ...pv.hierarchy },
      videoStatus,
      totals: { detected: pv.rows.length, created: count('CREATED'), updated: count('UPDATED'), skipped: count('SKIPPED'), failed: count('FAILED') },
      rows: results,
    };
    const all = readImportHistory();
    all.push(record);
    writeImportHistory(all);
    return { ok: true as const, duplicateRequest: false, record };
  });
}
