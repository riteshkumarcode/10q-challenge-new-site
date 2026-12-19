'use client';
import Link from 'next/link';
import { TsHeader, useLoad, card, Loading, Notice, Pill, SALE_LABEL } from '@/components/admin/ts/kit';

export default function TsOverviewPage() {
  const { data, error, loading } = useLoad<any>('/api/admin/ts/overview');
  const c = data?.counts;
  const tiles = c ? [
    { label: 'Test series', value: c.series.total, sub: `${c.series.published} published · ${c.series.draft} draft · ${c.series.archived} archived`, href: '/admin/test-series/library' },
    { label: 'Individual tests', value: c.tests.total, sub: `${c.tests.published} published`, href: '/admin/test-series/tests' },
    { label: 'Exam patterns', value: c.patterns.total, sub: `${c.patterns.published} published`, href: '/admin/test-series/patterns' },
    { label: 'Marking schemes', value: c.schemes, sub: 'reusable', href: '/admin/test-series/marking-schemes' },
    { label: 'Attempts', value: c.attempts.total, sub: `${c.attempts.completed} completed · ${c.attempts.inProgress} in progress`, href: '/admin/test-series/attempts' },
  ] : [];
  const recent = (data?.series || []).slice().sort((a: any, b: any) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 8);
  return (
    <div className="space-y-5">
      <TsHeader title="Test Series Overview" subtitle="Exam-wise test series: patterns, marking schemes, individual tests, selling and results." />
      {error && <Notice kind="error">{error}</Notice>}
      {loading && !data ? <Loading /> : c && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {tiles.map((t) => (
              <Link key={t.label} href={t.href} className={`${card} block hover:border-[#1455C0]`}>
                <div className="text-[11px] font-black uppercase tracking-wider text-slate-500">{t.label}</div>
                <div className="mt-1 text-2xl font-black text-[#172B4D]">{t.value}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">{t.sub}</div>
              </Link>
            ))}
          </div>
          <div className={card}>
            <h2 className="mb-2 text-sm font-black text-[#172B4D]">Recently updated series</h2>
            <ul className="divide-y divide-slate-100">
              {recent.map((s: any) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <div className="min-w-0"><span className="font-semibold text-slate-900">{s.title}</span> <span className="text-xs text-slate-500">#{s.id} · {s.examName || s.examTag}</span></div>
                  <div className="flex items-center gap-2 text-xs text-slate-600"><span>{SALE_LABEL[s.saleModel] || s.saleModel}</span><span>{s.tests.total} test(s)</span><Pill v={s.status} /></div>
                </li>
              ))}
            </ul>
          </div>
          <Notice kind="info">Exam patterns loaded from reference values stay <strong>Draft / unverified</strong> until an administrator checks them against the official brochure. COMEDK and MET patterns are not pre-filled.</Notice>
        </>
      )}
    </div>
  );
}
