import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
};

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const { filename: rawFilename } = await params;

    if (!rawFilename || typeof rawFilename !== 'string') {
      return NextResponse.json({ error: 'Filename parameter is required.' }, { status: 400 });
    }

    // Security: Prevent path traversal and malicious characters
    const cleanFilename = path.basename(rawFilename.trim());
    if (
      cleanFilename !== rawFilename.trim() ||
      cleanFilename.includes('..') ||
      cleanFilename.includes('/') ||
      cleanFilename.includes('\\') ||
      !/^[a-zA-Z0-9_\.\-]+$/.test(cleanFilename)
    ) {
      return NextResponse.json({ error: 'Invalid filename provided.' }, { status: 400 });
    }

    // Candidate search locations in priority order
    const candidatePaths: string[] = [];

    const dataStoreDir = process.env.DATA_STORE_DIR?.trim();
    if (dataStoreDir) {
      candidatePaths.push(path.join(dataStoreDir, 'uploads', 'courses', cleanFilename));
    }

    candidatePaths.push(
      path.join(process.cwd(), 'public', 'uploads', 'courses', cleanFilename),
      path.join(process.cwd(), 'frontend', 'public', 'uploads', 'courses', cleanFilename),
      path.join(process.cwd(), '..', 'public', 'uploads', 'courses', cleanFilename)
    );

    let resolvedFilePath: string | null = null;
    for (const candidate of candidatePaths) {
      if (fs.existsSync(candidate)) {
        try {
          const stat = fs.statSync(candidate);
          if (stat.isFile()) {
            resolvedFilePath = candidate;
            break;
          }
        } catch {}
      }
    }

    if (!resolvedFilePath) {
      return NextResponse.json({ error: 'File not found.' }, { status: 404 });
    }

    // Only the formats the upload endpoint accepts are served; anything else (including SVG,
    // which can carry script) is not served from this origin.
    const ext = path.extname(cleanFilename).toLowerCase();
    const contentType = MIME_MAP[ext];
    if (!contentType) {
      return NextResponse.json({ error: 'File not found.' }, { status: 404 });
    }
    const fileBuffer = fs.readFileSync(resolvedFilePath);

    return new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': fileBuffer.byteLength.toString(),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        // Images get a locked-down CSP; PDFs keep nosniff only (a sandbox CSP blocks browser PDF viewers).
        ...(contentType === 'application/pdf' ? {} : { 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }),
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  } catch (error: any) {
    console.error('[Upload Stream Route Error]', error);
    return NextResponse.json(
      { error: 'Internal server error while serving file.' },
      { status: 500 }
    );
  }
}
