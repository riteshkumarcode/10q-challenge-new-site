import { NextRequest, NextResponse } from 'next/server';
import { getClientIp } from '@/lib/auth/client-ip';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { parseCsv } from '@/lib/admin/csv';
import { toCsv } from '@/lib/admin/reports';
import { type QuestionInput } from '@/lib/db/questions';
import { bulkCreateQuestionsInSeries } from '@/lib/db/question-series';
import { recordChangeAudit } from '@/lib/admin/audit';

export const dynamic = 'force-dynamic';

const QUESTION_IMPORT_COLUMNS = [
  'questionType', 'testSeriesId', 'subjectId', 'chapterId', 'topicId', 'examId', 'questionContent',
  'optionA', 'optionB', 'optionC', 'optionD', 'correctOption', 'rangeFrom', 'rangeTo', 'tolerance',
  'marks', 'negativeMarks', 'explanation', 'difficulty', 'isActive',
] as const;
// Each question belongs to exactly one test series; its course is derived from that series.
const REQUIRED = ['questionType', 'testSeriesId', 'subjectId', 'chapterId', 'questionContent'];
const ID_FIELDS = new Set(['testSeriesId', 'subjectId', 'chapterId', 'topicId', 'examId']);
const NUM_FIELDS = new Set(['marks', 'negativeMarks']);
const MAX_ROWS = 2000;
const MAX_BYTES = 2 * 1024 * 1024;

// GET: header-only CSV template (no sample rows, so nothing fictitious can be imported by mistake).
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'QUESTIONS', 'DOWNLOAD_QUESTION_TEMPLATE');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const csv = toCsv(QUESTION_IMPORT_COLUMNS.map((k) => ({ key: k, label: k })), []);
  return new NextResponse(csv, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="10q-question-import-template.csv"', 'Cache-Control': 'no-store' },
  });
}

type RowError = { row: number; line: number; error: string };

function mapRow(headers: string[], cells: string[]): { input?: QuestionInput; error?: string } {
  if (cells.length > headers.length) return { error: `Row has ${cells.length} cells but the header has ${headers.length} columns.` };
  const rec: Record<string, unknown> = {};
  for (let c = 0; c < headers.length; c++) {
    const key = headers[c];
    const raw = (cells[c] ?? '').trim();
    if (raw === '') continue;
    if (ID_FIELDS.has(key)) {
      if (!/^\d{1,9}$/.test(raw) || Number(raw) <= 0) return { error: `${key} must be a positive whole number (got '${raw.slice(0, 20)}').` };
      rec[key] = Number(raw);
    } else if (NUM_FIELDS.has(key)) {
      const n = Number(raw);
      if (!Number.isFinite(n) || Math.abs(n) > 1000) return { error: `${key} must be a number between -1000 and 1000.` };
      rec[key] = n;
    } else if (key === 'isActive') {
      const v = raw.toLowerCase();
      if (['true', 'yes', '1'].includes(v)) rec.isActive = true;
      else if (['false', 'no', '0'].includes(v)) rec.isActive = false;
      else return { error: `isActive must be true or false (got '${raw.slice(0, 20)}').` };
    } else if (key === 'questionType') {
      rec.questionType = raw.toLowerCase();
    } else {
      if (raw.length > 20000) return { error: `${key} is longer than 20,000 characters.` };
      rec[key] = raw;
    }
  }
  for (const r of REQUIRED) if (rec[r] === undefined) return { error: `${r} is required.` };
  return { input: rec as unknown as QuestionInput };
}

