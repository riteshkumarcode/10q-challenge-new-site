'use client';

import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import type { BlogCalloutType, BlogEditorial } from '@/lib/content/types';

// Editorial fields of a blog article: key takeaways, author / reviewer profile, dates and
// callouts. Nothing here is generated: the public page shows only what an administrator enters
// (empty fields fall back to the 10Q Challenge Editorial Team and the real publication date).
// Server-side validation: lib/content/blog-editorial.ts.

export interface EditorialForm {
  keyTakeaways: string[];
  author: { name: string; designation: string; bio: string; image: string };
  reviewer: { name: string; designation: string; image: string };
  publishedAtOverride: string;
  contentUpdatedAt: string;
  callouts: Array<{ type: BlogCalloutType | ''; title: string; text: string; afterHeadingId: string }>;
}

export const emptyEditorial = (): EditorialForm => ({
  keyTakeaways: [],
  author: { name: '', designation: '', bio: '', image: '' },
  reviewer: { name: '', designation: '', image: '' },
  publishedAtOverride: '',
  contentUpdatedAt: '',
  callouts: [],
});

export function editorialFromRecord(e?: BlogEditorial | null): EditorialForm {
  const f = emptyEditorial();
  if (!e) return f;
  return {
    keyTakeaways: [...(e.keyTakeaways || [])],
    author: { name: e.author?.name || '', designation: e.author?.designation || '', bio: e.author?.bio || '', image: e.author?.image || '' },
    reviewer: { name: e.reviewer?.name || '', designation: e.reviewer?.designation || '', image: e.reviewer?.image || '' },
    publishedAtOverride: e.publishedAtOverride ? e.publishedAtOverride.slice(0, 10) : '',
    contentUpdatedAt: e.contentUpdatedAt ? e.contentUpdatedAt.slice(0, 10) : '',
    callouts: (e.callouts || []).map((c) => ({ type: c.type, title: c.title || '', text: c.text, afterHeadingId: c.afterHeadingId })),
  };
}

/** Payload for the API; null when nothing was entered (the record then keeps no editorial data). */
export function editorialToPayload(f: EditorialForm): Record<string, unknown> | null {
  const t = (s: string) => s.trim();
  const out: Record<string, unknown> = {};
  const takeaways = f.keyTakeaways.map(t).filter(Boolean);
  if (takeaways.length) out.keyTakeaways = takeaways;
  if (Object.values(f.author).some((v) => t(v))) out.author = { name: t(f.author.name), designation: t(f.author.designation), bio: t(f.author.bio), image: t(f.author.image) };
  if (Object.values(f.reviewer).some((v) => t(v))) out.reviewer = { name: t(f.reviewer.name), designation: t(f.reviewer.designation), image: t(f.reviewer.image) };
  if (t(f.publishedAtOverride)) out.publishedAtOverride = t(f.publishedAtOverride);
  if (t(f.contentUpdatedAt)) out.contentUpdatedAt = t(f.contentUpdatedAt);
  const callouts = f.callouts.filter((c) => t(c.text) || t(c.title) || c.afterHeadingId);
  if (callouts.length) out.callouts = callouts.map((c) => ({ type: c.type, title: t(c.title), text: t(c.text), afterHeadingId: c.afterHeadingId }));
  return Object.keys(out).length ? out : null;
}

const CALLOUT_OPTIONS: Array<{ value: BlogCalloutType; label: string }> = [
  { value: 'info', label: 'Important' },
  { value: 'warning', label: 'Warning' },
  { value: 'tip', label: 'Tip' },
  { value: 'exam-update', label: 'Exam update' },
  { value: 'highlight', label: 'Highlight' },
];

const input = 'w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-amber-400';
const labelCls = 'block text-xs font-bold text-slate-300 mb-1';
const box = 'bg-slate-950/60 border border-slate-800/80 p-4 rounded-2xl space-y-3';
const smallBtn = 'p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 disabled:opacity-30';

function ImageField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const upload = async (file: File) => {
    setBusy(true); setMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiClient('/api/upload', { method: 'POST', body: fd });
      const json = await res.json();
      if (!res.ok || !json.success || !json.url) throw new Error(json.error || 'Upload failed.');
      onChange(json.url);
    } catch (e: any) {
      setMsg(e?.message || 'Upload failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <span className={labelCls}>{label}</span>
      <div className="flex items-center gap-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {value && <img src={value} alt="" className="w-9 h-9 rounded-full object-cover border border-slate-700" />}
        <input type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder="/uploads/… or https://…" className={input} />
        <label className="shrink-0 cursor-pointer px-3 py-2 rounded-xl text-xs font-bold border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300">
          {busy ? 'Uploading…' : 'Upload'}
          <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
        </label>
        {value && <button type="button" onClick={() => onChange('')} className="shrink-0 text-[11px] font-bold text-slate-400 hover:text-rose-400">Remove</button>}
      </div>
      {msg && <p className="mt-1 text-[11px] text-rose-400">{msg}</p>}
    </div>
  );
}

