import { NextRequest, NextResponse } from 'next/server';
import { libraryAuth, audit } from '@/lib/library/api-helpers';
import { replaceDocumentFile } from '@/lib/library/document-replace';

export const dynamic = 'force-dynamic';

/**
 * Replace the file of a master document (multipart: file, confirm=REPLACE). Every placement of the
 * document serves the new file; the previous file is kept on disk and recorded in fileHistory.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const p = await params;
  if (p.kind !== 'documents') return NextResponse.json({ success: false, error: 'Only documents have replaceable files.' }, { status: 404 });
  const a = await libraryAuth(req, p.kind, 'REPLACE_DOCUMENT_FILE');
  if (!a.ok) return a.response;
  const id = Number(p.id);
  if (!(Number.isInteger(id) && id > 0)) return NextResponse.json({ success: false, error: 'Invalid document id.' }, { status: 400 });
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.json({ success: false, error: 'Send the file as multipart/form-data.' }, { status: 400 }); }
  if (String(form.get('confirm') || '') !== 'REPLACE') {
    return NextResponse.json({ success: false, code: 'CONFIRMATION_REQUIRED', error: 'Confirm the replacement (confirm=REPLACE): every course and topic using this document will receive the new file.' }, { status: 428 });
  }
  const file = form.get('file');
  if (!file || typeof file === 'string') return NextResponse.json({ success: false, error: 'Choose a PDF file.' }, { status: 400 });
  try {
    const buffer = Buffer.from(await (file as File).arrayBuffer());
    const r = await replaceDocumentFile(id, { buffer, originalFilename: (file as File).name }, a.actor);
    const status = r.success ? 200 : r.status;
    audit(req, {
      userId: a.user.id, module: a.k.module, action: 'DOCUMENT_FILE_REPLACE', entityType: 'document', entityId: id, operation: 'update', status,
      before: r.success ? r.before : undefined,
      after: r.success ? { fileUrl: r.document.fileUrl, originalFilename: r.document.originalFilename, sizeBytes: r.document.sizeBytes, unchanged: r.unchanged } : undefined,
      error: r.success ? null : r.error,
    });
    if (!r.success) return NextResponse.json({ success: false, error: r.error }, { status: r.status });
    return NextResponse.json({ success: true, unchanged: r.unchanged, data: { id: r.document.id, originalFilename: r.document.originalFilename, fileSizeBytes: r.document.fileSizeBytes, updatedAt: r.document.updatedAt } });
  } catch (err: any) {
    console.error('[POST /api/admin/library/replace]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Replacement failed; the document was not changed.' }, { status: 500 });
  }
}
