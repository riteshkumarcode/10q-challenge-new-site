import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { hasPermission } from '@/lib/auth/permissions';
import { REPORT_DEFS, isReportKey, parseFilters, runReport, toCsv, type ReportKey } from '@/lib/admin/reports';

export const dynamic = 'force-dynamic';

// GET /api/admin/reports                -> list of reports this administrator may run
// GET /api/admin/reports?report=orders&from=YYYY-MM-DD&to=YYYY-MM-DD&courseId=&exam=&page=&pageSize=
// GET ...&format=csv                    -> full CSV export of that report (authorised rows only)
// Access: REPORTS read for the page, plus read on the module each report draws from.
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req, 'REPORTS', 'VIEW_REPORTS');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const role = auth.user.adminRole ?? null;
  const sp = req.nextUrl.searchParams;
  const available = (Object.keys(REPORT_DEFS) as ReportKey[])
    .filter((k) => hasPermission(role, REPORT_DEFS[k].module, 'read'))
    .map((k) => ({ key: k, title: REPORT_DEFS[k].title }));

  const key = sp.get('report');
  if (!key) return NextResponse.json({ success: true, reports: available });
  if (!isReportKey(key)) return NextResponse.json({ success: false, error: 'Unknown report.' }, { status: 400 });
  if (!hasPermission(role, REPORT_DEFS[key].module, 'read')) {
    return NextResponse.json({ success: false, error: 'Forbidden: your administrator role cannot view this report.' }, { status: 403 });
  }
  const { filters, error } = parseFilters(sp);
  if (error) return NextResponse.json({ success: false, error }, { status: 400 });

  try {
    const result = await runReport(key, filters);
    if (sp.get('format') === 'csv') {
      const MAX_EXPORT = 50000;
      const csv = toCsv(result.columns, result.rows.slice(0, MAX_EXPORT));
      const stamp = [filters.from || 'start', filters.to || 'today'].join('_to_');
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="10q-${key}-report-${stamp}.csv"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...(result.rows.length > MAX_EXPORT ? { 'X-Export-Truncated': String(MAX_EXPORT) } : {}),
        },
      });
    }
    const pageSize = Math.min(200, Math.max(1, Number(sp.get('pageSize')) || 50));
    const totalPages = Math.max(1, Math.ceil(result.rows.length / pageSize));
    const page = Math.min(totalPages, Math.max(1, Number(sp.get('page')) || 1));
    return NextResponse.json({
      success: true,
      reports: available,
      data: { ...result, rows: result.rows.slice((page - 1) * pageSize, page * pageSize) },
      page,
      pageSize,
      totalPages,
    });
  } catch (err) {
    console.error('[GET /api/admin/reports]', err);
    return NextResponse.json({ success: false, error: 'The report could not be generated.' }, { status: 500 });
  }
}
