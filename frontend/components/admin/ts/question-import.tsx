'use client';
// Excel / CSV question import panel (Test Series). Validation and preview only: committing is done by
// the page that hosts the panel (series import page or the create-series wizard).
import React, { useRef, useState } from 'react';
import { Download, FileSpreadsheet, RefreshCw, Upload } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { btnGhost, btnPrimary, call, card, Notice } from './kit';

export interface PickedFile { fileName: string; contentBase64: string; size: number }
export interface Analysis {
  batchId: string;
  category: { key: string; name: string };
  configuration: { state: string; lifecycle: string | null; patternId: number | null; patternName: string | null; bonusEnabled: boolean; bonusCount: number };
  sheets: string[];
  totalRows: number; validRows: number; failedRows: number; duplicateRows: number;
  errors: Array<{ sheet?: string; row: number; column?: string; message: string }>;
  warnings: Array<{ sheet?: string; row: number; column?: string; message: string }>;
  rows: Array<{ sheet: string; row: number; sectionKey: string | null; sectionName: string; subjectName: string; chapterName: string; topicName: string | null; type: string; question: string; options: string[] | null; correct: string; difficulty: string; imageUrl: string | null; bonusLabel: string | null }>;
  bySection: Array<{ sectionKey: string | null; name: string; imported: number; configured: number | null; types: Record<string, number>; bonus: boolean }>;
  bySubject: Record<string, number>;
  byType: Record<string, number>;
  fullMockReady: boolean;
  alreadyImported: { createdAt: string; questionIds?: number[]; questionCount?: number } | null;
  errorReport: string | null;
}

const MAX_BYTES = 3 * 1024 * 1024;
const TYPE = (t: string) => (t === 'objective' ? 'MCQ' : t === 'numerical' ? 'Numerical' : t === 'multiple' ? 'MSQ' : t);

async function toBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Template download buttons for an exam (and stream configuration). */
export function TemplateButtons({ category, patternId }: { category: string; patternId?: number | null }) {
  const [err, setErr] = useState<string | null>(null);
  const get = async (format: 'xlsx' | 'csv') => {
    setErr(null);
    const r = await apiClient(`/api/admin/ts/imports?template=${format}&category=${encodeURIComponent(category)}${patternId ? `&patternId=${patternId}` : ''}`, { cache: 'no-store' });
    if (!r.ok) { const j = await r.json().catch(() => null); setErr(j?.error || `Download failed (${r.status}).`); return; }
    saveBlob(await r.blob(), `10q-${category.toLowerCase()}-questions-template.${format}`);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={btnGhost} onClick={() => get('xlsx')}><Download className="h-4 w-4" aria-hidden="true" />Excel template (.xlsx)</button>
      <button type="button" className={btnGhost} onClick={() => get('csv')}><Download className="h-4 w-4" aria-hidden="true" />CSV template</button>
      {err && <span className="text-xs text-red-700">{err}</span>}
    </div>
  );
}

/**
 * Pick a file and validate it. `target` decides what the server validates against:
 *   { seriesId }                         an existing series (its exam, stream and courses)
 *   { category, patternId, courseIds }   the wizard, before the series exists
 */
