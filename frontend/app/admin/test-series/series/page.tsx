'use client';
// Test Series, grouped by exam category. Rows come from /api/admin/ts/overview; categories from
// /api/admin/ts/categories (matched by the series' existing exam tag, never re-tagged).
import { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { TsHeader, useLoad, card, inp, btnPrimary, btnGhost, Loading, Notice, Pill, SALE_LABEL, fmtDay } from '@/components/admin/ts/kit';

function SeriesInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const tab = sp.get('category') || 'ALL';
  const cats = useLoad<any>('/api/admin/ts/categories');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ACTIVE');

  const catOf = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of cats.data?.categories || []) for (const id of c.seriesIds) m.set(Number(id), c.key);
    return m;
  }, [cats.data]);
  const all: any[] = overview.data?.series || [];
  const rows = all
    .filter((s) => tab === 'ALL' || (tab === 'OTHER' ? !catOf.has(Number(s.id)) : catOf.get(Number(s.id)) === tab))
    .filter((s) => status === 'ALL' || (status === 'ACTIVE' ? s.status !== 'Archived' : s.status === status))
    .filter((s) => !q.trim() || `${s.title} ${s.id}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const tabs = [{ key: 'ALL', name: 'All' }, ...(cats.data?.categories || []).map((c: any) => ({ key: c.key, name: c.name })), ...((cats.data?.uncategorised || []).length ? [{ key: 'OTHER', name: 'Other' }] : [])];
  const current = (cats.data?.categories || []).find((c: any) => c.key === tab);
  const count = (key: string) => key === 'ALL' ? all.length : key === 'OTHER' ? (cats.data?.uncategorised || []).length : all.filter((s) => catOf.get(Number(s.id)) === key).length;

  return (
    <div className="space-y-4">
      <TsHeader title={current ? `${current.name} Test Series` : 'Test Series'} subtitle="Open a series to add tests and publish it. Steps: choose exam → create series → add tests → add questions → publish."
        actions={<Link className={btnPrimary} href={`/admin/test-series/series/new${current ? `?category=${current.key}` : ''}`}><Plus className="h-4 w-4" aria-hidden="true" />New test series</Link>} />
      {(cats.error || overview.error) && <Notice kind="error">{cats.error || overview.error}</Notice>}
      <div role="tablist" aria-label="Exam category" className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => router.replace(`/admin/test-series/series${t.key === 'ALL' ? '' : `?category=${t.key}`}`)}
            className={`rounded-lg border px-3 py-2 text-sm font-bold ${tab === t.key ? 'border-[#1455C0] bg-[#1455C0] text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>
            {t.name} <span className={`ml-1 text-xs ${tab === t.key ? 'text-white/80' : 'text-slate-500'}`}>{overview.data && cats.data ? count(t.key) : ''}</span>
          </button>
        ))}
      </div>
      <div className={`${card} grid grid-cols-1 gap-2 sm:grid-cols-3`}>
        <input aria-label="Search series" className={`${inp} sm:col-span-2`} placeholder="Search by name or number" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Status" className={inp} value={status} onChange={(e) => setStatus(e.target.value)}><option value="ACTIVE">Draft and published</option><option value="Published">Published</option><option value="Draft">Draft</option><option value="Archived">Archived</option><option value="ALL">All</option></select>
      </div>
      {!overview.data || !cats.data ? <Loading /> : (
        <div className={`${card} overflow-x-auto p-0`}>
          <table className="min-w-[820px] w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Series</th><th className="px-3 py-2 text-left">Exam</th><th className="px-3 py-2 text-left">Tests</th><th className="px-3 py-2 text-left">Access</th><th className="px-3 py-2 text-left">Status</th><th className="px-3 py-2 text-left">Updated</th><th className="px-3 py-2" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2"><div className="font-semibold text-slate-900">{s.title}</div><div className="text-[11px] text-slate-500">#{s.id}{s.attempts.total ? ` · ${s.attempts.completed} completed attempt(s)` : ''}</div></td>
                  <td className="px-3 py-2">{s.examTag || '—'}</td>
                  <td className="px-3 py-2">{s.tests.published} published{s.tests.draft ? ` · ${s.tests.draft} draft` : ''}</td>
                  <td className="px-3 py-2 text-xs">{SALE_LABEL[s.saleModel] || s.saleModel}{s.price ? ` · ₹${s.price}` : ''}{s.courses.length ? <div className="text-[11px] text-slate-500">{s.courses.map((c: any) => c.title).join(', ')}</div> : null}</td>
                  <td className="px-3 py-2"><Pill v={s.status} /></td>
                  <td className="px-3 py-2 text-xs">{fmtDay(s.updatedAt)}</td>
                  <td className="px-3 py-2 text-right"><Link className={btnGhost} href={`/admin/test-series/series/${s.id}`}>Open</Link></td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-slate-500">No test series here yet. Use “New test series” to create one.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function SeriesPage() {
  return <Suspense fallback={<Loading />}><SeriesInner /></Suspense>;
}
