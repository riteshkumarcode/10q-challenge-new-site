import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { storeUploadedFile, UploadError } from '@/lib/media/uploads';
import { registerMediaUpload } from '@/lib/media/library';

// ==============================================================================
// Admin file upload (course images, PDF schedules, editor images). Admin + UPLOADS:create
// permission. Validation and storage: lib/media/uploads.ts (content-detected type, no SVG, atomic
// write to persistent storage). Images are also recorded in the media library.
// ==============================================================================

const fail = (status: number, error: string) => NextResponse.json({ success: false, error }, { status });

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'UPLOADS', 'UPLOAD_FILE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  let file: File | null = null;
  let alt = '';
  try {
    const formData = await req.formData();
    const value = formData.get('file');
    file = value instanceof File ? value : null;
    alt = String(formData.get('alt') || '');
  } catch {
    return fail(400, 'The upload request could not be read.');
  }
  if (!file) return fail(400, 'No file was provided in the request.');

  try {
    const stored = await storeUploadedFile(file);
    if (stored.kind === 'image') {
      try { await registerMediaUpload(stored, alt, auth.user.email || String(auth.user.id)); } catch (e) { console.error('[Upload] media library record failed:', (e as Error).message); }
    }
    const { kind: _kind, ...rest } = stored;
    void _kind;
    return NextResponse.json({ success: true, ...rest });
  } catch (err) {
    if (err instanceof UploadError) return fail(err.status, err.message);
    console.error('[Upload] unexpected failure:', (err as Error).message);
    return fail(500, 'The file could not be saved. Please try again.');
  }
}