// POST { csv: string, mode: 'preview' | 'commit' }
//   preview -> validates every row, writes nothing
//   commit  -> writes ONLY if every row is valid (all-or-nothing); otherwise nothing is written
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'QUESTIONS', 'IMPORT_QUESTIONS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Request body must be JSON: { csv, mode }.' }, { status: 400 }); }
  const mode = body?.mode === 'commit' ? 'commit' : body?.mode === 'preview' ? 'preview' : null;
  if (!mode) return NextResponse.json({ success: false, error: "mode must be 'preview' or 'commit'." }, { status: 400 });
  if (typeof body?.csv !== 'string' || !body.csv.trim()) return NextResponse.json({ success: false, error: 'csv is required.' }, { status: 400 });
  if (Buffer.byteLength(body.csv, 'utf8') > MAX_BYTES) return NextResponse.json({ success: false, error: 'File is larger than 2 MB. Split it into smaller files.' }, { status: 413 });

  const parsed = parseCsv(body.csv);
  if (!parsed.ok) return NextResponse.json({ success: false, error: `CSV could not be read: ${parsed.error}` }, { status: 400 });
  const { headers, rows } = parsed.csv;

  const allowed = new Set<string>(QUESTION_IMPORT_COLUMNS);
  const unknown = headers.filter((h) => !allowed.has(h));
  const dupHeaders = headers.filter((h, i) => headers.indexOf(h) !== i);
  const missing = REQUIRED.filter((r) => !headers.includes(r));
  if (unknown.length || dupHeaders.length || missing.length) {
    return NextResponse.json({
      success: false,
      error: 'The header row does not match the template.',
      columnErrors: { unknownColumns: unknown, duplicateColumns: [...new Set(dupHeaders)], missingRequiredColumns: missing },
      expectedColumns: QUESTION_IMPORT_COLUMNS,
    }, { status: 400 });
  }
  if (rows.length === 0) return NextResponse.json({ success: false, error: 'The file has a header row but no data rows.' }, { status: 400 });
  if (rows.length > MAX_ROWS) return NextResponse.json({ success: false, error: `At most ${MAX_ROWS} rows per import (file has ${rows.length}).` }, { status: 413 });

  const errors: RowError[] = [];
  const inputs: QuestionInput[] = [];
  const rowNumbers: number[] = [];
  rows.forEach((cells, i) => {
    const m = mapRow(headers, cells);
    if (m.error) errors.push({ row: i + 1, line: i + 2, error: m.error });
    else { inputs.push(m.input!); rowNumbers.push(i + 1); }
  });

  const actorName = auth.user.email || `admin-${auth.user.id}`;
  const dryRun = mode === 'preview' || errors.length > 0;
  const result = await bulkCreateQuestionsInSeries(inputs, actorName, { dryRun });
  for (const e of result.errors) {
    const row = e.row > 0 ? rowNumbers[e.row - 1] : 0;
    errors.push({ row, line: row ? row + 1 : 0, error: e.error.replace(/row (\d+)/g, (_m, n) => `row ${rowNumbers[Number(n) - 1]}`) });
  }
  errors.sort((a, b) => a.row - b.row);

  const written = mode === 'commit' && errors.length === 0 && result.written;
  const response = {
    success: errors.length === 0,
    mode,
    totalRows: rows.length,
    validRows: rows.length - new Set(errors.map((e) => e.row)).size,
    invalidRows: new Set(errors.map((e) => e.row)).size,
    errors,
    written,
    createdCount: written ? result.created.length : 0,
    createdIds: written ? result.created.map((q) => q.id) : [],
    message: errors.length
      ? `${new Set(errors.map((e) => e.row)).size} row(s) have errors. Nothing was imported — fix the rows listed and upload again.`
      : mode === 'preview'
        ? `All ${rows.length} row(s) are valid. Nothing has been imported yet.`
        : `${result.created.length} question(s) imported.`,
  };

  if (mode === 'commit') {
    recordChangeAudit({
      userId: auth.user.id, module: 'QUESTIONS', action: 'IMPORT_QUESTIONS', entityType: 'question', entityId: null,
      operation: 'import', result: written ? 'SUCCESS' : 'REJECTED', httpStatus: written ? 200 : 422,
      before: null, after: written ? { createdCount: result.created.length, createdIds: result.created.map((q) => q.id) } : null,
      error: written ? null : response.message, extra: { totalRows: rows.length, invalidRows: response.invalidRows },
      ipAddress: getClientIp(req), userAgent: req.headers.get('user-agent') || null,
    });
  }
  return NextResponse.json(response, { status: errors.length && mode === 'commit' ? 422 : 200 });
}
