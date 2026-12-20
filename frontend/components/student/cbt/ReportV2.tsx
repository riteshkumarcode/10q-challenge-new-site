'use client';
// Test Series result report (engine v2): Level 1 summary, Level 2 breakdowns, Level 3 question
// review, behaviour and rule-based improvement plan. All numbers come from the server report
// (lib/testseries/analytics.ts); nothing is recalculated or invented here.
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Download, ChevronLeft, CheckCircle2, XCircle, MinusCircle, CircleDashed, Info } from 'lucide-react';
import { MathText } from '@/components/student/MathText';

const pctBar = (v: number | null) => <div className="h-1.5 w-full rounded bg-slate-100"><div className="h-1.5 rounded bg-[#1455C0]" style={{ width: `${Math.max(0, Math.min(100, v ?? 0))}%` }} /></div>;
const CLASS: Record<string, string> = { STRONG: 'bg-emerald-50 text-emerald-800', AVERAGE: 'bg-sky-50 text-sky-800', WEAK: 'bg-amber-50 text-amber-900', CRITICAL: 'bg-red-50 text-red-800', NOT_ENOUGH_DATA: 'bg-slate-100 text-slate-600' };
const STATUS: Record<string, { icon: any; cls: string; label: string }> = {
  CORRECT: { icon: CheckCircle2, cls: 'text-emerald-600', label: 'Correct' },
  INCORRECT: { icon: XCircle, cls: 'text-red-600', label: 'Incorrect' },
  PARTIAL: { icon: MinusCircle, cls: 'text-amber-600', label: 'Partially correct' },
  UNATTEMPTED: { icon: CircleDashed, cls: 'text-slate-400', label: 'Not answered' },
  NOT_VISITED: { icon: CircleDashed, cls: 'text-slate-300', label: 'Not visited' },
};
const secs = (s: number | null) => (s == null ? '—' : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

function Table({ title, rows, withClass }: { title: string; rows: any[]; withClass?: boolean }) {
  if (!rows?.length) return null;
  return (
    <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white" aria-label={title}>
      <h3 className="px-4 pt-3 text-sm font-black text-slate-900">{title}</h3>
      <table className="mt-2 w-full min-w-[640px] text-sm">
        <thead className="border-y border-slate-100 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Name</th><th className="px-3 py-2 text-left">Qs</th><th className="px-3 py-2 text-left">Attempted</th><th className="px-3 py-2 text-left">Correct</th><th className="px-3 py-2 text-left">Incorrect</th><th className="px-3 py-2 text-left">Marks</th><th className="px-3 py-2 text-left">Accuracy</th>{withClass && <th className="px-3 py-2 text-left">Level</th>}</tr></thead>
        <tbody className="divide-y divide-slate-100">{rows.map((r) => (
          <tr key={r.key}><td className="px-3 py-2 font-semibold">{r.name}</td><td className="px-3 py-2">{r.questions}</td><td className="px-3 py-2">{r.attempted}</td><td className="px-3 py-2">{r.correct}</td><td className="px-3 py-2">{r.incorrect}</td><td className="px-3 py-2">{r.marks} / {r.maxMarks}</td><td className="w-32 px-3 py-2"><div className="text-xs font-bold">{r.accuracy == null ? '—' : `${r.accuracy}%`}</div>{pctBar(r.accuracy)}</td>{withClass && <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${CLASS[r.class] || ''}`}>{String(r.class || '').replace(/_/g, ' ')}</span></td>}</tr>
        ))}</tbody>
      </table>
    </section>
  );
}

export function ReportV2({ attemptId }: { attemptId: string }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'summary' | 'breakdown' | 'questions' | 'plan'>('summary');
  const [filter, setFilter] = useState('ALL');
  useEffect(() => {
    fetch(`/api/student/tests/attempts/${encodeURIComponent(attemptId)}/report`, { cache: 'no-store' })
      .then(async (res) => { const j = await res.json().catch(() => ({})); if (res.ok && j.success) setR(j.data); else setErr(j.error || 'The report could not be loaded.'); })
      .catch(() => setErr('The report could not be loaded.'));
  }, [attemptId]);
  if (err) return <div className="mx-auto max-w-2xl p-8"><div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">{err}</div><Link href="/student/tests" className="mt-4 inline-block text-sm font-bold text-[#1455C0]">Back to tests</Link></div>;
  if (!r) return <div className="p-10 text-center text-sm text-slate-500" role="status">Loading your report…</div>;
  const q = r.quick;
  const tiles = [
    ['Score', `${q.score} / ${q.totalMaxMarks ?? q.maxMarks}`], ['Accuracy', q.accuracy == null ? '—' : `${q.accuracy}%`], ['Attempted', `${q.attempted} / ${q.totalQuestions}`],
    ['Correct', q.correct], ['Incorrect', q.incorrect], ['Partial', q.partial], ['Not answered', q.unattempted], ['Not visited', q.notVisited],
    ['Time used', `${q.minutesUsed} min`], ['Avg time / question', secs(q.avgTimePerQuestionSec)], ['Marks lost (wrong)', q.marksLost], ['Marks missed (unanswered)', q.missedMarks],
  ];
  const qs = (r.questions || []).filter((x: any) => filter === 'ALL' || x.status === filter || (filter === 'REVIEW' && x.markedForReview));

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/student/tests" className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-slate-800"><ChevronLeft className="h-4 w-4" aria-hidden="true" />My tests</Link>
          <h1 className="mt-1 text-2xl font-black text-slate-900">{r.attempt.title}</h1>
          <p className="text-xs text-slate-500">Submitted {new Date(r.attempt.submittedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}{r.attempt.submissionReason === 'TIMEOUT' ? ' · auto-submitted when time ended' : ''}</p>
        </div>
        <a href={`/api/student/tests/attempts/${encodeURIComponent(attemptId)}/report.pdf`} className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-black text-white"><Download className="h-4 w-4" aria-hidden="true" />Download PDF report</a>
      </div>
      {q.bonusUnlocked !== null && q.bonusScore !== null && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950">Bonus: {q.bonusUnlocked ? `${q.bonusScore} / ${q.bonusMaxMarks} marks (included in the score)` : 'not unlocked'}</div>}
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-slate-200">
        {([['summary', 'Summary'], ['breakdown', 'Subjects & topics'], ['questions', 'Question review'], ['plan', 'Improvement plan']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)} className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-bold ${tab === k ? 'border-[#1455C0] text-[#1455C0]' : 'border-transparent text-slate-500'}`}>{l}</button>
        ))}
      </div>

      {tab === 'summary' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{tiles.map(([k, v]) => <div key={String(k)} className="rounded-2xl border border-slate-200 bg-white p-4"><div className="text-[11px] font-black uppercase tracking-wider text-slate-500">{k}</div><div className="mt-1 text-xl font-black text-slate-900">{v}</div></div>)}</div>
          <Table title="Sections" rows={r.sections} />
          {r.improvement.comparison && <div className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">Compared with <strong>{r.improvement.comparison.previousTitle}</strong>: score {r.improvement.comparison.previousScorePct}% → {r.improvement.comparison.currentScorePct}%, accuracy {r.improvement.comparison.previousAccuracy}% → {r.improvement.comparison.currentAccuracy}%.</div>}
          <details className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-700"><summary className="cursor-pointer font-bold text-slate-900"><Info className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />How these numbers are calculated</summary><ul className="mt-2 list-disc space-y-1 pl-5">{Object.entries(r.definitions || {}).map(([k, v]) => <li key={k}><strong>{k}</strong>: {String(v)}</li>)}</ul></details>
        </div>
      )}
      {tab === 'breakdown' && (
        <div className="space-y-4">
          <Table title="Subjects" rows={r.subjects} />
          <Table title="Chapters" rows={r.chapters} />
          <Table title="Topics" rows={r.topics} withClass />
          <Table title="Difficulty" rows={r.difficulty} />
        </div>
      )}
      {tab === 'questions' && (
        <div className="space-y-3">
          {!r.solutionsShown && <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900">Correct answers and solutions are not released for this test yet.</div>}
          <div className="flex flex-wrap gap-1">{['ALL', 'CORRECT', 'INCORRECT', 'PARTIAL', 'UNATTEMPTED', 'NOT_VISITED', 'REVIEW'].map((f) => <button key={f} type="button" onClick={() => setFilter(f)} className={`rounded-full px-3 py-1 text-xs font-bold ${filter === f ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>{f === 'ALL' ? 'All' : f === 'REVIEW' ? 'Marked for review' : STATUS[f].label}</button>)}</div>
          {qs.map((x: any) => {
            const S = STATUS[x.status] || STATUS.UNATTEMPTED;
            return (
              <article key={x.questionId} className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-black text-slate-900">Q{x.n}{x.isBonus ? ' · Bonus' : ''} <span className="font-semibold text-slate-500">· {x.sectionName || x.subjectName} · {x.topicName} · {x.difficulty}</span></span>
                  <span className={`flex items-center gap-1 font-bold ${S.cls}`}><S.icon className="h-4 w-4" aria-hidden="true" />{S.label} · {x.marks > 0 ? `+${x.marks}` : x.marks}/{x.maxMarks}{x.timeSec != null ? ` · ${secs(x.timeSec)}` : ''}</span>
                </div>
                <div className="prose prose-sm mt-2 max-w-none"><MathText content={x.content} /></div>
                {x.options?.length > 0 && <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">{x.options.map((o: any) => <li key={o.key} className="rounded-lg border border-slate-100 px-2 py-1 text-sm"><strong>{o.key}.</strong> <MathText content={o.text} inline /></li>)}</ul>}
                <div className="mt-2 flex flex-wrap gap-4 text-sm"><span>Your answer: <strong>{x.yourAnswer || '—'}</strong></span>{x.correctAnswer !== null && <span>Correct answer: <strong className="text-emerald-700">{x.correctAnswer}</strong></span>}</div>
                {x.explanation && <div className="mt-2 rounded-lg bg-slate-50 p-3 text-sm"><div className="text-[11px] font-black uppercase text-slate-500">Solution</div><MathText content={x.explanation} /></div>}
                {x.videoSolutionUrl && <a href={x.videoSolutionUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs font-bold text-[#1455C0]">Watch the video solution</a>}
              </article>
            );
          })}
          {qs.length === 0 && <p className="text-sm text-slate-500">No questions in this filter.</p>}
        </div>
      )}
      {tab === 'plan' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {[['Strong topics', r.improvement.strong, 'border-emerald-200 bg-emerald-50'], ['Weak topics', r.improvement.weak, 'border-amber-200 bg-amber-50'], ['Critical topics', r.improvement.critical, 'border-red-200 bg-red-50']].map(([t, l, c]: any) => (
              <div key={t} className={`rounded-2xl border p-4 ${c}`}><h3 className="text-sm font-black">{t}</h3>{l.length ? <ul className="mt-2 list-disc pl-5 text-sm">{l.map((x: string) => <li key={x}>{x}</li>)}</ul> : <p className="mt-2 text-xs text-slate-600">None in this attempt.</p>}</div>
            ))}
          </div>
          {r.improvement.suggestions?.length > 0 && <section className="rounded-2xl border border-slate-200 bg-white p-4"><h3 className="text-sm font-black">Suggestions</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{r.improvement.suggestions.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul></section>}
          {r.improvement.targets?.length > 0 && <section className="rounded-2xl border border-slate-200 bg-white p-4 text-sm"><h3 className="text-sm font-black">Next-test targets</h3><ul className="mt-2 list-disc space-y-1 pl-5">{r.improvement.targets.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul></section>}
          <p className="rounded-xl bg-slate-100 px-4 py-2 text-xs text-slate-600"><strong>Rule-based guidance:</strong> {r.improvement.note}</p>
        </div>
      )}
    </div>
  );
}
