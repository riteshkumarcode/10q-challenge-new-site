// ==============================================================================
// PDF Library — one library for every PDF (documents.json + private storage/documents), shared by
// Video Management and Test Series Management.
//
//   upload      one file per request (per-file progress / retry in the UI); validated by extension,
//               declared MIME type, size limit and actual content (%PDF- … %%EOF); identical content
//               (SHA-256) is never stored twice — the existing library PDF is returned instead.
//   assign      bulk: N PDFs × M destinations of ONE type in one all-or-nothing operation; existing
//               pairs are skipped (never duplicated); destinations must exist and be consistent with
//               the academic hierarchy (see assignPdfs).
//   unassign    removes relationship records only; the PDF and its file are untouched.
//   delete      lib/db/documents.ts → deleteDocument refuses while a PDF has assignments.
//   students    attachmentsForTarget: only Published PDFs whose file exists; the student routes add
//               authentication, enrolment / entitlement and publication checks of the destination.
// ==============================================================================
import path from 'path';
import { readDocumentsFromDb, createDocument, DocumentRecord } from './documents';
import { readVideosFromDb } from './videos';
import { readTestSeriesFromDb } from './test-series';
import { readCoursesFromDb } from './courses';
import { resolveContentCourseId } from '../learning/content-binding';
import {
  MAX_PDF_UPLOAD_SIZE,
  savePrivatePdfFile,
  deletePrivatePdfFile,
  sha256Hex,
  privatePdfSha256,
  privatePdfSizeBytes,
  estimatePdfPageCount,
  formatFileSize,
} from '../documents/storage';
import {
  PdfAssignmentRecord,
  PdfTargetType,
  assignmentKey,
  mutatePdfAssignments,
  readPdfAssignments,
  assignmentsForTarget,
} from './pdf-assignments-store';

type Fail = { success: false; error: string; status?: number };
const fail = (error: string, status = 400): Fail => ({ success: false, error, status });

export const MAX_ASSIGN_DOCUMENTS = 200;
export const MAX_ASSIGN_TARGETS = 500;
const ALLOWED_DECLARED_TYPES = new Set(['application/pdf', 'application/x-pdf', 'application/octet-stream', '']);

// ------------------------------------------------------------------ destinations
export interface PdfTarget {
  targetType: PdfTargetType;
  id: number;
  title: string;
  status: string;
  courseId: number | null;
  courseTitle: string | null;
}

function courseTitles(): Map<number, string> {
  return new Map(readCoursesFromDb().map((c: any) => [Number(c.id), String(c.title)]));
}

export function listTargets(targetType: PdfTargetType): PdfTarget[] {
  const titles = courseTitles();
  if (targetType === 'VIDEO') {
    return readVideosFromDb().map((v) => {
      const courseId = resolveContentCourseId(v);
      return { targetType, id: Number(v.id), title: v.title, status: v.status, courseId, courseTitle: courseId ? titles.get(courseId) || null : null };
    });
  }
  return readTestSeriesFromDb().map((t) => {
    const courseId = Number(t.courseId) > 0 ? Number(t.courseId) : null;
    return { targetType, id: Number(t.id), title: t.title, status: t.status, courseId, courseTitle: courseId ? titles.get(courseId) || null : null };
  });
}

/** The course a PDF is bound to through the academic hierarchy (chapter documents); null for library PDFs. */
function documentCourseId(doc: DocumentRecord): number | null {
  if (doc.libraryOnly) return null;
  if (doc.chapterId || doc.chapter) {
    const c = resolveContentCourseId(doc);
    if (c) return c;
  }
  return Number(doc.courseId) > 0 ? Number(doc.courseId) : null;
}

// ------------------------------------------------------------------ upload
const uploadQueue = { q: Promise.resolve() as Promise<unknown> };
function serialUpload<T>(task: () => Promise<T>): Promise<T> {
  const r = uploadQueue.q.then(task);
  uploadQueue.q = r.catch(() => {});
  return r;
}

/** SHA-256 of a library document's file (stored hash, else computed from the file). */
function documentSha(doc: DocumentRecord): string | null {
  if (doc.contentSha256) return doc.contentSha256;
  return privatePdfSha256(doc.storedFilename || doc.fileUrl);
}

export interface UploadInput {
  buffer: Buffer;
  originalFilename: string;
  declaredType?: string;
  title?: string;
}

