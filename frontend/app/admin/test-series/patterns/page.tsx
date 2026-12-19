'use client';
import { useState } from 'react';
import { Plus, Download } from 'lucide-react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, btnDanger, Field, Loading, Notice, Pill, fmtDay, confirmAction } from '@/components/admin/ts/kit';
import { BonusEditor, NavigationEditor, SubmissionEditor, n, sv } from '@/components/admin/ts/rule-forms';

const QT = [{ v: 'objective', l: 'MCQ' }, { v: 'multiple', l: 'Multiple' }, { v: 'numerical', l: 'Numerical' }];
const blank = () => ({
  name: '', examId: null, academicYear: null, durationMinutes: 180, totalMarks: null, defaultMarkingSchemeId: null,
  sections: [{ key: 'S1', name: '', subjectId: null, questionCount: 0, questionTypes: ['objective'], durationMinutes: null, markingSchemeId: null }],
  navigation: { mode: 'FREE', allowSectionSwitch: true, allowReturnToCompletedSections: false, allowEarlySectionSubmit: true },
  bonus: { enabled: false, questionCount: 0, distribution: [], unlockRule: 'ALL_MAIN_ANSWERED', locksMainAnswers: true, canReturnToMain: true, separateTimer: false, durationMinutes: null, markingSchemeId: null, maxBonusScore: null },
  submission: { allowEarlySubmit: true, minMinutesBeforeSubmit: 0 },
  palette: { showCounts: true, showLegend: true },
  verification: { status: 'UNVERIFIED', source: '', note: '' },
});

