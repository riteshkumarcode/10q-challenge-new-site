import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { mutableStoreRoot } from '@/lib/storage/runtime-store';

// ==============================================================================
// Admin file upload (course images and PDF schedules).
// - Admin + UPLOADS:create permission (lib/auth/permissions.ts).
// - The file type is detected from its CONTENT (magic bytes); the browser-supplied MIME type
//   and filename extension are never trusted. Only JPEG, PNG, WEBP, GIF and PDF are accepted.
//   SVG (scriptable) and everything else are rejected.
// - The stored extension always matches the detected type.
// - Exactly one storage location: DATA_STORE_DIR/uploads/courses (persistent; mandatory in
//   production) or, in development only, public/uploads/courses. The response reports success
//   only after an atomic write has been verified on disk.
// - Errors never expose internal paths or messages.
// ==============================================================================

const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5 MB
const MAX_PDF_SIZE = 25 * 1024 * 1024; // 25 MB

type Detected = { mime: string; ext: string; kind: 'image' | 'pdf' };

function detectType(buf: Buffer): Detected | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg', kind: 'image' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png', kind: 'image' };
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return { mime: 'image/gif', ext: '.gif', kind: 'image' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: '.webp', kind: 'image' };
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: '.pdf', kind: 'pdf' };
  return null;
}

function uploadDirectory(): string {
  // Phase 3.1E: same validation as every other store (never inside build output / the application).
  let dataStoreDir: string | null = null;
  try { dataStoreDir = mutableStoreRoot('course uploads'); } catch { throw new Error('UPLOAD_STORAGE_NOT_CONFIGURED'); }
  if (dataStoreDir) return path.join(dataStoreDir, 'uploads', 'courses');
  if (process.env.NODE_ENV === 'production') {
    // Fail closed: production uploads must go to persistent storage.
    throw new Error('UPLOAD_STORAGE_NOT_CONFIGURED');
  }
  return path.join(process.cwd(), 'public', 'uploads', 'courses');
}

const fail = (status: number, error: string) => NextResponse.json({ success: false, error }, { status });

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'UPLOADS', 'UPLOAD_FILE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  let file: File | null = null;
  try {
    const formData = await req.formData();
    const value = formData.get('file');
    file = value instanceof File ? value : null;
  } catch {
    return fail(400, 'The upload request could not be read.');
  }
  if (!file) return fail(400, 'No file was provided in the request.');
  if (file.size === 0) return fail(400, 'The file is empty.');
  if (file.size > MAX_PDF_SIZE) return fail(400, 'File size exceeds the maximum limit of 25MB.');

  const buffer = Buffer.from(await file.arrayBuffer());
  const detected = detectType(buffer);
  if (!detected) {
    return fail(400, 'Unsupported file type. Allowed formats: JPG, PNG, WEBP, GIF and PDF (SVG is not accepted).');
  }
  if (detected.kind === 'image' && buffer.length > MAX_IMAGE_SIZE) {
    return fail(400, 'Image size exceeds the maximum limit of 5MB.');
  }

  const originalName = String(file.name || 'upload').slice(0, 200);
  const baseName = path
    .basename(originalName, path.extname(originalName))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 50);
  const uniqueFileName = `${baseName || 'upload'}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${detected.ext}`;

  let dir: string;
  try {
    dir = uploadDirectory();
  } catch {
    console.error('[Upload] DATA_STORE_DIR is not configured in production; refusing to store the file.');
    return fail(503, 'File storage is not available. Please contact the site administrator.');
  }

  const dest = path.join(dir, uniqueFileName);
  const tmp = `${dest}.part-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    fs.writeFileSync(tmp, buffer, { flag: 'wx' });
    fs.renameSync(tmp, dest);
    if (fs.statSync(dest).size !== buffer.length) throw new Error('size mismatch after write');
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    try { if (fs.existsSync(dest) && fs.statSync(dest).size !== buffer.length) fs.unlinkSync(dest); } catch {}
    console.error('[Upload] Failed to persist uploaded file:', (err as Error).message);
    return fail(500, 'The file could not be saved. Please try again.');
  }

  return NextResponse.json({
    success: true,
    url: `/uploads/courses/${uniqueFileName}`,
    fileName: uniqueFileName,
    originalName,
    size: buffer.length,
    mimeType: detected.mime,
  });
}
