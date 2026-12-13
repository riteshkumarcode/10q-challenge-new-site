// ==============================================================================
// Streams a private PDF to an ALREADY AUTHORISED requester (callers do authentication and access
// checks first). Same delivery rules as the classroom document route:
//   * file resolved strictly inside private storage (no traversal), PDF only;
//   * HTTP Range support for PDF viewers; private, no-store caching; nosniff;
//   * allowDownload === false (non-admin): only inline rendering inside the site's viewer
//     (<object>/<iframe>/embed, same-origin Fetch Metadata); downloads refused.
// ==============================================================================
import fs from 'fs';
import { Readable } from 'stream';
import { NextRequest, NextResponse } from 'next/server';
import { resolvePrivatePdfFile } from './storage';
import type { DocumentRecord } from '@/lib/db/documents';

export function streamAuthorisedPdf(req: NextRequest, doc: DocumentRecord, opts: { isAdmin?: boolean } = {}): NextResponse {
  const isAdmin = !!opts.isAdmin;
  if (doc.fileType !== 'PDF') {
    return NextResponse.json({ success: false, error: 'Only PDF documents can be streamed.' }, { status: 400 });
  }
  const isDownload = ['true', '1'].includes(new URL(req.url).searchParams.get('download') || '');
  const downloadDisabled = doc.allowDownload === false && !isAdmin;
  if (isDownload && downloadDisabled) {
    return NextResponse.json({ success: false, error: 'Forbidden: downloading is disabled for this study material.' }, { status: 403 });
  }
  if (downloadDisabled) {
    const dest = (req.headers.get('sec-fetch-dest') || '').toLowerCase();
    const site = (req.headers.get('sec-fetch-site') || '').toLowerCase();
    const embedded = ['object', 'embed', 'iframe', 'empty'].includes(dest);
    if (!dest || !embedded || (site && site !== 'same-origin')) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: this study material can only be viewed inside the site; downloading is disabled.' },
        { status: 403 }
      );
    }
  }

  const resolved = resolvePrivatePdfFile(doc.storedFilename || doc.fileUrl);
  if (!resolved.success || !resolved.filePath) {
    return NextResponse.json({ success: false, error: 'Document file not found on server.' }, { status: 404 });
  }

  const fileSize = fs.statSync(resolved.filePath).size;
  const safeName = `${(doc.title || 'document').replace(/[^a-zA-Z0-9_\-.]/g, '_')}.pdf`;
  const disposition = downloadDisabled ? 'inline' : `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`;
  const base: Record<string, string> = {
    'Content-Type': 'application/pdf',
    'Content-Disposition': disposition,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-cache, no-store, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    ...(downloadDisabled ? { 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" } : {}),
  };

  const range = req.headers.get('range');
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    let start = 0;
    let end = fileSize - 1;
    if (m && m[1] && m[2]) { start = parseInt(m[1], 10); end = parseInt(m[2], 10); }
    else if (m && m[1]) start = parseInt(m[1], 10);
    else if (m && m[2]) start = Math.max(0, fileSize - parseInt(m[2], 10));
    if (!m || isNaN(start) || isNaN(end) || start >= fileSize || start > end || start < 0) {
      return new NextResponse(null, { status: 416, headers: { 'Content-Range': `bytes */${fileSize}`, 'Accept-Ranges': 'bytes' } });
    }
    end = Math.min(end, fileSize - 1);
    const len = end - start + 1;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(resolved.filePath, 'r');
    try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
    return new NextResponse(buf, { status: 206, headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${fileSize}`, 'Content-Length': String(len) } });
  }

  const web = Readable.toWeb(fs.createReadStream(resolved.filePath));
  return new NextResponse(web as any, { status: 200, headers: { ...base, 'Content-Length': String(fileSize) } });
}
