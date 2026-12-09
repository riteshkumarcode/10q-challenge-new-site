import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { parseCsv } from '@/lib/admin/csv';
import { recordChangeAudit } from '@/lib/admin/audit';
import { emailReadiness, importStudentsWithInvitations, validateStudentRows, type StudentImportRow } from '@/lib/auth/invitations';

export const dynamic = 'force-dynamic';

const COLUMNS = ['fullName', 'email', 'mobileNumber', 'targetExam'];
const REQUIRED = ['fullName', 'email'];
const MAX_ROWS = 1000;

// GET: import availability (e-mail readiness) and the column template.
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'STUDENTS', 'VIEW_STUDENT_IMPORT');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const r = emailReadiness();
  return NextResponse.json({ success: true, enabled: r.ready, reason: r.reason, provider: r.provider, lastCheck: r.lastCheck, columns: COLUMNS, required: REQUIRED });
}

// POST { csv, mode: 'preview' | 'commit' } — Super Admin (STUDENTS create). Disabled until the
// e-mail provider is configured and a test message has been delivered. All-or-nothing; no
// course entitlement is ever assigned by an import.
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'STUDENTS', 'IMPORT_STUDENTS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const ready = emailReadiness();
  if (!ready.ready) {
    return NextResponse.json({ success: false, disabled: true, error: `Student import is disabled: ${ready.reason}` }, { status: 503 });
  }
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Request body must be JSON: { csv, mode }.' }, { status: 400 }); }
  const mode = body?.mode === 'commit' ? 'commit' : body?.mode === 'preview' ? 'preview' : null;
  if (!mode) return NextResponse.json({ success: false, error: "mode must be 'preview' or 'commit'." }, { status: 400 });
  if (typeof body?.csv !== 'string' || !body.csv.trim()) return NextResponse.json({ success: false, error: 'csv is required.' }, { status: 400 });
  if (Buffer.byteLength(body.csv, 'utf8') > 1024 * 1024) return NextResponse.json({ success: false, error: 'File is larger than 1 MB.' }, { status: 413 });
  const parsed = parseCsv(body.csv);
  if (!parsed.ok) return NextResponse.json({ success: false, error: `CSV could not be read: ${parsed.error}` }, { status: 400 });
  const { headers, rows } = parsed.csv;
  const unknown = headers.filter((h) => !COLUMNS.includes(h));
  const missing = REQUIRED.filter((r) => !headers.includes(r));
  const dup = headers.filter((h, i) => headers.indexOf(h) !== i);
  if (unknown.length || missing.length || dup.length) {
    return NextResponse.json({ success: false, error: 'The header row does not match the template.', columnErrors: { unknownColumns: unknown, missingRequiredColumns: missing, duplicateColumns: [...new Set(dup)] }, expectedColumns: COLUMNS }, { status: 400 });
  }
  if (rows.length === 0) return NextResponse.json({ success: false, error: 'The file has no data rows.' }, { status: 400 });
  if (rows.length > MAX_ROWS) return NextResponse.json({ success: false, error: `At most ${MAX_ROWS} rows per import.` }, { status: 413 });

  const errors: Array<{ row: number; line: number; error: string }> = [];
  const items: StudentImportRow[] = rows.map((cells, i) => {
    if (cells.length > headers.length) errors.push({ row: i + 1, line: i + 2, error: `Row has ${cells.length} cells but the header has ${headers.length}.` });
    const get = (k: string) => { const idx = headers.indexOf(k); return idx >= 0 ? String(cells[idx] ?? '').trim() : ''; };
    return { fullName: get('fullName'), email: get('email'), mobileNumber: get('mobileNumber') || null, targetExam: get('targetExam') || null };
  });
  for (const e of validateStudentRows(items)) errors.push({ ...e, line: e.row + 1 });
  errors.sort((a, b) => a.row - b.row);
  const invalidRows = new Set(errors.map((e) => e.row)).size;

  if (errors.length || mode === 'preview') {
    if (mode === 'commit') {
      recordChangeAudit({ userId: auth.user.id, module: 'STUDENTS', action: 'IMPORT_STUDENTS', entityType: 'student', entityId: null, operation: 'import', result: 'REJECTED', httpStatus: 422, before: null, after: null, error: `${invalidRows} invalid row(s)`, extra: { totalRows: rows.length } });
    }
    return NextResponse.json({
      success: errors.length === 0, mode, totalRows: rows.length, validRows: rows.length - invalidRows, invalidRows, errors, written: false, createdCount: 0,
      message: errors.length ? `${invalidRows} row(s) have errors. Nothing was imported.` : `All ${rows.length} row(s) are valid. Nothing has been imported yet.`,
    }, { status: errors.length && mode === 'commit' ? 422 : 200 });
  }

  const result = await importStudentsWithInvitations(items, { id: auth.user.id });
  recordChangeAudit({
    userId: auth.user.id, module: 'STUDENTS', action: 'IMPORT_STUDENTS', entityType: 'student', entityId: null, operation: 'import',
    result: 'SUCCESS', httpStatus: 200, before: null,
    after: { createdCount: result.createdCount, userIds: result.userIds, invitationsSent: result.sent, invitationsFailed: result.failed },
  });
  return NextResponse.json({
    success: true, mode, totalRows: rows.length, validRows: rows.length, invalidRows: 0, errors: [], written: true,
    createdCount: result.createdCount, invitationsSent: result.sent, invitationsFailed: result.failed,
    message: `${result.createdCount} student account(s) created. Invitations sent: ${result.sent}; delivery failed: ${result.failed}. Accounts activate when the student sets a password.`,
  });
}