export async function uploadLibraryPdf(
  input: UploadInput,
  user: string
): Promise<{ success: true; document: DocumentRecord; duplicate: boolean } | Fail> {
  const name = String(input.originalFilename || '').trim();
  if (!name) return fail('The file has no name.');
  if (!name.toLowerCase().endsWith('.pdf')) return fail(`"${name}" is not a PDF file (only .pdf files are accepted).`, 415);
  const declared = String(input.declaredType || '').toLowerCase().trim();
  if (!ALLOWED_DECLARED_TYPES.has(declared)) return fail(`"${name}" was sent as ${declared}; only PDF documents are accepted.`, 415);
  if (!input.buffer || input.buffer.length === 0) return fail(`"${name}" is empty.`);
  if (input.buffer.length > MAX_PDF_UPLOAD_SIZE) {
    return fail(`"${name}" is ${formatFileSize(input.buffer.length)}; the maximum is ${formatFileSize(MAX_PDF_UPLOAD_SIZE)}.`, 413);
  }

  return serialUpload(async () => {
    const sha = sha256Hex(input.buffer);
    // Duplicate protection: identical content is stored once; the existing PDF is reused.
    const existing = readDocumentsFromDb().find((d) => d.fileType === 'PDF' && d.status !== 'Archived' && documentSha(d) === sha);
    if (existing) return { success: true as const, document: existing, duplicate: true };

    // Content validation (%PDF- signature, %%EOF trailer, size) happens in savePrivatePdfFile.
    const saved = savePrivatePdfFile(input.buffer, name);
    if (!saved.success || !saved.storedFilename) return fail(`"${name}": ${saved.error || 'the file could not be stored.'}`, 422);

    const title = (input.title || '').trim() || path.basename(name, path.extname(name)).replace(/[_]+/g, ' ').trim() || name;
    try {
      const created = await createDocument(
        {
          title: title.slice(0, 200),
          description: '',
          category: 'Study Notes',
          fileType: 'PDF',
          fileUrl: saved.fileUrl!,
          storedFilename: saved.storedFilename,
          originalFilename: name,
          fileSizeBytes: saved.fileSizeBytes,
          pageCount: estimatePdfPageCount(input.buffer),
          allowDownload: true,
          status: 'Published',
          libraryOnly: true,
          contentSha256: sha,
          sizeBytes: input.buffer.length,
        },
        user
      );
      if (!created.success || !created.document) {
        deletePrivatePdfFile(saved.storedFilename);
        return fail(created.error || 'The PDF record could not be saved.', 500);
      }
      return { success: true as const, document: created.document, duplicate: false };
    } catch (e: any) {
      // Never leave an orphan file behind a failed record write.
      deletePrivatePdfFile(saved.storedFilename);
      return fail(e?.message || 'The PDF record could not be saved.', 500);
    }
  });
}

// ------------------------------------------------------------------ library listing
export interface LibraryAssignmentView {
  id: number;
  targetType: PdfTargetType;
  targetId: number;
  targetTitle: string | null;
  targetStatus: string | null;
  targetCourseTitle: string | null;
  targetExists: boolean;
  assignedAt: string;
  assignedBy: string;
}

export interface LibraryPdfView {
  id: number;
  title: string;
  originalFilename: string;
  sizeBytes: number | null;
  sizeLabel: string;
  pageCount?: number;
  status: string;
  libraryOnly: boolean;
  courseTitle: string | null;
  chapter: string | null;
  fileAvailable: boolean;
  allowDownload: boolean;
  createdAt: string;
  createdBy: string | null;
  assignmentCount: number;
  videoCount: number;
  testSeriesCount: number;
  assignments: LibraryAssignmentView[];
}

