import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, posId, serverError, audit } from '@/lib/testseries/admin-api';
import { createPattern, patternTotals, patternUsage, readPapers, readPatterns } from '@/lib/testseries/library';
import { readExamsFromDb } from '@/lib/db/exams';

export const dynamic = 'force-dynamic';

/** Exam Pattern Library: every pattern version with totals and the tests built from it. */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'LIST_PATTERNS');
  if (!a.ok) return a.response;
  try {
    const papers = readPapers();
    const exams = new Map(readExamsFromDb().map((e: any) => [Number(e.id), e.name || e.examName || e.title || `Exam #${e.id}`]));
    const data = readPatterns().map((p) => ({ ...p, examName: p.examId ? exams.get(Number(p.examId)) || null : null, totals: patternTotals(p), usage: patternUsage(p.id, papers) }));
    return NextResponse.json({ success: true, data });
  } catch (err) { return serverError('GET /api/admin/ts/patterns', err); }
}

/** Create a draft pattern, or { action: 'load-reference', examIds: { BITSAT, JEE, VITEEE } } (admin picks the exams). */
export async function POST(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'CREATE_PATTERN');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    if (body.action === 'load-reference') {
      // Retired: BITSAT, JEE Main and VITEEE are built-in versioned configurations (lib/testseries/canonical.ts).
      return bad('The BITSAT, JEE Main and VITEEE exam configurations are built in; nothing needs to be loaded.', 410);
    }
    const r = await createPattern(body, a.actor);
    return respond(req, a, r, { action: 'CREATE_PATTERN', entityType: 'exam-pattern', entityId: r.ok ? r.value.id : null, operation: 'create' }, 201);
  } catch (err) { return serverError('POST /api/admin/ts/patterns', err); }
}
