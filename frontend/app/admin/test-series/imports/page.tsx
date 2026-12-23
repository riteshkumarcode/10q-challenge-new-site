'use client';
// Excel Question Imports: 1 select a test series → 2 download the template → 3 upload → 4 preview and validate →
// 5 confirm. A file is imported completely or not at all. Nothing is published here.
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { TsHeader, useLoad, call, card, inp, btnPrimary, btnGhost, Field, Loading, Notice, fmtDate } from '@/components/admin/ts/kit';
import { ConfigBadge } from '@/components/admin/ts/category-kit';
import { ExamTemplateLinks, QuestionImportPanel, TemplateButtons, type Analysis, type PickedFile } from '@/components/admin/ts/question-import';

type Done = { created: number; testId: number | null; createdChapters: number; createdTopics: number; fullMockReady: boolean; fileName: string; liveTests: Array<{ id: number; title: string }> };

function Step({ n, title, children, muted }: { n: number; title: string; children?: React.ReactNode; muted?: boolean }) {
  return (
    <section className={`${card} space-y-3 ${muted ? 'opacity-60' : ''}`} aria-labelledby={`step-${n}`}>
      <h2 id={`step-${n}`} className="flex items-center gap-2 text-sm font-black text-[#172B4D]"><span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#1455C0] text-xs text-white">{n}</span>{title}</h2>
      {children}
    </section>
  );
}

