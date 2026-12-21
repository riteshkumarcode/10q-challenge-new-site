'use client';
// Excel Question Imports: choose a series → download the template → upload → validate and preview →
// import all rows (or none) into a draft test or the series question bank. Nothing is published here.
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { TsHeader, useLoad, call, card, inp, btnPrimary, Field, Loading, Notice, fmtDate } from '@/components/admin/ts/kit';
import { ConfigBadge } from '@/components/admin/ts/category-kit';
import { QuestionImportPanel, TemplateButtons, type Analysis, type PickedFile } from '@/components/admin/ts/question-import';

function ImportsInner() {
  const sp = useSearchParams();
  const cats = useLoad<any>('/api/admin/ts/categories');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [seriesId, setSeriesId] = useState(sp.get('seriesId') || '');
  const tests = useLoad<any[]>(seriesId ? `/api/admin/ts/tests?seriesId=${seriesId}` : null);
  const history = useLoad<any[]>(`/api/admin/ts/imports${seriesId ? `?seriesId=${seriesId}` : ''}`);
  const [picked, setPicked] = useState<{ file: PickedFile | null; analysis: Analysis | null }>({ file: null, analysis: null });
  const [opt, setOpt] = useState({ target: 'new-test', testType: 'FULL_MOCK', testTitle: '', testId: '', durationMinutes: '60' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'success' | 'error' | 'warn'; text: string; details?: Array<{ sheet?: string; row: number; message: string }>; testId?: number | null } | null>(null);
  const [panelKey, setPanelKey] = useState(0);

  const categories: any[] = cats.data?.categories || [];
  const seriesRows: any[] = (overview.data?.series || []).filter((s: any) => s.status !== 'Archived');
  const catOf = (id: number) => categories.find((c) => c.seriesIds.includes(Number(id)));
  const series = seriesRows.find((s) => String(s.id) === seriesId);
  const cat = series ? catOf(series.id) : null;
  const drafts = (tests.data || []).filter((t: any) => t.status === 'Draft');
  useEffect(() => { setPicked({ file: null, analysis: null }); setResult(null); setPanelKey((k) => k + 1); }, [seriesId]);

  const a = picked.analysis;
  const canCommit = !!a && !!picked.file && a.errors.length === 0 && a.validRows > 0 && !a.alreadyImported && !busy
    && (opt.target !== 'existing-test' || !!opt.testId);
  const commit = async () => {
    if (!a || !picked.file) return;
    setBusy(true); setResult(null);
    const r = await call<any>('POST', '/api/admin/ts/imports', {
      mode: 'commit', seriesId: Number(seriesId), batchId: a.batchId, fileName: picked.file.fileName, contentBase64: picked.file.contentBase64,
      target: opt.target, testType: opt.testType, testTitle: opt.testTitle.trim(), testId: opt.testId ? Number(opt.testId) : null, durationMinutes: Number(opt.durationMinutes) || 60,
    });
    setBusy(false);
    if (!r.ok) {
      setResult({ kind: 'error', text: r.error, details: (r as any).details });
      const j: any = r; if (j.status === 409) history.reload();
      return;
    }
    const d = r.data;
    setResult({ kind: d.note ? 'warn' : 'success', text: d.note || `${d.created} question(s) imported${d.testId ? ` into draft test #${d.testId}` : ' into the series question bank'}.`, testId: d.testId });
    setPicked({ file: null, analysis: null }); setPanelKey((k) => k + 1);
    history.reload(); tests.reload();
  };

  return (
    <div className="space-y-4">
      <TsHeader title="Excel question imports" subtitle="Import questions for a test series from an Excel (.xlsx) or CSV file. The file is checked against the exam configuration first; a file is imported completely or not at all, and never overwrites existing questions." />
      {(cats.error || overview.error) && <Notice kind="error">{cats.error || overview.error}</Notice>}
      {!cats.data || !overview.data ? <Loading /> : (
        <>
          <div className={`${card} space-y-3`}>
            <Field label="Test series" htmlFor="imp-series">
              <select id="imp-series" className={inp} value={seriesId} onChange={(e) => setSeriesId(e.target.value)}>
                <option value="">Choose a test series…</option>
                {categories.filter((c) => c.status === 'Active').map((c) => {
                  const list = seriesRows.filter((s) => c.seriesIds.includes(Number(s.id)));
                  return list.length ? <optgroup key={c.key} label={c.name}>{list.map((s) => <option key={s.id} value={s.id}>{s.title} ({s.status})</option>)}</optgroup> : null;
                })}
              </select>
            </Field>
            {series && !cat && <Notice kind="warn">This series has no exam category, so it cannot take an exam-specific import.</Notice>}
            {series && cat && cat.status !== 'Active' && <Notice kind="warn">{cat.name} is hidden from new work. Existing series and results are kept, but new imports are not offered for it.</Notice>}
            {series && cat && cat.status === 'Active' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3">
                <div className="text-xs text-slate-700"><span className="font-bold">{cat.name}</span> · configuration: {series.pattern?.name || cat.configuration?.pattern?.name || 'none'} <ConfigBadge cfg={cat.configuration} /></div>
                <TemplateButtons category={cat.key} patternId={series.pattern?.id ?? null} />
              </div>
            )}
          </div>

          {series && cat && cat.status === 'Active' && (
            <div className={`${card} space-y-4`}>
              <h2 className="text-sm font-black text-[#172B4D]">1 · Upload and validate</h2>
              <QuestionImportPanel key={panelKey} target={{ seriesId: Number(seriesId) }} onChange={setPicked} />
              {a && a.errors.length === 0 && a.validRows > 0 && !a.alreadyImported && (
                <div className="space-y-3 border-t border-slate-100 pt-4">
                  <h2 className="text-sm font-black text-[#172B4D]">2 · Where should the {a.validRows} question(s) go?</h2>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {[['new-test', 'A new draft test', 'Creates a draft test in this series with these questions.'], ['existing-test', 'An existing draft test', 'Adds them to the matching sections of a draft test.'], ['bank', 'Question bank only', 'Adds them to the series question bank; place them in tests later.']].map(([v, l, d]) => (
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
                        : <p className="self-end text-xs text-slate-600">Duration, sections, marking, navigation{a.configuration.bonusEnabled ? ' and bonus rules' : ''} come from the exam configuration.</p>}
                    </div>
                  )}
                  {opt.target === 'new-test' && opt.testType === 'FULL_MOCK' && !a.fullMockReady && <Notice kind="warn">The file does not complete a full mock. The draft is created, but it cannot be published until every section has exactly its configured number of questions.</Notice>}
                  {opt.target === 'new-test' && opt.testType !== 'FULL_MOCK' && a.configuration.bonusEnabled && a.rows.some((r) => r.sectionKey === 'BONUS') && <Notice kind="error">Bonus questions can only go into a full mock.</Notice>}
                  {opt.target === 'existing-test' && (
                    <Field label="Draft test" htmlFor="imp-test">
                      <select id="imp-test" className={inp} value={opt.testId} onChange={(e) => setOpt({ ...opt, testId: e.target.value })}>
                        <option value="">{drafts.length ? 'Choose a draft test…' : 'This series has no draft test'}</option>
                        {drafts.map((t: any) => <option key={t.id} value={t.id}>{t.title} ({t.testType === 'FULL_MOCK' ? 'full mock' : String(t.testType || '').toLowerCase()})</option>)}
                      </select>
                    </Field>
                  )}
                  <div className="flex justify-end"><button type="button" className={btnPrimary} disabled={!canCommit} onClick={commit}>{busy ? 'Importing…' : `Import ${a.validRows} question(s)`}</button></div>
                </div>
              )}
              {result && (
                <Notice kind={result.kind}>
                  <p className="font-semibold">{result.text}</p>
                  {result.details && result.details.length > 0 && <ul className="mt-1 max-h-48 list-disc overflow-auto pl-4">{result.details.slice(0, 100).map((d, i) => <li key={i}>{d.sheet ? `${d.sheet} ` : ''}{d.row ? `row ${d.row}: ` : ''}{d.message}</li>)}</ul>}
                  {result.testId && <p className="mt-1"><Link className="font-bold underline" href={`/admin/test-series/tests/${result.testId}`}>Open the draft test</Link> to check it and publish when complete.</p>}
                </Notice>
              )}
            </div>
          )}

          <div className={`${card} p-0`}>
            <h2 className="px-4 pt-4 text-sm font-black text-[#172B4D]">Import history{series ? ` · ${series.title}` : ''}</h2>
            {history.loading && !history.data ? <Loading /> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-sm">
                  <thead className="border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">When</th><th className="px-3 py-2 text-left">File</th><th className="px-3 py-2 text-left">Series</th><th className="px-3 py-2 text-right">Questions</th><th className="px-3 py-2 text-left">Test</th><th className="px-3 py-2 text-left">By</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {(history.data || []).map((b: any) => (
                      <tr key={b.batchId}>
                        <td className="px-3 py-2 text-xs">{fmtDate(b.createdAt)}</td>
                        <td className="px-3 py-2 text-xs">{b.fileName}<div className="text-[10px] text-slate-400">batch {b.batchId.slice(0, 12)}</div></td>
                        <td className="px-3 py-2 text-xs">{b.seriesTitle || `#${b.seriesId}`}</td>
                        <td className="px-3 py-2 text-right">{b.questionCount}</td>
                        <td className="px-3 py-2 text-xs">{b.testId ? <Link className="font-bold text-[#1455C0] underline" href={`/admin/test-series/tests/${b.testId}`}>Test #{b.testId}</Link> : b.status === 'COMMITTED_TEST_NOT_UPDATED' ? <span className="text-amber-700">Bank only (test not updated)</span> : 'Bank only'}</td>
                        <td className="px-3 py-2 text-xs">{String(b.createdBy || '').replace(/\s*\(.*\)$/, '')}</td>
                      </tr>
                    ))}
                    {(history.data || []).length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-slate-500">No imports yet.</td></tr>}
                  </tbody>
                </table>
              </div>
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