export default function PatternsPage() {
  const { data, error, loading, reload } = useLoad<any[]>('/api/admin/ts/patterns');
  const schemes = useLoad<any[]>('/api/admin/ts/marking-schemes');
  const exams = useLoad<any>('/api/admin/ts/overview');
  const { node, fromResult, setFlash } = useFlash();
  const [edit, setEdit] = useState<any | null>(null);
  const [ref, setRef] = useState<{ BITSAT: string; JEE: string; VITEEE: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const examList: any[] = exams.data?.exams || [];
  const readOnly = !!edit?.id && edit.status !== 'Draft';
  const sections: any[] = edit?.sections || [];
  const setSec = (i: number, p: any) => setEdit({ ...edit, sections: sections.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const mainCount = sections.reduce((t, s) => t + (Number(s.questionCount) || 0), 0);

  const open = async (id: number) => {
    setFlash(null);
    const r = await call('GET', `/api/admin/ts/patterns/${id}`);
    if (r.ok) setEdit(r.data); else fromResult(r, '');
  };
  const save = async () => {
    setBusy(true);
    const r = edit.id ? await call('PUT', `/api/admin/ts/patterns/${edit.id}`, { ...edit, expectedUpdatedAt: edit.updatedAt }) : await call('POST', '/api/admin/ts/patterns', edit);
    setBusy(false);
    if (fromResult(r, 'Pattern saved as draft.')) { reload(); if (r.ok) open((r.data as any).id); }
  };
  const act = async (p: any, action: string) => {
    if (action === 'delete') {
      if (!confirmAction(`Delete draft pattern "${p.name}"? Only unused drafts can be deleted.`)) return;
      const r = await call('DELETE', `/api/admin/ts/patterns/${p.id}`);
      if (fromResult(r, 'Deleted.')) { setEdit(null); reload(); }
      return;
    }
    if (action === 'publish' && !confirmAction(`Publish "${p.name}" v${p.version}? A published pattern can no longer be edited; changes need a new version.`)) return;
    const r = await call('POST', `/api/admin/ts/patterns/${p.id}`, { action });
    if (fromResult(r, action === 'new-version' ? `Draft v${(r as any).data?.version} created.` : `${action[0].toUpperCase()}${action.slice(1)} done.`)) {
      reload();
      if (r.ok) open((r.data as any).id);
    }
  };
  const loadRef = async () => {
    setBusy(true);
    const r = await call('POST', '/api/admin/ts/patterns', { action: 'load-reference', examIds: { BITSAT: ref!.BITSAT || null, JEE: ref!.JEE || null, VITEEE: ref!.VITEEE || null } });
    setBusy(false);
    if (fromResult(r, r.ok ? ((r.data as any).created.length ? `Created: ${(r.data as any).created.join('; ')}` : 'Reference configurations already exist; nothing was changed.') : '')) { setRef(null); reload(); schemes.reload(); }
  };

  return (
    <div className="space-y-4">
      <TsHeader title="Exam Pattern Library" subtitle="Versioned exam patterns. A pattern must be verified against an official source before publishing, and is immutable once published."
        actions={<>
          <button type="button" className={btnGhost} onClick={() => setRef({ BITSAT: '', JEE: '', VITEEE: '' })}><Download className="h-4 w-4" aria-hidden="true" />Load reference configurations</button>
          <button type="button" className={btnPrimary} onClick={() => { setFlash(null); setEdit(blank()); }}><Plus className="h-4 w-4" aria-hidden="true" />New pattern</button>
        </>} />
      {node}
      {error && <Notice kind="error">{error}</Notice>}
      {ref && (
        <div className={`${card} space-y-3`}>
          <h2 className="text-sm font-black text-[#172B4D]">Load reference configurations</h2>
          <p className="text-xs text-slate-600">Creates draft, <strong>unverified</strong> BITSAT, JEE Main and VITEEE patterns plus their marking schemes from the platform brief, only if they do not already exist. Nothing is published. COMEDK and MET are not included. Choose the exam each belongs to (optional).</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(['BITSAT', 'JEE', 'VITEEE'] as const).map((k) => (
              <Field key={k} label={`${k === 'JEE' ? 'JEE Main' : k} exam`}>
                <select className={inp} value={ref[k]} onChange={(e) => setRef({ ...ref, [k]: e.target.value })}><option value="">Not linked</option>{examList.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
              </Field>
            ))}
          </div>
          <div className="flex justify-end gap-2"><button type="button" className={btnGhost} onClick={() => setRef(null)}>Cancel</button><button type="button" className={btnPrimary} disabled={busy} onClick={loadRef}>Create drafts</button></div>
        </div>
      )}
      {edit && (
        <div className={`${card} space-y-4 border-[#1455C0]`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-black text-[#172B4D]">{edit.id ? `${edit.name} · v${edit.version}` : 'New pattern'} {edit.status && <Pill v={edit.status} />}</h2>
            <div className="flex flex-wrap gap-1">
              {edit.id && edit.status === 'Draft' && <button type="button" className={btnGhost} onClick={() => act(edit, 'publish')}>Publish</button>}
              {edit.id && edit.status !== 'Draft' && <button type="button" className={btnGhost} onClick={() => act(edit, 'new-version')}>Create new version</button>}
              <button type="button" className={btnGhost} onClick={() => setEdit(null)}>Close</button>
            </div>
          </div>
          {readOnly && <Notice kind="info">This version is {edit.status.toLowerCase()} and read-only. Tests built from it keep it exactly. Use “Create new version” to change it.</Notice>}
          {edit.publishProblems?.length > 0 && <Notice kind="warn"><p className="font-semibold">Before this pattern can be published:</p><ul className="list-disc pl-4">{edit.publishProblems.map((p: string, i: number) => <li key={i}>{p}</li>)}</ul></Notice>}
          <fieldset disabled={readOnly} className="space-y-4">
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3 lg:grid-cols-6">
              <div className="md:col-span-2"><Field label="Pattern name"><input className={inp} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field></div>
              <Field label="Exam"><select className={inp} value={sv(edit.examId)} onChange={(e) => setEdit({ ...edit, examId: n(e.target.value) })}><option value="">—</option>{examList.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
              <Field label="Academic year"><input type="number" className={inp} value={sv(edit.academicYear)} onChange={(e) => setEdit({ ...edit, academicYear: n(e.target.value) })} /></Field>
              <Field label="Duration (min)"><input type="number" min={1} className={inp} value={sv(edit.durationMinutes)} onChange={(e) => setEdit({ ...edit, durationMinutes: Number(e.target.value) || 0 })} /></Field>
              <Field label="Total marks (stated)"><input type="number" className={inp} value={sv(edit.totalMarks)} onChange={(e) => setEdit({ ...edit, totalMarks: n(e.target.value) })} /></Field>
            </div>
            <Field label="Default marking scheme">
              <select className={inp} value={sv(edit.defaultMarkingSchemeId)} onChange={(e) => setEdit({ ...edit, defaultMarkingSchemeId: n(e.target.value) })}><option value="">—</option>{(schemes.data || []).filter((s) => s.status === 'Active' || s.id === edit.defaultMarkingSchemeId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            </Field>
            <div className="space-y-2">
              <div className="flex items-center justify-between"><h3 className="text-xs font-black uppercase tracking-wider text-slate-500">Sections</h3><span className="text-xs text-slate-600">{mainCount} main questions{edit.bonus?.enabled ? ` + ${edit.bonus.questionCount} bonus` : ''}</span></div>
              {sections.map((s, i) => (
                <div key={i} className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 md:grid-cols-[90px_1.5fr_90px_1.3fr_100px_1.3fr_auto]">
                  <Field label="Key"><input className={inp} value={s.key} onChange={(e) => setSec(i, { key: e.target.value.toUpperCase() })} /></Field>
                  <Field label="Name"><input className={inp} value={s.name} onChange={(e) => setSec(i, { name: e.target.value })} /></Field>
                  <Field label="Questions"><input type="number" min={0} className={inp} value={sv(s.questionCount)} onChange={(e) => setSec(i, { questionCount: Number(e.target.value) || 0 })} /></Field>
                  <div className="space-y-1"><span className="text-[11px] font-bold text-slate-600">Types allowed</span><div className="flex flex-wrap gap-2 pt-1">{QT.map((t) => <label key={t.v} className="flex items-center gap-1 text-xs"><input type="checkbox" className="accent-[#1455C0]" checked={s.questionTypes.includes(t.v)} onChange={(e) => setSec(i, { questionTypes: e.target.checked ? [...s.questionTypes, t.v] : s.questionTypes.filter((x: string) => x !== t.v) })} />{t.l}</label>)}</div></div>
                  <Field label="Time (min)" hint={edit.navigation.mode === 'SEQUENTIAL' ? 'Section timer' : 'Sequential only'}><input type="number" min={1} className={inp} disabled={edit.navigation.mode !== 'SEQUENTIAL'} value={sv(s.durationMinutes)} onChange={(e) => setSec(i, { durationMinutes: n(e.target.value) })} /></Field>
                  <Field label="Section scheme"><select className={inp} value={sv(s.markingSchemeId)} onChange={(e) => setSec(i, { markingSchemeId: n(e.target.value) })}><option value="">Default</option>{(schemes.data || []).filter((x) => x.status === 'Active' || x.id === s.markingSchemeId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
                  <div className="flex items-end gap-1 pb-0.5">
                    <button type="button" aria-label="Move up" className="px-1 text-slate-500 disabled:opacity-30" disabled={i === 0} onClick={() => { const c = [...sections]; [c[i - 1], c[i]] = [c[i], c[i - 1]]; setEdit({ ...edit, sections: c }); }}>↑</button>
                    <button type="button" aria-label="Move down" className="px-1 text-slate-500 disabled:opacity-30" disabled={i === sections.length - 1} onClick={() => { const c = [...sections]; [c[i + 1], c[i]] = [c[i], c[i + 1]]; setEdit({ ...edit, sections: c }); }}>↓</button>
                    <button type="button" className="text-xs font-bold text-red-600" onClick={() => setEdit({ ...edit, sections: sections.filter((_, j) => j !== i) })}>Remove</button>
                  </div>
                </div>
              ))}
              <button type="button" className={btnGhost} onClick={() => setEdit({ ...edit, sections: [...sections, { key: `S${sections.length + 1}`, name: '', subjectId: null, questionCount: 0, questionTypes: ['objective'], durationMinutes: null, markingSchemeId: null }] })}><Plus className="h-3.5 w-3.5" aria-hidden="true" />Add section</button>
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <NavigationEditor value={edit.navigation} onChange={(v) => setEdit({ ...edit, navigation: v })} />
              <SubmissionEditor value={edit.submission} onChange={(v) => setEdit({ ...edit, submission: v })} />
              <fieldset className="space-y-2">
                <legend className="text-xs font-black uppercase tracking-wider text-slate-500">Verification</legend>
                <Field label="Status"><select className={inp} value={edit.verification.status} onChange={(e) => setEdit({ ...edit, verification: { ...edit.verification, status: e.target.value } })}><option value="UNVERIFIED">Unverified</option><option value="VERIFIED">Verified against official source</option></select></Field>
                <Field label="Official source (brochure / notice)"><input className={inp} value={edit.verification.source} onChange={(e) => setEdit({ ...edit, verification: { ...edit.verification, source: e.target.value } })} /></Field>
                <Field label="Notes"><textarea rows={3} className={inp} value={edit.verification.note} onChange={(e) => setEdit({ ...edit, verification: { ...edit.verification, note: e.target.value } })} /></Field>
              </fieldset>
            </div>
            <BonusEditor value={edit.bonus} onChange={(v) => setEdit({ ...edit, bonus: v })} schemes={schemes.data || []} />
          </fieldset>
          <div className="flex flex-wrap justify-between gap-2">
            <div>{edit.id && edit.status === 'Draft' && (edit.usage || []).length === 0 && <button type="button" className={btnDanger} onClick={() => act(edit, 'delete')}>Delete draft</button>}</div>
            {!readOnly && <button type="button" className={btnPrimary} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save draft'}</button>}
          </div>
        </div>
      )}
      {loading && !data ? <Loading /> : (
        <div className={`${card} overflow-x-auto p-0`}>
          <table className="min-w-[860px] w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Pattern</th><th className="px-3 py-2 text-left">Exam</th><th className="px-3 py-2 text-left">Questions</th><th className="px-3 py-2 text-left">Duration</th><th className="px-3 py-2 text-left">Verification</th><th className="px-3 py-2 text-left">Status</th><th className="px-3 py-2 text-left">Tests</th><th className="px-3 py-2 text-left">Updated</th><th className="px-3 py-2" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(data || []).map((p) => (
                <tr key={p.id}>
                  <td className="px-3 py-2"><div className="font-semibold">{p.name}</div><div className="text-[11px] text-slate-500">v{p.version} · {p.sections.length} section(s)</div></td>
                  <td className="px-3 py-2">{p.examName || '—'}</td>
                  <td className="px-3 py-2">{p.totals?.questions ?? "—"}{p.bonus?.enabled ? ` + ${p.bonus.questionCount} bonus` : ''}</td>
                  <td className="px-3 py-2">{p.durationMinutes} min</td>
                  <td className="px-3 py-2"><Pill v={p.verification.status} /></td>
                  <td className="px-3 py-2"><Pill v={p.status} /></td>
                  <td className="px-3 py-2">{p.usage.length}</td>
                  <td className="px-3 py-2">{fmtDay(p.updatedAt)}</td>
                  <td className="px-3 py-2 text-right"><div className="flex justify-end gap-1">
                    <button type="button" className={btnGhost} onClick={() => open(p.id)}>{p.status === 'Draft' ? 'Edit' : 'View'}</button>
                    {p.status === 'Archived' ? <button type="button" className={btnGhost} onClick={() => act(p, 'restore')}>Restore</button> : <button type="button" className={btnGhost} onClick={() => act(p, 'archive')}>Archive</button>}
                  </div></td>
                </tr>
              ))}
              {(data || []).length === 0 && <tr><td colSpan={9} className="px-3 py-10 text-center text-slate-500">No patterns yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
