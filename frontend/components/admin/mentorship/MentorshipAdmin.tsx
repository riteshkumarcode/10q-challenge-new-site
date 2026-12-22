'use client';

// Admin > Mentorship Programs: program list (order, visibility, enrolments) and the /mentorship
// listing page content.
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, ExternalLink, Loader2, Pencil, Plus, Save, Star } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import RichEditor from '@/components/editor/RichEditor';
import MediaLibraryDialog from '@/components/editor/MediaLibraryDialog';
import { Field, FaqList, ImageField, TitledList, input, labelCls, move } from './fields';

type Row = { id: number; name: string; slug: string; visibility: string; enrollmentStatus: string; fee: number; seats: number | null; featured: boolean; enrolments: { free: number; paid: number }; examSlugs: string[] };

const VIS: Record<string, string> = { PUBLISHED: 'bg-emerald-100 text-emerald-800', DRAFT: 'bg-amber-100 text-amber-800', HIDDEN: 'bg-slate-200 text-slate-700' };
const ENR: Record<string, string> = { OPEN: 'Open', WAITLIST: 'Waitlist', CLOSED: 'Closed', COMING_SOON: 'Coming soon' };

export default function MentorshipAdmin() {
  const [tab, setTab] = useState<'programs' | 'page'>('programs');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [testimonials, setTestimonials] = useState<Array<{ id: number; studentName: string; title: string; exam: string; shown: boolean }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<any | null>(null);
  const [pageMsg, setPageMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [imageFor, setImageFor] = useState<null | 'hero' | 'og'>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiClient('/api/admin/mentorship-programs');
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      setRows(j.programs);
      setTestimonials(j.choices.testimonials);
      const r2 = await apiClient('/api/admin/mentorship-page');
      const j2 = await r2.json();
      if (r2.ok && j2.success) setPage(j2.doc);
    } catch (e: any) {
      setError(e.message || 'Could not load mentorship programs.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const reorder = async (next: Row[]) => {
    setRows(next);
    const res = await apiClient('/api/admin/mentorship-programs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order: next.map((r) => r.id) }) });
    if (!res.ok) { setError('The order could not be saved.'); load(); }
  };

  const savePage = async () => {
    setBusy(true);
    setPageMsg(null);
    try {
      const res = await apiClient('/api/admin/mentorship-page', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc: page }) });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      setPage(j.doc);
      setPageMsg({ tone: 'ok', text: j.issues?.length ? `Saved. ${j.issues.map((x: any) => `${x.field}: ${x.message}`).join(' ')}` : 'Saved. The /mentorship page is updated.' });
    } catch (e: any) {
      setPageMsg({ tone: 'error', text: e.message || 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-black text-slate-900">Mentorship Programs</h1>
          <p className="text-sm text-slate-500">Programs shown on <a href="/mentorship" target="_blank" rel="noopener noreferrer" className="font-bold text-purple-800 hover:underline">/mentorship</a>. Enrolments: free programs enrol directly; paid ones through checkout.</p>
        </div>
        <Link href="/admin/mentorship/new" className="inline-flex items-center gap-1.5 rounded-xl bg-purple-800 px-4 py-2 text-sm font-bold text-white hover:bg-purple-900"><Plus className="h-4 w-4" />New program</Link>
      </div>

      <div className="flex gap-1 rounded-xl border border-slate-200 bg-white p-1" role="tablist">
        {([['programs', 'Programs'], ['page', 'Listing page content']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-lg px-4 py-2 text-sm font-bold ${tab === id ? 'bg-[#21164d] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{label}</button>
        ))}
      </div>
      {error && <p className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700">{error}</p>}

      {tab === 'programs' && (
        rows === null ? <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p> :
        rows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
            <p className="font-bold text-slate-800">No mentorship programs yet</p>
            <p className="mt-1 text-sm text-slate-500">Until a program is published, /mentorship lists courses that include mentorship.</p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-bold uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-3">Order</th><th className="px-4 py-3">Program</th><th className="px-4 py-3">Visibility</th><th className="px-4 py-3">Enrolment</th><th className="px-4 py-3">Fee</th><th className="px-4 py-3">Enrolled</th><th className="px-4 py-3 text-right">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r, i) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3">
                      <div className="flex gap-1">
                        <button type="button" disabled={i === 0} onClick={() => reorder(move(rows, i, -1))} aria-label={`Move ${r.name} up`} className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                        <button type="button" disabled={i === rows.length - 1} onClick={() => reorder(move(rows, i, 1))} aria-label={`Move ${r.name} down`} className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-bold text-slate-900">{r.featured && <Star className="mr-1 inline h-3.5 w-3.5 fill-amber-400 text-amber-500" aria-label="Featured" />}{r.name}</p>
                      <p className="font-mono text-xs text-slate-400">/mentorship/{r.slug}</p>
                    </td>
                    <td className="px-4 py-3"><span className={`rounded-full px-2 py-0.5 text-[11px] font-black ${VIS[r.visibility] || ''}`}>{r.visibility === 'PUBLISHED' ? 'Published' : r.visibility === 'HIDDEN' ? 'Hidden' : 'Draft'}</span></td>
                    <td className="px-4 py-3 text-slate-700">{ENR[r.enrollmentStatus] || r.enrollmentStatus}</td>
                    <td className="px-4 py-3 text-slate-700">{r.fee > 0 ? `₹${r.fee.toLocaleString('en-IN')}` : 'Free'}</td>
                    <td className="px-4 py-3 text-slate-700">{r.enrolments.free + r.enrolments.paid}{r.seats ? ` / ${r.seats}` : ''}</td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1">
                        {r.visibility === 'PUBLISHED' && <a href={`/mentorship/${r.slug}`} target="_blank" rel="noopener noreferrer" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label={`View ${r.name}`}><ExternalLink className="h-4 w-4" /></a>}
                        <Link href={`/admin/mentorship/${r.id}`} className="rounded-lg p-1.5 text-purple-700 hover:bg-purple-50" aria-label={`Edit ${r.name}`}><Pencil className="h-4 w-4" /></Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {tab === 'page' && page && (
        <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5">
          {pageMsg && <p role="status" className={`rounded-xl px-4 py-3 text-sm font-semibold ${pageMsg.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>{pageMsg.text}</p>}
          <h2 className="text-sm font-extrabold text-slate-900">Hero</h2>
          <div className="grid gap-4 sm:grid-cols-[200px_1fr]">
            <Field label="Eyebrow"><input className={input} value={page.hero.eyebrow} maxLength={40} onChange={(e) => setPage({ ...page, hero: { ...page.hero, eyebrow: e.target.value } })} /></Field>
            <Field label="Headline"><input className={input} value={page.hero.headline} maxLength={160} onChange={(e) => setPage({ ...page, hero: { ...page.hero, headline: e.target.value } })} /></Field>
          </div>
          <Field label="Description"><textarea className={`${input} min-h-[70px]`} value={page.hero.description} maxLength={500} onChange={(e) => setPage({ ...page, hero: { ...page.hero, description: e.target.value } })} /></Field>
          <ImageField label="Hero image (optional)" value={page.hero.image} onPick={() => setImageFor('hero')} onClear={() => setPage({ ...page, hero: { ...page.hero, image: '', imageAlt: '' } })} />
          {page.hero.image && <Field label="Hero image alt text"><input className={input} value={page.hero.imageAlt} maxLength={200} onChange={(e) => setPage({ ...page, hero: { ...page.hero, imageAlt: e.target.value } })} /></Field>}
          <Field label="Introduction"><RichEditor compact label="Mentorship introduction" value={page.introHtml} onChange={(html) => setPage({ ...page, introHtml: html })} minHeight={140} /></Field>
          <div><span className={labelCls}>Benefits of mentorship</span><TitledList value={page.benefits} onChange={(v) => setPage({ ...page, benefits: v })} prefix="b" /></div>
          <div>
            <span className={labelCls}>Testimonials on the listing page</span>
            <div className="flex flex-col gap-1.5">
              {testimonials.length === 0 && <p className="text-sm text-slate-500">No video testimonials yet.</p>}
              {testimonials.map((t) => {
                const on = page.testimonialIds.includes(t.id);
                return <label key={t.id} className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={on} onChange={() => setPage({ ...page, testimonialIds: on ? page.testimonialIds.filter((x: number) => x !== t.id) : [...page.testimonialIds, t.id] })} />{t.studentName} — {t.title}{!t.shown && <span className="text-xs text-slate-400"> (not approved / inactive — hidden)</span>}</label>;
              })}
            </div>
          </div>
          <div><span className={labelCls}>FAQs</span><FaqList value={page.faqs} onChange={(v) => setPage({ ...page, faqs: v })} /></div>
          <h2 className="text-sm font-extrabold text-slate-900">Final call to action</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Headline"><input className={input} value={page.cta.headline} maxLength={120} onChange={(e) => setPage({ ...page, cta: { ...page.cta, headline: e.target.value } })} /></Field>
            <Field label="Text"><input className={input} value={page.cta.text} maxLength={300} onChange={(e) => setPage({ ...page, cta: { ...page.cta, text: e.target.value } })} /></Field>
            <Field label="Button label"><input className={input} value={page.cta.label} maxLength={40} onChange={(e) => setPage({ ...page, cta: { ...page.cta, label: e.target.value } })} /></Field>
            <Field label="Button link"><input className={input} value={page.cta.href} maxLength={500} onChange={(e) => setPage({ ...page, cta: { ...page.cta, href: e.target.value } })} /></Field>
          </div>
          <h2 className="text-sm font-extrabold text-slate-900">SEO</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="SEO title" count={page.seo.title.length} max={60}><input className={input} value={page.seo.title} maxLength={120} onChange={(e) => setPage({ ...page, seo: { ...page.seo, title: e.target.value } })} /></Field>
            <Field label="Meta description" count={page.seo.description.length} max={160}><input className={input} value={page.seo.description} maxLength={320} onChange={(e) => setPage({ ...page, seo: { ...page.seo, description: e.target.value } })} /></Field>
          </div>
          <ImageField label="Social image" value={page.seo.ogImage} onPick={() => setImageFor('og')} onClear={() => setPage({ ...page, seo: { ...page.seo, ogImage: '' } })} />
          <button type="button" disabled={busy} onClick={savePage} className="inline-flex items-center gap-1.5 rounded-xl bg-purple-800 px-4 py-2 text-sm font-bold text-white hover:bg-purple-900 disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}Save listing page</button>
          <MediaLibraryDialog
            open={imageFor !== null}
            simple
            title="Choose image"
            onClose={() => setImageFor(null)}
            onSelect={(r) => {
              if (imageFor === 'hero') setPage({ ...page, hero: { ...page.hero, image: r.src, imageAlt: r.alt } });
              else setPage({ ...page, seo: { ...page.seo, ogImage: r.src } });
              setImageFor(null);
            }}
          />
        </div>
      )}
    </div>
  );
}
