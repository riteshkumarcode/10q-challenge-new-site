import { NextRequest, NextResponse } from 'next/server';
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { MODULE, adminFor, readJson, respond, bad, idParam, expected, posId, serverError } from '@/lib/testseries/admin-api';
import { deletePaper, duplicatePaper, getPaper, publishPaper, questionType, setPaperStatus, setSectionQuestions, updatePaper, validatePaper } from '@/lib/testseries/papers';
import { readQuestionsFromDb } from '@/lib/db/questions';
import { readTestAttemptsFromDb } from '@/lib/db/test-attempts';
import { getTestSeriesById } from '@/lib/db/test-series';
import { getPattern } from '@/lib/testseries/library';
import { categoryForTag } from '@/lib/testseries/categories';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ id: string }> };

const plain = (html: string) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
const attemptCount = (id: number) => (readTestAttemptsFromDb() as any[]).filter((a) => Number(a.paperId) === id).length;

/** One test with its assigned questions (summary only: no answer keys sent to the builder list). */
export async function GET(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'GET_TEST');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const t = getPaper(id);
  if (!t) return bad('Test not found.', 404);
  const qs = new Map(visibleRecords(readQuestionsFromDb()).map((q) => [Number(q.id), q]));
  const sections = t.sections.map((s) => ({
    ...s,
    questions: s.questionIds.map((qid) => {
      const q = qs.get(qid);
      return q ? { id: qid, type: questionType(q), subjectId: q.subjectId, chapterId: q.chapterId, topicId: q.topicId ?? null, difficulty: q.difficulty, isActive: q.isActive !== false, text: plain(q.questionContent) } : { id: qid, missing: true };
    }),
  }));
  const series = getTestSeriesById(t.seriesId);
  // Exam context for the simplified builder: category (by the series' exam tag) and the configuration
  // the test was built from, with its verification state. Read-only.
  const cat = series ? categoryForTag(series.examTag) : null;
  const pat = t.patternId ? getPattern(t.patternId) : null;
  const exam = {
    category: cat ? { key: cat.key, name: cat.name } : null,
    pattern: pat ? { id: pat.id, name: pat.name, version: pat.version, status: pat.status, verification: pat.verification?.status || 'UNVERIFIED', bonusSeparateTimer: !!pat.bonus?.separateTimer, sections: pat.sections.map((x) => ({ key: x.key, questionCount: x.questionCount, questionTypes: x.questionTypes })), bonusCount: pat.bonus?.enabled ? pat.bonus.questionCount : 0 } : null,
  };
  return NextResponse.json({ success: true, data: { ...t, sections, exam, series: series ? { id: series.id, title: series.title, status: series.status } : null, attempts: attemptCount(id), publishProblems: t.status !== 'Archived' ? validatePaper(t, true) : [] } });
}

/** Save the working copy. Fields not sent keep their current value. */
export async function PUT(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'UPDATE_TEST');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  const cur = getPaper(id);
  if (!cur) return bad('Test not found.', 404);
  try {
    const { expectedVersion, ...fields } = body;
    const r = await updatePaper(id, { ...cur, ...fields }, expected(expectedVersion), a.actor);
    return respond(req, a, r, { action: 'UPDATE_INDIVIDUAL_TEST', entityType: 'test-paper', entityId: id, operation: 'update', before: cur });
  } catch (err) { return serverError('PUT /api/admin/ts/tests/[id]', err); }
}

/** Actions: set-questions {sectionKey, questionIds, expectedVersion} | publish | unpublish | archive | restore | duplicate {seriesId?}. */
export async function POST(req: NextRequest, { params }: P) {
  const body = await readJson(req);
  const action = String(body?.action || '');
  const names: Record<string, string> = { 'set-questions': 'ASSIGN_TEST_QUESTIONS', publish: 'PUBLISH_INDIVIDUAL_TEST', unpublish: 'UNPUBLISH_INDIVIDUAL_TEST', archive: 'ARCHIVE_INDIVIDUAL_TEST', restore: 'RESTORE_INDIVIDUAL_TEST', duplicate: 'DUPLICATE_INDIVIDUAL_TEST' };
  if (!names[action]) return bad('Unknown action.');
  const a = await adminFor(req, MODULE, names[action]);
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  try {
    let r: any;
    if (action === 'set-questions') r = await setSectionQuestions(id, String(body.sectionKey || ''), body.questionIds, expected(body.expectedVersion), a.actor);
    else if (action === 'publish') r = await publishPaper(id, a.actor);
    else if (action === 'unpublish') r = await setPaperStatus(id, 'Draft', a.actor);
    else if (action === 'archive') r = await setPaperStatus(id, 'Archived', a.actor);
    else if (action === 'restore') r = await setPaperStatus(id, 'Restore', a.actor);
    else {
      const target = body.seriesId ? posId(body.seriesId) : null;
      if (body.seriesId && (!target || !getTestSeriesById(target))) return bad('Target test series not found.', 404);
      r = await duplicatePaper(id, a.actor, target);
    }
    return respond(req, a, r, { action: names[action], entityType: 'test-paper', entityId: id, operation: action === 'duplicate' ? 'create' : 'update' }, action === 'duplicate' ? 201 : 200);
  } catch (err) { return serverError('POST /api/admin/ts/tests/[id]', err); }
}

/** Only never-published drafts with no attempts can be deleted; anything else is archived. */
export async function DELETE(req: NextRequest, { params }: P) {
  const a = await adminFor(req, MODULE, 'DELETE_INDIVIDUAL_TEST');
  if (!a.ok) return a.response;
  const id = await idParam(params);
  if (!id) return bad('Invalid id.');
  try {
    const before = getPaper(id);
    const r = await deletePaper(id, attemptCount(id));
    return respond(req, a, r, { action: 'DELETE_INDIVIDUAL_TEST', entityType: 'test-paper', entityId: id, operation: 'delete', before });
  } catch (err) { return serverError('DELETE /api/admin/ts/tests/[id]', err); }
}
