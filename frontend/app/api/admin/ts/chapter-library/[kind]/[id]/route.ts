import { NextRequest } from 'next/server';
import { adminFor, readJson, respond, bad, serverError, posId } from '@/lib/testseries/admin-api';
import {
  readLibrary, updateLibraryChapter, setLibraryChapterArchived, deleteLibraryChapter, updateLibraryTopic, deleteLibraryTopic,
} from '@/lib/testseries/chapter-library';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ kind: string; id: string }> };

async function target(params: P['params']) {
  const p = await params;
  const kind: 'chapter' | 'topic' | null = p.kind === 'chapters' ? 'chapter' : p.kind === 'topics' ? 'topic' : null;
  return { kind, id: posId(p.id) };
}
const find = (kind: 'chapter' | 'topic', id: number) => {
  const lib = readLibrary().chapters;
  return kind === 'chapter' ? lib.find((c) => c.id === id) || null : lib.flatMap((c) => c.topics).find((t) => t.id === id) || null;
};

/** PATCH { name?, description?, archived? } — rename / describe / archive / restore. The id never changes. */
export async function PATCH(req: NextRequest, { params }: P) {
  const { kind, id } = await target(params);
  if (!kind || !id) return bad('Not found.', 404);
  const a = await adminFor(req, kind === 'chapter' ? 'CHAPTERS' : 'TOPICS', kind === 'chapter' ? 'UPDATE_LIBRARY_CHAPTER' : 'UPDATE_LIBRARY_TOPIC');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    const before = find(kind, id);
    if (kind === 'topic') {
      const r = await updateLibraryTopic(id, { name: body.name, archived: body.archived === undefined ? undefined : body.archived === true }, a.actor);
      return respond(req, a, r, { action: body.archived === true ? 'ARCHIVE_LIBRARY_TOPIC' : body.archived === false ? 'RESTORE_LIBRARY_TOPIC' : 'UPDATE_LIBRARY_TOPIC', entityType: 'topic', entityId: id, operation: 'update', before });
    }
    let r: any = null;
    if (body.name !== undefined || body.description !== undefined) {
      r = await updateLibraryChapter(id, { name: body.name, description: body.description }, a.actor);
      if (!r.ok) return respond(req, a, r, { action: 'UPDATE_LIBRARY_CHAPTER', entityType: 'chapter', entityId: id, operation: 'update', before });
    }
    if (body.archived !== undefined) r = await setLibraryChapterArchived(id, body.archived === true, a.actor);
    if (!r) return bad('Nothing to change.');
    return respond(req, a, r, { action: body.archived === true ? 'ARCHIVE_LIBRARY_CHAPTER' : body.archived === false ? 'RESTORE_LIBRARY_CHAPTER' : 'UPDATE_LIBRARY_CHAPTER', entityType: 'chapter', entityId: id, operation: 'update', before });
  } catch (err) { return serverError('PATCH /api/admin/ts/chapter-library/[kind]/[id]', err); }
}

/** DELETE — only an unused entry created in the library; anything referenced must be archived instead. */
export async function DELETE(req: NextRequest, { params }: P) {
  const { kind, id } = await target(params);
  if (!kind || !id) return bad('Not found.', 404);
  const a = await adminFor(req, kind === 'chapter' ? 'CHAPTERS' : 'TOPICS', kind === 'chapter' ? 'DELETE_LIBRARY_CHAPTER' : 'DELETE_LIBRARY_TOPIC');
  if (!a.ok) return a.response;
  try {
    const before = find(kind, id);
    const r = kind === 'chapter' ? await deleteLibraryChapter(id) : await deleteLibraryTopic(id);
    return respond(req, a, r, { action: kind === 'chapter' ? 'DELETE_LIBRARY_CHAPTER' : 'DELETE_LIBRARY_TOPIC', entityType: kind, entityId: id, operation: 'delete', before });
  } catch (err) { return serverError('DELETE /api/admin/ts/chapter-library/[kind]/[id]', err); }
}
