'use client';
// Navigation / bonus / submission editors shared by the Pattern builder and the Test builder.
import React from 'react';
import { Field, inp } from './kit';

export const n = (v: string) => (v === '' ? null : Number(v));
export const sv = (v: unknown) => (v === null || v === undefined ? '' : String(v));

function Check({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="flex items-start gap-2 text-sm text-slate-800">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#1455C0]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <span className="block text-[11px] text-slate-500">{hint}</span>}</span>
    </label>
  );
}

export function NavigationEditor({ value, onChange, disabled }: { value: any; onChange: (v: any) => void; disabled?: boolean }) {
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="text-xs font-black uppercase tracking-wider text-slate-500">Navigation</legend>
      <Field label="Section navigation">
        <select className={inp} value={value.mode} onChange={(e) => set('mode', e.target.value)}>
          <option value="FREE">Free: any section at any time</option>
          <option value="SEQUENTIAL">Sequential: sections in order, each with its own time</option>
        </select>
      </Field>
      {value.mode === 'FREE'
        ? <Check label="Students can switch section tabs" checked={value.allowSectionSwitch} onChange={(v) => set('allowSectionSwitch', v)} />
        : <>
            <Check label="Students may finish a section early" checked={value.allowEarlySectionSubmit} onChange={(v) => set('allowEarlySectionSubmit', v)} />
            <Check label="A finished section can be reopened while its time remains" checked={value.allowReturnToCompletedSections} onChange={(v) => set('allowReturnToCompletedSections', v)} />
          </>}
    </fieldset>
  );
}

export function SubmissionEditor({ value, onChange, disabled }: { value: any; onChange: (v: any) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="text-xs font-black uppercase tracking-wider text-slate-500">Submission</legend>
      <Check label="Students may submit before time runs out" checked={value.allowEarlySubmit} onChange={(v) => onChange({ ...value, allowEarlySubmit: v })} />
      <Field label="Minimum minutes before a manual submit" hint="0 = any time. Time-out submission always happens.">
        <input type="number" min={0} className={inp} value={sv(value.minMinutesBeforeSubmit)} onChange={(e) => onChange({ ...value, minMinutesBeforeSubmit: Number(e.target.value) || 0 })} />
      </Field>
    </fieldset>
  );
}

export function BonusEditor({ value, onChange, schemes, disabled }: { value: any; onChange: (v: any) => void; schemes: any[]; disabled?: boolean }) {
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  const dist: any[] = value.distribution || [];
  const distTotal = dist.reduce((t, d) => t + (Number(d.count) || 0), 0);
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="text-xs font-black uppercase tracking-wider text-slate-500">Bonus questions</legend>
      <Check label="This pattern has bonus questions" checked={value.enabled} onChange={(v) => set('enabled', v)} />
      {value.enabled && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Field label="Number of bonus questions"><input type="number" min={0} className={inp} value={sv(value.questionCount)} onChange={(e) => set('questionCount', Number(e.target.value) || 0)} /></Field>
            <Field label="Unlock rule">
              <select className={inp} value={value.unlockRule} onChange={(e) => set('unlockRule', e.target.value)}>
                <option value="ALL_MAIN_ANSWERED">After every main question is answered</option>
                <option value="ALWAYS">Available from the start</option>
              </select>
            </Field>
            <Field label="Bonus marking scheme" hint="Empty = the test's default scheme">
              <select className={inp} value={sv(value.markingSchemeId)} onChange={(e) => set('markingSchemeId', n(e.target.value))}>
                <option value="">Default scheme</option>
                {schemes.filter((s) => s.status === 'Active').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Check label="Unlocking locks the main answers" checked={value.locksMainAnswers} onChange={(v) => set('locksMainAnswers', v)} />
            <Check label="Students can still view main questions after unlocking" checked={value.canReturnToMain} onChange={(v) => set('canReturnToMain', v)} />
            <Check label="Separate bonus timer" hint="Configurable; no duration is assumed. It never runs past the overall time." checked={value.separateTimer} onChange={(v) => set('separateTimer', v)} />
            <Field label="Maximum bonus score (optional)"><input type="number" className={inp} value={sv(value.maxBonusScore)} onChange={(e) => set('maxBonusScore', n(e.target.value))} /></Field>
          </div>
          {value.separateTimer && <Field label="Bonus duration (minutes)"><input type="number" min={1} className={inp} value={sv(value.durationMinutes)} onChange={(e) => set('durationMinutes', n(e.target.value))} /></Field>}
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] font-bold text-slate-600">
              <span>Distribution by subject (optional)</span>
              <span className={distTotal && distTotal !== Number(value.questionCount) ? 'text-red-700' : ''}>{distTotal} / {value.questionCount || 0}</span>
            </div>
            {dist.map((d, i) => (
              <div key={i} className="mb-1 grid grid-cols-[1fr_90px_auto] gap-2">
                <input aria-label="Subject label" className={inp} value={d.label} placeholder="Subject" onChange={(e) => set('distribution', dist.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                <input aria-label="Count" type="number" min={0} className={inp} value={sv(d.count)} onChange={(e) => set('distribution', dist.map((x, j) => (j === i ? { ...x, count: Number(e.target.value) || 0 } : x)))} />
                <button type="button" className="text-xs font-bold text-red-600" onClick={() => set('distribution', dist.filter((_, j) => j !== i))}>Remove</button>
              </div>
            ))}
            <button type="button" className="text-xs font-bold text-[#1455C0]" onClick={() => set('distribution', [...dist, { subjectId: null, label: '', count: 0 }])}>+ Add subject</button>
          </div>
        </div>
      )}
    </fieldset>
  );
}