export function QuestionImportPanel({ target, onChange }: {
  target: { seriesId: number } | { category: string; patternId?: number | null; courseIds?: number[] };
  onChange: (v: { file: PickedFile | null; analysis: Analysis | null }) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<PickedFile | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const validate = async (f: PickedFile) => {
    setBusy(true); setError(null);
    const r = await call<Analysis>('POST', '/api/admin/ts/imports', { mode: 'preview', ...target, fileName: f.fileName, contentBase64: f.contentBase64 });
    setBusy(false);
    if (!r.ok) { setAnalysis(null); setError(r.error); onChange({ file: f, analysis: null }); return; }
    setAnalysis(r.data); onChange({ file: f, analysis: r.data });
  };
  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!/\.(xlsx|csv)$/i.test(f.name)) { setError('Choose an .xlsx or .csv file.'); return; }
    if (f.size > MAX_BYTES) { setError('The file is larger than 3 MB. Split it into smaller files.'); return; }
    const picked = { fileName: f.name, contentBase64: await toBase64(f), size: f.size };
    setFile(picked);
    await validate(picked);
  };
  const clear = () => { setFile(null); setAnalysis(null); setError(null); onChange({ file: null, analysis: null }); };

  const a = analysis;
  const grouped = a ? a.rows.reduce<Record<string, Analysis['rows']>>((m, r) => { (m[r.sectionName] ||= []).push(r); return m; }, {}) : {};
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" className="hidden" onChange={pick} aria-label="Question file" />
        <button type="button" className={btnPrimary} disabled={busy} onClick={() => input.current?.click()}><Upload className="h-4 w-4" aria-hidden="true" />{file ? 'Upload a corrected file' : 'Upload .xlsx or .csv'}</button>
        {file && <span className="inline-flex items-center gap-1 text-xs text-slate-700"><FileSpreadsheet className="h-4 w-4" aria-hidden="true" />{file.fileName} · {(file.size / 1024).toFixed(0)} KB</span>}
        {file && <button type="button" className={btnGhost} disabled={busy} onClick={() => validate(file)}><RefreshCw className="h-4 w-4" aria-hidden="true" />Validate again</button>}
        {file && <button type="button" className={btnGhost} disabled={busy} onClick={clear}>Remove file</button>}
        {busy && <span className="text-xs text-slate-500">Validating…</span>}
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {a && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {[['Rows', a.totalRows, ''], ['Valid', a.validRows, 'text-emerald-700'], ['With errors', a.failedRows, a.failedRows ? 'text-red-700' : ''], ['Duplicates', a.duplicateRows, a.duplicateRows ? 'text-red-700' : ''], ['Warnings', a.warnings.length, a.warnings.length ? 'text-amber-700' : '']].map(([l, v, c]) => (
              <div key={String(l)} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"><div className="text-[10px] font-black uppercase tracking-wider text-slate-500">{l}</div><div className={`text-lg font-black ${c}`}>{v}</div></div>
            ))}
          </div>
          <p className="text-xs text-slate-600">
            Sheets read: {a.sheets.join(', ')}. By type: {Object.entries(a.byType).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}. By subject: {Object.entries(a.bySubject).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}.
          </p>
          {a.alreadyImported && <Notice kind="warn">This exact file was already imported on {a.alreadyImported.createdAt.slice(0, 10)}. It cannot be imported again.</Notice>}
          {a.bySection.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[520px] text-xs">
                <thead className="bg-slate-50 text-[10px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-1.5 text-left">Section</th><th className="px-3 py-1.5 text-right">In file</th><th className="px-3 py-1.5 text-right">Full mock needs</th><th className="px-3 py-1.5 text-left">Types</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {a.bySection.map((g) => {
                    const ok = g.configured === null || g.imported === g.configured;
                    return (
                      <tr key={`${g.sectionKey}-${g.name}`}>
                        <td className="px-3 py-1.5 font-semibold">{g.name}</td>
                        <td className={`px-3 py-1.5 text-right font-bold ${ok ? 'text-emerald-700' : g.imported > (g.configured || 0) ? 'text-red-700' : 'text-amber-700'}`}>{g.imported}</td>
                        <td className="px-3 py-1.5 text-right">{g.configured ?? '—'}</td>
                        <td className="px-3 py-1.5">{Object.entries(g.types).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {a.configuration.patternId && (a.fullMockReady
            ? <Notice kind="success">The file has exactly the questions of a complete {a.category.name} full mock.</Notice>
            : <Notice kind="info">The counts differ from a complete full mock. You can still import into the question bank, a subject / chapter / practice test, or a draft full mock that you complete later. An incomplete full mock cannot be published.</Notice>)}
          {(a.errors.length > 0 || a.warnings.length > 0) && (
            <div className={`${card} space-y-2 p-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-black text-[#172B4D]">{a.errors.length ? `${a.errors.length} error(s) — fix the file and upload it again; nothing is imported until every row is valid` : `${a.warnings.length} warning(s)`}</h3>
                {a.errorReport && <button type="button" className={btnGhost} onClick={() => saveBlob(new Blob([a.errorReport!], { type: 'text/csv;charset=utf-8' }), `${(file?.fileName || 'questions').replace(/\.[^.]+$/, '')}-errors.csv`)}><Download className="h-4 w-4" aria-hidden="true" />Error report (.csv)</button>}
              </div>
              <div className="max-h-72 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-white text-[10px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-2 py-1 text-left">Sheet</th><th className="px-2 py-1 text-left">Row</th><th className="px-2 py-1 text-left">Column</th><th className="px-2 py-1 text-left">Problem</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...a.errors.map((x) => ({ ...x, kind: 'error' })), ...a.warnings.map((x) => ({ ...x, kind: 'warn' }))].slice(0, showAll ? 2000 : 50).map((x, i) => (
                      <tr key={i} className={x.kind === 'error' ? 'text-red-800' : 'text-amber-800'}><td className="px-2 py-1">{x.sheet || ''}</td><td className="px-2 py-1">{x.row || ''}</td><td className="px-2 py-1">{x.column || ''}</td><td className="px-2 py-1">{x.message}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {a.errors.length + a.warnings.length > 50 && !showAll && <button type="button" className={btnGhost} onClick={() => setShowAll(true)}>Show all</button>}
            </div>
          )}
          {a.rows.length > 0 && (
            <details className="rounded-lg border border-slate-200 p-3">
              <summary className="cursor-pointer text-sm font-black text-[#172B4D]">Preview {a.validRows} valid question(s)</summary>
              <div className="mt-2 space-y-3">
                {Object.entries(grouped).map(([sec, list]) => (
                  <div key={sec}>
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">{sec} · {list.length}</h4>
                    <ol className="mt-1 space-y-1.5">
                      {list.slice(0, 30).map((r) => (
                        <li key={`${r.sheet}-${r.row}`} className="rounded border border-slate-100 p-2 text-xs">
                          <div className="flex flex-wrap gap-x-2 text-[10px] text-slate-500"><span>{r.sheet} row {r.row}</span><span>{TYPE(r.type)}</span><span>{r.chapterName}{r.topicName ? ` › ${r.topicName}` : ''}</span><span>{r.difficulty === 'Low' ? 'Easy' : r.difficulty === 'High' ? 'Hard' : 'Medium'}</span>{r.imageUrl && <span>image</span>}</div>
                          <div className="mt-0.5 text-slate-900">{r.question}</div>
                          {r.options && <div className="mt-0.5 grid grid-cols-1 gap-x-3 text-slate-700 sm:grid-cols-2">{r.options.map((o, k) => <span key={k} className={'ABCD'[k] === r.correct || r.correct.split(',').includes('ABCD'[k]) ? 'font-bold text-emerald-700' : ''}>{'ABCD'[k]}. {o}</span>)}</div>}
                          {!r.options && <div className="mt-0.5 font-bold text-emerald-700">Answer: {r.correct.replace('..', ' to ')}</div>}
                        </li>
                      ))}
                      {list.length > 30 && <li className="text-xs text-slate-500">…and {list.length - 30} more.</li>}
                    </ol>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
