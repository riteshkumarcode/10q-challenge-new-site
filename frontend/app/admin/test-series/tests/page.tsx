'use client';
import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, Field, Loading, Notice, Pill, fmtDay } from '@/components/admin/ts/kit';

const TYPES: Record<string, string> = { FULL_MOCK: 'Full mock', SUBJECT: 'Subject test', SECTION: 'Section test', CHAPTER: 'Chapter test', TOPIC: 'Topic test', CUSTOM: 'Custom' };

function TestsInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const seriesId = sp.get('seriesId') || '';
  const overview = useLoad<any>('/api/admin/ts/overview');
  const tests = useLoad<any[]>(`/api/admin/ts/tests${seriesId ? `?seriesId=${seriesId}` : ''}`);
  const patterns = useLoad<any[]>('/api/admin/ts/patterns');
  const { node, fromResult } = useFlash();
  const [create, setCreate] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const series: any[] = overview.data?.series || [];
  const title = (id: number) => series.find((s) => s.id === id)?.title || `Series #${id}`;

  const submit = async () => {
    setBusy(true);
    const r = await call('POST', '/api/admin/ts/tests', { ...create, seriesId: Number(create.seriesId), patternId: create.patternId ? Number(create.patternId) : null, durationMinutes: Number(create.durationMinutes) || 0 });
    setBusy(false);
    if (fromResult(r, 'Test created as draft.') && r.ok) router.push(`/admin/test-series/tests/${(r.data as any).id}`);
  };

  return (
    <div className="space-y-4">
      <TsHeader title="Test Builder" subtitle="Individual tests inside a series: full mocks, subject, chapter, topic or custom tests. Questions are referenced from the question bank, never copied."
        actions={<button type="button" className={btnPrimary} onClick={() => setCreate({ seriesId, title: '', testType: 'FULL_MOCK', patternId: '', durationMinutes: '' })}><Plus className="h-4 w-4" aria-hidden="true" />New test</button>} />
      {node}
      <div className={`${card} flex flex-wrap items-end gap-2`}>
        <div className="min-w-[260px] flex-1"><Field label="Test series">
          <select className={inp} value={seriesId} onChange={(e) => router.replace(`/admin/test-series/tests${e.target.value ? `?seriesId=${e.target.value}` : ''}`)}>
            <option value="">All series</option>{series.map((s) => <option key={s.id} value={s.id}>{s.title} (#{s.id})</option>)}
          </select>
        </Field></div>
      </div>
      {create && (
        <div className={`${card} space-y-3 border-[#1455C0]`}>
          <h2 className="text-sm font-black text-[#172B4D]">New individual test</h2>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-5">
            <Field label="Series"><select className={inp} value={create.seriesId} onChange={(e) => setCreate({ ...create, seriesId: e.target.value })}><option value="">Choose…</option>{series.filter((s) => s.status !== 'Archived').map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></Field>
            <div className="lg:col-span-2"><Field label="Title"><input className={inp} value={create.title} onChange={(e) => setCreate({ ...create, title: e.target.value })} /></Field></div>
            <Field label="Type"><select className={inp} value={create.testType} onChange={(e) => setCreate({ ...create, testType: e.target.value })}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Duration (min)" hint="Empty = pattern duration"><input type="number" min={1} className={inp} value={create.durationMinutes} onChange={(e) => setCreate({ ...create, durationMinutes: e.target.value })} /></Field>
          </div>
          <Field label="Build from pattern" hint="Copies sections, navigation, bonus and submission rules. A full mock must match the pattern's question counts to publish.">
            <select className={inp} value={create.patternId} onChange={(e) => setCreate({ ...create, patternId: e.target.value })}><option value="">No pattern (custom sections)</option>{(patterns.data || []).filter((p) => p.status !== 'Archived').map((p) => <option key={p.id} value={p.id}>{p.name} v{p.version} ({p.status}{p.verification.status === 'VERIFIED' ? '' : ', unverified'})</option>)}</select>
          </Field>
          <div className="flex justify-end gap-2"><button type="button" className={btnGhost} onClick={() => setCreate(null)}>Cancel</button><button type="button" className={btnPrimary} disabled={busy || !create.seriesId} onClick={submit}>Create draft</button></div>
        </div>
      )}
      {tests.error && <Notice kind="error">{tests.error}</Notice>}
      {tests.loading && !tests.data ? <Loading /> : (
        <div className={`${card} overflow-x-auto p-0`}>
          <table className="min-w-[900px] w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Test</th><th className="px-3 py-2 text-left">Series</th><th className="px-3 py-2 text-left">Type</th><th className="px-3 py-2 text-left">Questions</th><th className="px-3 py-2 text-left">Duration</th><th className="px-3 py-2 text-left">Status</th><th className="px-3 py-2 text-left">Attempts</th><th className="px-3 py-2 text-left">Updated</th><th className="px-3 py-2" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(tests.data || []).map((t) => (
                <tr key={t.id}>
                  <td className="px-3 py-2"><div className="font-semibold">{t.title}</div><div className="text-[11px] text-slate-500">#{t.id}{t.legacy ? (t.detached ? ' · migrated, edited here' : ' · migrated (mirrors the series)') : ''}{t.patternId ? ` · pattern v${t.patternVersion}` : ''}</div></td>
                  <td className="px-3 py-2">{title(t.seriesId)}</td>
                  <td className="px-3 py-2">{TYPES[t.testType] || t.testType}</td>
                  <td className="px-3 py-2">{t.questions}{t.bonusQuestions ? ` + ${t.bonusQuestions} bonus` : ''}</td>
                  <td className="px-3 py-2">{t.durationMinutes} min</td>
                  <td className="px-3 py-2"><Pill v={t.status} /></td>
                  <td className="px-3 py-2">{t.attempts}</td>
                  <td className="px-3 py-2">{fmtDay(t.updatedAt)}</td>
                  <td className="px-3 py-2 text-right"><Link className={btnGhost} href={`/admin/test-series/tests/${t.id}`}>Open builder</Link></td>
                </tr>
              ))}
              {(tests.data || []).length === 0 && <tr><td colSpan={9} className="px-3 py-10 text-center text-slate-500">No individual tests {seriesId ? 'in this series' : 'yet'}. Existing series get one migrated test each when the upgrade backfill runs.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function TestsPage() {
  return <Suspense fallback={<Loading />}><TestsInner /></Suspense>;
}
