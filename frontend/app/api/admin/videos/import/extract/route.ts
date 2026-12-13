import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { extractPdfText, PdfExtractError } from '@/lib/video-import/pdf-text';
import { parseImportRows } from '@/lib/video-import/rows';

export const dynamic = 'force-dynamic';

/** Import PDFs are read in memory and discarded: they are never stored or shown to students. */
const MAX_IMPORT_PDF_BYTES = 10 * 1024 * 1024;

/**
 * Step 1 of the Video Master bulk import: read a structured PDF and return the candidate rows.
 * Nothing is written. Needs the VIDEOS create permission.
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'VIDEOS', 'IMPORT_VIDEOS_EXTRACT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  const declared = Number(req.headers.get('content-length') || 0);
  if (declared > MAX_IMPORT_PDF_BYTES + 1024 * 1024) {
    return NextResponse.json({ success: false, code: 'TOO_LARGE', error: 'The PDF is larger than 10 MB.' }, { status: 413 });
  }
  let file: File | null = null;
  try {
    const form = await req.formData();
    const f = form.get('file');
    file = f && typeof f === 'object' && 'arrayBuffer' in f ? (f as File) : null;
  } catch {
    return NextResponse.json({ success: false, code: 'BAD_UPLOAD', error: 'Upload the PDF as multipart form data (field "file").' }, { status: 400 });
  }
  if (!file) return NextResponse.json({ success: false, code: 'NO_FILE', error: 'Choose a PDF file to import.' }, { status: 400 });
  if (file.size > MAX_IMPORT_PDF_BYTES) return NextResponse.json({ success: false, code: 'TOO_LARGE', error: 'The PDF is larger than 10 MB.' }, { status: 413 });
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.subarray(0, 1024).toString('latin1').indexOf('%PDF-') < 0) {
    return NextResponse.json({ success: false, code: 'NOT_PDF', error: 'This file is not a PDF.' }, { status: 400 });
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const fileName = String(file.name || 'import.pdf').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200);

  try {
    const text = extractPdfText(buf);
    const parsed = parseImportRows(text.lines);
    const warnings = [...parsed.warnings];
    if (text.unmappedGlyphs > 0) warnings.push(`${text.unmappedGlyphs} character(s) could not be read (shown as �). Check the affected rows.`);
    return NextResponse.json({
      success: true,
      data: {
        fileName,
        fileSha256: sha256,
        pageCount: text.pageCount,
        layout: parsed.layout,
        columns: parsed.columns,
        defaults: parsed.defaults,
        rows: parsed.rows,
        warnings,
        // Plain text lines (for checking what was read when rows look wrong).
        textLines: text.lines.slice(0, 400).map((l) => ({ page: l.page, text: l.text })),
      },
    });
  } catch (err: any) {
    if (err instanceof PdfExtractError) {
      const status = err.code === 'NO_TEXT' ? 422 : 400;
      return NextResponse.json({ success: false, code: err.code === 'NO_TEXT' ? 'OCR_REQUIRED' : err.code, error: err.message, fileName, fileSha256: sha256 }, { status });
    }
    console.error('[POST /api/admin/videos/import/extract]', err?.message);
    return NextResponse.json({ success: false, code: 'EXTRACTION_FAILED', error: 'The PDF could not be read. Try exporting it again (Save as PDF) and retry.', fileName, fileSha256: sha256 }, { status: 400 });
  }
}
