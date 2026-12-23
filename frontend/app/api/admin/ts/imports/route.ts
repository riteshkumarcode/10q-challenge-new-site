import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, audit, bad, readJson, serverError } from '@/lib/testseries/admin-api';
import { listCategories } from '@/lib/testseries/categories';
import { getTestSeriesById } from '@/lib/db/test-series';
import { hasPermission } from '@/lib/auth/permissions';
import { commitImport, mirroringTests, recoverInterruptedImports, seriesContext } from '@/lib/testseries/import-commit';
import {
  analyse, buildContext, buildTemplateCsv, buildTemplateXlsx, errorReportCsv, listBatches, MAX_FILE_BYTES, readUploadSheets,
  templateColumns, templateExamples, templateHelp, withImportLock, type ImportAnalysis,
} from '@/lib/testseries/question-import';

export const dynamic = 'force-dynamic';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function decode(body: any): { fileName: string; buf: Buffer } | { error: string } {
  const fileName = String(body?.fileName || '').slice(0, 200);
  const b64 = String(body?.contentBase64 || '');
  if (!fileName || !b64) return { error: 'Choose a file to upload.' };
  if (b64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 8) return { error: `The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.` };
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) return { error: 'The file could not be read.' };
  return { fileName, buf: Buffer.from(b64, 'base64') };
}

/** Response view of an analysis: long text shortened, plus a downloadable error report. */
function view(a: ImportAnalysis, extra: Record<string, unknown> = {}) {
  return {
    ...a,
    rows: a.rows.map((r) => ({ ...r, question: clip(r.question.replace(/<[^>]*>/g, ' ').trim(), 300), options: r.options ? r.options.map((o) => clip(o, 120)) : null, explanation: clip(r.explanation.replace(/<[^>]*>/g, ' ').trim(), 200) })),
    errors: a.errors.slice(0, 1000), warnings: a.warnings.slice(0, 500),
    errorReport: a.errors.length || a.warnings.length ? errorReportCsv(a) : null,
    ...extra,
  };
}

/**
 * GET ?template=xlsx|csv&category=KEY[&patternId=]  -> template file for that exam configuration
 * GET [?seriesId=]                                  -> import batches (newest first)
 */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'LIST_QUESTION_IMPORTS');
  if (!a.ok) return a.response;
  try {
    const sp = req.nextUrl.searchParams;
    const format = sp.get('template');
    if (format) {
      const cat = listCategories().find((c) => c.key === sp.get('category'));
      if (!cat) return bad('Choose an exam.');
      const ctx = buildContext(cat.key, { patternId: Number(sp.get('patternId')) || null });
      if (!ctx) return bad('Exam not found.');
      const base = `10q-${cat.key.toLowerCase()}-questions-template`;
      const cols = templateColumns(ctx);
      if (format === 'csv') return new NextResponse(buildTemplateCsv(cols, templateExamples(ctx)), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${base}.csv"`, 'Cache-Control': 'no-store' } });
      if (format !== 'xlsx') return bad('Unknown template format.');
      const buf = buildTemplateXlsx(cols, templateExamples(ctx), templateHelp(ctx));
      return new NextResponse(new Uint8Array(buf), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${base}.xlsx"`, 'Cache-Control': 'no-store' } });
    }
    const sid = Number(sp.get('seriesId')) || null;
    // An import left unfinished by a crash / restart is rolled back before the history is shown.
    await withImportLock(() => recoverInterruptedImports('recovery on import history'));
    const data = listBatches().filter((b) => !sid || Number(b.seriesId) === sid).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, 200)
      .map((b) => ({ ...b, questionIds: undefined, questionCount: b.questionIds.length, createdChapters: (b.createdChapterIds || []).length, createdTopics: (b.createdTopicIds || []).length, createdChapterIds: undefined, createdTopicIds: undefined, seriesTitle: (getTestSeriesById(b.seriesId) as any)?.title || null }));
    return NextResponse.json({ success: true, data });
  } catch (err) { return serverError('GET /api/admin/ts/imports', err); }
}

