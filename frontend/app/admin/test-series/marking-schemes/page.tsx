'use client';
import { useEffect, useState } from 'react';
import { Plus, Copy, Archive, RotateCcw, Trash2 } from 'lucide-react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, btnDanger, Field, Loading, Notice, Pill, confirmAction } from '@/components/admin/ts/kit';
import { n, sv } from '@/components/admin/ts/rule-forms';

const TYPES = [{ v: 'any', l: 'Any type (fallback)' }, { v: 'objective', l: 'Single correct (MCQ)' }, { v: 'multiple', l: 'Multiple correct' }, { v: 'numerical', l: 'Numerical' }];
const blankRule = (t = 'any') => ({ questionType: t, correct: 4, incorrect: -1, unanswered: 0 });
const blank = () => ({ name: '', description: '', rules: [blankRule()], caps: { sectionMax: null, overallMax: null, minimumTotal: null } });
const SAMPLES = [
  { label: 'MCQ answered correctly', questionType: 'objective', correctOption: 'B', response: { selectedOption: 'B' } },
  { label: 'MCQ answered wrongly', questionType: 'objective', correctOption: 'B', response: { selectedOption: 'C' } },
  { label: 'MCQ left unanswered', questionType: 'objective', correctOption: 'B', response: null },
  { label: 'Numerical 9.81 (key 9.8, tolerance 0.05)', questionType: 'numerical', rangeFrom: 9.8, tolerance: 0.05, response: { numericalValue: '9.81' } },
  { label: 'Numerical 10 (key 9.8)', questionType: 'numerical', rangeFrom: 9.8, response: { numericalValue: '10' } },
  { label: 'Multiple: 2 of 3 correct options, none wrong', questionType: 'multiple', correctOptions: ['A', 'B', 'D'], response: { selectedOptions: ['A', 'B'] } },
  { label: 'Multiple: all correct options', questionType: 'multiple', correctOptions: ['A', 'B', 'D'], response: { selectedOptions: ['A', 'B', 'D'] } },
  { label: 'Multiple: one wrong option chosen', questionType: 'multiple', correctOptions: ['A', 'B', 'D'], response: { selectedOptions: ['A', 'C'] } },
];

