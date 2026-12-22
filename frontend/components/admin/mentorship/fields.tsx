'use client';
// Small shared form controls for the mentorship admin screens.
import React from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';

export const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-100';
export const labelCls = 'mb-1 block text-xs font-bold text-slate-700';
export const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function Field({ label, hint, children, count, max }: { label: string; hint?: string; children: React.ReactNode; count?: number; max?: number }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}{max ? <span className={`ml-2 font-semibold ${count && count > max ? 'text-red-600' : 'text-slate-400'}`}>{count ?? 0}/{max}</span> : null}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

export function move<T>(list: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function RowTools({ i, n, onMove, onDelete }: { i: number; n: number; onMove: (d: -1 | 1) => void; onDelete: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button type="button" disabled={i === 0} onClick={() => onMove(-1)} aria-label="Move up" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
      <button type="button" disabled={i === n - 1} onClick={() => onMove(1)} aria-label="Move down" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
      <button type="button" onClick={onDelete} aria-label="Delete" className="rounded-md p-1.5 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
    </div>
  );
}

/** Editable list of single-line strings. */
export function StringList({ value, onChange, placeholder, max = 16 }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; max?: number }) {
  return (
    <div className="space-y-2">
      {value.map((v, i) => (
        <div key={i} className="flex items-center gap-2">
          <input className={input} value={v} placeholder={placeholder} maxLength={240} onChange={(e) => onChange(value.map((x, j) => (j === i ? e.target.value : x)))} />
          <RowTools i={i} n={value.length} onMove={(d) => onChange(move(value, i, d))} onDelete={() => onChange(value.filter((_, j) => j !== i))} />
        </div>
      ))}
      {value.length < max && <button type="button" onClick={() => onChange([...value, ''])} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Plus className="h-3.5 w-3.5" />Add</button>}
    </div>
  );
}

/** Editable list of { title, text } items. */
export function TitledList({ value, onChange, prefix, max = 12, titleLabel = 'Title', textLabel = 'Description' }: { value: Array<{ id: string; title: string; text: string }>; onChange: (v: Array<{ id: string; title: string; text: string }>) => void; prefix: string; max?: number; titleLabel?: string; textLabel?: string }) {
  return (
    <div className="space-y-3">
      {value.map((b, i) => (
        <div key={b.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
          <div className="flex items-center gap-2">
            <input className={input} aria-label={titleLabel} placeholder={titleLabel} value={b.title} maxLength={120} onChange={(e) => onChange(value.map((x) => (x.id === b.id ? { ...x, title: e.target.value } : x)))} />
            <RowTools i={i} n={value.length} onMove={(d) => onChange(move(value, i, d))} onDelete={() => onChange(value.filter((x) => x.id !== b.id))} />
          </div>
          <textarea className={`${input} min-h-[60px]`} aria-label={textLabel} placeholder={textLabel} value={b.text} maxLength={600} onChange={(e) => onChange(value.map((x) => (x.id === b.id ? { ...x, text: e.target.value } : x)))} />
        </div>
      ))}
      {value.length < max && <button type="button" onClick={() => onChange([...value, { id: uid(prefix), title: '', text: '' }])} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Plus className="h-3.5 w-3.5" />Add</button>}
    </div>
  );
}

/** Editable FAQ list. */
export function FaqList({ value, onChange }: { value: Array<{ id: string; question: string; answer: string }>; onChange: (v: Array<{ id: string; question: string; answer: string }>) => void }) {
  return (
    <div className="space-y-3">
      {value.map((f, i) => (
        <div key={f.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
          <div className="flex items-center gap-2">
            <input className={input} aria-label="Question" placeholder="Question" value={f.question} maxLength={300} onChange={(e) => onChange(value.map((x) => (x.id === f.id ? { ...x, question: e.target.value } : x)))} />
            <RowTools i={i} n={value.length} onMove={(d) => onChange(move(value, i, d))} onDelete={() => onChange(value.filter((x) => x.id !== f.id))} />
          </div>
          <textarea className={`${input} min-h-[70px]`} aria-label="Answer" placeholder="Answer" value={f.answer} maxLength={3000} onChange={(e) => onChange(value.map((x) => (x.id === f.id ? { ...x, answer: e.target.value } : x)))} />
        </div>
      ))}
      {value.length < 40 && <button type="button" onClick={() => onChange([...value, { id: uid('f'), question: '', answer: '' }])} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Plus className="h-3.5 w-3.5" />Add FAQ</button>}
    </div>
  );
}

/** Image field with a media-library picker. */
export function ImageField({ label, value, onPick, onClear, hint }: { label: string; value: string; onPick: () => void; onClear: () => void; hint?: string }) {
  return (
    <div>
      <span className={labelCls}>{label}</span>
      <div className="flex flex-wrap items-center gap-3">
        {value ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={value} alt="" className="h-20 w-32 rounded-lg border border-slate-200 bg-slate-50 object-cover" />
        ) : <div className="flex h-20 w-32 items-center justify-center rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400">None</div>}
        <button type="button" onClick={onPick} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">{value ? 'Replace' : 'Choose image'}</button>
        {value && <button type="button" onClick={onClear} className="text-xs font-bold text-red-600">Remove</button>}
      </div>
      {hint && <p className="mt-1 text-[11px] text-slate-500">{hint}</p>}
    </div>
  );
}
