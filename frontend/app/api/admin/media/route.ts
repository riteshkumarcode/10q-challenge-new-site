import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { storeUploadedFile, UploadError } from '@/lib/media/uploads';
import { listMedia, registerMediaUpload, updateMedia, removeMediaRecord, MediaError } from '@/lib/media/library';

// ==============================================================================
// Media library for the shared rich-text editor and image fields.
//   GET    ?q=&limit=&offset=   list (UPLOADS:read)
//   POST   multipart file [+ alt] upload an image and record it (UPLOADS:create)
//   PATCH  { id | url, alt?, caption? }  edit metadata (UPLOADS:update)
//   DELETE ?id=                 remove the library entry only, never the file (Super Admin: delete)
// requireAdmin enforces the session, CSRF / origin on mutations and the role matrix.
// ==============================================================================
export const dynamic = 'force-dynamic';
const MODULE = 'UPLOADS';
const fail = (status: number, error: string) => NextResponse.json({ success: false, error }, { status });
const handle = (err: unknown) => {
  if (err instanceof UploadError || err instanceof MediaError) return fail(err.status, err.message);
  console.error('[media] failed:', (err as Error).message);
  return fail(500, 'The media library could not be updated.');
};

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const sp = req.nextUrl.searchParams;
  try {
    return NextResponse.json({ success: true, ...listMedia({ q: sp.get('q') || '', limit: Number(sp.get('limit')) || 48, offset: Number(sp.get('offset')) || 0 }) });
  } catch (err) { return handle(err); }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'UPLOAD_MEDIA');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let file: File | null = null;
  let alt = '';
  try {
    const form = await req.formData();
    const v = form.get('file');
    file = v instanceof File ? v : null;
    alt = String(form.get('alt') || '');
  } catch { return fail(400, 'The upload request could not be read.'); }
  if (!file) return fail(400, 'Choose an image to upload.');
  try {
    const stored = await storeUploadedFile(file, 'image');
    const rec = await registerMediaUpload(stored, alt, auth.user.email || String(auth.user.id));
    return NextResponse.json({ success: true, item: { id: rec.id, url: rec.url, fileName: rec.fileName, name: rec.originalName, alt: rec.alt, caption: rec.caption, size: rec.size, createdAt: rec.createdAt, uploadedBy: rec.uploadedBy } }, { status: 201 });
  } catch (err) { return handle(err); }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'UPDATE_MEDIA');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  let b: any;
  try { b = await req.json(); } catch { return fail(400, 'Invalid JSON body.'); }
  try {
    const rec = await updateMedia({ id: Number(b?.id) || undefined, url: typeof b?.url === 'string' ? b.url : undefined }, { alt: b?.alt, caption: b?.caption }, auth.user.email || String(auth.user.id));
    return NextResponse.json({ success: true, item: rec });
  } catch (err) { return handle(err); }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req, MODULE, 'REMOVE_MEDIA_RECORD');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const id = Number(req.nextUrl.searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) return fail(400, 'id is required.');
  try {
    await removeMediaRecord(id);
    return NextResponse.json({ success: true });
  } catch (err) { return handle(err); }
}