function move<T>(list: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export default function BlogEditorialPanel({
  value, onChange, sections,
}: {
  value: EditorialForm;
  onChange: (v: EditorialForm) => void;
  /** H2 sections of the current content (ids as rendered on the public page). */
  sections: Array<{ id: string; text: string }> | null;
}) {
  const set = (patch: Partial<EditorialForm>) => onChange({ ...value, ...patch });

  return (
    <div className="space-y-5">
      <p className="text-[11px] text-slate-500">
        Everything on this tab is optional and shown on the article page exactly as entered. Leave the author empty to credit the
        10Q Challenge Editorial Team. Do not enter credentials, qualifications or dates that are not verified.
      </p>

      {/* Key takeaways */}
      <section className={box} aria-labelledby="ed-kt">
        <div className="flex items-center justify-between">
          <h4 id="ed-kt" className="text-sm font-bold text-slate-200">Key takeaways</h4>
          <button type="button" disabled={value.keyTakeaways.length >= 10} onClick={() => set({ keyTakeaways: [...value.keyTakeaways, ''] })} className="flex items-center gap-1 text-[11px] font-bold text-amber-400 hover:text-amber-300 disabled:opacity-40">
            <Plus className="w-3.5 h-3.5" /> Add takeaway
          </button>
        </div>
        {value.keyTakeaways.length === 0 && <p className="text-[11px] text-slate-500">No key takeaways: the section is hidden on the article page.</p>}
        {value.keyTakeaways.map((t, i) => (
          <div key={i} className="flex items-start gap-2">
            <span className="mt-2 text-[11px] font-bold text-slate-500 w-4">{i + 1}.</span>
            <textarea rows={2} value={t} aria-label={`Key takeaway ${i + 1}`} onChange={(e) => set({ keyTakeaways: value.keyTakeaways.map((x, k) => (k === i ? e.target.value : x)) })} className={input} />
            <div className="flex flex-col">
              <button type="button" className={smallBtn} aria-label="Move up" disabled={i === 0} onClick={() => set({ keyTakeaways: move(value.keyTakeaways, i, -1) })}><ArrowUp className="w-3.5 h-3.5" /></button>
              <button type="button" className={smallBtn} aria-label="Move down" disabled={i === value.keyTakeaways.length - 1} onClick={() => set({ keyTakeaways: move(value.keyTakeaways, i, 1) })}><ArrowDown className="w-3.5 h-3.5" /></button>
            </div>
            <button type="button" className={smallBtn} aria-label="Remove takeaway" onClick={() => set({ keyTakeaways: value.keyTakeaways.filter((_, k) => k !== i) })}><Trash2 className="w-3.5 h-3.5" /></button>
          </div>
        ))}
      </section>

      {/* Author & reviewer */}
      <section className={box} aria-labelledby="ed-author">
        <h4 id="ed-author" className="text-sm font-bold text-slate-200">Author profile</h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={labelCls} htmlFor="ed-author-name">Author name</label>
            <input id="ed-author-name" type="text" value={value.author.name} onChange={(e) => set({ author: { ...value.author, name: e.target.value } })} placeholder="Empty = 10Q Challenge Editorial Team" className={input} />
          </div>
          <div>
            <label className={labelCls} htmlFor="ed-author-role">Designation</label>
            <input id="ed-author-role" type="text" value={value.author.designation} onChange={(e) => set({ author: { ...value.author, designation: e.target.value } })} placeholder="e.g. Physics Faculty" className={input} />
          </div>
        </div>
        <div>
          <label className={labelCls} htmlFor="ed-author-bio">Short bio</label>
          <textarea id="ed-author-bio" rows={3} value={value.author.bio} onChange={(e) => set({ author: { ...value.author, bio: e.target.value } })} className={input} />
        </div>
        <ImageField label="Author image" value={value.author.image} onChange={(v) => set({ author: { ...value.author, image: v } })} />

        <h4 className="pt-2 text-sm font-bold text-slate-200">Reviewer / editor (optional)</h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={labelCls} htmlFor="ed-rev-name">Reviewer name</label>
            <input id="ed-rev-name" type="text" value={value.reviewer.name} onChange={(e) => set({ reviewer: { ...value.reviewer, name: e.target.value } })} className={input} />
          </div>
          <div>
            <label className={labelCls} htmlFor="ed-rev-role">Reviewer designation</label>
            <input id="ed-rev-role" type="text" value={value.reviewer.designation} onChange={(e) => set({ reviewer: { ...value.reviewer, designation: e.target.value } })} className={input} />
          </div>
        </div>
        <ImageField label="Reviewer image" value={value.reviewer.image} onChange={(v) => set({ reviewer: { ...value.reviewer, image: v } })} />
      </section>

      {/* Dates */}
      <section className={box} aria-labelledby="ed-dates">
        <h4 id="ed-dates" className="text-sm font-bold text-slate-200">Dates</h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={labelCls} htmlFor="ed-pub">Published date override</label>
            <input id="ed-pub" type="date" value={value.publishedAtOverride} onChange={(e) => set({ publishedAtOverride: e.target.value })} className={input} />
            <p className="mt-1 text-[10px] text-slate-500">Empty = the article&apos;s actual publication date.</p>
          </div>
          <div>
            <label className={labelCls} htmlFor="ed-upd">Content last updated</label>
            <input id="ed-upd" type="date" value={value.contentUpdatedAt} onChange={(e) => set({ contentUpdatedAt: e.target.value })} className={input} />
            <p className="mt-1 text-[10px] text-slate-500">Set only after a real content update. Shows &quot;Updated&quot; on the page.</p>
          </div>
        </div>
      </section>

      {/* Callouts */}
      <section className={box} aria-labelledby="ed-callouts">
        <div className="flex items-center justify-between">
          <h4 id="ed-callouts" className="text-sm font-bold text-slate-200">Callouts</h4>
          <button type="button" disabled={value.callouts.length >= 12 || !sections?.length} onClick={() => set({ callouts: [...value.callouts, { type: 'info', title: '', text: '', afterHeadingId: sections?.[0]?.id || '' }] })} className="flex items-center gap-1 text-[11px] font-bold text-amber-400 hover:text-amber-300 disabled:opacity-40">
            <Plus className="w-3.5 h-3.5" /> Add callout
          </button>
        </div>
        <p className="text-[11px] text-slate-500">A callout is shown at the end of the section you choose. {sections && !sections.length ? 'The content has no H2 sections yet.' : ''}{sections === null ? 'Loading sections…' : ''}</p>
        {value.callouts.map((c, i) => {
          const missing = !!c.afterHeadingId && !!sections && !sections.some((s) => s.id === c.afterHeadingId);
          return (
            <div key={i} className="border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="grid grid-cols-1 md:grid-cols-[140px_1fr_auto] gap-2 items-end">
                <div>
                  <label className={labelCls} htmlFor={`ed-c-type-${i}`}>Type</label>
                  <select id={`ed-c-type-${i}`} value={c.type} onChange={(e) => set({ callouts: value.callouts.map((x, k) => (k === i ? { ...x, type: e.target.value as BlogCalloutType } : x)) })} className={input}>
                    {CALLOUT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor={`ed-c-after-${i}`}>Show after section</label>
                  <select id={`ed-c-after-${i}`} value={c.afterHeadingId} onChange={(e) => set({ callouts: value.callouts.map((x, k) => (k === i ? { ...x, afterHeadingId: e.target.value } : x)) })} className={input}>
                    {missing && <option value={c.afterHeadingId}>(section no longer exists)</option>}
                    {(sections || []).map((s) => <option key={s.id} value={s.id}>{s.text}</option>)}
                  </select>
                </div>
                <div className="flex">
                  <button type="button" className={smallBtn} aria-label="Move callout up" disabled={i === 0} onClick={() => set({ callouts: move(value.callouts, i, -1) })}><ArrowUp className="w-3.5 h-3.5" /></button>
                  <button type="button" className={smallBtn} aria-label="Move callout down" disabled={i === value.callouts.length - 1} onClick={() => set({ callouts: move(value.callouts, i, 1) })}><ArrowDown className="w-3.5 h-3.5" /></button>
                  <button type="button" className={smallBtn} aria-label="Remove callout" onClick={() => set({ callouts: value.callouts.filter((_, k) => k !== i) })}><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              </div>
              {missing && <p className="text-[11px] text-rose-400">The chosen section is no longer in the content; the callout is not shown until you choose another.</p>}
              <input type="text" aria-label={`Callout ${i + 1} title`} value={c.title} onChange={(e) => set({ callouts: value.callouts.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)) })} placeholder="Title (optional)" className={input} />
              <textarea rows={3} aria-label={`Callout ${i + 1} text`} value={c.text} onChange={(e) => set({ callouts: value.callouts.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)) })} placeholder="Callout text (plain text; blank line = new paragraph)" className={input} />
            </div>
          );
        })}
      </section>
    </div>
  );
}
