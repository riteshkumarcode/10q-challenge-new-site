import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, audit, bad, readJson, serverError } from '@/lib/testseries/admin-api';
import { listCategories } from '@/lib/testseries/categories';
import { bundlesForSeries } from '@/lib/testseries/selling';
import { getTestSeriesById } from '@/lib/db/test-series';
import { bulkCreateQuestionsInSeries } from '@/lib/db/question-series';
import { createPaper, getPaper, setSectionQuestions } from '@/lib/testseries/papers';
import { getPattern } from '@/lib/testseries/library';
import {
  analyse, buildContext, buildTemplateCsv, buildTemplateXlsx, categoryOfSeries, categoryPatternIds, errorReportCsv, findBatch, listBatches,
  MAX_FILE_BYTES, readUploadSheets, recordBatch, templateHelp, templateSheets, toQuestionInput, withImportLock,
  type ImportAnalysis, type ImportRow,
} from '@/lib/testseries/question-import';

export const dynamic = 'force-dynamic';

const TEST_TYPES = ['FULL_MOCK', 'SUBJECT', 'CHAPTER', 'CUSTOM'] as const;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The series an import belongs to, with its category, configuration (stream) and course links. */
function seriesContext(seriesId: number) {
  const series = getTestSeriesById(seriesId) as any;
  if (!series) return { error: 'Test series not found.' as string };
  const cat = categoryOfSeries(series);
  if (!cat) return { error: `Test series "${series.title}" has no exam category (exam tag "${series.examTag || ''}").` };
  const courseIds = [...new Set([...(series.courseId ? [Number(series.courseId)] : []), ...bundlesForSeries(seriesId).map((b) => Number(b.courseId))])];
  const ctx = buildContext(cat.key, { courseIds, patternId: series.patternId ?? null });
  if (!ctx) return { error: 'Exam category not found.' };
  return { series, cat, ctx };
}

function decode(body: any): { fileName: string; buf: Buffer } | { error: string } {
  const fileName = String(body?.fileName || '').slice(0, 200);
  const b64 = String(body?.contentBase64 || '');
  if (!fileName || !b64) return { error: 'Choose a file to upload.' };
  if (b64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 8) return { error: `The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.` };
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) return { error: 'The file could not be read.' };
  return { fileName, buf: Buffer.from(b64, 'base64') };
}

/** Response view of an analysis: long text shortened, plus a downloadable error report. */
function view(a: ImportAnalysis) {
  return {
    ...a,
    rows: a.rows.map((r) => ({ ...r, question: clip(r.question.replace(/<[^>]*>/g, ' ').trim(), 300), options: r.options ? r.options.map((o) => clip(o, 120)) : null, explanation: clip(r.explanation.replace(/<[^>]*>/g, ' ').trim(), 200) })),
    errors: a.errors.slice(0, 1000), warnings: a.warnings.slice(0, 500),
    errorReport: a.errors.length || a.warnings.length ? errorReportCsv(a) : null,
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
      if (format === 'csv') {
        const ex = templateSheets(ctx).map((s) => s.example).filter(Boolean) as string[][];
        return new NextResponse(buildTemplateCsv(ex), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${base}.csv"`, 'Cache-Control': 'no-store' } });
      }
      const buf = buildTemplateXlsx(templateSheets(ctx), templateHelp(ctx));
      return new NextResponse(new Uint8Array(buf), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${base}.xlsx"`, 'Cache-Control': 'no-store' } });
    }
    const sid = Number(sp.get('seriesId')) || null;
    const data = listBatches().filter((b) => !sid || Number(b.seriesId) === sid).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, 200)
      .map((b) => ({ ...b, questionIds: undefined, questionCount: b.questionIds.length, seriesTitle: (getTestSeriesById(b.seriesId) as any)?.title || null }));
    return NextResponse.json({ success: true, data });
  } catch (err) { return serverError('GET /api/admin/ts/imports', err); }
}

