'use client';

// Exam Master > Website Content: the exam landing page editor (draft -> preview -> publish).
// Only presentation content is edited here; the exam record and the CBT exam configuration are
// managed elsewhere and can never be changed from this screen.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDown, ArrowUp, ArrowLeft, Eye, EyeOff, ExternalLink, History, ImagePlus, Monitor, Plus, Save, Send, Smartphone, Trash2, Loader2, Info,
} from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import RichEditor from '@/components/editor/RichEditor';
import MediaLibraryDialog from '@/components/editor/MediaLibraryDialog';

// ---- types (mirror lib/site/exam-pages.ts)
type Cta = { label: string; href: string };
type Doc = {
  hero: { targetYear: string; headline: string; description: string; image: string; imageAlt: string; primaryCta: Cta; secondaryCta: Cta };
  introHtml: string;
  benefits: Array<{ id: string; icon: string; title: string; text: string; active: boolean }>;
  resources: Array<{ id: string; title: string; bodyHtml: string; active: boolean }>;
  custom: Array<{ id: string; title: string; bodyHtml: string }>;
  courseIds: number[] | null;
  testSeriesIds: number[] | null;
  blogIds: number[];
  faqs: Array<{ id: string; question: string; answer: string; active: boolean }>;
  cta: { headline: string; text: string; label: string; href: string };
  layout: Array<{ key: string; active: boolean }>;
  seo: { title: string; description: string; canonical: string; ogImage: string };
};
type Issue = { field: string; message: string };
interface PageView { status: 'PUBLISHED' | 'UNPUBLISHED'; draft: Doc; hasPublished: boolean; draftUpdatedAt: string | null; draftUpdatedBy: string | null; publishedAt: string | null; publishedBy: string | null; revisions: Array<{ id: number; at: string; by: string; action: string }> }
interface Load {
  exam: { id: number; slug: string; name: string };
  page: PageView;
  defaults: Doc;
  sectionLabels: Record<string, string>;
  icons: string[];
  choices: {
    courses: Array<{ id: number; title: string; exam: string | null }>;
    testSeries: Array<{ id: number; title: string; examTag: string | null }>;
    blogs: Array<{ id: number; title: string; tags: string[] }>;
    testimonials: Array<{ id: number; studentName: string; title: string; approved: boolean; shownHere: boolean }>;
  };
}

const TABS = [
  { id: 'hero', label: 'Hero' },
  { id: 'intro', label: 'Introduction' },
  { id: 'benefits', label: 'Benefit cards' },
  { id: 'resources', label: 'Practice & resources' },
  { id: 'products', label: 'Courses & Test Series' },
  { id: 'social', label: 'Testimonials & blogs' },
  { id: 'faqs', label: 'FAQs' },
  { id: 'cta', label: 'Final CTA' },
  { id: 'custom', label: 'Custom sections' },
  { id: 'layout', label: 'Section order' },
  { id: 'seo', label: 'SEO' },
] as const;
type TabId = (typeof TABS)[number]['id'];

const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-100';
const labelCls = 'mb-1 block text-xs font-bold text-slate-700';

