import { NextRequest, NextResponse } from 'next/server';
import { adminFor, readJson, respond, bad, serverError } from '@/lib/testseries/admin-api';
import { readLibrary, createLibraryChapter, createLibraryTopic, libKey } from '@/lib/testseries/chapter-library';

export const dynamic = 'force-dynamic';

/**
 * Chapter Library (Exam → Subject → Chapter → Topic), independent of test series.
 * GET ?examKey=&subjectId=&search=&status=active|archived|all  -> chapters with topics and usage
 */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, 'CHAPTERS', 'LIST_CHAPTER_LIBRARY');
  if (!a.ok) return a.response;
  try {
    const sp = req.nextUrl.searchParams;
    const lib = readLibrary();
    const examKey = sp.get('examKey') || '';
    const subjectId = Number(sp.get('subjectId')) || 0;
    const search = libKey(sp.get('search') || '');
    const status = ['active', 'archived', 'all'].includes(String(sp.get('status'))) ? String(sp.get('status')) : 'active';
    let chapters = lib.chapters;
    if (examKey === 'NONE') chapters = chapters.filter((c) => !c.examKey);
    else if (examKey) chapters = chapters.filter((c) => c.examKey === examKey);
    if (subjectId) chapters = chapters.filter((c) => c.subjectId === subjectId);
    if (status === 'active') chapters = chapters.filter((c) => !c.archived).map((c) => ({ ...c, topics: c.topics.filter((t) => !t.archived) }));
    else if (status === 'archived') chapters = chapters.filter((c) => c.archived || c.topics.some((t) => t.archived));
    if (search) chapters = chapters.filter((c) => c.key.includes(search) || c.topics.some((t) => t.key.includes(search)));
    return NextResponse.json({
      success: true,
      data: {
        exams: lib.categories.map((c) => ({ key: c.key, name: c.name, status: c.status })),
        subjects: lib.subjects,
        chapters,
        totals: { chapters: lib.chapters.length, topics: lib.chapters.reduce((n, c) => n + c.topics.length, 0), withoutExam: lib.chapters.filter((c) => !c.examKey).length },
      },
    });
  } catch (err) { return serverError('GET /api/admin/ts/chapter-library', err); }
}

/** POST { kind: 'chapter', examKey, subjectId, name, description? } | { kind: 'topic', chapterId, name } */
export async function POST(req: NextRequest) {
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  const kind = String(body.kind || '');
  if (kind !== 'chapter' && kind !== 'topic') return bad('kind must be chapter or topic.');
  const a = await adminFor(req, kind === 'chapter' ? 'CHAPTERS' : 'TOPICS', kind === 'chapter' ? 'CREATE_LIBRARY_CHAPTER' : 'CREATE_LIBRARY_TOPIC');
  if (!a.ok) return a.response;
  try {
    if (kind === 'chapter') {
      const r = await createLibraryChapter({ examKey: body.examKey, subjectId: body.subjectId, name: body.name, description: body.description }, a.actor);
      return respond(req, a, r, { action: 'CREATE_LIBRARY_CHAPTER', entityType: 'chapter', entityId: r.ok ? r.value.id : null, operation: 'create' }, 201);
    }
    const r = await createLibraryTopic({ chapterId: body.chapterId, name: body.name, description: body.description }, a.actor);
    return respond(req, a, r, { action: 'CREATE_LIBRARY_TOPIC', entityType: 'topic', entityId: r.ok ? r.value.id : null, operation: 'create' }, 201);
  } catch (err) { return serverError('POST /api/admin/ts/chapter-library', err); }
}
