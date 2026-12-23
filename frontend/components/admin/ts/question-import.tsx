'use client';
// Excel / CSV question import panel (Test Series). Validation and preview only: committing is done by
// the page that hosts the panel (series import page or the create-series wizard).
import katex from 'katex';
import 'katex/dist/katex.min.css';
import React, { useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet, RefreshCw, Upload } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { btnGhost, btnPrimary, call, card, Notice } from './kit';

export interface PickedFile { fileName: string; contentBase64: string; size: number }
type Issue = { sheet?: string; row: number; column?: string; message: string; code?: string };
export interface Analysis {
  batchId: string;
  category: { key: string; name: string };
  configuration: { state: string; lifecycle: string | null; patternId: number | null; patternName: string | null; bonusEnabled: boolean; bonusCount: number };
  seriesId: number | null;
  sheets: string[];
  totalRows: number; validRows: number; failedRows: number; duplicateRows: number;
  errors: Issue[];
  warnings: Issue[];
  rows: Array<{ sheet: string; row: number; sectionKey: string | null; sectionName: string; subjectName: string; chapterName: string | null; chapterIsNew: boolean; topicName: string | null; topicIsNew: boolean; isBonus: boolean; type: string; question: string; options: string[] | null; correct: string; difficulty: string; imageUrl: string | null; solutionImageUrl: string | null; bonusLabel: string | null }>;
  bySection: Array<{ sectionKey: string | null; name: string; imported: number; configured: number | null; types: Record<string, number>; bonus: boolean }>;
  bySubject: Record<string, number>;
  byType: Record<string, number>;
  byChapter: Array<{ subjectName: string; chapterName: string; isNew: boolean; count: number }>;
  byTopic: Array<{ subjectName: string; chapterName: string; topicName: string; isNew: boolean; count: number }>;
  withoutChapter: number;
  newChapters: Array<{ ref: string; subjectName: string; name: string; rows: number }>;
  newTopics: Array<{ ref: string; subjectName: string; chapterName: string; name: string; rows: number }>;
  bonusCount: number;
  duplicates: Array<{ sheet?: string; row: number; kind: 'IN_FILE' | 'IN_SERIES'; duplicateOf: string; existingQuestionId: number | null }>;
  issueCounts: Record<string, number>;
  fullMockReady: boolean;
  alreadyImported: { createdAt: string; questionIds?: number[]; questionCount?: number } | null;
  liveTests?: Array<{ id: number; title: string; status: string }>;
  /** False when the administrator's role cannot create Chapter Library entries. */
  canCreateLibrary?: boolean;
  errorReport: string | null;
}

const MAX_BYTES = 3 * 1024 * 1024;
const TYPE = (t: string) => (t === 'objective' ? 'MCQ' : t === 'numerical' ? 'Numerical' : t === 'multiple' ? 'MSQ' : t);
const DIFF = (d: string) => (d === 'Low' ? 'Easy' : d === 'High' ? 'Hard' : 'Medium');
const PROBLEMS: Array<[string, string]> = [
  ['MISSING_REQUIRED', 'Missing required fields'], ['INVALID_ANSWER', 'Invalid answers'], ['UNSUPPORTED_TYPE', 'Unsupported question types'],
  ['DUPLICATE_IN_FILE', 'Duplicates in this file'], ['DUPLICATE_IN_SERIES', 'Already in this test series'], ['TOPIC_WITHOUT_CHAPTER', 'Topic without chapter'],
  ['INVALID_BONUS', 'Invalid bonus'], ['INVALID_SUBJECT', 'Unknown subject'], ['INVALID_OPTIONS', 'Option problems'], ['WRONG_EXAM', 'Wrong exam'],
  ['ARCHIVED_CHAPTER', 'Archived chapter'], ['ARCHIVED_TOPIC', 'Archived topic'], ['INVALID_URL', 'Invalid image links'], ['INVALID_DIFFICULTY', 'Invalid difficulty'],
  ['RETIRED_COLUMN', 'Section column used'], ['EXAMPLE_ROW', 'Example rows left in'], ['TOO_LONG', 'Too long'], ['FILE', 'File problems'], ['OTHER', 'Other'],
];
const problemLabel = (c?: string) => PROBLEMS.find(([k]) => k === c)?.[1] || 'Other';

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

