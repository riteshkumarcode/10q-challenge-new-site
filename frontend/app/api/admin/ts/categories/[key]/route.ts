import { NextRequest } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, serverError } from '@/lib/testseries/admin-api';
import { listCategories, saveCategory } from '@/lib/testseries/categories';
import { readExamsFromDb } from '@/lib/db/exams';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ key: string }> };

/** Update a category: name, defaultPatternId (exam configuration), examId (explicit Exam Master link), status, displayOrder. */
export async function PUT(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'UPDATE_EXAM_CATEGORY');
  if (!a.ok) return a.response;
  const key = String((await params).key || '').toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(key)) return bad('Invalid category key.');
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    const before = listCategories().find((c) => c.key === key) || null;
    const examIds = new Set((readExamsFromDb() as any[]).map((e) => Number(e.id)));
    const r = await saveCategory(key, body, a.actor, { examIds });
    return respond(req, a, r, { action: 'UPDATE_EXAM_CATEGORY', entityType: 'exam-category', entityId: key, operation: 'update', before });
  } catch (err) { return serverError('PUT /api/admin/ts/categories/[key]', err); }
}