function ImportsInner() {
  const sp = useSearchParams();
  const cats = useLoad<any>('/api/admin/ts/categories');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [seriesId, setSeriesId] = useState(sp.get('seriesId') || '');
  const tests = useLoad<any[]>(seriesId ? `/api/admin/ts/tests?seriesId=${seriesId}` : null);
  const history = useLoad<any[]>(`/api/admin/ts/imports${seriesId ? `?seriesId=${seriesId}` : ''}`);
  const [picked, setPicked] = useState<{ file: PickedFile | null; analysis: Analysis | null }>({ file: null, analysis: null });
  const [opt, setOpt] = useState({ target: 'bank', testType: 'FULL_MOCK', testTitle: '', testId: '', durationMinutes: '60' });
  const [confirmLive, setConfirmLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ text: string; details?: Array<{ sheet?: string; row: number; message: string }>; rolledBack?: boolean } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [panelKey, setPanelKey] = useState(0);

  const categories: any[] = cats.data?.categories || [];
  const seriesRows: any[] = (overview.data?.series || []).filter((s: any) => s.status !== 'Archived');
  const catOf = (id: number) => categories.find((c) => c.seriesIds.includes(Number(id)));
  const series = seriesRows.find((s) => String(s.id) === seriesId);
  const cat = series ? catOf(series.id) : null;
  const usable = !!(series && cat && cat.status === 'Active');
  const drafts = (tests.data || []).filter((t: any) => t.status === 'Draft');
  const reset = () => { setPicked({ file: null, analysis: null }); setFailure(null); setConfirmLive(false); setPanelKey((k) => k + 1); };
  useEffect(() => { reset(); setDone(null); }, [seriesId]);

  const a = picked.analysis;
  const live = a?.liveTests || [];
  const ready = !!a && !!picked.file && a.errors.length === 0 && a.validRows > 0 && !a.alreadyImported
    && !(a.canCreateLibrary === false && (a.newChapters.length > 0 || a.newTopics.length > 0));
  const canCommit = ready && !busy && (opt.target !== 'existing-test' || !!opt.testId) && (live.length === 0 || confirmLive);
  const commit = async () => {
    if (!a || !picked.file) return;
    setBusy(true); setFailure(null);
    const r = await call<any>('POST', '/api/admin/ts/imports', {
      mode: 'commit', seriesId: Number(seriesId), batchId: a.batchId, fileName: picked.file.fileName, contentBase64: picked.file.contentBase64,
      target: opt.target, testType: opt.testType, testTitle: opt.testTitle.trim(), testId: opt.testId ? Number(opt.testId) : null,
      durationMinutes: Number(opt.durationMinutes) || 60, confirmLiveTest: confirmLive,
    });
    setBusy(false);
    if (!r.ok) {
      setFailure({ text: r.error, details: (r as any).details as any });
      if (r.status === 409) history.reload();
      return;
    }
    const d = r.data;
    setDone({ created: d.created, testId: d.testId, createdChapters: d.createdChapters, createdTopics: d.createdTopics, fullMockReady: d.fullMockReady, fileName: picked.file.fileName, liveTests: d.liveTests || [] });
    reset(); history.reload(); tests.reload();
  };

  const exams = categories.filter((c) => c.status === 'Active' && ['BITSAT', 'JEE_MAIN', 'VITEEE'].includes(c.key)).map((c) => ({ key: c.key, name: c.name }));
  return (
    <div className="space-y-4">
      <TsHeader title="Excel question imports" subtitle="Select a test series, download its template, upload the file, check the preview and confirm. Marks, negative marks, duration and pattern always come from the exam configuration. A file is imported completely or not at all, and never overwrites existing questions." />
      {(cats.error || overview.error) && <Notice kind="error">{cats.error || overview.error}</Notice>}
      {!cats.data || !overview.data ? <Loading /> : (
        <>
          <Step n={1} title="Select the test series">
            <Field label="Test series" htmlFor="imp-series">
              <select id="imp-series" className={inp} value={seriesId} onChange={(e) => setSeriesId(e.target.value)}>
                <option value="">Choose a test series…</option>
                {categories.filter((c) => c.status === 'Active').map((c) => {
                  const list = seriesRows.filter((s) => c.seriesIds.includes(Number(s.id)));
                  return list.length ? <optgroup key={c.key} label={c.name}>{list.map((s) => <option key={s.id} value={s.id}>{s.title} ({s.status})</option>)}</optgroup> : null;
                })}
              </select>
            </Field>
            {series && !cat && <Notice kind="warn">This series has no exam, so it cannot take an exam-specific import.</Notice>}
            {series && cat && cat.status !== 'Active' && <Notice kind="warn">{cat.name} is hidden from new work. Existing series and results are kept, but new imports are not offered for it.</Notice>}
            {usable && <p className="text-xs text-slate-700">Exam <span className="font-bold">{cat.name}</span> · configuration: {series.pattern?.name || cat.configuration?.pattern?.name || 'none'} <ConfigBadge cfg={cat.configuration} /></p>}
          </Step>

          <Step n={2} title="Download the template" muted={!usable}>
            {usable
              ? <TemplateButtons category={cat.key} patternId={series.pattern?.id ?? null} name={cat.name} />
              : <p className="text-xs text-slate-600">Choose a test series to get the template for its exam and stream.</p>}
            <p className="text-xs text-slate-600">One worksheet, one question per row. Columns: exam, subject, chapter, topic, question, question_type, option_a–option_d, correct_answer, explanation, difficulty, image_url, solution_image_url{usable && cat.configuration?.pattern?.bonus?.enabled ? ', is_bonus (YES for bonus questions, otherwise NO or empty)' : ''}. There is no section column: the place in the exam pattern comes from the subject and question type. Chapter and topic are optional; a topic needs a chapter. Delete the example rows before uploading.</p>
            {exams.length > 0 && <div><p className="mb-1 text-[11px] font-bold text-slate-500">Templates for every exam</p><ExamTemplateLinks exams={exams} /></div>}
          </Step>

          {usable && (
            <Step n={3} title="Upload, preview and validate">
              <QuestionImportPanel key={panelKey} target={{ seriesId: Number(seriesId) }} onChange={(v) => { setPicked(v); setFailure(null); setConfirmLive(false); if (v.file) setDone(null); }} />
            </Step>
          )}

          {usable && ready && a && (
            <Step n={4} title={`Confirm the import of ${a.validRows} question(s)`}>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[['bank', 'Series question bank', 'Adds them to this test series. Place them in tests later.'], ['new-test', 'A new draft test', 'Also creates a draft test in this series with these questions.'], ['existing-test', 'An existing draft test', 'Also adds them to the matching parts of a draft test.']].map(([v, l, d]) => (
                  <label key={v} className={`cursor-pointer rounded-lg border p-3 text-xs ${opt.target === v ? 'border-[#1455C0] bg-[#1455C0]/5' : 'border-slate-200'}`}>
                    <input type="radio" name="target" className="mr-1.5" checked={opt.target === v} onChange={() => setOpt({ ...opt, target: v })} /><span className="font-bold">{l}</span><p className="mt-1 text-slate-600">{d}</p>
                  </label>
                ))}
              </div>
              {opt.target === 'new-test' && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Field label="Test type" htmlFor="imp-type">
                    <select id="imp-type" className={inp} value={opt.testType} onChange={(e) => setOpt({ ...opt, testType: e.target.value })}>
                      <option value="FULL_MOCK">Full mock</option><option value="SUBJECT">Subject test</option><option value="CHAPTER">Chapter test</option><option value="CUSTOM">Custom / practice test</option>
                    </select>
                  </Field>
                  <Field label="Test name" htmlFor="imp-title"><input id="imp-title" className={inp} value={opt.testTitle} maxLength={200} placeholder={`${series.title} — ${opt.testType === 'FULL_MOCK' ? 'Full mock 1' : 'Practice test'}`} onChange={(e) => setOpt({ ...opt, testTitle: e.target.value })} /></Field>
                  {opt.testType !== 'FULL_MOCK'
                    ? <Field label="Duration (minutes)" htmlFor="imp-dur"><input id="imp-dur" type="number" min={1} max={600} className={inp} value={opt.durationMinutes} onChange={(e) => setOpt({ ...opt, durationMinutes: e.target.value })} /></Field>
                    : <p className="self-end text-xs text-slate-600">Duration, marking, navigation{a.configuration.bonusEnabled ? ' and bonus rules' : ''} come from the exam configuration.</p>}
                </div>
              )}
              {opt.target === 'new-test' && opt.testType === 'FULL_MOCK' && !a.fullMockReady && <Notice kind="warn">The file does not complete a full mock. The draft is created, but it cannot be published until every part has exactly its configured number of questions.</Notice>}
              {opt.target === 'new-test' && opt.testType !== 'FULL_MOCK' && a.bonusCount > 0 && <Notice kind="error">Bonus questions can only go into a full mock.</Notice>}
              {opt.target === 'existing-test' && (
                <Field label="Draft test" htmlFor="imp-test">
                  <select id="imp-test" className={inp} value={opt.testId} onChange={(e) => setOpt({ ...opt, testId: e.target.value })}>
                    <option value="">{drafts.length ? 'Choose a draft test…' : 'This series has no draft test'}</option>
                    {drafts.map((t: any) => <option key={t.id} value={t.id}>{t.title} ({t.testType === 'FULL_MOCK' ? 'full mock' : String(t.testType || '').toLowerCase()})</option>)}
                  </select>
                </Field>
              )}
              {live.length > 0 && (
                <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                  <input type="checkbox" className="mt-0.5" checked={confirmLive} onChange={(e) => setConfirmLive(e.target.checked)} />
                  <span>I understand that {live.map((t) => `#${t.id} ${t.title}`).join(', ')} is published and shows every question of this series: these {a.validRows} question(s) will appear in it for new attempts. Attempts already started keep their questions.</span>
                </label>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button type="button" className={btnGhost} disabled={busy} onClick={reset}>Cancel</button>
                <button type="button" className={btnPrimary} disabled={!canCommit} onClick={commit}>{busy ? 'Importing…' : `Import ${a.validRows} question(s)`}</button>
              </div>
            </Step>
          )}

          {failure && (
            <Notice kind="error">
              <p className="font-semibold">{failure.text}</p>
              <p className="mt-1">Nothing was imported.</p>
              {failure.details && failure.details.length > 0 && <ul className="mt-1 max-h-48 list-disc overflow-auto pl-4">{failure.details.slice(0, 100).map((d, i) => <li key={i}>{d.sheet ? `${d.sheet} ` : ''}{d.row ? `row ${d.row}: ` : ''}{d.message}</li>)}</ul>}
            </Notice>
          )}
          {done && (
            <Notice kind="success">
              <p className="font-semibold">Import complete: {done.created} question(s) from {done.fileName}.</p>
              <ul className="mt-1 list-disc pl-4">
                <li>Added to {series?.title || 'the test series'}{done.testId ? ` and draft test #${done.testId}` : ''}.</li>
                {(done.createdChapters > 0 || done.createdTopics > 0) && <li>Chapter Library: {done.createdChapters} new chapter(s), {done.createdTopics} new topic(s).</li>}
                {done.liveTests.length > 0 && <li>Now also shown in published test {done.liveTests.map((t) => `#${t.id} ${t.title}`).join(', ')} for new attempts.</li>}
                {done.testId && !done.fullMockReady && <li>The draft test is not yet a complete full mock.</li>}
              </ul>
              <p className="mt-1 flex flex-wrap gap-3">
                <Link className="font-bold underline" href={`/admin/test-series/series/${seriesId}/questions`}>View the series questions</Link>
                {done.testId && <Link className="font-bold underline" href={`/admin/test-series/tests/${done.testId}`}>Open the draft test</Link>}
                {(done.createdChapters > 0 || done.createdTopics > 0) && <Link className="font-bold underline" href="/admin/test-series/chapter-library">Open the Chapter Library</Link>}
              </p>
            </Notice>
          )}

          <div className={`${card} p-0`}>
            <h2 className="px-4 pt-4 text-sm font-black text-[#172B4D]">Import history{series ? ` · ${series.title}` : ''}</h2>
            {history.loading && !history.data ? <Loading /> : (
              <>
              {/* phones: one card per import, every field visible */}
              <ul className="divide-y divide-slate-100 md:hidden">
                {(history.data || []).map((b: any) => (
                  <li key={`m-${b.seriesId}-${b.batchId}`} className="px-4 py-3 text-xs">
                    <div className="flex items-start justify-between gap-2"><span className="break-all font-bold text-[#172B4D]">{b.fileName}</span><StatusLabel b={b} /></div>
                    <div className="mt-0.5 text-slate-600">{fmtDate(b.createdAt)} · {b.seriesTitle || `#${b.seriesId}`}</div>
                    <div className="mt-0.5 text-slate-600">{b.questionCount} question(s) · new chapters / topics {b.createdChapters || 0} / {b.createdTopics || 0} · <TestCell b={b} /> · by {String(b.createdBy || '').replace(/\s*\(.*\)$/, '')}</div>
                    <StatusDetail b={b} />
                  </li>
                ))}
                {(history.data || []).length === 0 && <li className="px-4 py-8 text-center text-slate-500">No imports yet.</li>}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[860px] text-sm">
                  <thead className="border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">When</th><th className="px-3 py-2 text-left">File</th><th className="px-3 py-2 text-left">Series</th><th className="px-3 py-2 text-right">Questions</th><th className="px-3 py-2 text-right">New chapters / topics</th><th className="px-3 py-2 text-left">Test</th><th className="px-3 py-2 text-left">Status</th><th className="px-3 py-2 text-left">By</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {(history.data || []).map((b: any) => (
                      <tr key={`${b.seriesId}-${b.batchId}`}>
                        <td className="px-3 py-2 text-xs">{fmtDate(b.createdAt)}</td>
                        <td className="px-3 py-2 text-xs">{b.fileName}<div className="text-[10px] text-slate-400">batch {b.batchId.slice(0, 12)}</div></td>
                        <td className="px-3 py-2 text-xs">{b.seriesTitle || `#${b.seriesId}`}</td>
                        <td className="px-3 py-2 text-right">{b.questionCount}</td>
                        <td className="px-3 py-2 text-right text-xs">{b.createdChapters || 0} / {b.createdTopics || 0}</td>
                        <td className="px-3 py-2 text-xs"><TestCell b={b} /></td>
                        <td className="max-w-[260px] px-3 py-2 text-xs"><StatusLabel b={b} /><StatusDetail b={b} /></td>
                        <td className="px-3 py-2 text-xs">{String(b.createdBy || '').replace(/\s*\(.*\)$/, '')}</td>
                      </tr>
                    ))}
                    {(history.data || []).length === 0 && <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-500">No imports yet.</td></tr>}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default function ImportsPage() {
  return <Suspense fallback={<Loading />}><ImportsInner /></Suspense>;
}

const isCommitted = (b: any) => !b.status || b.status === 'COMMITTED' || b.status === 'COMMITTED_TEST_NOT_UPDATED';
function TestCell({ b }: { b: any }) {
  if (!isCommitted(b)) return <span className="text-slate-400">—</span>;
  if (b.testId) return <Link className="font-bold text-[#1455C0] underline" href={`/admin/test-series/tests/${b.testId}`}>Test #{b.testId}</Link>;
  return b.status === 'COMMITTED_TEST_NOT_UPDATED' ? <span className="text-amber-700">Bank only (test not updated)</span> : <>Bank only</>;
}
function StatusLabel({ b }: { b: any }) {
  if (b.status === 'ROLLED_BACK') return <span className="whitespace-nowrap font-bold text-slate-600">Not imported (rolled back)</span>;
  if (b.status === 'ROLLBACK_FAILED') return <span className="whitespace-nowrap font-bold text-red-700">Rollback incomplete — check</span>;
  if (b.status === 'PENDING') return <span className="whitespace-nowrap font-bold text-amber-700">In progress</span>;
  return <span className="whitespace-nowrap font-bold text-emerald-700">Imported</span>;
}
/** The reason is shown as text (not only a tooltip), so it is readable on touch screens too. */
function StatusDetail({ b }: { b: any }) {
  if (b.status === 'ROLLED_BACK' && b.rollbackReason) return <div className="mt-0.5 text-[11px] text-slate-500">{String(b.rollbackReason).slice(0, 160)}</div>;
  if (b.status === 'ROLLBACK_FAILED') return <div className="mt-0.5 text-[11px] text-red-700">{(b.rollbackErrors || []).join('; ').slice(0, 300) || b.rollbackReason}. Its questions are hidden from students and the Question Bank until this is resolved.</div>;
  if (b.status === 'PENDING') return <div className="mt-0.5 text-[11px] text-amber-700">Being written now; nothing is visible until it finishes.</div>;
  return null;
}