/**
 * POST { mode: 'preview', seriesId? | category + patternId?, fileName, contentBase64 }   -> validation + preview (writes nothing)
 * POST { mode: 'commit', seriesId, batchId, fileName, contentBase64, target: 'new-test' | 'existing-test' | 'bank',
 *        testId?, testTitle?, testType?, durationMinutes?, confirmLiveTest? }            -> all or nothing
 */
export async function POST(req: NextRequest) {
  const body = await readJson(req);
  const mode = String(body?.mode || '');
  if (mode !== 'preview' && mode !== 'commit') return bad('Unknown mode.');
  const a = await adminFor(req, MODULE, mode === 'preview' ? 'PREVIEW_QUESTION_IMPORT' : 'COMMIT_QUESTION_IMPORT');
  if (!a.ok) return a.response;
  const file = decode(body);
  if ('error' in file) return bad(file.error);

  if (mode === 'preview') {
    try {
      let ctx, live: Array<{ id: number; title: string; status: string }> = [];
      if (body.seriesId) {
        const sc = seriesContext(Number(body.seriesId));
        if ('error' in sc) return bad(sc.error!, 404);
        ctx = sc.ctx; live = mirroringTests(Number(body.seriesId)).filter((t) => t.status === 'Published');
      } else {
        const cat = listCategories().find((c) => c.key === String(body.category || ''));
        if (!cat) return bad('Choose an exam.');
        ctx = buildContext(cat.key, { patternId: Number(body.patternId) || null, courseIds: Array.isArray(body.courseIds) ? body.courseIds.map(Number).filter(Boolean) : [] });
      }
      if (!ctx) return bad('Exam not found.');
      let sheets;
      try { sheets = readUploadSheets(file.fileName, file.buf); } catch (e: any) { return bad(e?.message || 'The file could not be read.'); }
      const role = (a.user as any).adminRole ?? null;
      const canCreateLibrary = hasPermission(role, 'CHAPTERS', 'create') && hasPermission(role, 'TOPICS', 'create');
      return NextResponse.json({ success: true, data: view(analyse(sheets, ctx), { liveTests: live, canCreateLibrary }) });
    } catch (err) { return serverError('POST /api/admin/ts/imports (preview)', err); }
  }

  const seriesId = Number(body.seriesId) || 0;
  try {
    const role = (a.user as any).adminRole ?? null;
    const r = await withImportLock(() => commitImport({
      seriesId, batchId: String(body.batchId || ''), fileName: file.fileName, buf: file.buf, category: body.category ? String(body.category) : null,
      target: String(body.target || 'new-test'), testType: body.testType ? String(body.testType) : null, testId: body.testId ? Number(body.testId) : null,
      testTitle: body.testTitle ? String(body.testTitle) : null, durationMinutes: Number(body.durationMinutes) || null, confirmLiveTest: body.confirmLiveTest === true,
      canCreateLibrary: hasPermission(role, 'CHAPTERS', 'create') && hasPermission(role, 'TOPICS', 'create'),
    }, a.actor));
    if (!r.ok) {
      audit(req, { userId: a.user.id, module: MODULE, action: 'COMMIT_QUESTION_IMPORT', entityType: 'question-import', entityId: String(body.batchId || ''), operation: 'create', status: r.status, error: r.error, extra: { seriesId, fileName: file.fileName, target: body.target, rolledBack: !!r.extra?.rolledBack } });
      const extra: Record<string, unknown> = { ...(r.extra || {}) };
      if (Array.isArray(extra.errors) && extra.errors.length) extra.details = extra.errors;
      return bad(r.error, r.status, extra);
    }
    audit(req, { userId: a.user.id, module: MODULE, action: 'COMMIT_QUESTION_IMPORT', entityType: 'question-import', entityId: r.data.batchId, operation: 'create', status: 201, after: { batchId: r.data.batchId, seriesId, testId: r.data.testId, questionCount: r.data.created, createdChapters: r.data.createdChapters, createdTopics: r.data.createdTopics }, extra: { target: body.target, testType: body.testType, bySection: r.data.bySection.map((g) => ({ name: g.name, imported: g.imported })) } });
    return NextResponse.json({ success: true, data: { ...r.data, note: null } }, { status: 201 });
  } catch (err) { return serverError('POST /api/admin/ts/imports (commit)', err); }
}
