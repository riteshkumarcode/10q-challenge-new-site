// Downloadable analysis PDF, generated on the server from the same report data as the web view.
import { NextRequest, NextResponse } from 'next/server';
import { loadReportFor } from '@/lib/testseries/report-access';
import { renderReportPdf } from '@/lib/testseries/report-pdf';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ attemptId: string }> }) {
  const attemptId = String((await params).attemptId || '');
  const r = await loadReportFor(req, attemptId);
  if (!r.ok) return r.response;
  const pdf = renderReportPdf(r.report);
  const name = `10Q-report-${r.report.attempt.title.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 60)}-${attemptId.slice(-6)}.pdf`;
  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