export function getPdfLibrary(): LibraryPdfView[] {
  const docs = readDocumentsFromDb().filter((d) => d.fileType === 'PDF');
  const assignments = readPdfAssignments();
  const targets = new Map<string, PdfTarget>();
  for (const t of [...listTargets('VIDEO'), ...listTargets('TEST_SERIES')]) targets.set(`${t.targetType}|${t.id}`, t);
  return docs
    .map((d) => {
      const own = assignments
        .filter((a) => Number(a.documentId) === Number(d.id))
        .map((a) => {
          const t = targets.get(`${a.targetType}|${a.targetId}`);
          return {
            id: a.id, targetType: a.targetType, targetId: Number(a.targetId),
            targetTitle: t?.title ?? null, targetStatus: t?.status ?? null, targetCourseTitle: t?.courseTitle ?? null,
            targetExists: !!t, assignedAt: a.assignedAt, assignedBy: a.assignedBy,
          };
        });
      const size = d.sizeBytes ?? privatePdfSizeBytes(d.storedFilename || d.fileUrl);
      return {
        id: Number(d.id),
        title: d.title,
        originalFilename: d.originalFilename || d.storedFilename || path.basename(d.fileUrl),
        sizeBytes: size,
        sizeLabel: size !== null && size !== undefined ? formatFileSize(size) : d.fileSizeBytes || '—',
        pageCount: d.pageCount,
        status: d.status,
        libraryOnly: !!d.libraryOnly,
        courseTitle: d.libraryOnly ? null : d.courseTitle || null,
        chapter: d.libraryOnly ? null : d.chapter || null,
        fileAvailable: size !== null && size !== undefined,
        allowDownload: d.allowDownload !== false,
        createdAt: d.createdAt,
        createdBy: d.createdBy || null,
        assignmentCount: own.length,
        videoCount: own.filter((a) => a.targetType === 'VIDEO').length,
        testSeriesCount: own.filter((a) => a.targetType === 'TEST_SERIES').length,
        assignments: own,
      };
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

// ------------------------------------------------------------------ assign / unassign
function parseIdList(raw: unknown, label: string, max: number): number[] | Fail {
  if (!Array.isArray(raw) || raw.length === 0) return fail(`Select at least one ${label}.`);
  const ids = [...new Set(raw.map((x) => Number(x)))];
  if (ids.some((x) => !Number.isInteger(x) || x <= 0)) return fail(`Invalid ${label} ID.`);
  if (ids.length > max) return fail(`At most ${max} ${label}s can be assigned in one operation.`);
  return ids;
}

export interface AssignResult {
  success: true;
  created: PdfAssignmentRecord[];
  skippedExisting: Array<{ documentId: number; targetId: number }>;
}

/**
 * Assigns every listed PDF to every listed destination of ONE type, all-or-nothing:
 *   * every PDF must exist, be a PDF and not be Archived;
 *   * every destination must exist; Archived test series are refused; a video must have a valid
 *     course → chapter placement (no assignment to a video with a broken hierarchy);
 *   * a chapter document (bound to a course) may only be attached to destinations of the SAME course
 *     (otherwise students of another course would gain access to it through the destination);
 *     library PDFs (no course) can be attached to any destination;
 *   * pairs that already exist are skipped and reported, never duplicated.
 */
export async function assignPdfs(
  targetType: PdfTargetType,
  documentIdsRaw: unknown,
  targetIdsRaw: unknown,
  user: string
): Promise<AssignResult | Fail> {
  const documentIds = parseIdList(documentIdsRaw, 'PDF', MAX_ASSIGN_DOCUMENTS);
  if (!Array.isArray(documentIds)) return documentIds;
  const label = targetType === 'VIDEO' ? 'video' : 'test series';
  const targetIds = parseIdList(targetIdsRaw, label, MAX_ASSIGN_TARGETS);
  if (!Array.isArray(targetIds)) return targetIds;

  const docs = new Map(readDocumentsFromDb().map((d) => [Number(d.id), d]));
  for (const id of documentIds) {
    const d = docs.get(id);
    if (!d) return fail(`PDF #${id} does not exist.`, 404);
    if (d.fileType !== 'PDF') return fail(`Document #${id} is not a PDF.`);
    if (d.status === 'Archived') return fail(`"${d.title}" is archived and cannot be assigned.`);
  }
  const targets = new Map(listTargets(targetType).map((t) => [t.id, t]));
  for (const id of targetIds) {
    const t = targets.get(id);
    if (!t) return fail(`${targetType === 'VIDEO' ? 'Video' : 'Test series'} #${id} does not exist.`, 404);
    if (targetType === 'TEST_SERIES' && t.status === 'Archived') return fail(`Test series "${t.title}" is archived; PDFs cannot be assigned to it.`);
    if (targetType === 'VIDEO' && !t.courseId) {
      return fail(`Video "${t.title}" has no valid course / chapter placement. Fix it in Video Management before assigning PDFs.`);
    }
  }
  for (const id of documentIds) {
    const d = docs.get(id)!;
    const dc = documentCourseId(d);
    if (!dc) continue;
    for (const tid of targetIds) {
      const t = targets.get(tid)!;
      if (t.courseId !== dc) {
        return fail(
          `"${d.title}" is study material of course #${dc} and cannot be attached to ${label} "${t.title}" (${t.courseTitle ? `course "${t.courseTitle}"` : 'no course'}). Only PDF Library uploads can be shared across courses.`
        );
      }
    }
  }

  return mutatePdfAssignments((rows) => {
    const existing = new Set(rows.map((r) => assignmentKey(r.documentId, r.targetType, r.targetId)));
    let nextId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
    const now = new Date().toISOString();
    const created: PdfAssignmentRecord[] = [];
    const skippedExisting: Array<{ documentId: number; targetId: number }> = [];
    for (const documentId of documentIds) {
      for (const targetId of targetIds) {
        const k = assignmentKey(documentId, targetType, targetId);
        if (existing.has(k)) { skippedExisting.push({ documentId, targetId }); continue; }
        existing.add(k);
        created.push({ id: nextId++, documentId, targetType, targetId, assignedAt: now, assignedBy: user });
      }
    }
    return { rows: created.length ? [...rows, ...created] : null, result: { success: true as const, created, skippedExisting } };
  });
}

/** Removes assignment records (all of `targetType`). The PDFs and their files are never touched. */
export async function removePdfAssignments(
  targetType: PdfTargetType,
  assignmentIdsRaw: unknown
): Promise<{ success: true; removed: PdfAssignmentRecord[] } | Fail> {
  const ids = parseIdList(assignmentIdsRaw, 'assignment', 5000);
  if (!Array.isArray(ids)) return ids;
  return mutatePdfAssignments<{ success: true; removed: PdfAssignmentRecord[] } | Fail>((rows) => {
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    for (const id of ids) {
      const r = byId.get(id);
      if (!r) return { rows: null, result: fail(`Assignment #${id} does not exist (it may already have been removed).`, 404) };
      if (r.targetType !== targetType) return { rows: null, result: fail(`Assignment #${id} is not a ${targetType === 'VIDEO' ? 'video' : 'test series'} assignment.`) };
    }
    const drop = new Set(ids);
    const removed = rows.filter((r) => drop.has(Number(r.id)));
    return { rows: rows.filter((r) => !drop.has(Number(r.id))), result: { success: true as const, removed } };
  });
}

/** Assignment counts per destination (for the Video / Test Series tables). */
export function assignmentCountsByTarget(targetType: PdfTargetType): Record<number, number> {
  const out: Record<number, number> = {};
  for (const a of readPdfAssignments()) if (a.targetType === targetType) out[Number(a.targetId)] = (out[Number(a.targetId)] || 0) + 1;
  return out;
}

// ------------------------------------------------------------------ student side
export interface StudentAttachment {
  id: number;
  title: string;
  sizeLabel: string;
  pageCount?: number;
  allowDownload: boolean;
}

/**
 * PDFs attached to a destination that a student may see: Published PDFs whose file exists.
 * The caller MUST already have verified the student's access to the destination itself.
 */
export function attachmentsForTarget(targetType: PdfTargetType, targetId: number): Array<StudentAttachment & { doc: DocumentRecord }> {
  const docs = new Map(readDocumentsFromDb().map((d) => [Number(d.id), d]));
  const out: Array<StudentAttachment & { doc: DocumentRecord }> = [];
  for (const a of assignmentsForTarget(targetType, targetId).sort((x, y) => x.id - y.id)) {
    const d = docs.get(Number(a.documentId));
    if (!d || d.fileType !== 'PDF' || d.status !== 'Published') continue;
    const size = d.sizeBytes ?? privatePdfSizeBytes(d.storedFilename || d.fileUrl);
    if (size === null || size === undefined) continue;
    out.push({ id: Number(d.id), title: d.title, sizeLabel: formatFileSize(size), pageCount: d.pageCount, allowDownload: d.allowDownload !== false, doc: d });
  }
  return out;
}

export function publicAttachmentList(targetType: PdfTargetType, targetId: number): StudentAttachment[] {
  return attachmentsForTarget(targetType, targetId).map(({ doc, ...rest }) => { void doc; return rest; });
}