function Field({ label, hint, count, max, children }: { label: string; hint?: string; count?: number; max?: number; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}{max ? <span className={`ml-2 font-semibold ${count && count > max ? 'text-red-600' : 'text-slate-400'}`}>{count ?? 0}/{max}</span> : null}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

function move<T>(list: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

function RowTools({ i, n, onMove, onDelete, active, onToggle }: { i: number; n: number; onMove: (d: -1 | 1) => void; onDelete: () => void; active?: boolean; onToggle?: () => void }) {
  return (
    <div className="flex items-center gap-1">
      {onToggle && (
        <button type="button" onClick={onToggle} title={active ? 'Hide' : 'Show'} aria-label={active ? 'Hide item' : 'Show item'} className={`rounded-md p-1.5 ${active ? 'text-emerald-700 hover:bg-emerald-50' : 'text-slate-400 hover:bg-slate-100'}`}>
          {active ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
        </button>
      )}
      <button type="button" disabled={i === 0} onClick={() => onMove(-1)} aria-label="Move up" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
      <button type="button" disabled={i === n - 1} onClick={() => onMove(1)} aria-label="Move down" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
      <button type="button" onClick={onDelete} aria-label="Delete" className="rounded-md p-1.5 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
    </div>
  );
}

/** Ordered multi-select: chosen items (reorderable) + a picker of the rest. */
function OrderedPicker<T extends { id: number }>({ all, chosen, onChange, render, max }: { all: T[]; chosen: number[]; onChange: (ids: number[]) => void; render: (t: T) => string; max: number }) {
  const [pick, setPick] = useState('');
  const rest = all.filter((x) => !chosen.includes(x.id));
  return (
    <div className="space-y-2">
      <ol className="space-y-1.5">
        {chosen.map((id, i) => {
          const t = all.find((x) => x.id === id);
          return (
            <li key={id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
              <span className="min-w-0 truncate">{t ? render(t) : <span className="text-amber-700">#{id} (no longer public — hidden on the page)</span>}</span>
              <RowTools i={i} n={chosen.length} onMove={(d) => onChange(move(chosen, i, d))} onDelete={() => onChange(chosen.filter((x) => x !== id))} />
            </li>
          );
        })}
      </ol>
      {chosen.length < max && (
        <div className="flex gap-2">
          <select value={pick} onChange={(e) => setPick(e.target.value)} className={input} aria-label="Choose an item to add">
            <option value="">Choose…</option>
            {rest.map((x) => <option key={x.id} value={x.id}>{render(x)}</option>)}
          </select>
          <button type="button" disabled={!pick} onClick={() => { onChange([...chosen, Number(pick)]); setPick(''); }} className="shrink-0 rounded-lg bg-purple-800 px-3 text-sm font-bold text-white disabled:opacity-40">Add</button>
        </div>
      )}
    </div>
  );
}

export default function ExamWebsiteEditor({ examId }: { examId: number }) {
  const [data, setData] = useState<Load | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [tab, setTab] = useState<TabId>('hero');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [preview, setPreview] = useState<'off' | 'desktop' | 'mobile'>('off');
  const [imageFor, setImageFor] = useState<'hero' | 'og' | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiClient(`/api/admin/exam-pages/${examId}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
      setDoc(json.page.draft);
      setSaved(JSON.stringify(json.page.draft));
    } catch (e: any) {
      setNotice({ tone: 'error', text: e.message || 'Could not load the exam page.' });
    }
  }, [examId]);
  useEffect(() => { load(); }, [load]);

  const dirty = doc ? JSON.stringify(doc) !== saved : false;
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Live preview: post the unsaved document to the iframe (debounced).
  useEffect(() => {
    if (preview === 'off' || !doc) return;
    const t = setTimeout(() => frame.current?.contentWindow?.postMessage({ type: 'exam-page-preview', doc }, window.location.origin), 400);
    return () => clearTimeout(t);
  }, [doc, preview]);
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin === window.location.origin && ev.data?.type === 'exam-page-preview-ready' && doc) frame.current?.contentWindow?.postMessage({ type: 'exam-page-preview', doc }, window.location.origin);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [doc]);

  const set = (patch: (d: Doc) => Doc) => setDoc((d) => (d ? patch(d) : d));

  const call = async (kind: 'save' | 'publish' | 'unpublish' | 'restore', revisionId?: number) => {
    if (!doc) return;
    if (kind === 'unpublish' && !window.confirm('Unpublish? The public page returns to the built-in default content. Your draft is kept.')) return;
    if (kind === 'restore' && !window.confirm('Copy this revision into the draft? Unsaved changes will be replaced.')) return;
    setBusy(kind);
    setNotice(null);
    try {
      const res = await apiClient(`/api/admin/exam-pages/${examId}`, {
        method: kind === 'save' ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(kind === 'save' ? { doc } : kind === 'publish' ? { action: 'publish', doc } : kind === 'restore' ? { action: 'restore', revisionId } : { action: 'unpublish' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setIssues(json.issues || []);
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setData((d) => (d ? { ...d, page: json.page } : d));
      setDoc(json.page.draft);
      setSaved(JSON.stringify(json.page.draft));
      setIssues(json.issues || []);
      setNotice({ tone: 'ok', text: kind === 'save' ? (json.issues?.length ? 'Draft saved. Some values were cleared — see below.' : 'Draft saved.') : kind === 'publish' ? 'Published. The exam page is live.' : kind === 'unpublish' ? 'Unpublished. The page shows the default content.' : 'Revision copied into the draft.' });
    } catch (e: any) {
      setNotice({ tone: 'error', text: e.message || 'Something went wrong.' });
    } finally {
      setBusy(null);
    }
  };

  const labels = data?.sectionLabels || {};
  const layoutLabel = useCallback((key: string) => {
    if (key.startsWith('custom:')) return `Custom: ${doc?.custom.find((c) => `custom:${c.id}` === key)?.title || 'Untitled section'}`;
    return labels[key] || key;
  }, [doc, labels]);

  if (!data || !doc) {
    return (
      <div className="p-6">
        {notice ? <p className="rounded-lg bg-red-50 p-4 text-sm font-semibold text-red-700">{notice.text}</p> : <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>}
      </div>
    );
  }
  const { exam, page, choices } = data;
  const examLower = exam.name.toLowerCase();
  const autoCourses = choices.courses.filter((c) => (c.exam || '').toLowerCase() === examLower);
  const autoSeries = choices.testSeries.filter((t) => { const tag = (t.examTag || '').toLowerCase(); return tag && (tag.includes(examLower) || examLower.includes(tag)); });

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <Link href="/admin/exams" className="mb-2 inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-purple-800"><ArrowLeft className="h-3.5 w-3.5" />Exam Master</Link>
          <h1 className="text-2xl font-black text-slate-900">{exam.name} — Website Content</h1>
          <p className="mt-1 text-sm text-slate-500">
            <span className={`mr-2 inline-flex rounded-full px-2 py-0.5 text-[11px] font-black ${page.status === 'PUBLISHED' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}`}>{page.status === 'PUBLISHED' ? 'Published' : page.hasPublished ? 'Unpublished' : 'Not published (default content live)'}</span>
            {page.publishedAt && <>Published {new Date(page.publishedAt).toLocaleString()} by {page.publishedBy}. </>}
            {page.draftUpdatedAt && <>Draft saved {new Date(page.draftUpdatedAt).toLocaleString()}.</>}
            {dirty && <span className="ml-2 font-bold text-amber-700">Unsaved changes</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={`/exam/${exam.slug}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><ExternalLink className="h-4 w-4" />Live page</a>
          <button type="button" onClick={() => setPreview((p) => (p === 'off' ? 'desktop' : 'off'))} className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-bold ${preview !== 'off' ? 'border-purple-600 bg-purple-50 text-purple-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}><Eye className="h-4 w-4" />Preview</button>
          <button type="button" onClick={() => setShowHistory((s) => !s)} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><History className="h-4 w-4" />History</button>
          <button type="button" disabled={!!busy} onClick={() => call('save')} className="inline-flex items-center gap-1.5 rounded-xl border border-purple-700 bg-white px-3 py-2 text-sm font-bold text-purple-800 hover:bg-purple-50 disabled:opacity-50">{busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}Save draft</button>
          <button type="button" disabled={!!busy} onClick={() => call('publish')} className="inline-flex items-center gap-1.5 rounded-xl bg-purple-800 px-4 py-2 text-sm font-bold text-white hover:bg-purple-900 disabled:opacity-50">{busy === 'publish' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Publish</button>
          {page.status === 'PUBLISHED' && <button type="button" disabled={!!busy} onClick={() => call('unpublish')} className="rounded-xl border border-red-200 bg-white px-3 py-2 text-sm font-bold text-red-700 hover:bg-red-50 disabled:opacity-50">Unpublish</button>}
        </div>
      </div>

      <p className="flex items-start gap-2 rounded-xl border border-purple-100 bg-purple-50/60 p-3 text-xs text-purple-900">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        Website Content changes only what visitors read on /exam/{exam.slug}. Marking schemes, durations and question configuration used by the CBT engine are managed in Test Series &gt; Exam Patterns and are never affected by this page.
      </p>

      {notice && <p role="status" className={`rounded-xl px-4 py-3 text-sm font-semibold ${notice.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>{notice.text}</p>}
      {issues.length > 0 && (
        <ul className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {issues.map((x, i) => <li key={i}><strong>{x.field}:</strong> {x.message}</li>)}
        </ul>
      )}

      {showHistory && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-extrabold text-slate-900">Revision history</h2>
          {page.revisions.length === 0 ? <p className="text-sm text-slate-500">No revisions yet.</p> : (
            <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto text-sm">
              {page.revisions.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                  <span><strong>#{r.id} {r.action}</strong> · {new Date(r.at).toLocaleString()} · {r.by}</span>
                  <button type="button" onClick={() => call('restore', r.id)} className="text-xs font-bold text-purple-800 hover:underline">Copy to draft</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className={`grid gap-5 ${preview !== 'off' ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : ''}`}>
        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white">
          <div className="flex gap-1 overflow-x-auto border-b border-slate-200 px-3" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`-mb-px shrink-0 border-b-2 px-3 py-3 text-sm font-bold ${tab === t.id ? 'border-purple-700 text-purple-800' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{t.label}</button>
            ))}
          </div>
          <div className="space-y-5 p-5">
            {tab === 'hero' && (
              <>
                <div className="grid gap-4 sm:grid-cols-[140px_1fr]">
                  <Field label="Target year"><input className={input} value={doc.hero.targetYear} maxLength={4} placeholder="2027" onChange={(e) => set((d) => ({ ...d, hero: { ...d.hero, targetYear: e.target.value.replace(/\D/g, '') } }))} /></Field>
                  <Field label="Hero headline" hint={`Empty = “${exam.name} Preparation”.`} count={doc.hero.headline.length} max={140}><input className={input} value={doc.hero.headline} onChange={(e) => set((d) => ({ ...d, hero: { ...d.hero, headline: e.target.value } }))} /></Field>
                </div>
                <Field label="Hero description" count={doc.hero.description.length} max={400}><textarea className={`${input} min-h-[90px]`} value={doc.hero.description} onChange={(e) => set((d) => ({ ...d, hero: { ...d.hero, description: e.target.value } }))} /></Field>
                <div>
                  <span className={labelCls}>Hero image</span>
                  <div className="flex flex-wrap items-center gap-3">
                    {doc.hero.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={doc.hero.image} alt="" className="h-24 w-40 rounded-lg border border-slate-200 object-cover" />
                    ) : <div className="flex h-24 w-40 items-center justify-center rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400">Branded exam panel</div>}
                    <button type="button" onClick={() => setImageFor('hero')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><ImagePlus className="h-4 w-4" />{doc.hero.image ? 'Replace' : 'Choose image'}</button>
                    {doc.hero.image && <button type="button" onClick={() => set((d) => ({ ...d, hero: { ...d.hero, image: '', imageAlt: '' } }))} className="text-sm font-bold text-red-600">Remove</button>}
                  </div>
                  {doc.hero.image && <div className="mt-3"><Field label="Image alternative text"><input className={input} value={doc.hero.imageAlt} maxLength={200} onChange={(e) => set((d) => ({ ...d, hero: { ...d.hero, imageAlt: e.target.value } }))} /></Field></div>}
                </div>
                {(['primaryCta', 'secondaryCta'] as const).map((k) => (
                  <div key={k} className="grid gap-3 sm:grid-cols-2">
                    <Field label={k === 'primaryCta' ? 'Primary button label' : 'Secondary button label'}><input className={input} value={doc.hero[k].label} maxLength={40} onChange={(e) => set((d) => ({ ...d, hero: { ...d.hero, [k]: { ...d.hero[k], label: e.target.value } } }))} /></Field>
                    <Field label="Destination" hint="Site path (/courses), anchor (#exam-courses, #exam-test-series) or https:// link."><input className={input} value={doc.hero[k].href} maxLength={500} onChange={(e) => set((d) => ({ ...d, hero: { ...d.hero, [k]: { ...d.hero[k], href: e.target.value } } }))} /></Field>
                  </div>
                ))}
              </>
            )}

            {tab === 'intro' && (
              <Field label="Exam introduction" hint="Empty = the Exam Master overview / description is shown.">
                <RichEditor label="Exam introduction" value={doc.introHtml} onChange={(html) => set((d) => ({ ...d, introHtml: html }))} placeholder={`Introduce ${exam.name}: who it is for, what it tests and how to prepare.`} />
              </Field>
            )}

            {tab === 'benefits' && (
              <>
                <p className="text-sm text-slate-600">Preparation benefit cards (title, short text and icon). These describe how 10Q helps — never exam statistics.</p>
                {doc.benefits.map((b, i) => (
                  <div key={b.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <select className={`${input} max-w-[180px]`} value={b.icon} aria-label="Icon" onChange={(e) => set((d) => ({ ...d, benefits: d.benefits.map((x) => (x.id === b.id ? { ...x, icon: e.target.value } : x)) }))}>
                        {data.icons.map((ic) => <option key={ic} value={ic}>{ic}</option>)}
                      </select>
                      <RowTools i={i} n={doc.benefits.length} active={b.active} onToggle={() => set((d) => ({ ...d, benefits: d.benefits.map((x) => (x.id === b.id ? { ...x, active: !x.active } : x)) }))} onMove={(dir) => set((d) => ({ ...d, benefits: move(d.benefits, i, dir) }))} onDelete={() => set((d) => ({ ...d, benefits: d.benefits.filter((x) => x.id !== b.id) }))} />
                    </div>
                    <Field label="Title" count={b.title.length} max={80}><input className={input} value={b.title} onChange={(e) => set((d) => ({ ...d, benefits: d.benefits.map((x) => (x.id === b.id ? { ...x, title: e.target.value } : x)) }))} /></Field>
                    <Field label="Description" count={b.text.length} max={260}><textarea className={`${input} min-h-[64px]`} value={b.text} onChange={(e) => set((d) => ({ ...d, benefits: d.benefits.map((x) => (x.id === b.id ? { ...x, text: e.target.value } : x)) }))} /></Field>
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={doc.benefits.length >= 12} onClick={() => set((d) => ({ ...d, benefits: [...d.benefits, { id: uid('b'), icon: 'target', title: '', text: '', active: true }] }))} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"><Plus className="h-4 w-4" />Add card</button>
                  <button type="button" onClick={() => set((d) => ({ ...d, benefits: data.defaults.benefits }))} className="rounded-lg px-3 py-2 text-sm font-bold text-slate-500 hover:text-purple-800">Reset to default cards</button>
                </div>
              </>
            )}

            {tab === 'resources' && (
              <>
                <p className="text-sm text-slate-600">Chapter-wise practice and learning resource blocks. With no blocks the page shows links to the Test Series, courses and blog.</p>
                {doc.resources.map((r, i) => (
                  <div key={r.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <input className={input} placeholder="Block title" value={r.title} maxLength={120} onChange={(e) => set((d) => ({ ...d, resources: d.resources.map((x) => (x.id === r.id ? { ...x, title: e.target.value } : x)) }))} />
                      <RowTools i={i} n={doc.resources.length} active={r.active} onToggle={() => set((d) => ({ ...d, resources: d.resources.map((x) => (x.id === r.id ? { ...x, active: !x.active } : x)) }))} onMove={(dir) => set((d) => ({ ...d, resources: move(d.resources, i, dir) }))} onDelete={() => set((d) => ({ ...d, resources: d.resources.filter((x) => x.id !== r.id) }))} />
                    </div>
                    <RichEditor compact label={`${r.title || 'Resource'} content`} minHeight={140} value={r.bodyHtml} onChange={(html) => set((d) => ({ ...d, resources: d.resources.map((x) => (x.id === r.id ? { ...x, bodyHtml: html } : x)) }))} />
                  </div>
                ))}
                <button type="button" disabled={doc.resources.length >= 12} onClick={() => set((d) => ({ ...d, resources: [...d.resources, { id: uid('r'), title: '', bodyHtml: '', active: true }] }))} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"><Plus className="h-4 w-4" />Add block</button>
              </>
            )}

            {tab === 'products' && (
              <>
                <section className="space-y-3">
                  <h3 className="text-sm font-extrabold text-slate-900">Courses</h3>
                  <div className="flex flex-wrap gap-4 text-sm">
                    <label className="flex items-center gap-2"><input type="radio" checked={doc.courseIds === null} onChange={() => set((d) => ({ ...d, courseIds: null }))} />Automatic — published courses for {exam.name} ({autoCourses.length})</label>
                    <label className="flex items-center gap-2"><input type="radio" checked={doc.courseIds !== null} onChange={() => set((d) => ({ ...d, courseIds: autoCourses.map((c) => c.id).slice(0, 12) }))} />Choose courses</label>
                  </div>
                  {doc.courseIds !== null && <OrderedPicker all={choices.courses} chosen={doc.courseIds} max={12} render={(c) => `${c.title}${c.exam ? ` · ${c.exam}` : ''}`} onChange={(ids) => set((d) => ({ ...d, courseIds: ids }))} />}
                  <p className="text-[11px] text-slate-500">Only published, active courses are ever shown.</p>
                </section>
                <section className="space-y-3 border-t border-slate-100 pt-5">
                  <h3 className="text-sm font-extrabold text-slate-900">Test Series</h3>
                  <div className="flex flex-wrap gap-4 text-sm">
                    <label className="flex items-center gap-2"><input type="radio" checked={doc.testSeriesIds === null} onChange={() => set((d) => ({ ...d, testSeriesIds: null }))} />Automatic — public series tagged {exam.name} ({autoSeries.length})</label>
                    <label className="flex items-center gap-2"><input type="radio" checked={doc.testSeriesIds !== null} onChange={() => set((d) => ({ ...d, testSeriesIds: autoSeries.map((t) => t.id).slice(0, 12) }))} />Choose series</label>
                  </div>
                  {doc.testSeriesIds !== null && <OrderedPicker all={choices.testSeries} chosen={doc.testSeriesIds} max={12} render={(t) => `${t.title}${t.examTag ? ` · ${t.examTag}` : ''}`} onChange={(ids) => set((d) => ({ ...d, testSeriesIds: ids }))} />}
                  <p className="text-[11px] text-slate-500">Draft, hidden and unavailable series are never shown, even when selected.</p>
                </section>
              </>
            )}

            {tab === 'social' && (
              <>
                <section className="space-y-2">
                  <h3 className="text-sm font-extrabold text-slate-900">Student video testimonials</h3>
                  <p className="text-sm text-slate-600">Approved, active testimonials tagged with {exam.name} (or marked “all exams”) appear here automatically. Tag them in <Link href="/admin/homepage" className="font-bold text-purple-800">Homepage Content → Video testimonials</Link>. With none, the section is hidden.</p>
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
                    {choices.testimonials.filter((t) => t.shownHere).length === 0 && <li className="p-3 text-slate-500">No testimonials are tagged for {exam.name} yet.</li>}
                    {choices.testimonials.filter((t) => t.shownHere).map((t) => (
                      <li key={t.id} className="flex items-center justify-between gap-3 p-3"><span>{t.studentName} — {t.title}</span><span className={`text-xs font-bold ${t.approved ? 'text-emerald-700' : 'text-slate-400'}`}>{t.approved ? 'Shown' : 'Not approved / inactive'}</span></li>
                    ))}
                  </ul>
                </section>
                <section className="space-y-2 border-t border-slate-100 pt-5">
                  <h3 className="text-sm font-extrabold text-slate-900">Related blogs</h3>
                  <p className="text-sm text-slate-600">Pinned articles are shown first; published articles tagged or categorised with {exam.name} fill the rest (up to 6). Unrelated articles are never added.</p>
                  <OrderedPicker all={choices.blogs} chosen={doc.blogIds} max={6} render={(b) => b.title} onChange={(ids) => set((d) => ({ ...d, blogIds: ids }))} />
                </section>
              </>
            )}

            {tab === 'faqs' && (
              <>
                <p className="text-sm text-slate-600">With no FAQs here, the Exam Master FAQs are shown.</p>
                {doc.faqs.map((f, i) => (
                  <div key={f.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-500">FAQ {i + 1}</span>
                      <RowTools i={i} n={doc.faqs.length} active={f.active} onToggle={() => set((d) => ({ ...d, faqs: d.faqs.map((x) => (x.id === f.id ? { ...x, active: !x.active } : x)) }))} onMove={(dir) => set((d) => ({ ...d, faqs: move(d.faqs, i, dir) }))} onDelete={() => set((d) => ({ ...d, faqs: d.faqs.filter((x) => x.id !== f.id) }))} />
                    </div>
                    <Field label="Question" count={f.question.length} max={300}><input className={input} value={f.question} onChange={(e) => set((d) => ({ ...d, faqs: d.faqs.map((x) => (x.id === f.id ? { ...x, question: e.target.value } : x)) }))} /></Field>
                    <Field label="Answer" count={f.answer.length} max={3000}><textarea className={`${input} min-h-[90px]`} value={f.answer} onChange={(e) => set((d) => ({ ...d, faqs: d.faqs.map((x) => (x.id === f.id ? { ...x, answer: e.target.value } : x)) }))} /></Field>
                  </div>
                ))}
                <button type="button" disabled={doc.faqs.length >= 40} onClick={() => set((d) => ({ ...d, faqs: [...d.faqs, { id: uid('f'), question: '', answer: '', active: true }] }))} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"><Plus className="h-4 w-4" />Add FAQ</button>
              </>
            )}

            {tab === 'cta' && (
              <>
                <Field label="Headline" hint={`Empty = “Start your ${exam.name} preparation today”.`} count={doc.cta.headline.length} max={120}><input className={input} value={doc.cta.headline} onChange={(e) => set((d) => ({ ...d, cta: { ...d.cta, headline: e.target.value } }))} /></Field>
                <Field label="Supporting text" count={doc.cta.text.length} max={300}><textarea className={`${input} min-h-[70px]`} value={doc.cta.text} onChange={(e) => set((d) => ({ ...d, cta: { ...d.cta, text: e.target.value } }))} /></Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Button label" hint="Empty label and destination = Explore Courses + Explore Test Series buttons."><input className={input} value={doc.cta.label} maxLength={40} onChange={(e) => set((d) => ({ ...d, cta: { ...d.cta, label: e.target.value } }))} /></Field>
                  <Field label="Button destination"><input className={input} value={doc.cta.href} maxLength={500} onChange={(e) => set((d) => ({ ...d, cta: { ...d.cta, href: e.target.value } }))} /></Field>
                </div>
              </>
            )}

            {tab === 'custom' && (
              <>
                <p className="text-sm text-slate-600">Extra content sections. Place them on the page in <button type="button" className="font-bold text-purple-800" onClick={() => setTab('layout')}>Section order</button>.</p>
                {doc.custom.map((c, i) => (
                  <div key={c.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <input className={input} placeholder="Section heading" value={c.title} maxLength={120} onChange={(e) => set((d) => ({ ...d, custom: d.custom.map((x) => (x.id === c.id ? { ...x, title: e.target.value } : x)) }))} />
                      <RowTools i={i} n={doc.custom.length} onMove={(dir) => set((d) => ({ ...d, custom: move(d.custom, i, dir) }))} onDelete={() => set((d) => ({ ...d, custom: d.custom.filter((x) => x.id !== c.id), layout: d.layout.filter((l) => l.key !== `custom:${c.id}`) }))} />
                    </div>
                    <RichEditor label={`${c.title || 'Custom section'} content`} minHeight={180} value={c.bodyHtml} onChange={(html) => set((d) => ({ ...d, custom: d.custom.map((x) => (x.id === c.id ? { ...x, bodyHtml: html } : x)) }))} />
                  </div>
                ))}
                <button type="button" disabled={doc.custom.length >= 10} onClick={() => set((d) => { const id = uid('c'); const ctaIndex = d.layout.findIndex((l) => l.key === 'cta'); const layout = [...d.layout]; layout.splice(ctaIndex < 0 ? layout.length : ctaIndex, 0, { key: `custom:${id}`, active: true }); return { ...d, custom: [...d.custom, { id, title: '', bodyHtml: '' }], layout }; })} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"><Plus className="h-4 w-4" />Add section</button>
              </>
            )}

            {tab === 'layout' && (
              <>
                <p className="text-sm text-slate-600">Order and visibility of the sections below the hero. Hidden sections keep their content.</p>
                <ol className="space-y-1.5">
                  {doc.layout.map((l, i) => (
                    <li key={l.key} className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${l.active ? 'border-slate-200 bg-white' : 'border-dashed border-slate-300 bg-slate-50 text-slate-400'}`}>
                      <span className="font-semibold">{i + 1}. {layoutLabel(l.key)}</span>
                      <div className="flex items-center gap-1">
                        <button type="button" onClick={() => set((d) => ({ ...d, layout: d.layout.map((x) => (x.key === l.key ? { ...x, active: !x.active } : x)) }))} aria-label={l.active ? 'Hide section' : 'Show section'} className={`rounded-md p-1.5 ${l.active ? 'text-emerald-700 hover:bg-emerald-50' : 'text-slate-400 hover:bg-slate-100'}`}>{l.active ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}</button>
                        <button type="button" disabled={i === 0} onClick={() => set((d) => ({ ...d, layout: move(d.layout, i, -1) }))} aria-label="Move up" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                        <button type="button" disabled={i === doc.layout.length - 1} onClick={() => set((d) => ({ ...d, layout: move(d.layout, i, 1) }))} aria-label="Move down" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                      </div>
                    </li>
                  ))}
                </ol>
                <button type="button" onClick={() => set((d) => ({ ...d, layout: [...data.defaults.layout, ...d.custom.map((c) => ({ key: `custom:${c.id}`, active: true }))] }))} className="text-sm font-bold text-slate-500 hover:text-purple-800">Reset to the default order</button>
              </>
            )}

            {tab === 'seo' && (
              <>
                <Field label="SEO title" hint="Empty = Exam Master meta title." count={doc.seo.title.length} max={60}><input className={input} value={doc.seo.title} maxLength={120} onChange={(e) => set((d) => ({ ...d, seo: { ...d.seo, title: e.target.value } }))} /></Field>
                <Field label="Meta description" hint="Empty = Exam Master meta description." count={doc.seo.description.length} max={160}><textarea className={`${input} min-h-[80px]`} maxLength={320} value={doc.seo.description} onChange={(e) => set((d) => ({ ...d, seo: { ...d.seo, description: e.target.value } }))} /></Field>
                <Field label="Canonical URL" hint={`Empty = /exam/${exam.slug}. A path on this site only.`}><input className={input} value={doc.seo.canonical} placeholder={`/exam/${exam.slug}`} maxLength={300} onChange={(e) => set((d) => ({ ...d, seo: { ...d.seo, canonical: e.target.value } }))} /></Field>
                <div>
                  <span className={labelCls}>Open Graph image</span>
                  <div className="flex flex-wrap items-center gap-3">
                    {doc.seo.ogImage ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={doc.seo.ogImage} alt="" className="h-20 w-36 rounded-lg border border-slate-200 object-cover" />
                    ) : <span className="text-xs text-slate-500">Empty = the hero image.</span>}
                    <button type="button" onClick={() => setImageFor('og')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><ImagePlus className="h-4 w-4" />Choose</button>
                    {doc.seo.ogImage && <button type="button" onClick={() => set((d) => ({ ...d, seo: { ...d.seo, ogImage: '' } }))} className="text-sm font-bold text-red-600">Remove</button>}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-bold text-slate-500">Search result preview</p>
                  <p className="mt-2 truncate text-lg text-[#1a0dab]">{doc.seo.title || `${exam.name} Preparation | 10Q Challenge`}</p>
                  <p className="text-xs text-emerald-800">10qchallenge.tech{doc.seo.canonical || `/exam/${exam.slug}`}</p>
                  <p className="mt-1 line-clamp-2 text-sm text-slate-600">{doc.seo.description || 'Exam Master meta description'}</p>
                </div>
              </>
            )}
          </div>
        </div>

        {preview !== 'off' && (
          <div className="min-w-0 rounded-2xl border border-slate-200 bg-slate-100 p-3 xl:sticky xl:top-4 xl:self-start">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-600">Live preview (unsaved changes included)</span>
              <div className="flex gap-1">
                <button type="button" onClick={() => setPreview('desktop')} aria-pressed={preview === 'desktop'} aria-label="Desktop width" className={`rounded-md p-1.5 ${preview === 'desktop' ? 'bg-white text-purple-800 shadow-sm' : 'text-slate-500'}`}><Monitor className="h-4 w-4" /></button>
                <button type="button" onClick={() => setPreview('mobile')} aria-pressed={preview === 'mobile'} aria-label="Mobile width" className={`rounded-md p-1.5 ${preview === 'mobile' ? 'bg-white text-purple-800 shadow-sm' : 'text-slate-500'}`}><Smartphone className="h-4 w-4" /></button>
              </div>
            </div>
            <div className={`mx-auto overflow-hidden rounded-xl border border-slate-300 bg-white ${preview === 'mobile' ? 'w-[390px] max-w-full' : 'w-full'}`}>
              <iframe ref={frame} title="Exam page preview" src={`/preview/exam/${exam.id}`} className="block h-[78vh] w-full" />
            </div>
          </div>
        )}
      </div>

      <MediaLibraryDialog
        open={imageFor !== null}
        simple
        title={imageFor === 'og' ? 'Open Graph image' : 'Hero image'}
        initial={imageFor === 'hero' ? (doc.hero.image ? { src: doc.hero.image, alt: doc.hero.imageAlt } : null) : doc.seo.ogImage ? { src: doc.seo.ogImage, alt: 'Open Graph image' } : null}
        onClose={() => setImageFor(null)}
        onSelect={(r) => {
          if (imageFor === 'hero') set((d) => ({ ...d, hero: { ...d.hero, image: r.src, imageAlt: r.alt } }));
          else set((d) => ({ ...d, seo: { ...d.seo, ogImage: r.src } }));
          setImageFor(null);
        }}
      />
    </div>
  );
}