async function downloadTemplate(category: string, format: 'xlsx' | 'csv', patternId?: number | null): Promise<string | null> {
  const r = await apiClient(`/api/admin/ts/imports?template=${format}&category=${encodeURIComponent(category)}${patternId ? `&patternId=${patternId}` : ''}`, { cache: 'no-store' });
  if (!r.ok) { const j = await r.json().catch(() => null); return j?.error || `Download failed (${r.status}).`; }
  saveBlob(await r.blob(), `10q-${category.toLowerCase()}-questions-template.${format}`);
  return null;
}

/** Template download buttons for one exam (and stream configuration). */
export function TemplateButtons({ category, patternId, name }: { category: string; patternId?: number | null; name?: string }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={btnPrimary} onClick={async () => setErr(await downloadTemplate(category, 'xlsx', patternId))}><Download className="h-4 w-4" aria-hidden="true" />Download {name || category} template (.xlsx)</button>
      <button type="button" className={btnGhost} onClick={async () => setErr(await downloadTemplate(category, 'csv', patternId))}><Download className="h-4 w-4" aria-hidden="true" />CSV</button>
      {err && <span className="text-xs text-red-700">{err}</span>}
    </div>
  );
}

/** One download button per exam (BITSAT, JEE Main, VITEEE …). */
export function ExamTemplateLinks({ exams }: { exams: Array<{ key: string; name: string }> }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {exams.map((e) => <button key={e.key} type="button" className={btnGhost} onClick={async () => setErr(await downloadTemplate(e.key, 'xlsx'))}><Download className="h-4 w-4" aria-hidden="true" />Download {e.name} template</button>)}
      {err && <span className="text-xs text-red-700">{err}</span>}
    </div>
  );
}

function Tile({ label, value, tone = '' }: { label: string; value: React.ReactNode; tone?: string }) {
  return <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"><div className="text-[10px] font-black uppercase tracking-wider text-slate-500">{label}</div><div className={`text-lg font-black ${tone}`}>{value}</div></div>;
}
const New = () => <span className="ml-1 rounded bg-sky-100 px-1 py-px text-[9px] font-black uppercase text-sky-800">new</span>;

