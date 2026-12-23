'use client';
// Questions of one test series, organised Subject → Chapter → Topic. Chapter and topic are optional:
// questions without a chapter are shown under "No chapter (subject level)". Read-only view with filters.
import { use, useMemo, useState } from 'react';
import Link from 'next/link';
import { TsHeader, useLoad, card, inp, btnGhost, btnPrimary, Field, Loading, Notice } from '@/components/admin/ts/kit';

type Q = { id: number; subjectId: number; subjectName: string; chapterId: number | null; chapterName: string; chapterArchived: boolean; topicId: number | null; topicName: string | null; topicArchived: boolean; type: string; difficulty: string; isActive: boolean; text: string; tests: Array<{ id: number; title: string; status: string; bonus: boolean }> };
type Data = { series: { id: number; title: string; examTag: string; status: string }; questions: Q[]; summary: Array<{ subjectName: string; chapterName: string; topicName: string | null; count: number; types: Record<string, number> }> };
const uniq = (xs: string[]) => [...new Set(xs)].sort((a, b) => a.localeCompare(b));

export default function SeriesQuestionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const d = useLoad<Data>(`/api/admin/ts/series/${id}/questions`);
  const [f, setF] = useState({ subject: '', chapter: '', topic: '', type: '', difficulty: '', search: '' });
  const qs = d.data?.questions || [];
  const subjects = uniq(qs.map((q) => q.subjectName));
  const chapters = uniq(qs.filter((q) => !f.subject || q.subjectName === f.subject).map((q) => q.chapterName));
  const topics = uniq(qs.filter((q) => (!f.subject || q.subjectName === f.subject) && (!f.chapter || q.chapterName === f.chapter) && q.topicName).map((q) => q.topicName!));
  const shown = useMemo(() => qs.filter((q) => (!f.subject || q.subjectName === f.subject) && (!f.chapter || q.chapterName === f.chapter) && (!f.topic || q.topicName === f.topic)
    && (!f.type || q.type === f.type) && (!f.difficulty || q.difficulty === f.difficulty) && (!f.search || `${q.id} ${q.text}`.toLowerCase().includes(f.search.toLowerCase()))), [qs, f]);
  const groups = useMemo(() => {
    const m = new Map<string, { subject: string; chapter: string; topic: string | null; rows: Q[] }>();
    for (const q of shown) { const k = `${q.subjectName}|${q.chapterName}|${q.topicName || ''}`; const g = m.get(k) || { subject: q.subjectName, chapter: q.chapterName, topic: q.topicName, rows: [] }; g.rows.push(q); m.set(k, g); }
    return [...m.values()];
  }, [shown]);
  const count = (k: 'type' | 'difficulty') => shown.reduce<Record<string, number>>((m, q) => { m[q[k]] = (m[q[k]] || 0) + 1; return m; }, {});
  const set = (k: keyof typeof f, v: string) => setF((o) => ({ ...o, [k]: v, ...(k === 'subject' ? { chapter: '', topic: '' } : k === 'chapter' ? { topic: '' } : {}) }));

  return (
    <div className="space-y-4">
      <TsHeader
        title={d.data ? `Questions · ${d.data.series.title}` : 'Series questions'}
        subtitle="Organised by subject, chapter and topic. Chapter and topic are optional; questions without a chapter count under their subject."
        actions={<div className="flex flex-wrap gap-2"><Link className={btnGhost} href={`/admin/test-series/series/${id}`}>Back to the series</Link><Link className={btnGhost} href="/admin/questions">Add a question (Question Bank)</Link><Link className={btnPrimary} href={`/admin/test-series/imports?seriesId=${id}`}>Import from Excel</Link></div>}
      />
      {d.error && <Notice kind="error">{d.error}</Notice>}
      {!d.data ? (!d.error && <Loading />) : (
        <>
          <div className={`${card} grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6`}>
            <Field label="Subject" htmlFor="sq-subject"><select id="sq-subject" className={inp} value={f.subject} onChange={(e) => set('subject', e.target.value)}><option value="">All subjects</option>{subjects.map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="Chapter" htmlFor="sq-chapter"><select id="sq-chapter" className={inp} value={f.chapter} onChange={(e) => set('chapter', e.target.value)}><option value="">All chapters</option>{chapters.map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="Topic" htmlFor="sq-topic"><select id="sq-topic" className={inp} value={f.topic} onChange={(e) => set('topic', e.target.value)}><option value="">All topics</option>{topics.map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="Type" htmlFor="sq-type"><select id="sq-type" className={inp} value={f.type} onChange={(e) => set('type', e.target.value)}><option value="">All types</option>{uniq(qs.map((q) => q.type)).map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="Difficulty" htmlFor="sq-diff"><select id="sq-diff" className={inp} value={f.difficulty} onChange={(e) => set('difficulty', e.target.value)}><option value="">All</option>{['Easy', 'Medium', 'Hard'].map((s) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="Search" htmlFor="sq-search"><input id="sq-search" className={inp} value={f.search} placeholder="Text or id" onChange={(e) => set('search', e.target.value)} /></Field>
          </div>
          <p className="text-xs text-slate-700">
            <span className="font-bold">{shown.length}</span> of {qs.length} question(s) · {Object.entries(count('type')).map(([k, v]) => `${k} ${v}`).join(', ') || '—'} · {Object.entries(count('difficulty')).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}
          </p>
          <div className={`${card} p-0`}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Subject</th><th className="px-3 py-2 text-left">Chapter</th><th className="px-3 py-2 text-left">Topic</th><th className="px-3 py-2 text-right">Questions</th><th className="px-3 py-2 text-left">Types</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {groups.map((g) => (
                    <tr key={`${g.subject}|${g.chapter}|${g.topic}`}>
                      <td className="px-3 py-2 text-xs">{g.subject}</td>
                      <td className={`px-3 py-2 text-xs ${g.rows[0].chapterId === null ? 'italic text-slate-500' : ''}`}>{g.chapter}{g.rows[0].chapterArchived && <span className="ml-1 text-[10px] text-amber-700">(archived)</span>}</td>
                      <td className="px-3 py-2 text-xs">{g.topic || '—'}{g.rows[0].topicArchived && <span className="ml-1 text-[10px] text-amber-700">(archived)</span>}</td>
                      <td className="px-3 py-2 text-right font-bold">{g.rows.length}</td>
                      <td className="px-3 py-2 text-xs">{Object.entries(g.rows.reduce<Record<string, number>>((m, q) => { m[q.type] = (m[q.type] || 0) + 1; return m; }, {})).map(([k, v]) => `${k} ${v}`).join(', ')}</td>
                    </tr>
                  ))}
                  {groups.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-slate-500">{qs.length ? 'No question matches these filters.' : 'This series has no questions yet.'}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          {shown.length > 0 && (
            <div className={`${card} p-0`}>
              <h2 className="px-4 pt-4 text-sm font-black text-[#172B4D]">Questions</h2>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[880px] text-sm">
                  <thead className="border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Id</th><th className="px-3 py-2 text-left">Question</th><th className="px-3 py-2 text-left">Subject › chapter › topic</th><th className="px-3 py-2 text-left">Type</th><th className="px-3 py-2 text-left">Difficulty</th><th className="px-3 py-2 text-left">In tests</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {shown.slice(0, 500).map((q) => (
                      <tr key={q.id} className={q.isActive ? '' : 'text-slate-400'}>
                        <td className="px-3 py-2 text-xs">#{q.id}{!q.isActive && <div className="text-[10px]">inactive</div>}</td>
                        <td className="max-w-[360px] px-3 py-2 text-xs">{q.text || '—'}</td>
                        <td className="px-3 py-2 text-xs">{q.subjectName} › {q.chapterId === null ? <span className="italic text-slate-500">no chapter</span> : q.chapterName}{q.topicName ? ` › ${q.topicName}` : ''}</td>
                        <td className="px-3 py-2 text-xs">{q.type}</td>
                        <td className="px-3 py-2 text-xs">{q.difficulty}</td>
                        <td className="px-3 py-2 text-xs">{q.tests.length ? q.tests.map((t) => <Link key={`${t.id}-${t.bonus}`} className="mr-2 font-bold text-[#1455C0] underline" href={`/admin/test-series/tests/${t.id}`}>#{t.id}{t.bonus ? ' bonus' : ''}</Link>) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {shown.length > 500 && <p className="px-4 pb-3 text-xs text-slate-500">Showing the first 500. Narrow the filters to see the rest.</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
