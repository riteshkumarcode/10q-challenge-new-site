'use client';
import { useState } from 'react';
import { TsHeader, useLoad, card, inp, Field, Loading, Notice } from '@/components/admin/ts/kit';

export default function TsAnalyticsPage() {
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [seriesId, setSeriesId] = useState('');
  const [testId, setTestId] = useState('');
  const tests = useLoad<any[]>(seriesId ? `/api/admin/ts/tests?seriesId=${seriesId}` : null);
  const a = useLoad<any>(testId ? `/api/admin/ts/analytics?testId=${testId}` : seriesId ? `/api/admin/ts/analytics?seriesId=${seriesId}` : null);
  const d = a.data;
  const peak = d ? Math.max(1, ...d.distribution.map((b: any) => b.count)) : 1;
  return (
    <div className="space-y-4">
      <TsHeader title="Results & Analytics" subtitle="Descriptive statistics from submitted attempts on this platform. No predicted ranks, percentiles or admission chances are shown." />
      <div className={`${card} grid grid-cols-1 gap-2 sm:grid-cols-2`}>
        <Field label="Series"><select className={inp} value={seriesId} onChange={(e) => { setSeriesId(e.target.value); setTestId(''); }}><option value="">Choose a series…</option>{(overview.data?.series || []).map((s: any) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></Field>
        <Field label="Test (optional)"><select className={inp} value={testId} disabled={!seriesId} onChange={(e) => setTestId(e.target.value)}><option value="">Whole series</option>{(tests.data || []).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field>
      </div>
      {a.error && <Notice kind="error">{a.error}</Notice>}
      {!seriesId ? <div className={`${card} text-sm text-slate-500`}>Choose a series to see its results.</div> : a.loading && !d ? <Loading /> : d && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[['Completed attempts', d.attempts.completed], ['Students (first attempt)', d.cohort.students], ['Average score', d.score.average ?? '—'], ['Median score', d.score.median ?? '—'], ['Highest', d.score.highest ?? '—'], ['Lowest', d.score.lowest ?? '—'], ['Average accuracy', d.accuracy.average !== null ? `${d.accuracy.average}%` : '—'], ['Time-outs', d.attempts.timeouts]].map(([k, v]) => (
              <div key={String(k)} className={card}><div className="text-[11px] font-black uppercase tracking-wider text-slate-500">{k}</div><div className="mt-1 text-xl font-black text-[#172B4D]">{v}</div></div>
            ))}
          </div>
          <div className={card}>
            <h2 className="mb-3 text-sm font-black text-[#172B4D]">Score distribution (max {d.score.max})</h2>
            <div className="flex h-40 items-end gap-1" role="img" aria-label="Score distribution histogram">
              {d.distribution.map((b: any, i: number) => (
                <div key={i} className="flex flex-1 flex-col items-center justify-end gap-1">
                  <span className="text-[10px] font-bold text-slate-600">{b.count || ''}</span>
                  <div className="w-full rounded-t bg-[#1455C0]" style={{ height: `${(b.count / peak) * 100}%`, minHeight: b.count ? 4 : 0 }} />
                  <span className="text-[9px] text-slate-500">{Math.round(b.from)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className={`${card} overflow-x-auto p-0`}>
            <h2 className="px-4 pt-3 text-sm font-black text-[#172B4D]">Questions (hardest first)</h2>
            <table className="mt-2 min-w-[640px] w-full text-sm">
              <thead className="border-y border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Question</th><th className="px-3 py-2 text-left">Correct</th><th className="px-3 py-2 text-left">Incorrect</th><th className="px-3 py-2 text-left">Partial</th><th className="px-3 py-2 text-left">Unattempted</th><th className="px-3 py-2 text-left">Attempt rate</th><th className="px-3 py-2 text-left">Accuracy</th></tr></thead>
              <tbody className="divide-y divide-slate-100">{d.questions.map((q: any) => (
                <tr key={q.questionId}><td className="px-3 py-1.5">#{q.questionId}</td><td className="px-3 py-1.5">{q.correct}</td><td className="px-3 py-1.5">{q.incorrect}</td><td className="px-3 py-1.5">{q.partial}</td><td className="px-3 py-1.5">{q.unattempted}</td><td className="px-3 py-1.5">{q.attemptRate}%</td><td className="px-3 py-1.5 font-semibold">{q.accuracy === null ? '—' : `${q.accuracy}%`}</td></tr>
              ))}{d.questions.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">No submitted attempts yet.</td></tr>}</tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500">{d.note} Cohort basis: {d.cohort.basis}.</p>
        </>
      )}
    </div>
  );
}
