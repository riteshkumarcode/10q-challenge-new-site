'use client';
// Chapter Library: one reusable Exam → Subject → Chapter → Topic library for every test series.
// Chapters are shared by all series of the same exam and subject (same id, never copied); questions
// stay with their own series. Excel imports create missing chapters / topics here automatically.
import { Fragment, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, btnDanger, Field, Loading, Notice, Pill, confirmAction } from '@/components/admin/ts/kit';

interface Topic { id: number; chapterId: number; name: string; archived: boolean; courseId: number | null; questionCount: number; seriesCount: number }
interface Chapter {
  id: number; examKey: string | null; subjectId: number; subjectName: string; name: string; description: string;
  origin: 'LIBRARY' | 'COURSE'; courseId: number | null; courseTitle: string | null; archived: boolean;
  questionCount: number; seriesCount: number; seriesIds: number[]; topics: Topic[];
}
interface Data { exams: Array<{ key: string; name: string; status: string }>; subjects: Array<{ id: number; name: string; archived: boolean }>; chapters: Chapter[]; totals: { chapters: number; topics: number; withoutExam: number } }

export default function ChapterLibraryPage() {
  const [f, setF] = useState({ examKey: '', subjectId: '', status: 'active', search: '' });
  const qs = new URLSearchParams({ ...(f.examKey ? { examKey: f.examKey } : {}), ...(f.subjectId ? { subjectId: f.subjectId } : {}), status: f.status, ...(f.search.trim() ? { search: f.search.trim() } : {}) }).toString();
  const lib = useLoad<Data>(`/api/admin/ts/chapter-library?${qs}`);
  const { node, fromResult } = useFlash();
  const [add, setAdd] = useState({ examKey: '', subjectId: '', name: '' });
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [newTopic, setNewTopic] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);

  const d = lib.data;
  const exams = (d?.exams || []).filter((e) => e.status === 'Active');
  const examName = (k: string | null) => (k ? d?.exams.find((e) => e.key === k)?.name || k : 'No exam linked');
  const groups = useMemo(() => {
    const m = new Map<string, Chapter[]>();
    for (const c of d?.chapters || []) { const k = `${c.examKey ?? ''}|${c.subjectName}`; m.set(k, [...(m.get(k) || []), c]); }
    return [...m.entries()];
  }, [d]);

  const run = async (p: Promise<any>, ok: string) => { setBusy(true); const r = await p; setBusy(false); if (fromResult(r, ok)) lib.reload(); return r.ok; };
  const createChapter = async () => {
    if (await run(call('POST', '/api/admin/ts/chapter-library', { kind: 'chapter', examKey: add.examKey, subjectId: Number(add.subjectId), name: add.name }), `Chapter "${add.name.trim()}" added.`)) setAdd({ ...add, name: '' });
  };
  const rename = (kind: 'chapters' | 'topics', id: number, current: string) => {
    const name = typeof window !== 'undefined' ? window.prompt('New name', current) : null;
    if (name && name.trim() && name.trim() !== current) run(call('PATCH', `/api/admin/ts/chapter-library/${kind}/${id}`, { name }), 'Renamed. Every test series using it shows the new name.');
  };
  const archive = (kind: 'chapters' | 'topics', id: number, archived: boolean, label: string) => {
    if (archived && !confirmAction(`Archive "${label}"? Existing questions, tests and results keep working; it can no longer be chosen for new questions.`)) return;
    run(call('PATCH', `/api/admin/ts/chapter-library/${kind}/${id}`, { archived }), archived ? `"${label}" archived.` : `"${label}" restored.`);
  };
  const remove = (kind: 'chapters' | 'topics', id: number, label: string) => {
    if (confirmAction(`Delete "${label}" permanently? Only unused entries can be deleted.`)) run(call('DELETE', `/api/admin/ts/chapter-library/${kind}/${id}`), `"${label}" deleted.`);
  };
  const createTopic = async (ch: Chapter) => {
    const name = (newTopic[ch.id] || '').trim();
    if (name && await run(call('POST', '/api/admin/ts/chapter-library', { kind: 'topic', chapterId: ch.id, name }), `Topic "${name}" added to ${ch.name}.`)) setNewTopic({ ...newTopic, [ch.id]: '' });
  };

  return (
    <div className="space-y-4">
      <TsHeader title="Chapter Library" subtitle="Chapters and topics by exam and subject, shared by every test series of that exam. A chapter is never copied: all series use the same one. Excel imports add missing chapters and topics here by themselves." />
      {node}
      {lib.error && <Notice kind="error">{lib.error}</Notice>}

      <div className={`${card} grid grid-cols-1 gap-3 sm:grid-cols-4`}>
        <Field label="Exam" htmlFor="cl-exam">
          <select id="cl-exam" className={inp} value={f.examKey} onChange={(e) => setF({ ...f, examKey: e.target.value })}>
            <option value="">All exams</option>
            {(d?.exams || []).map((e) => <option key={e.key} value={e.key}>{e.name}{e.status !== 'Active' ? ' (hidden)' : ''}</option>)}
            {!!d?.totals.withoutExam && <option value="NONE">No exam linked</option>}
          </select>
        </Field>
        <Field label="Subject" htmlFor="cl-subject">
          <select id="cl-subject" className={inp} value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: e.target.value })}>
            <option value="">All subjects</option>
            {(d?.subjects || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Show" htmlFor="cl-status">
          <select id="cl-status" className={inp} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="active">Active</option><option value="archived">Archived</option><option value="all">All</option>
          </select>
        </Field>
        <Field label="Search chapter or topic" htmlFor="cl-search">
          <div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden="true" /><input id="cl-search" className={`${inp} pl-8`} value={f.search} maxLength={80} onChange={(e) => setF({ ...f, search: e.target.value })} /></div>
        </Field>
      </div>

      <div className={`${card} space-y-2`}>
        <h2 className="text-sm font-black text-[#172B4D]">Add a chapter</h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_2fr_auto]">
          <select aria-label="Exam for the new chapter" className={inp} value={add.examKey} onChange={(e) => setAdd({ ...add, examKey: e.target.value })}>
            <option value="">Exam…</option>{exams.map((e) => <option key={e.key} value={e.key}>{e.name}</option>)}
          </select>
          <select aria-label="Subject for the new chapter" className={inp} value={add.subjectId} onChange={(e) => setAdd({ ...add, subjectId: e.target.value })}>
            <option value="">Subject…</option>{(d?.subjects || []).filter((s) => !s.archived).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <input aria-label="Chapter name" className={inp} placeholder="Chapter name" maxLength={150} value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && add.examKey && add.subjectId && add.name.trim()) createChapter(); }} />
          <button type="button" className={btnPrimary} disabled={busy || !add.examKey || !add.subjectId || !add.name.trim()} onClick={createChapter}><Plus className="h-4 w-4" aria-hidden="true" />Add chapter</button>
        </div>
        <p className="text-[11px] text-slate-500">You do not need to add chapters before an import: chapters named in the Excel file are created on import.</p>
      </div>

      {!d ? <Loading /> : (
        <div className={`${card} p-0`}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 text-xs text-slate-600">
            <span>{d.chapters.length} chapter(s) shown · library total {d.totals.chapters} chapters, {d.totals.topics} topics</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm md:min-w-[760px]">
              <thead className="border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-500">
                <tr><th className="px-3 py-2 text-left">Chapter</th><th className="hidden px-3 py-2 text-left md:table-cell">Source</th><th className="px-3 py-2 text-right">Topics</th><th className="px-3 py-2 text-right">Questions</th><th className="px-3 py-2 text-right">Test series</th><th className="px-3 py-2 text-right">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {groups.map(([k, list]) => (
                  <Fragment key={k}>
                    <tr className="bg-slate-50"><td colSpan={6} className="px-3 py-1.5 text-xs font-black text-[#172B4D]">{examName(list[0].examKey)} · {list[0].subjectName} <span className="font-semibold text-slate-500">({list.length})</span></td></tr>
                    {list.map((c) => {
                      const used = c.questionCount > 0 || c.topics.length > 0;
                      return (
                        <Fragment key={c.id}>
                          <tr className={c.archived ? 'text-slate-500' : ''}>
                            <td className="px-3 py-2">
                              <button type="button" className="inline-flex items-center gap-1 text-left font-semibold" aria-expanded={!!open[c.id]} onClick={() => setOpen({ ...open, [c.id]: !open[c.id] })}>
                                {open[c.id] ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}{c.name}
                              </button>
                              {c.archived && <span className="ml-2"><Pill v="Archived" /></span>}
                              <div className="pl-5 text-[10px] text-slate-400">#{c.id}</div>
                              <div className="mt-0.5 pl-5 text-[10px] text-slate-500 md:hidden">{c.origin === 'LIBRARY' ? 'Chapter Library' : <>Course: {c.courseTitle}</>}</div>
                            </td>
                            <td className="hidden px-3 py-2 text-xs md:table-cell">{c.origin === 'LIBRARY' ? 'Chapter Library' : <>Course: {c.courseTitle}</>}</td>
                            <td className="px-3 py-2 text-right">{c.topics.length}</td>
                            <td className="px-3 py-2 text-right">{c.questionCount}</td>
                            <td className="px-3 py-2 text-right">{c.seriesCount}</td>
                            <td className="px-3 py-2 text-right">
                              <div className="flex justify-end gap-1.5">
                                <button type="button" className={btnGhost} disabled={busy} onClick={() => rename('chapters', c.id, c.name)}>Rename</button>
                                <button type="button" className={btnGhost} disabled={busy} onClick={() => archive('chapters', c.id, !c.archived, c.name)}>{c.archived ? 'Restore' : 'Archive'}</button>
                                {c.origin === 'LIBRARY' && !used && <button type="button" className={btnDanger} disabled={busy} onClick={() => remove('chapters', c.id, c.name)}>Delete</button>}
                              </div>
                            </td>
                          </tr>
                          {open[c.id] && (
                            <tr><td colSpan={6} className="bg-slate-50/60 px-8 py-2">
                              {c.topics.length === 0 && <p className="text-xs text-slate-500">No topics. Questions can use the chapter alone.</p>}
                              <ul className="divide-y divide-slate-100">
                                {c.topics.map((t) => (
                                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs">
                                    <span className={t.archived ? 'text-slate-500' : 'text-slate-800'}>{t.name} {t.archived && <Pill v="Archived" />} <span className="text-slate-400">· {t.questionCount} question(s) · {t.seriesCount} series</span></span>
                                    <span className="flex gap-1.5">
                                      <button type="button" className={btnGhost} disabled={busy} onClick={() => rename('topics', t.id, t.name)}>Rename</button>
                                      <button type="button" className={btnGhost} disabled={busy} onClick={() => archive('topics', t.id, !t.archived, t.name)}>{t.archived ? 'Restore' : 'Archive'}</button>
                                      {!t.courseId && t.questionCount === 0 && <button type="button" className={btnDanger} disabled={busy} onClick={() => remove('topics', t.id, t.name)}>Delete</button>}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                              {!c.archived && (
                                <div className="mt-2 flex gap-2">
                                  <input aria-label={`New topic in ${c.name}`} className={`${inp} max-w-sm`} placeholder="New topic name" maxLength={150} value={newTopic[c.id] || ''} onChange={(e) => setNewTopic({ ...newTopic, [c.id]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') createTopic(c); }} />
                                  <button type="button" className={btnGhost} disabled={busy || !(newTopic[c.id] || '').trim()} onClick={() => createTopic(c)}><Plus className="h-4 w-4" aria-hidden="true" />Add topic</button>
                                </div>
                              )}
                            </td></tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                ))}
                {d.chapters.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-slate-500">No chapters match. Add one above, or import an Excel file that names chapters.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
