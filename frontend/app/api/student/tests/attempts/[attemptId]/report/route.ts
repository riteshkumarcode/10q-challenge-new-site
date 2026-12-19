// Interactive attempt report (Levels 1–3). Owner only, or staff with attempt-read permission.
// The PDF (../report.pdf) is rendered from the SAME buildReport() output.
import { NextRequest, NextResponse } from 'next/server';
import { loadReportFor } from '@/lib/testseries/report-access';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ attemptId: string }> }) {
  const r = await loadReportFor(req, String((await params).attemptId || ''));
  if (!r.ok) return r.response;
  return NextResponse.json({ success: true, data: r.report, visibility: r.visibility }, { headers: { 'Cache-Control': 'private, no-store' } });
}
