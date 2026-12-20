'use client';
import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PlayCircle, Clock, CalendarDays, CheckCircle2, Lock, BarChart3, ShoppingCart, BookOpen } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

// Simplified: pick the exam, then see each series with its available, upcoming and completed tests.
const TABS = [
  { k: 'my', l: 'My test series' }, { k: 'available', l: 'Available to buy' }, { k: 'results', l: 'Results' }, { k: 'history', l: 'Performance history' },
] as const;
const GROUPS: Array<{ key: string; label: string; states: string[] }> = [
  { key: 'now', label: 'Available now', states: ['IN_PROGRESS', 'AVAILABLE'] },
  { key: 'upcoming', label: 'Upcoming', states: ['UPCOMING'] },
  { key: 'done', label: 'Completed', states: ['COMPLETED'] },
  { key: 'closed', label: 'Closed', states: ['CLOSED'] },
];
type Tab = (typeof TABS)[number]['k'];
const when = (s?: string | null) => (s ? new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

export default function StudentTestSeriesPage() {
  const router = useRouter();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('my');
  const [exam, setExam] = useState<string>('ALL');
  const [starting, setStarting] = useState<number | null>(null);
  const [startErr, setStartErr] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/student/test-series', { cache: 'no-store' }).then(async (r) => { const j = await r.json().catch(() => ({})); if (r.ok && j.success) setD(j.data); else setErr(j.error || 'Could not load your test series.'); }).catch(() => setErr('Could not load your test series.'));
  }, []);

  const byId = useMemo(() => new Map((d?.series || []).map((s: any) => [s.id, s])), [d]);
  const start = async (testId: number) => {
    setStarting(testId); setStartErr(null);
    try {
      const r = await apiClient(`/api/student/tests/${testId}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.success && (j.destination || j.attemptId)) { router.push(j.destination || `/student/tests/session/${j.attemptId}`); return; }
      setStartErr(j.error || 'The test could not be started.');
    } catch { setStartErr('Network error. Please try again.'); }
    setStarting(null);
  };

  if (err) return <div className="mx-auto max-w-3xl p-6"><div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">{err}</div></div>;
  if (!d) return <div className="p-10 text-center text-sm text-slate-500" role="status">Loading your test series…</div>;

  const categories: Array<{ key: string; name: string }> = d.categories || [];
  // A series kept from a Hidden exam category (the student already uses it) is shown under "All exams" only,
  // never under a category chip or "Other".
  const inOther = (s: any) => !s.categoryHidden && !categories.some((c) => c.key === s.category);
  const inExam = (s: any) => !!s && (exam === 'ALL' || (exam === 'OTHER' ? inOther(s) : !s.categoryHidden && s.category === exam));
  const mineAll = d.series.filter((s: any) => s.access.canStart);
  const availableAll = d.groups.available.map((id: number) => byId.get(id)).filter((s: any) => s && !s.categoryHidden);
  const visibleAll = [...mineAll, ...availableAll];
  const chips = [{ key: 'ALL', name: 'All exams' }, ...categories, ...(visibleAll.some(inOther) ? [{ key: 'OTHER', name: 'Other' }] : [])]
    .map((c) => ({ ...c, count: visibleAll.filter((s: any) => c.key === 'ALL' || (c.key === 'OTHER' ? inOther(s) : !s.categoryHidden && s.category === c.key)).length }))
    .filter((c) => c.key === 'ALL' || c.count > 0);
  const mine = mineAll.filter(inExam);
  const seriesList = tab === 'my' ? mine : tab === 'available' ? availableAll.filter(inExam) : null;
  const results = d.results.filter((r: any) => exam === 'ALL' || inExam(byId.get(r.seriesId)));
  const shownResults = results.filter((r: any) => !r.resultHidden && r.maxMarks);
  const inProgressCount = mine.reduce((m: number, s: any) => m + s.tests.filter((t: any) => t.state === 'IN_PROGRESS').length, 0);
  const completedCount = mine.reduce((m: number, s: any) => m + s.tests.filter((t: any) => t.lastCompletedAttemptId).length, 0);

  const TestRow = ({ t }: { t: any }) => (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <div className="font-bold text-slate-900">{t.title}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-slate-500">
          <span className="flex items-center gap-1"><Clock className="h-3.5 w-3.5" aria-hidden="true" />{t.durationMinutes} min</span>
          <span>{t.questions} questions{t.hasBonus ? ' + bonus' : ''}</span><span>{t.maxMarks} marks{t.bonusMaxMarks ? ` (incl. ${t.bonusMaxMarks} bonus)` : ''}</span>
          {t.attemptLimit ? <span>{t.attemptsUsed}/{t.attemptLimit} attempts used</span> : null}
          {t.startsAt && t.state === 'UPCOMING' && <span className="flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />Opens {when(t.startsAt)}</span>}
          {t.endsAt && t.state !== 'UPCOMING' && <span>Closes {when(t.endsAt)}</span>}
          {t.lastScore && <span className="font-semibold text-slate-700">Last score {t.lastScore.score}/{t.lastScore.maxMarks}</span>}
        </div>
      </div>
      <div className="flex gap-2">
        {t.lastCompletedAttemptId && <Link href={`/student/tests/results/${t.lastCompletedAttemptId}`} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">Result</Link>}
        {t.state === 'IN_PROGRESS' && t.activeAttemptId && <Link href={`/student/tests/session/${t.activeAttemptId}`} className="rounded-lg bg-amber-400 px-3 py-2 text-xs font-black text-slate-950">Resume</Link>}
        {(t.state === 'AVAILABLE' || t.state === 'COMPLETED') && !(t.attemptLimit && t.attemptsUsed >= t.attemptLimit) && <Link href={`/student/tests/${t.id}`} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); start(t.id); }} aria-disabled={starting === t.id} className="inline-flex items-center gap-1 rounded-lg bg-[#5034EB] px-3 py-2 text-xs font-black text-white"><PlayCircle className="h-4 w-4" aria-hidden="true" />{starting === t.id ? 'Starting…' : t.state === 'COMPLETED' ? 'Attempt again' : 'Start'}</Link>}
        {t.state === 'UPCOMING' && <span className="flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-500"><Lock className="h-3.5 w-3.5" aria-hidden="true" />Not open yet</span>}
        {t.state === 'CLOSED' && <span className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-500">Closed</span>}
      </div>
    </li>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-black text-[#17152A]">Test Series</h1><p className="text-sm text-[#6E6990]">Choose your exam to see its test series, tests and results.</p></div>
        <Link href="/student/tests" className="text-xs font-bold text-[#5034EB]">Open the classic tests list</Link>
      </div>
      <div role="group" aria-label="Exam" className="flex flex-wrap gap-2">
        {chips.map((c) => <button key={c.key} type="button" aria-pressed={exam === c.key} onClick={() => setExam(c.key)} className={`rounded-full border px-4 py-2 text-sm font-black ${exam === c.key ? 'border-[#5034EB] bg-[#5034EB] text-white' : 'border-[#E7E3F5] bg-white text-[#17152A] hover:border-[#5034EB]'}`}>{c.name} <span className={`ml-1 text-xs font-bold ${exam === c.key ? 'text-white/80' : 'text-[#6E6990]'}`}>{c.count}</span></button>)}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[['My series', mine.length], ['In progress', inProgressCount], ['Completed tests', completedCount], ['Results', shownResults.length]].map(([k, v]) => <div key={String(k)} className="rounded-2xl border border-[#E7E3F5] bg-white p-4"><div className="text-[11px] font-black uppercase tracking-wider text-[#6E6990]">{k}</div><div className="mt-1 text-2xl font-black text-[#17152A]">{v}</div></div>)}
      </div>
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-[#E7E3F5]">
        {TABS.map((t) => <button key={t.k} role="tab" aria-selected={tab === t.k} type="button" onClick={() => setTab(t.k)} className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-bold ${tab === t.k ? 'border-[#5034EB] text-[#5034EB]' : 'border-transparent text-[#6E6990]'}`}>{t.l}</button>)}
      </div>
      {startErr && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">{startErr}</div>}

      {seriesList && (
        <div className="space-y-4">
          {seriesList.filter(Boolean).map((s: any) => (
            <section key={s.id} className="rounded-2xl border border-[#E7E3F5] bg-white p-5" aria-labelledby={`s${s.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id={`s${s.id}`} className="text-lg font-black text-[#17152A]">{s.title}</h2>
                  <p className="mt-0.5 text-xs text-[#6E6990]">{s.examTag}{s.targetYear ? ` · ${s.targetYear}` : ''} · {s.group === 'COURSE' ? `Included with ${s.courseTitle || 'your course'}` : s.group === 'PURCHASED' ? 'Purchased' : s.group === 'FREE' ? 'Free' : s.group === 'PREVIEW' ? 'Staff preview' : 'Not purchased'}{s.expiresAt ? ` · access until ${when(s.expiresAt)}` : ''}{s.categoryHidden ? ' · No longer offered to new students' : ''}</p>
                </div>
                {s.access.canStart ? (
                  s.progressPct !== null && <div className="w-40"><div className="flex justify-between text-[11px] font-bold text-[#6E6990]"><span>Progress</span><span>{s.completedTests}/{s.testCount}</span></div><div className="mt-1 h-2 rounded bg-slate-100"><div className="h-2 rounded bg-emerald-500" style={{ width: `${s.progressPct}%` }} /></div></div>
                ) : s.access.purchasable ? (
                  <Link href={`/test-series`} className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-3 py-2 text-xs font-black text-slate-950"><ShoppingCart className="h-4 w-4" aria-hidden="true" />View &amp; buy{s.price ? ` · ₹${Number(s.price).toLocaleString('en-IN')}` : ''}</Link>
                ) : s.courseSlug ? (
                  <Link href={`/course/${s.courseSlug}`} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold"><BookOpen className="h-4 w-4" aria-hidden="true" />View the course</Link>
                ) : null}
              </div>
              {s.access.canStart && (s.tests.length ? (
                <div className="mt-3 space-y-3">
                  {GROUPS.map((g) => { const list = s.tests.filter((t: any) => g.states.includes(t.state)); return list.length ? (
                    <div key={g.key}><h3 className="text-[11px] font-black uppercase tracking-wider text-[#6E6990]">{g.label} ({list.length})</h3><ul className="divide-y divide-slate-100">{list.map((t: any) => <TestRow key={t.id} t={t} />)}</ul></div>
                  ) : null; })}
                </div>
              ) : <p className="mt-3 text-sm text-[#6E6990]">Tests for this series will appear here when they are published. <Link className="font-bold text-[#5034EB]" href={`/student/tests/${s.id}`}>Open the series</Link></p>)}
            </section>
          ))}
          {seriesList.filter(Boolean).length === 0 && <p className="rounded-2xl border border-[#E7E3F5] bg-white p-6 text-sm text-[#6E6990]">Nothing here yet.</p>}
        </div>
      )}

      {tab === 'results' && (
        <section className="overflow-x-auto rounded-2xl border border-[#E7E3F5] bg-white">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="border-b border-[#E7E3F5] bg-slate-50 text-[11px] font-black uppercase tracking-wider text-[#6E6990]"><tr><th className="px-4 py-2 text-left">Test</th><th className="px-4 py-2 text-left">Submitted</th><th className="px-4 py-2 text-left">Score</th><th className="px-4 py-2 text-left">Accuracy</th><th className="px-4 py-2" /></tr></thead>
            <tbody className="divide-y divide-slate-100">{results.map((r: any) => (
              <tr key={r.attemptId}><td className="px-4 py-2 font-semibold">{r.title}</td><td className="px-4 py-2 text-xs">{when(r.submittedAt)}</td><td className="px-4 py-2">{r.resultHidden ? <span className="text-xs text-[#6E6990]">Not released yet</span> : `${r.score} / ${r.maxMarks}`}</td><td className="px-4 py-2">{r.resultHidden ? '—' : `${r.accuracy}%`}</td><td className="px-4 py-2 text-right"><Link href={`/student/tests/results/${r.attemptId}`} className="text-xs font-bold text-[#5034EB]">Open</Link></td></tr>
            ))}{results.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-[#6E6990]">No results yet.</td></tr>}</tbody>
          </table>
        </section>
      )}

      {tab === 'history' && (
        <section className="rounded-2xl border border-[#E7E3F5] bg-white p-5">
          <h2 className="flex items-center gap-2 text-sm font-black text-[#17152A]"><BarChart3 className="h-4 w-4" aria-hidden="true" />Score % over time</h2>
          {shownResults.length < 2 ? <p className="mt-3 text-sm text-[#6E6990]">Complete at least two tests to see your trend.</p> : (
            <div className="mt-4 flex h-48 items-end gap-2" role="img" aria-label="Score percentage by test, oldest to newest">
              {[...shownResults].reverse().slice(-20).map((r: any) => { const p = Math.max(0, Math.round((r.score / r.maxMarks) * 100)); return (
                <div key={r.attemptId} className="flex flex-1 flex-col items-center justify-end gap-1" title={`${r.title}: ${p}%`}><span className="text-[10px] font-bold text-[#6E6990]">{p}%</span><div className="w-full rounded-t bg-[#5034EB]" style={{ height: `${Math.max(2, p)}%` }} /></div>
              ); })}
            </div>
          )}
          <p className="mt-3 text-[11px] text-[#6E6990]">Your own scores only. No ranks or percentiles are estimated.</p>
          <div className="mt-3 flex items-center gap-1 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />Scores are calculated on the server when you submit.</div>
        </section>
      )}
    </div>
  );
}