/**
 * Pick a file and validate it. `target` decides what the server validates against:
 *   { seriesId }                         an existing series (its exam, stream, courses and questions)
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
  const [problem, setProblem] = useState('');
  const [showAll, setShowAll] = useState(false);

  const validate = async (f: PickedFile) => {
    setBusy(true); setError(null); setProblem(''); setShowAll(false);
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
  const issues = useMemo(() => (a ? [...a.errors.map((x) => ({ ...x, kind: 'error' as const })), ...a.warnings.map((x) => ({ ...x, kind: 'warn' as const }))] : []), [a]);
  const shown = issues.filter((x) => !problem || (problem === 'WARN' ? x.kind === 'warn' : x.kind === 'error' && x.code === problem));
  const bySubject = a ? a.rows.reduce<Record<string, Analysis['rows']>>((m, r) => { (m[r.subjectName] ||= []).push(r); return m; }, {}) : {};
  const codes = a ? PROBLEMS.filter(([k]) => a.issueCounts?.[k]) : [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" className="hidden" onChange={pick} aria-label="Question file" />
        <button type="button" className={btnPrimary} disabled={busy} onClick={() => input.current?.click()}><Upload className="h-4 w-4" aria-hidden="true" />{file ? 'Upload a corrected file' : 'Upload Excel (.xlsx) or CSV'}</button>
        {file && <span className="inline-flex items-center gap-1 text-xs text-slate-700"><FileSpreadsheet className="h-4 w-4" aria-hidden="true" />{file.fileName} · {(file.size / 1024).toFixed(0)} KB</span>}
        {file && <button type="button" className={btnGhost} disabled={busy} onClick={() => validate(file)}><RefreshCw className="h-4 w-4" aria-hidden="true" />Validate again</button>}
        {file && <button type="button" className={btnGhost} disabled={busy} onClick={clear}>Remove file</button>}
        {busy && <span className="text-xs text-slate-500" role="status">Validating…</span>}
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {a && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            <Tile label="Questions" value={a.totalRows} />
            <Tile label="Valid" value={a.validRows} tone="text-emerald-700" />
            <Tile label="Rows with errors" value={a.failedRows} tone={a.failedRows ? 'text-red-700' : ''} />
            <Tile label="Duplicates" value={a.duplicateRows} tone={a.duplicateRows ? 'text-red-700' : ''} />
            <Tile label="Without chapter" value={a.withoutChapter} />
            <Tile label="New chapters" value={a.newChapters.length} tone={a.newChapters.length ? 'text-sky-700' : ''} />
            <Tile label="New topics" value={a.newTopics.length} tone={a.newTopics.length ? 'text-sky-700' : ''} />
            {a.configuration.bonusEnabled ? <Tile label="Bonus" value={a.bonusCount} /> : <Tile label="Warnings" value={a.warnings.length} tone={a.warnings.length ? 'text-amber-700' : ''} />}
          </div>
          <p className="text-xs text-slate-600">Sheets read: {a.sheets.join(', ')}. By type: {Object.entries(a.byType).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}.</p>
          {a.alreadyImported && <Notice kind="warn">This exact file was already imported into this series on {a.alreadyImported.createdAt.slice(0, 10)}. It cannot be imported again.</Notice>}
          {a.liveTests && a.liveTests.length > 0 && <Notice kind="warn">This series has a published test that shows every question of the series ({a.liveTests.map((t) => `#${t.id} ${t.title}`).join(', ')}). Imported questions also appear in it for new attempts. You will be asked to confirm.</Notice>}

          {(a.errors.length > 0 || a.warnings.length > 0) && (
            <div className={`${card} space-y-2 p-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-black text-[#172B4D]">{a.errors.length ? `${a.failedRows} row(s) need fixing — nothing is imported until every row is valid` : `${a.warnings.length} warning(s)`}</h3>
                {a.errorReport && <button type="button" className={btnGhost} onClick={() => saveBlob(new Blob([a.errorReport!], { type: 'text/csv;charset=utf-8' }), `${(file?.fileName || 'questions').replace(/\.[^.]+$/, '')}-errors.csv`)}><Download className="h-4 w-4" aria-hidden="true" />Download error report</button>}
              </div>
              {(codes.length > 0 || a.warnings.length > 0) && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter problems">
                  <button type="button" aria-pressed={!problem} className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${!problem ? 'border-[#1455C0] bg-[#1455C0]/10 text-[#1455C0]' : 'border-slate-200 text-slate-600'}`} onClick={() => setProblem('')}>All ({issues.length})</button>
                  {codes.map(([k, l]) => <button key={k} type="button" aria-pressed={problem === k} className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${problem === k ? 'border-red-400 bg-red-50 text-red-800' : 'border-slate-200 text-slate-600'}`} onClick={() => setProblem(k)}>{l}: {a.issueCounts[k]}</button>)}
                  {a.warnings.length > 0 && <button type="button" aria-pressed={problem === 'WARN'} className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${problem === 'WARN' ? 'border-amber-400 bg-amber-50 text-amber-800' : 'border-slate-200 text-slate-600'}`} onClick={() => setProblem('WARN')}>Warnings: {a.warnings.length}</button>}
                </div>
              )}
              {/* phones: one entry per problem, the fix fully readable */}
              <ul className="max-h-96 divide-y divide-slate-100 overflow-auto text-xs sm:hidden">
                {shown.slice(0, showAll ? 2000 : 60).map((x, i) => (
                  <li key={`m${i}`} className={`py-1.5 ${x.kind === 'error' ? 'text-red-800' : 'text-amber-800'}`}>
                    <div className="font-bold">{x.sheet ? `${x.sheet} ` : ''}row {x.row || '—'}{x.column ? ` · ${x.column}` : ''} — {x.kind === 'warn' ? 'Warning' : problemLabel(x.code)}</div>
                    <div className="break-words">{x.message}</div>
                  </li>
                ))}
              </ul>
              <div className="hidden max-h-80 overflow-auto sm:block">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-white text-[10px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-2 py-1 text-left">Sheet</th><th className="px-2 py-1 text-left">Row</th><th className="px-2 py-1 text-left">Column</th><th className="px-2 py-1 text-left">Problem</th><th className="px-2 py-1 text-left">What to fix</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {shown.slice(0, showAll ? 2000 : 60).map((x, i) => (
                      <tr key={i} className={x.kind === 'error' ? 'text-red-800' : 'text-amber-800'}><td className="px-2 py-1">{x.sheet || ''}</td><td className="px-2 py-1">{x.row || ''}</td><td className="px-2 py-1">{x.column || ''}</td><td className="whitespace-nowrap px-2 py-1">{x.kind === 'warn' ? 'Warning' : problemLabel(x.code)}</td><td className="px-2 py-1">{x.message}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {shown.length > 60 && !showAll && <button type="button" className={btnGhost} onClick={() => setShowAll(true)}>Show all {shown.length}</button>}
            </div>
          )}

          {a.duplicates.length > 0 && (
            <details className="rounded-lg border border-red-200 p-3" open>
              <summary className="cursor-pointer text-sm font-black text-red-800">Duplicate report · {a.duplicates.length}</summary>
              <ul className="mt-2 max-h-48 space-y-0.5 overflow-auto text-xs text-red-800">
                {a.duplicates.map((d, i) => <li key={i}>{d.sheet && a.sheets.length > 1 ? `Sheet "${d.sheet}" ` : ''}row {d.row}: {d.kind === 'IN_SERIES' ? `already in this test series as ${d.duplicateOf}` : `same question as ${d.duplicateOf}`}</li>)}
              </ul>
            </details>
          )}

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div className="rounded-lg border border-slate-200">
              <h4 className="border-b border-slate-100 px-3 py-1.5 text-xs font-black text-[#172B4D]">By subject</h4>
              <table className="w-full text-xs"><tbody className="divide-y divide-slate-100">
                {Object.entries(a.bySubject).map(([s, n]) => <tr key={s}><td className="px-3 py-1">{s}</td><td className="px-3 py-1 text-right font-bold">{n}</td></tr>)}
                {a.withoutChapter > 0 && <tr className="text-slate-500"><td className="px-3 py-1">of which without chapter</td><td className="px-3 py-1 text-right">{a.withoutChapter}</td></tr>}
                {!Object.keys(a.bySubject).length && <tr><td className="px-3 py-2 text-slate-500">—</td></tr>}
              </tbody></table>
            </div>
            <div className="rounded-lg border border-slate-200">
              <h4 className="border-b border-slate-100 px-3 py-1.5 text-xs font-black text-[#172B4D]">By chapter</h4>
              <div className="max-h-56 overflow-auto"><table className="w-full text-xs"><tbody className="divide-y divide-slate-100">
                {a.byChapter.map((c, i) => <tr key={i}><td className="px-3 py-1"><span className="text-slate-500">{c.subjectName} › </span>{c.chapterName}{c.isNew && <New />}</td><td className="px-3 py-1 text-right font-bold">{c.count}</td></tr>)}
                {!a.byChapter.length && <tr><td className="px-3 py-2 text-slate-500">No chapters in this file.</td></tr>}
              </tbody></table></div>
            </div>
            <div className="rounded-lg border border-slate-200">
              <h4 className="border-b border-slate-100 px-3 py-1.5 text-xs font-black text-[#172B4D]">By topic</h4>
              <div className="max-h-56 overflow-auto"><table className="w-full text-xs"><tbody className="divide-y divide-slate-100">
                {a.byTopic.map((t, i) => <tr key={i}><td className="px-3 py-1"><span className="text-slate-500">{t.chapterName} › </span>{t.topicName}{t.isNew && <New />}</td><td className="px-3 py-1 text-right font-bold">{t.count}</td></tr>)}
                {!a.byTopic.length && <tr><td className="px-3 py-2 text-slate-500">No topics in this file.</td></tr>}
              </tbody></table></div>
            </div>
          </div>

          {(a.newChapters.length > 0 || a.newTopics.length > 0) && (
            <Notice kind="info">
              <p className="font-semibold">{a.canCreateLibrary === false ? 'Not yet in the Chapter Library (your role cannot add them):' : 'Added to the Chapter Library when you confirm:'}</p>
              {a.newChapters.length > 0 && <p className="mt-1">Chapters: {a.newChapters.map((c) => `${c.subjectName} › ${c.name}`).join('; ')}</p>}
              {a.newTopics.length > 0 && <p className="mt-1">Topics: {a.newTopics.map((t) => `${t.chapterName} › ${t.name}`).join('; ')}</p>}
              <p className="mt-1">Existing chapters and topics are reused, never copied.</p>
            </Notice>
          )}
          {(a.newChapters.length > 0 || a.newTopics.length > 0) && a.canCreateLibrary === false && (
            <Notice kind="error">Your admin role cannot create Chapter Library entries (Chapters and Topics &quot;create&quot; permission), so this file cannot be imported as it is. Ask a Super Admin or Academic Manager to add the new chapters / topics first, or use existing ones.</Notice>
          )}

          {a.configuration.patternId && a.bySection.length > 0 && (
            <details className="rounded-lg border border-slate-200 p-3">
              <summary className="cursor-pointer text-sm font-black text-[#172B4D]">Full mock pattern check {a.fullMockReady ? '· complete' : '· incomplete'}</summary>
              <p className="mt-1 text-xs text-slate-600">From the {a.category.name} configuration. Subjects and question types decide where each question sits{a.configuration.bonusEnabled ? '; is_bonus YES marks bonus questions' : ''}.</p>
              <table className="mt-2 w-full text-xs">
                <thead className="text-[10px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-2 py-1 text-left">Part</th><th className="px-2 py-1 text-right">In file</th><th className="px-2 py-1 text-right">Full mock needs</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {a.bySection.map((g) => { const ok = g.configured === null || g.imported === g.configured; return <tr key={`${g.sectionKey}-${g.name}`}><td className="px-2 py-1">{g.name}</td><td className={`px-2 py-1 text-right font-bold ${ok ? 'text-emerald-700' : g.imported > (g.configured || 0) ? 'text-red-700' : 'text-amber-700'}`}>{g.imported}</td><td className="px-2 py-1 text-right">{g.configured ?? '—'}</td></tr>; })}
                </tbody>
              </table>
              {!a.fullMockReady && <p className="mt-1 text-xs text-slate-600">You can still import into a subject / chapter / practice test, the series question bank, or a draft full mock that you complete later. An incomplete full mock cannot be published.</p>}
            </details>
          )}

          {a.rows.length > 0 && (
            <details className="rounded-lg border border-slate-200 p-3">
              <summary className="cursor-pointer text-sm font-black text-[#172B4D]">Preview {a.validRows} valid question(s)</summary>
              <div className="mt-2 space-y-3">
                {Object.entries(bySubject).map(([subject, list]) => (
                  <div key={subject}>
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">{subject} · {list.length}</h4>
                    <ol className="mt-1 space-y-1.5">
                      {list.slice(0, 30).map((r) => (
                        <li key={`${r.sheet}-${r.row}`} className="rounded border border-slate-100 p-2 text-xs">
                          <div className="flex flex-wrap gap-x-2 text-[10px] text-slate-500"><span>{r.sheet} row {r.row}</span><span>{TYPE(r.type)}</span><span>{r.chapterName ? <>{r.chapterName}{r.chapterIsNew && <New />}{r.topicName ? <> › {r.topicName}{r.topicIsNew && <New />}</> : null}</> : 'No chapter'}</span><span>{DIFF(r.difficulty)}</span>{r.isBonus && <span className="font-bold text-violet-700">Bonus</span>}{r.imageUrl && <span>image</span>}{r.solutionImageUrl && <span>solution image</span>}</div>
                          <div className="mt-0.5 break-words text-slate-900"><PreviewMath text={r.question} /></div>
                          {r.options && <div className="mt-0.5 grid grid-cols-1 gap-x-3 text-slate-700 sm:grid-cols-2">{r.options.map((o, k) => <span key={k} className={r.correct.split(',').includes('ABCD'[k]) ? 'font-bold text-emerald-700' : ''}>{'ABCD'[k]}. <PreviewMath text={o} /></span>)}</div>}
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

/**
 * Preview of UPLOADED (not yet validated) text: everything is rendered as plain React text — HTML in the
 * file is shown, never executed — and only the math segments ($…$, $$…$$, \\(…\\), \\[…\\]) are
 * typeset by KaTeX with trust disabled, so the preview looks like the Question Bank without the risk.
 */
const MATH_RE = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g;
function PreviewMath({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  const src = String(text ?? '');
  let last = 0; let m: RegExpExecArray | null; let k = 0;
  MATH_RE.lastIndex = 0;
  while ((m = MATH_RE.exec(src))) {
    if (m.index > last) parts.push(src.slice(last, m.index));
    const math = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    let html: string | null = null;
    try { html = katex.renderToString(math, { displayMode: !!(m[1] || m[4]), throwOnError: false, trust: false }); } catch { html = null; }
    parts.push(html ? <span key={`m${k++}`} dangerouslySetInnerHTML={{ __html: html }} /> : m[0]);
    last = MATH_RE.lastIndex;
  }
  if (last < src.length) parts.push(src.slice(last));
  return <>{parts}</>;
}
