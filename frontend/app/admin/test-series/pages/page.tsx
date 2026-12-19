'use client';
import Link from 'next/link';
import { TsHeader, useLoad, card, Loading, Notice, Pill } from '@/components/admin/ts/kit';

export default function TsPagesIndex() {
  const { data, error, loading } = useLoad<any>('/api/admin/ts/overview');
  return (
    <div className="space-y-4">
      <TsHeader title="Detail Page Editor" subtitle="Edit the public page of a test series as a draft, preview it and publish it. Until a page is published, the public page stays exactly as it is now." />
      {error && <Notice kind="error">{error}</Notice>}
      {loading && !data ? <Loading /> : (
        <div className={`${card} p-0`}>
          <ul className="divide-y divide-slate-100">
            {(data?.series || []).map((s: any) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div><div className="font-semibold text-slate-900">{s.title}</div><div className="text-[11px] text-slate-500">#{s.id} · {s.examName || s.examTag}</div></div>
                <div className="flex items-center gap-2">
                  {s.page.published ? <Pill v="Published" label="Page published" /> : s.page.hasDraft ? <Pill v="Draft" label="Draft page" /> : <span className="text-[11px] text-slate-500">Current page (not edited)</span>}
                  <Link href={`/admin/test-series/pages/${s.id}`} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">Edit page</Link>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
