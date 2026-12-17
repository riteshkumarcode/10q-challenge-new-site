// ==============================================================================
// 10Q CHALLENGE — reusable Document library: replace the file of a master document
//
// The master record keeps its id, so every placement (own placement, library assignments, PDF
// Library attachments to videos / test series) serves the new file at once. Safety:
//   * explicit confirmation is required by the API route (confirm=REPLACE);
//   * the new file is validated like every PDF upload (signature, trailer, size limit);
//   * a file identical to ANOTHER document is refused (no duplicate physical storage) — assign that
//     document instead; identical to the current file is a no-op;
//   * the previous file is NEVER deleted: it stays on disk and is recorded in fileHistory.
// ==============================================================================
import { documentMutex, readDocumentsFromDb, writeDocumentsToDb, DocumentRecord } from '../db/documents';
import {
  savePrivatePdfFile, sha256Hex, privatePdfSha256, estimatePdfPageCount, formatFileSize, MAX_PDF_UPLOAD_SIZE,
} from '../documents/storage';

export interface FileHistoryEntry {
  fileUrl: string;
  storedFilename?: string;
  originalFilename?: string;
  contentSha256?: string | null;
  sizeBytes?: number | null;
  replacedAt: string;
  replacedBy: string;
}

type Fail = { success: false; status: number; error: string };
const fail = (error: string, status = 400): Fail => ({ success: false, status, error });

function shaOf(d: DocumentRecord): string | null {
  if (d.contentSha256) return d.contentSha256;
  try { return privatePdfSha256(d.storedFilename || d.fileUrl); } catch { return null; }
}

export async function replaceDocumentFile(
  id: number,
  input: { buffer: Buffer; originalFilename: string },
  actor: string
): Promise<{ success: true; document: DocumentRecord; unchanged: boolean; before: Partial<DocumentRecord> } | Fail> {
  const name = String(input.originalFilename || '').trim();
  if (!name.toLowerCase().endsWith('.pdf')) return fail('Only PDF files can replace a document.', 415);
  if (!input.buffer || input.buffer.length === 0) return fail('The file is empty.');
  if (input.buffer.length > MAX_PDF_UPLOAD_SIZE) return fail(`The file is ${formatFileSize(input.buffer.length)}; the maximum is ${formatFileSize(MAX_PDF_UPLOAD_SIZE)}.`, 413);

  return documentMutex.run(async () => {
    const all = readDocumentsFromDb();
    const doc = all.find((d) => Number(d.id) === Number(id));
    if (!doc) return fail(`Document #${id} does not exist.`, 404);
    if (doc.fileType !== 'PDF') return fail('Only PDF documents can be replaced here.', 415);
    const sha = sha256Hex(input.buffer);
    const before = { fileUrl: doc.fileUrl, storedFilename: doc.storedFilename, originalFilename: doc.originalFilename, contentSha256: shaOf(doc) || undefined, sizeBytes: doc.sizeBytes };
    if (shaOf(doc) === sha) return { success: true as const, document: doc, unchanged: true, before };
    const twin = all.find((d) => Number(d.id) !== Number(id) && d.fileType === 'PDF' && d.status !== 'Archived' && shaOf(d) === sha);
    if (twin) return fail(`This exact file is already stored as document #${twin.id} "${twin.title}". Assign that document instead of storing a second copy.`, 409);

    const saved = savePrivatePdfFile(input.buffer, name);
    if (!saved.success || !saved.storedFilename || !saved.fileUrl) return fail(saved.error || 'The file could not be stored.', 422);

    const now = new Date().toISOString();
    const history: FileHistoryEntry[] = Array.isArray((doc as any).fileHistory) ? (doc as any).fileHistory : [];
    history.push({
      fileUrl: doc.fileUrl, storedFilename: doc.storedFilename, originalFilename: doc.originalFilename,
      contentSha256: shaOf(doc), sizeBytes: doc.sizeBytes ?? null, replacedAt: now, replacedBy: actor,
    });
    Object.assign(doc, {
      fileUrl: saved.fileUrl,
      storedFilename: saved.storedFilename,
      originalFilename: name,
      fileSizeBytes: saved.fileSizeBytes,
      sizeBytes: input.buffer.length,
      contentSha256: sha,
      pageCount: estimatePdfPageCount(input.buffer) ?? doc.pageCount,
      fileHistory: history,
      updatedAt: now,
      updatedBy: actor,
    });
    writeDocumentsToDb(all); // the previous file is intentionally kept on disk
    return { success: true as const, document: doc, unchanged: false, before };
  });
}