/**
 * POST { mode: 'preview', seriesId? | category + patternId?, fileName, contentBase64 }   -> validation + preview (writes nothing)
 * POST { mode: 'commit', seriesId, batchId, fileName, contentBase64, target: 'new-test' | 'existing-test' | 'bank',
 *        testId?, testTitle?, testType?, durationMinutes? }                                -> all rows or nothing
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
      let ctx;
      if (body.seriesId) { const sc = seriesContext(Number(body.seriesId)); if ('error' in sc) return bad(sc.error!, 404); ctx = sc.ctx; }
      else {
        const cat = listCategories().find((c) => c.key === String(body.category || ''));
        if (!cat) return bad('Choose an exam.');
        ctx = buildContext(cat.key, { patternId: Number(body.patternId) || null, courseIds: Array.isArray(body.courseIds) ? body.courseIds.map(Number).filter(Boolean) : [] });
      }
      if (!ctx) return bad('Exam not found.');
      let sheets;
      try { sheets = readUploadSheets(file.fileName, file.buf); } catch (e: any) { return bad(e?.message || 'The file could not be read.'); }
      return NextResponse.json({ success: true, data: view(analyse(sheets, ctx)) });
    } catch (err) { return serverError('POST /api/admin/ts/imports (preview)', err); }
  }

  // ------------------------------------------------------------------ commit
  const seriesId = Number(body.seriesId) || 0;
  const target = String(body.target || 'new-test');
  if (!['new-test', 'existing-test', 'bank'].includes(target)) return bad('Choose where the questions go.');
  const testType = (TEST_TYPES as readonly string[]).includes(body.testType) ? body.testType as (typeof TEST_TYPES)[number] : 'FULL_MOCK';
  const reject = (status: number, error: string, extra: Record<string, unknown> = {}) => {
    audit(req, { userId: a.user.id, module: MODULE, action: 'COMMIT_QUESTION_IMPORT', entityType: 'question-import', entityId: String(body.batchId || ''), operation: 'create', status, error, extra: { seriesId, fileName: file.fileName, target } });
    return bad(error, status, extra);
  };
  try {
    return await withImportLock(async () => {
      const sc = seriesContext(seriesId);
      if ('error' in sc) return reject(404, sc.error!);
      const { series, cat, ctx } = sc;
      if (body.category && body.category !== cat.key) return reject(400, `This series belongs to ${cat.name}, not to the exam chosen for the file.`);
      let sheets;
      try { sheets = readUploadSheets(file.fileName, file.buf); } catch (e: any) { return reject(400, e?.message || 'The file could not be read.'); }
      const an = analyse(sheets, ctx);
      if (an.batchId !== String(body.batchId || '')) return reject(409, 'The file or the exam configuration changed since it was validated. Validate it again.');
      const prior = findBatch(an.batchId);
      if (prior) return reject(409, `This file was already imported on ${prior.createdAt.slice(0, 10)} (${prior.questionIds.length} questions). Nothing was imported again.`);
      if (an.errors.length) return reject(400, `The file has ${an.errors.length} error(s); nothing was imported.`, { errors: an.errors.slice(0, 200) });
      if (!an.rows.length) return reject(400, 'The file has no valid question rows.');
      const patternId = an.configuration.patternId;
      const pat = patternId ? getPattern(patternId) : null;
      if (patternId && !categoryPatternIds(cat).includes(patternId)) return reject(400, 'The series uses an exam configuration of another exam.');

      // ---- where the questions go (checked before anything is written)
      const bonusRows = an.rows.filter((r) => r.sectionKey === 'BONUS');
      const keyOf = (r: ImportRow) => r.sectionKey || 'MAIN';
      const grouped = new Map<string, ImportRow[]>();
      for (const r of an.rows) grouped.set(keyOf(r), [...(grouped.get(keyOf(r)) || []), r]);
      let paper: any = null;
      if (target === 'existing-test') {
        paper = getPaper(Number(body.testId));
        if (!paper || Number(paper.seriesId) !== seriesId) return reject(404, 'Choose a test of this series.');
        if (paper.status !== 'Draft') return reject(409, 'Questions can only be imported into a draft test. Unpublish it first or import into a new test.');
        for (const [k, list] of grouped) {
          const s = paper.sections.find((x: any) => x.key === k);
          if (!s) return reject(400, `The test has no section "${list[0].sectionName}". Import into a new test instead.`);
          const ps = pat?.sections.find((x) => x.key === k);
          const cap = k === 'BONUS' ? pat?.bonus.questionCount : ps?.questionCount;
          if (paper.testType === 'FULL_MOCK' && cap && s.questionIds.length + list.length > cap) return reject(400, `"${s.name}" would have ${s.questionIds.length + list.length} questions; the full mock allows ${cap}.`);
        }
      } else if (target === 'new-test') {
        if (testType === 'FULL_MOCK') {
          if (!pat) return reject(400, `${cat.name} has no exam configuration, so a full mock cannot be built. Choose another test type.`);
          for (const g of an.bySection) if (g.configured !== null && g.imported > g.configured) return reject(400, `${g.name}: ${g.imported} questions, but a full mock has ${g.configured}. Remove the extra rows or choose another test type.`);
        } else if (bonusRows.length) return reject(400, 'Bonus questions can only be imported into a full mock.');
      }

      // ---- write the questions (validated again by the bank writer, all or nothing)
      const inputs = an.rows.map((r) => toQuestionInput(r, seriesId, series.examId ? Number(series.examId) : null));
      const where = (i: number) => { const r = an.rows[i - 1]; return r ? { sheet: r.sheet, row: r.row } : { row: 0 }; };
      const dry = await bulkCreateQuestionsInSeries(inputs, a.actor, { dryRun: true });
      if (!dry.success) return reject(400, 'The questions did not pass the question bank checks; nothing was imported.', { errors: dry.errors.slice(0, 200).map((x) => ({ ...where(x.row), message: x.error })) });
      const res = await bulkCreateQuestionsInSeries(inputs, a.actor);
      if (!res.success || !res.written) return reject(400, 'Nothing was imported.', { errors: res.errors.slice(0, 200).map((x) => ({ ...where(x.row), message: x.error })) });
      const ids = res.created.map((q) => Number(q.id));
      const idsBy = new Map<string, number[]>();
      an.rows.forEach((r, i) => idsBy.set(keyOf(r), [...(idsBy.get(keyOf(r)) || []), ids[i]]));

      // ---- place them in a draft test
      let testId: number | null = null, note: string | null = null;
      if (target !== 'bank') {
        try {
          if (target === 'new-test') {
            const title = String(body.testTitle || '').trim().slice(0, 200) || `${series.title} — ${testType === 'FULL_MOCK' ? 'Full mock' : 'Test'} (${new Date().toISOString().slice(0, 10)})`;
            const input: any = { seriesId, title, testType, patternId: pat ? pat.id : null };
            if (testType === 'FULL_MOCK') input.durationMinutes = pat!.durationMinutes;
            else {
              const used = pat ? pat.sections.filter((s) => idsBy.has(s.key)) : [];
              input.durationMinutes = Math.min(600, Math.max(1, Math.floor(Number(body.durationMinutes) || 60)));
              input.navigation = { mode: 'FREE', allowSectionSwitch: true, allowReturnToCompletedSections: false, allowEarlySectionSubmit: true };
              input.bonus = { enabled: false };
              if (pat) { input.defaultMarkingSchemeId = pat.defaultMarkingSchemeId; input.sections = used.map((s) => ({ key: s.key, name: s.name, subjectId: s.subjectId, durationMinutes: null, markingSchemeId: s.markingSchemeId })); }
            }
            const cr = await createPaper(input, a.actor);
            if (!cr.ok) throw new Error(cr.error);
            paper = cr.value;
          }
          testId = Number(paper.id);
          let version = Number(paper.version);
          for (const [k, qids] of idsBy) {
            const sec = paper.sections.find((s: any) => s.key === k) || (k === 'MAIN' ? paper.sections[0] : null);
            if (!sec) throw new Error(`section ${k} missing`);
            const current = (getPaper(testId)!.sections.find((s: any) => s.key === sec.key)?.questionIds || []) as number[];
            const r = await setSectionQuestions(testId, sec.key, [...current, ...qids], version, a.actor);
            if (!r.ok) throw new Error(r.error);
            version = Number(r.value.version);
          }
        } catch (e: any) {
          note = `The ${ids.length} questions were imported into the series question bank, but placing them in the test failed (${e?.message || 'error'}). Add them to a test from the test's question screen.`;
        }
      }
      const batch = await recordBatch({
        batchId: an.batchId, categoryKey: cat.key, patternId: patternId ?? null, seriesId, testId, fileName: file.fileName, questionIds: ids, rows: an.rows.length,
        status: note ? 'COMMITTED_TEST_NOT_UPDATED' : 'COMMITTED', note, createdAt: new Date().toISOString(), createdBy: a.actor,
      });
      audit(req, { userId: a.user.id, module: MODULE, action: 'COMMIT_QUESTION_IMPORT', entityType: 'question-import', entityId: an.batchId, operation: 'create', status: 201, after: { ...batch, questionIds: undefined, questionCount: ids.length }, extra: { target, testType, bySection: an.bySection.map((g) => ({ name: g.name, imported: g.imported })) } });
      return NextResponse.json({ success: true, data: { batchId: an.batchId, created: ids.length, testId, note, fullMockReady: an.fullMockReady, bySection: an.bySection } }, { status: 201 });
    });
  } catch (err) { return serverError('POST /api/admin/ts/imports (commit)', err); }
}
