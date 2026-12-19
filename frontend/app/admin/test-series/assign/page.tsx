'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { TsHeader, useLoad, card, Loading, Notice, Pill } from '@/components/admin/ts/kit';

/** Question Assignment: pick a test, then assign questions per section in the Test Builder. */
export default function TsAssignPage() {
  const tests = useLoad<any[]>('/api/admin/ts/tests');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const groups = useMemo(() => {
    const m = new Map<number, any[]>();
    for (const t of tests.data || []) { if (t.status === 'Archived') continue; const l = m.get(t.seriesId) || []; l.push(t); m.set(t.seriesId, l); }
    return [...m.entries()];
  }, [tests.data]);
  const title = (id: number) => (overview.data?.series || []).find((s: any) => s.id === id)?.title || `Series #${id}`;
  return (
    <div className="space-y-4">
      <TsHeader title="Question Assignment" subtitle="Choose a test to assign questions from the question bank to its sections. Questions are referenced, never duplicated; the same question can be reused in several tests." />
      {tests.error && <Notice kind="error">{tests.error}</Notice>}
      {tests.loading && !tests.data ? <Loading /> : groups.length === 0 ? <div className={`${card} text-sm text-slate-500`}>No tests yet. Create one in the Test Builder.</div> : groups.map(([sid, list]) => (
        <div key={sid} className={card}>
          <h2 className="mb-2 text-sm font-black text-[#172B4D]">{title(sid)}</h2>
          <ul className="divide-y divide-slate-100">
            {list.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <div><span className="font-semibold">{t.title}</span> <span className="text-[11px] text-slate-500">#{t.id} · {t.sections.map((s: any) => `${s.name || s.key} ${s.count}`).join(' · ')}</span></div>
                <div className="flex items-center gap-2"><Pill v={t.status} /><Link href={`/admin/test-series/tests/${t.id}`} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">Assign questions</Link></div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
