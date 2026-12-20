'use client';
import { use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUp, ArrowDown, Plus, X } from 'lucide-react';
import { TsHeader, call, useFlash, card, inp, btnPrimary, btnGhost, Field, Loading, Notice, fmtDate, confirmAction } from '@/components/admin/ts/kit';
import { SeriesPageBlocks } from '@/components/test-series/SeriesPageBlocks';

const LABEL: Record<string, string> = { overview: 'Overview (full description + images)', features: 'Features', subjects: 'Subjects covered', syllabus: 'Syllabus', included: 'What is included', schedule: 'Test schedule', pricing: 'Pricing (live price only)', faqs: 'FAQs', testimonials: 'Testimonials' };
type Status = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict';

function Lines({ label, value, onChange, hint }: { label: string; value: string[]; onChange: (v: string[]) => void; hint?: string }) {
  return <Field label={label} hint={hint || 'One item per line'}><textarea rows={4} className={inp} value={value.join('\n')} onChange={(e) => onChange(e.target.value.split('\n'))} /></Field>;
}

export default function PageEditor({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [meta, setMeta] = useState<any>(null);
  const [c, setC] = useState<any>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [err, setErr] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const version = useRef<number>(0);
  const { node, fromResult } = useFlash();

  const load = async () => {
    const r = await call('GET', `/api/admin/ts/series/${id}/page`);
    if (!r.ok) { setErr(r.error); return; }
    setMeta(r.data); setC((r.data as any).draft); version.current = (r.data as any).version; setStatus('idle');
  };
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Autosave the draft 2s after the last change (never touches the public page).
  useEffect(() => {
    if (status !== 'dirty') return;
    const t = setTimeout(async () => {
      setStatus('saving');
      const r = await call('PUT', `/api/admin/ts/series/${id}/page`, { content: c, expectedVersion: version.current, autosave: true });
      if (r.ok) { version.current = (r.data as any).version; setStatus('saved'); }
      else setStatus(r.status === 409 ? 'conflict' : 'error');
    }, 2000);
    return () => clearTimeout(t);
  }, [c, status, id]);
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (status === 'dirty' || status === 'saving') { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [status]);

  if (err) return <div className="space-y-4"><TsHeader title="Detail Page Editor" /><Notice kind="error">{err}</Notice></div>;
  if (!c) return <Loading />;
  const set = (k: string, v: unknown) => { setC({ ...c, [k]: v }); setStatus('dirty'); };
  const saveRevision = async () => {
    const r = await call('PUT', `/api/admin/ts/series/${id}/page`, { content: c, expectedVersion: version.current });
    if (fromResult(r, 'Draft saved as a revision.')) await load();
  };
  const action = async (a: string, extra: any = {}) => {
    if (status === 'dirty' || status === 'saving') { fromResult({ ok: false, error: 'Wait for the draft to finish saving.', status: 0 }, ''); return; }
    if (a === 'publish' && !confirmAction('Publish this draft to the public page? SEO fields you filled in replace the current title/description; empty fields keep the current ones.')) return;
    if (a === 'unpublish' && !confirmAction('Take the edited page offline? The public page returns to its previous default rendering.')) return;
    const r = await call('POST', `/api/admin/ts/series/${id}/page`, { action: a, expectedVersion: version.current, ...extra });
    if (fromResult(r, a === 'publish' ? 'Published. The public page now shows this content.' : a === 'unpublish' ? 'Unpublished.' : `Revision ${extra.rev} restored into the draft (not published).`)) await load();
  };
  const order: string[] = c.sectionOrder;
  const moveBlock = (i: number, d: number) => { const o = [...order]; const j = i + d; if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; set('sectionOrder', o); };
  const statusText: Record<Status, string> = { idle: 'All changes saved', dirty: 'Unsaved changes…', saving: 'Saving draft…', saved: 'Draft saved', error: 'Draft could not be saved. Retrying on next change.', conflict: 'Someone else changed this page. Reload before editing.' };

  return (
    <div className="space-y-4">
      <TsHeader title={`Detail page: ${meta.seriesTitle}`} subtitle="Drafts autosave and never change the public page. Publishing replaces only what you filled in; empty SEO fields keep the current values."
        actions={<>
          <Link href="/admin/test-series/pages" className={btnGhost}>All pages</Link>
          {meta.slug && <a className={btnGhost} href={`/test-series/${meta.slug}`} target="_blank" rel="noreferrer">View public page</a>}
          <button type="button" className={btnGhost} onClick={saveRevision}>Save revision</button>
          {meta.published && <button type="button" className={btnGhost} onClick={() => action('unpublish')}>Unpublish</button>}
          <button type="button" className={btnPrimary} onClick={() => action('publish')}>Publish</button>
        </>} />
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span role="status" className={`rounded-full px-2.5 py-1 font-bold ${status === 'error' || status === 'conflict' ? 'bg-red-50 text-red-700' : status === 'dirty' || status === 'saving' ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'}`}>{statusText[status]}</span>
        <span className="text-slate-600">{meta.published ? `Published ${fmtDate(meta.publishedAt)} by ${meta.publishedBy}` : 'Not published: the public page uses the default rendering.'}</span>
        {status === 'conflict' && <button type="button" className={btnGhost} onClick={load}>Reload</button>}
        <label className="ml-auto flex items-center gap-1.5"><input type="checkbox" className="accent-[#1455C0]" checked={showPreview} onChange={(e) => setShowPreview(e.target.checked)} />Show preview</label>
      </div>
      {node}
      <div className={`grid grid-cols-1 gap-4 ${showPreview ? '2xl:grid-cols-2' : ''}`}>
        <div className="space-y-4">
          <div className={`${card} space-y-3`}>
            <h2 className="text-sm font-black text-[#172B4D]">Hero</h2>
            <Field label="Title"><input className={inp} maxLength={200} value={c.title} onChange={(e) => set('title', e.target.value)} /></Field>
            <Field label="Short description" hint="Shown under the title"><textarea rows={2} maxLength={400} className={inp} value={c.shortDescription} onChange={(e) => set('shortDescription', e.target.value)} /></Field>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Field label="Exam label"><input className={inp} maxLength={80} value={c.examName} onChange={(e) => set('examName', e.target.value)} /></Field>
              <Field label="Pattern year"><input className={inp} maxLength={20} value={c.patternYear} onChange={(e) => set('patternYear', e.target.value)} /></Field>
              <Field label="Original price (display, optional)" hint="Shown struck through only when above the live price"><input type="number" min={0} className={inp} value={c.originalPrice ?? ''} onChange={(e) => set('originalPrice', e.target.value === '' ? null : Number(e.target.value))} /></Field>
            </div>
            <Field label="Banner image" hint="Site path (/uploads/…) or https URL"><input className={inp} value={c.bannerImage} onChange={(e) => set('bannerImage', e.target.value)} /></Field>
            <Notice kind="info">The price students pay is always the live selling price from Sales &amp; Entitlements. Text here never changes it.</Notice>
          </div>
          <div className={`${card} space-y-3`}>
            <h2 className="text-sm font-black text-[#172B4D]">Content</h2>
            <Field label="Full description (overview)" hint="Blank line = new paragraph"><textarea rows={6} className={inp} value={c.fullDescription} onChange={(e) => set('fullDescription', e.target.value)} /></Field>
            <Lines label="Features" value={c.features} onChange={(v) => set('features', v)} />
            <Lines label="Subjects covered" value={c.subjectsCovered} onChange={(v) => set('subjectsCovered', v)} />
            <Field label="Syllabus"><textarea rows={5} className={inp} value={c.syllabus} onChange={(e) => set('syllabus', e.target.value)} /></Field>
            <Lines label="What is included" value={c.included} onChange={(v) => set('included', v)} />
            <Lines label="Images" value={c.images} onChange={(v) => set('images', v)} hint="One site path or https URL per line (max 12)" />
            <div className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600">Test schedule</span>
              {c.schedule.map((s: any, i: number) => (
                <div key={i} className="grid grid-cols-[1fr_160px_auto] gap-2">
                  <input aria-label="Schedule item" className={inp} value={s.label} onChange={(e) => set('schedule', c.schedule.map((x: any, j: number) => (j === i ? { ...x, label: e.target.value } : x)))} />
                  <input aria-label="Date" className={inp} placeholder="e.g. 12 Jan 2027" value={s.date} onChange={(e) => set('schedule', c.schedule.map((x: any, j: number) => (j === i ? { ...x, date: e.target.value } : x)))} />
                  <button type="button" aria-label="Remove" onClick={() => set('schedule', c.schedule.filter((_: any, j: number) => j !== i))} className="px-1 text-red-600"><X className="h-4 w-4" /></button>
                </div>
              ))}
              <button type="button" className="mt-1 block text-xs font-bold text-[#1455C0]" onClick={() => set('schedule', [...c.schedule, { label: '', date: '' }])}>+ Add schedule item</button>
            </div>
            <div className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600">FAQs</span>
              {c.faqs.map((f: any, i: number) => (
                <div key={i} className="space-y-1 rounded-lg border border-slate-200 p-2">
                  <div className="flex gap-2"><input aria-label="Question" className={inp} placeholder="Question" value={f.q} onChange={(e) => set('faqs', c.faqs.map((x: any, j: number) => (j === i ? { ...x, q: e.target.value } : x)))} /><button type="button" aria-label="Remove FAQ" onClick={() => set('faqs', c.faqs.filter((_: any, j: number) => j !== i))} className="px-1 text-red-600"><X className="h-4 w-4" /></button></div>
                  <textarea aria-label="Answer" rows={2} className={inp} placeholder="Answer" value={f.a} onChange={(e) => set('faqs', c.faqs.map((x: any, j: number) => (j === i ? { ...x, a: e.target.value } : x)))} />
                </div>
              ))}
              <button type="button" className="mt-1 block text-xs font-bold text-[#1455C0]" onClick={() => set('faqs', [...c.faqs, { q: '', a: '' }])}>+ Add FAQ</button>
            </div>
            <div className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600">Testimonials</span>
              {c.testimonials.map((t: any, i: number) => (
                <div key={i} className="space-y-1 rounded-lg border border-slate-200 p-2">
                  <div className="flex gap-2"><input aria-label="Name" className={inp} placeholder="Student name" value={t.name} onChange={(e) => set('testimonials', c.testimonials.map((x: any, j: number) => (j === i ? { ...x, name: e.target.value } : x)))} /><button type="button" aria-label="Remove testimonial" onClick={() => set('testimonials', c.testimonials.filter((_: any, j: number) => j !== i))} className="px-1 text-red-600"><X className="h-4 w-4" /></button></div>
                  <textarea aria-label="Testimonial" rows={2} className={inp} value={t.text} onChange={(e) => set('testimonials', c.testimonials.map((x: any, j: number) => (j === i ? { ...x, text: e.target.value } : x)))} />
                </div>
              ))}
              <button type="button" className="mt-1 block text-xs font-bold text-[#1455C0]" onClick={() => set('testimonials', [...c.testimonials, { name: '', text: '' }])}>+ Add testimonial</button>
              <p className="text-[11px] text-slate-500">Only publish testimonials you have permission to use.</p>
            </div>
          </div>
          <div className={`${card} space-y-2`}>
            <h2 className="text-sm font-black text-[#172B4D]">Section order</h2>
            <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {order.map((k, i) => (
                <li key={k} className="flex items-center justify-between px-3 py-2 text-sm"><span>{i + 1}. {LABEL[k] || k}</span>
                  <span className="flex gap-1"><button type="button" aria-label={`Move ${k} up`} disabled={i === 0} onClick={() => moveBlock(i, -1)} className="p-1 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button><button type="button" aria-label={`Move ${k} down`} disabled={i === order.length - 1} onClick={() => moveBlock(i, 1)} className="p-1 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button></span>
                </li>
              ))}
            </ol>
          </div>
          <div className={`${card} space-y-3`}>
            <h2 className="text-sm font-black text-[#172B4D]">SEO (optional)</h2>
            <p className="text-xs text-slate-600">Leave empty to keep the current title, description and canonical URL.</p>
            <Field label={`SEO title (${c.seo.title.length}/70)`}><input className={inp} maxLength={70} value={c.seo.title} onChange={(e) => set('seo', { ...c.seo, title: e.target.value })} /></Field>
            <Field label={`Meta description (${c.seo.description.length}/170)`}><textarea rows={2} maxLength={170} className={inp} value={c.seo.description} onChange={(e) => set('seo', { ...c.seo, description: e.target.value })} /></Field>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="Canonical URL"><input className={inp} value={c.seo.canonical} onChange={(e) => set('seo', { ...c.seo, canonical: e.target.value })} /></Field>
              <Field label="Social image"><input className={inp} value={c.seo.ogImage} onChange={(e) => set('seo', { ...c.seo, ogImage: e.target.value })} /></Field>
            </div>
          </div>
          <div className={`${card} space-y-2`}>
            <h2 className="text-sm font-black text-[#172B4D]">Revisions</h2>
            {meta.revisions.length === 0 ? <p className="text-xs text-slate-500">No revisions yet. Use “Save revision” or publish to record one.</p> : (
              <ul className="divide-y divide-slate-100 text-xs">{meta.revisions.map((r: any) => (
                <li key={r.rev} className="flex items-center justify-between py-1.5"><span><strong>#{r.rev}</strong> {r.kind} · {fmtDate(r.at)} · {r.by}</span><button type="button" className={btnGhost} onClick={() => confirmAction(`Restore revision ${r.rev} into the draft? The current draft is replaced (it stays in history if saved).`) && action('restore', { rev: r.rev })}>Restore to draft</button></li>
              ))}</ul>
            )}
          </div>
        </div>
        {showPreview && (
          <div className="space-y-2 2xl:sticky 2xl:top-4 2xl:self-start">
            <div className="text-[11px] font-black uppercase tracking-wider text-slate-500">Preview (draft)</div>
            <div className="max-h-[80vh] overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-6 rounded-3xl bg-gradient-to-b from-[#2b1f63] to-[#1c1340] p-6 text-white">
                <span className="inline-block rounded-full bg-amber-400 px-3 py-1 text-[10px] font-black uppercase text-slate-950">{c.examName ? `${c.examName} CBT Test Series` : 'CBT Test Series'}{c.patternYear ? ` · ${c.patternYear}` : ''}</span>
                <h3 className="mt-3 text-2xl font-black">{c.title || 'Untitled'}</h3>
                {c.shortDescription && <p className="mt-2 text-sm text-slate-200">{c.shortDescription}</p>}
              </div>
              <SeriesPageBlocks c={c} headingLevel="h3" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
