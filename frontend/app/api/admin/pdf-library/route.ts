import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getPdfLibrary, uploadLibraryPdf } from '@/lib/db/pdf-library';
import { MAX_PDF_UPLOAD_SIZE } from '@/lib/documents/storage';

export const dynamic = 'force-dynamic';

/** PDF Library listing: every PDF with size, uploader, status, file availability and its assignments. */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'DOCUMENTS', 'LIST_PDF_LIBRARY');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  try {
    const data = getPdfLibrary();
    return NextResponse.json({ success: true, data, count: data.length, maxUploadBytes: MAX_PDF_UPLOAD_SIZE });
  } catch (err: any) {
    console.error('[GET /api/admin/pdf-library]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Could not load the PDF library.' }, { status: 500 });
  }
}

/**
 * Upload ONE PDF (multipart field "file", optional "title"). The bulk upload UI sends one request per
 * file so each file has its own progress, result and retry. 201 = stored; 200 + duplicate = identical
 * content already in the library (reused, not stored again).
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'DOCUMENTS', 'UPLOAD_LIBRARY_PDF');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const actor = `${auth.user.fullName} (${auth.user.email})`;

  // Refuse oversized bodies before buffering them (multipart overhead allowance: 1 MB).
  const declaredLength = Number(req.headers.get('content-length') || 0);
  if (declaredLength > MAX_PDF_UPLOAD_SIZE + 1024 * 1024) {
    return NextResponse.json(
      { success: false, error: `The file exceeds the maximum upload size of ${Math.round(MAX_PDF_UPLOAD_SIZE / (1024 * 1024))} MB.` },
      { status: 413 }
    );
  }
  if (!(req.headers.get('content-type') || '').includes('multipart/form-data')) {
    return NextResponse.json({ success: false, error: 'Send the PDF as multipart/form-data (field "file").' }, { status: 400 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    // Interrupted / malformed upload: nothing was stored.
    return NextResponse.json({ success: false, error: 'The upload was interrupted or malformed. Nothing was stored; please retry.' }, { status: 400 });
  }
  const file = form.get('file');
  if (!file || typeof file === 'string') {
    return NextResponse.json({ success: false, error: 'A PDF file is required (field "file").' }, { status: 400 });
  }
  const title = typeof form.get('title') === 'string' ? String(form.get('title')) : '';

  try {
    const buffer = Buffer.from(await (file as File).arrayBuffer());
    const result = await uploadLibraryPdf({ buffer, originalFilename: (file as File).name, declaredType: (file as File).type, title }, actor);
    if (!result.success) return NextResponse.json({ success: false, error: result.error }, { status: result.status || 400 });
    return NextResponse.json(
      { success: true, duplicate: result.duplicate, data: result.document },
      { status: result.duplicate ? 200 : 201 }
    );
  } catch (err: any) {
    console.error('[POST /api/admin/pdf-library]', err);
    return NextResponse.json({ success: false, error: err?.message || 'Upload failed.' }, { status: 500 });
  }
}
