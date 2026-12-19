import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, posId, serverError } from '@/lib/testseries/admin-api';
import { createPaper, readPapersStore } from '@/lib/testseries/papers';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';

export const dynamic = 'force-dynamic';

const summary = (t: any, attempts: Map<number, number>) => ({
  id: t.id, seriesId: t.seriesId, title: t.title, testType: t.testType, status: t.status, version: t.version,
  patternId: t.patternId, patternVersion: t.patternVersion, durationMinutes: t.durationMinutes,
  questions: (t.sections || []).filter((s: any) => !s.isBonus).reduce((m: number, s: any) => m + s.questionIds.length, 0),
  bonusQuestions: (t.sections || []).filter((s: any) => s.isBonus).reduce((m: number, s: any) => m + s.questionIds.length, 0),
  sections: (t.sections || []).map((s: any) => ({ key: s.key, name: s.name, isBonus: !!s.isBonus, count: s.questionIds.length })),
  availability: t.availability, attemptLimit: t.attemptLimit, legacy: !!t.legacy, detached: !!t.detached,
  publishedAt: t.published?.publishedAt ?? null, maxMarks: t.published?.maxMarks ?? null,
  attempts: attempts.get(Number(t.id)) || 0, updatedAt: t.updatedAt, displayOrder: t.displayOrder ?? null,
});

/** Individual tests, optionally of one series (?seriesId=). */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'LIST_TESTS');
  if (!a.ok) return a.response;
  try {
    const sid = posId(new URL(req.url).searchParams.get('seriesId'));
    const counts = new Map<number, number>();
    for (const at of readTestAttemptsFromDb() as any[]) counts.set(Number(at.paperId), (counts.get(Number(at.paperId)) || 0) + 1);
    const data = readPapersStore().filter((t) => !sid || Number(t.seriesId) === sid).map((t) => summary(t, counts));
    return NextResponse.json({ success: true, data });
  } catch (err) { return serverError('GET /api/admin/ts/tests', err); }
}

export async function POST(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'CREATE_TEST');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    const r = await createPaper(body, a.actor);
    return respond(req, a, r, { action: 'CREATE_INDIVIDUAL_TEST', entityType: 'test-paper', entityId: r.ok ? r.value.id : null, operation: 'create' }, 201);
  } catch (err) { return serverError('POST /api/admin/ts/tests', err); }
}