export default function MarkingSchemesPage() {
  const { data, error, loading, reload } = useLoad<any[]>('/api/admin/ts/marking-schemes');
  const { node, fromResult, setFlash } = useFlash();
  const [edit, setEdit] = useState<any | null>(null);
  const [preview, setPreview] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);

  // Live preview with the same evaluator the server uses for submissions (no writes).
  useEffect(() => {
    if (!edit) return;
    const t = setTimeout(async () => {
      const r = await call('POST', '/api/admin/ts/marking-schemes/preview', { scheme: edit, samples: SAMPLES });
      setPreview(r.ok ? r.data : null);
    }, 350);
    return () => clearTimeout(t);
  }, [edit]);

  const rules: any[] = edit?.rules || [];
  const setRule = (i: number, patch: any) => setEdit({ ...edit, rules: rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const save = async () => {
    setSaving(true);
    const r = edit.id ? await call('PUT', `/api/admin/ts/marking-schemes/${edit.id}`, { ...edit, expectedVersion: edit.version }) : await call('POST', '/api/admin/ts/marking-schemes', edit);
    setSaving(false);
    if (fromResult(r, 'Marking scheme saved. Published tests keep the copy frozen when they were published.')) { setEdit(null); reload(); }
  };
  const act = async (s: any, action: string) => {
    if (action === 'delete') {
      if (!confirmAction(`Delete "${s.name}"? Only unused schemes can be deleted.`)) return;
      const r = await call('DELETE', `/api/admin/ts/marking-schemes/${s.id}`);
      if (fromResult(r, 'Deleted.')) reload();
      return;
    }
    const r = await call('POST', `/api/admin/ts/marking-schemes/${s.id}`, { action });
    if (fromResult(r, action === 'duplicate' ? 'Duplicated.' : action === 'archive' ? 'Archived.' : 'Restored.')) reload();
  };

  return (
    <div className="space-y-4">
      <TsHeader title="Marking Scheme Library" subtitle="Reusable marking rules (per question type, partial marks, numerical tolerance, caps). Tests freeze a copy when published, so later edits never change submitted scores."
        actions={<button type="button" className={btnPrimary} onClick={() => { setFlash(null); setEdit(blank()); }}><Plus className="h-4 w-4" aria-hidden="true" />New scheme</button>} />
      {node}
      {error && <Notice kind="error">{error}</Notice>}
      {edit && (
        <div className={`${card} space-y-4 border-[#1455C0]`}>
          <div className="flex items-center justify-between"><h2 className="text-sm font-black text-[#172B4D]">{edit.id ? `Edit scheme #${edit.id}` : 'New marking scheme'}</h2><button type="button" className={btnGhost} onClick={() => setEdit(null)}>Close</button></div>
          {edit.usage && (edit.usage.patterns.length + edit.usage.tests.length > 0) && <Notice kind="warn">Used by {edit.usage.patterns.length} pattern(s) and {edit.usage.tests.length} test(s). Rules cannot be removed while it is in use; drafts pick up changes, published tests do not.</Notice>}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="Name"><input className={inp} value={edit.name} maxLength={120} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Description"><input className={inp} value={edit.description || ''} maxLength={1000} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          </div>
          <div className="space-y-2">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-500">Rules</h3>
            {rules.map((r, i) => (
              <div key={i} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                  <Field label="Question type"><select className={inp} value={r.questionType} onChange={(e) => setRule(i, { questionType: e.target.value })}>{TYPES.map((t) => <option key={t.v} value={t.v}>{t.l}</option>)}</select></Field>
                  <Field label="Correct (+)"><input type="number" step="0.25" className={inp} value={sv(r.correct)} onChange={(e) => setRule(i, { correct: n(e.target.value) })} /></Field>
                  <Field label="Incorrect (−)" hint="Negative or 0"><input type="number" step="0.25" className={inp} value={sv(r.incorrect)} onChange={(e) => setRule(i, { incorrect: n(e.target.value) })} /></Field>
                  <Field label="Unanswered"><input type="number" step="0.25" className={inp} value={sv(r.unanswered)} onChange={(e) => setRule(i, { unanswered: n(e.target.value) })} /></Field>
                  <div className="flex items-end"><button type="button" className={btnDanger} onClick={() => setEdit({ ...edit, rules: rules.filter((_, j) => j !== i) })}>Remove rule</button></div>
                </div>
                {(r.questionType === 'multiple' || r.questionType === 'any') && (
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                    <Field label="Partial marks (multiple correct)"><select className={inp} value={r.partial?.mode || 'NONE'} onChange={(e) => setRule(i, { partial: e.target.value === 'NONE' ? undefined : { mode: 'PER_CORRECT_OPTION', marksPerOption: r.partial?.marksPerOption ?? 1 } })}><option value="NONE">None (all or nothing)</option><option value="PER_CORRECT_OPTION">Per correct option chosen (no wrong option)</option></select></Field>
                    {r.partial?.mode === 'PER_CORRECT_OPTION' && <Field label="Marks per correct option"><input type="number" step="0.25" className={inp} value={sv(r.partial.marksPerOption)} onChange={(e) => setRule(i, { partial: { ...r.partial, marksPerOption: n(e.target.value) } })} /></Field>}
                  </div>
                )}
                {(r.questionType === 'numerical' || r.questionType === 'any') && (
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                    <Field label="Tolerance" hint="Used when the question has none"><input type="number" step="any" min={0} className={inp} value={sv(r.numerical?.tolerance ?? '')} onChange={(e) => setRule(i, { numerical: { toleranceMode: 'ABSOLUTE', rounding: 'NONE', precision: null, integerOnly: false, ...(r.numerical || {}), tolerance: Number(e.target.value) || 0 } })} /></Field>
                    <Field label="Tolerance mode"><select className={inp} value={r.numerical?.toleranceMode || 'ABSOLUTE'} onChange={(e) => setRule(i, { numerical: { tolerance: 0, rounding: 'NONE', precision: null, integerOnly: false, ...(r.numerical || {}), toleranceMode: e.target.value } })}><option value="ABSOLUTE">Absolute (±)</option><option value="PERCENT">Percent of key</option></select></Field>
                    <Field label="Decimal places"><input type="number" min={0} max={6} className={inp} value={sv(r.numerical?.precision ?? '')} onChange={(e) => setRule(i, { numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', rounding: 'ROUND', integerOnly: false, ...(r.numerical || {}), precision: n(e.target.value) } })} /></Field>
                    <Field label="Reduce response by"><select className={inp} value={r.numerical?.rounding || 'NONE'} onChange={(e) => setRule(i, { numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, integerOnly: false, ...(r.numerical || {}), rounding: e.target.value } })}><option value="NONE">As typed</option><option value="ROUND">Rounding</option><option value="TRUNCATE">Truncating</option></select></Field>
                    <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#1455C0]" checked={!!r.numerical?.integerOnly} onChange={(e) => setRule(i, { numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'NONE', ...(r.numerical || {}), integerOnly: e.target.checked } })} />Whole numbers only</label>
                  </div>
                )}
              </div>
            ))}
            <button type="button" className={btnGhost} onClick={() => setEdit({ ...edit, rules: [...rules, blankRule(TYPES.find((t) => !rules.some((r) => r.questionType === t.v))?.v || 'objective')] })}><Plus className="h-3.5 w-3.5" aria-hidden="true" />Add rule</button>
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            <Field label="Section maximum (optional)" hint="Highest score one section can contribute"><input type="number" className={inp} value={sv(edit.caps?.sectionMax)} onChange={(e) => setEdit({ ...edit, caps: { ...edit.caps, sectionMax: n(e.target.value) } })} /></Field>
            <Field label="Overall maximum (optional)"><input type="number" className={inp} value={sv(edit.caps?.overallMax)} onChange={(e) => setEdit({ ...edit, caps: { ...edit.caps, overallMax: n(e.target.value) } })} /></Field>
            <Field label="Lowest total (optional)" hint="e.g. 0 stops a negative total"><input type="number" className={inp} value={sv(edit.caps?.minimumTotal)} onChange={(e) => setEdit({ ...edit, caps: { ...edit.caps, minimumTotal: n(e.target.value) } })} /></Field>
          </div>
          <div className="rounded-lg border border-slate-200 p-3">
            <h3 className="mb-2 text-xs font-black uppercase tracking-wider text-slate-500">Preview (server evaluator, nothing is saved)</h3>
            {preview && !preview.valid && <Notice kind="error"><ul className="list-disc pl-4">{preview.errors.map((e: string, i: number) => <li key={i}>{e}</li>)}</ul></Notice>}
            {preview && (
              <table className="mt-2 w-full text-xs"><tbody className="divide-y divide-slate-100">
                {preview.results.map((r: any) => (
                  <tr key={r.index}><td className="py-1 pr-2 text-slate-700">{SAMPLES[r.index].label}</td><td className="py-1 pr-2">{r.error ? <span className="text-amber-700">{r.error}</span> : r.status}</td><td className="py-1 text-right font-bold">{r.error ? '—' : (r.marks > 0 ? `+${r.marks}` : r.marks)}</td></tr>
                ))}
              </tbody></table>
            )}
          </div>
          <div className="flex justify-end gap-2"><button type="button" className={btnGhost} onClick={() => setEdit(null)}>Cancel</button><button type="button" className={btnPrimary} disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save scheme'}</button></div>
        </div>
      )}
      {loading && !data ? <Loading /> : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {(data || []).map((s) => (
            <div key={s.id} className={card}>
              <div className="flex items-start justify-between gap-2">
                <div><div className="font-bold text-slate-900">{s.name}</div><div className="text-[11px] text-slate-500">#{s.id} · v{s.version} · used by {s.usage.patterns.length} pattern(s), {s.usage.tests.length} test(s)</div></div>
                <Pill v={s.status} />
              </div>
              {s.description && <p className="mt-1 text-xs text-slate-600">{s.description}</p>}
              <ul className="mt-2 space-y-0.5 text-xs text-slate-700">
                {s.rules.map((r: any) => <li key={r.id}><span className="font-semibold">{TYPES.find((t) => t.v === r.questionType)?.l}</span>: +{r.correct} / {r.incorrect} / {r.unanswered}{r.partial ? ` · partial ${r.partial.marksPerOption}/option` : ''}{r.numerical?.tolerance ? ` · ±${r.numerical.tolerance}${r.numerical.toleranceMode === 'PERCENT' ? '%' : ''}` : ''}</li>)}
              </ul>
              <div className="mt-3 flex flex-wrap gap-1">
                <button type="button" className={btnGhost} onClick={() => { setFlash(null); setEdit(JSON.parse(JSON.stringify(s))); }}>Edit</button>
                <button type="button" className={btnGhost} onClick={() => act(s, 'duplicate')}><Copy className="h-3.5 w-3.5" aria-hidden="true" />Duplicate</button>
                {s.status === 'Archived' ? <button type="button" className={btnGhost} onClick={() => act(s, 'restore')}><RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Restore</button> : <button type="button" className={btnGhost} onClick={() => act(s, 'archive')}><Archive className="h-3.5 w-3.5" aria-hidden="true" />Archive</button>}
                {s.usage.patterns.length + s.usage.tests.length === 0 && <button type="button" className={btnDanger} onClick={() => act(s, 'delete')}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Delete</button>}
              </div>
            </div>
          ))}
          {(data || []).length === 0 && <div className={`${card} text-sm text-slate-500`}>No marking schemes yet. Create one, or load the reference configurations from the Pattern Library.</div>}
        </div>
      )}
    </div>
  );
}
