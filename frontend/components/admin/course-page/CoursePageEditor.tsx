'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDown, ArrowUp, ExternalLink, GripVertical, History, Image as ImageIcon, Monitor, Plus, Save, Send, Smartphone, Trash2, Upload, EyeOff,
} from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { RichTextEditor } from '@/components/admin/ui/RichTextEditor';
import { Modal } from '@/components/admin/ui/Modal';
import { SeoTextField, SerpPreview, SEO_LIMITS } from '@/components/admin/seo/SeoTools';

// ------------------------------------------------------------------ types (mirror lib/db/course-pages.ts)
type Sections = {
  hero: { heading: string; subheading: string; descriptionHtml: string; ctaText: string; ctaHref: string; desktopImage: string; mobileImage: string; imageAlt: string; background: string };
  highlights: Array<{ title: string; text: string }>;
  features: Array<{ icon: string; title: string; text: string }>;
  curriculum: { title: string; introHtml: string; showCounts: boolean };
  inclusions: string[];
  faqs: Array<{ question: string; answer: string }>;
  testimonials: Array<{ name: string; context: string; quote: string; rating: number | null; published: boolean }>;
  seo: { title: string; description: string; canonical: string; ogTitle: string; ogDescription: string; ogImage: string; robotsIndex: boolean; robotsFollow: boolean; faqSchema: boolean };
  related: { courseIds: number[]; examSlugs: string[]; testSeriesIds: number[]; blogIds: number[] };
};
type Issue = { field: string; message: string };
type Revision = { id: number; at: string; by: string; action: string; note?: string };
interface PageState {
  status: 'PUBLISHED' | 'UNPUBLISHED';
  draft: Sections;
  published: Sections | null;
  draftUpdatedAt: string;
  draftUpdatedBy: string;
  publishedAt: string | null;
  publishedBy: string | null;
  revisions: Revision[];
}
interface LoadResponse {
  course: {
    id: number; title: string; slug: string; path: string; isActive: boolean; shortDescription: string; metaTitle: string; metaDescription: string;
    image: string; bannerImage: string; batchInclusions: string[]; highlights: string[]; faqs: Array<{ question: string; answer: string }>; relatedBlogIds: number[];
  };
  page: PageState | null;
  empty: Sections;
  options: {
    featureIcons: string[]; heroBackgrounds: string[];
    courses: Array<{ id: number; title: string }>; exams: Array<{ slug: string; name: string }>;
    testSeries: Array<{ id: number; title: string }>; blogs: Array<{ id: number; title: string }>;
  };
}

const SECTIONS = [
  { id: 'basic', label: 'A. Basic info' },
  { id: 'hero', label: 'B. Hero' },
  { id: 'highlights', label: 'C. Highlights' },
  { id: 'features', label: 'D. Features' },
  { id: 'curriculum', label: 'E. Curriculum' },
  { id: 'inclusions', label: 'F. Inclusions' },
  { id: 'faqs', label: 'G. FAQs' },
  { id: 'testimonials', label: 'H. Testimonials' },
  { id: 'seo', label: 'I. SEO' },
  { id: 'related', label: 'J. Related' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-[#1455C0] focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20';
const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-colors disabled:opacity-50';
const fmt = (s?: string | null) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const SITE = 'https://10qchallenge.tech';
const AUTOSAVE_MS = 4000;

function Field({ label, children, hint, error }: { label: string; children: React.ReactNode; hint?: string; error?: string | null }) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-bold text-slate-600">{label}</span>
      {children}
      {hint && <span className="block text-[10px] text-slate-500">{hint}</span>}
      {error && <span className="block text-[10px] font-semibold text-red-700">{error}</span>}
    </label>
  );
}

/** Ordered list editor: add, delete, move up/down and drag to reorder. */
function ListEditor<T>({ items, onChange, render, make, addLabel, max, empty }: {
  items: T[]; onChange: (items: T[]) => void; render: (item: T, update: (next: T) => void, index: number) => React.ReactNode;
  make: () => T; addLabel: string; max: number; empty?: string;
}) {
  const dragFrom = useRef<number | null>(null);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const next = items.slice();
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {items.length === 0 && empty && <p className="rounded-lg border border-dashed border-slate-300 p-3 text-[11px] text-slate-500">{empty}</p>}
      {items.map((item, i) => (
        <div
          key={i}
          draggable
          onDragStart={() => { dragFrom.current = i; }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => { if (dragFrom.current !== null) move(dragFrom.current, i); dragFrom.current = null; }}
          className="flex gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3"
        >
          <div className="flex flex-col items-center gap-1 pt-1 text-slate-400">
            <GripVertical className="h-4 w-4 cursor-grab" aria-hidden="true" />
            <button type="button" aria-label={`Move item ${i + 1} up`} disabled={i === 0} onClick={() => move(i, i - 1)} className="hover:text-slate-700 disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
            <button type="button" aria-label={`Move item ${i + 1} down`} disabled={i === items.length - 1} onClick={() => move(i, i + 1)} className="hover:text-slate-700 disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
          </div>
          <div className="min-w-0 flex-1 space-y-2">{render(item, (next) => onChange(items.map((x, j) => (j === i ? next : x))), i)}</div>
          <button type="button" aria-label={`Delete item ${i + 1}`} onClick={() => onChange(items.filter((_, j) => j !== i))} className="self-start text-slate-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
        </div>
      ))}
      <button type="button" disabled={items.length >= max} onClick={() => onChange([...items, make()])} className={`${btn} border border-dashed border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
        <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {addLabel}
      </button>
    </div>
  );
}

function ImageField({ label, value, onChange, error }: { label: string; value: string; onChange: (v: string) => void; error?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const upload = async (file: File) => {
    setBusy(true);
    setMsg(null);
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
    <div className="space-y-1">
      <span className="text-[11px] font-bold text-slate-600">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${input} min-w-0 flex-1 font-mono`} value={value} placeholder="/uploads/courses/… or https://…" onChange={(e) => onChange(e.target.value)} aria-label={label} />
        <label className={`${btn} cursor-pointer border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
          <Upload className="h-3.5 w-3.5" aria-hidden="true" /> {busy ? 'Uploading…' : 'Upload'}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
        </label>
        {value && <button type="button" onClick={() => onChange('')} className="text-[11px] font-bold text-slate-500 hover:text-red-600">Clear</button>}
      </div>
      {value && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={value} alt="" className="mt-1 h-20 rounded-lg border border-slate-200 object-cover" />
      )}
      {(msg || error) && <p className="text-[10px] font-semibold text-red-700">{msg || error}</p>}
    </div>
  );
}

function Checklist<T extends string | number>({ label, options, selected, onChange, empty }: {
  label: string; options: Array<{ value: T; label: string }>; selected: T[]; onChange: (v: T[]) => void; empty: string;
}) {
  const [q, setQ] = useState('');
  const shown = options.filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
      <legend className="px-1 text-[11px] font-black uppercase tracking-wider text-slate-500">{label} ({selected.length})</legend>
      {options.length > 8 && <input className={input} placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Filter ${label}`} />}
      {options.length === 0 ? <p className="text-[11px] text-slate-500">{empty}</p> : (
        <ul className="max-h-48 space-y-1 overflow-y-auto">
          {shown.map((o) => (
            <li key={String(o.value)}>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={selected.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value))} />
                {o.label}
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

// ------------------------------------------------------------------ editor
export function CoursePageEditor({ courseId }: { courseId: number }) {
  const [data, setData] = useState<LoadResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sections, setSections] = useState<Sections | null>(null);
  const [page, setPage] = useState<PageState | null>(null);
  const [active, setActive] = useState<SectionId>('hero');
  const [dirty, setDirty] = useState(false); // changes not yet stored anywhere (autosave pending)
  const [unsavedSinceSave, setUnsavedSinceSave] = useState(false); // changes since the last explicit save / publish
  const [saving, setSaving] = useState<null | 'autosave' | 'save' | 'publish' | 'unpublish' | 'restore'>(null);
  const [lastAutosave, setLastAutosave] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [showPreview, setShowPreview] = useState(true);
  const [showRevisions, setShowRevisions] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<Revision | null>(null);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  const frameReady = useRef(false);
  const sectionsRef = useRef<Sections | null>(null);
  sectionsRef.current = sections;

  const load = useCallback(async () => {
    try {
      const res = await apiClient(`/api/admin/course-pages/${courseId}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
      setPage(json.page);
      setSections(json.page?.draft || json.empty);
      setDirty(false);
      setUnsavedSinceSave(false);
    } catch (e: any) {
      setLoadError(e?.message || 'The course page could not be loaded.');
    }
  }, [courseId]);
  useEffect(() => { load(); }, [load]);

  const update = useCallback(<K extends keyof Sections>(key: K, value: Sections[K]) => {
    setSections((s) => (s ? { ...s, [key]: value } : s));
    setDirty(true);
    setUnsavedSinceSave(true);
  }, []);

  // ---------------------------------------------------------------- persistence
  const persist = useCallback(async (action: 'autosave' | 'save' | 'publish' | 'unpublish' | 'restore', extra?: Record<string, unknown>) => {
    const current = sectionsRef.current;
    setSaving(action);
    try {
      const res = await apiClient(`/api/admin/course-pages/${courseId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...(action === 'unpublish' || action === 'restore' ? {} : { sections: current }), ...extra }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setIssues(json.issues || []);
        if (action !== 'autosave') setNotice({ tone: 'err', text: json.error || `HTTP ${res.status}` });
        return false;
      }
      setPage(json.page);
      setIssues(json.issues || []);
      if (action === 'restore') {
        setSections(json.page.draft);
        setUnsavedSinceSave(false);
      }
      if (sectionsRef.current === current) setDirty(false);
      if (action === 'autosave') setLastAutosave(new Date().toISOString());
      if (action === 'save' || action === 'publish') setUnsavedSinceSave(false);
      if (action !== 'autosave') {
        setNotice({ tone: 'ok', text: { save: 'Draft saved (revision added).', publish: 'Published. The public course page now uses these sections.', unpublish: 'Unpublished. The public page shows the course record only.', restore: 'Revision restored into the draft. Publish it to make it live.' }[action] });
      }
      return true;
    } catch (e: any) {
      if (action !== 'autosave') setNotice({ tone: 'err', text: e?.message || 'Network error.' });
      return false;
    } finally {
      setSaving(null);
    }
  }, [courseId]);

  // Autosave the draft a few seconds after the last change.
  useEffect(() => {
    if (!dirty || saving) return;
    const t = setTimeout(() => { persist('autosave'); }, AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [dirty, sections, saving, persist]);

  // Unsaved-changes warning.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty) { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // Live preview: post the current sections to the preview iframe (same origin).
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || ev.data?.type !== 'course-page-preview-ready') return;
      frameReady.current = true;
      frameRef.current?.contentWindow?.postMessage({ type: 'course-page-preview', sections: sectionsRef.current }, window.location.origin);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  useEffect(() => {
    if (!frameReady.current || !sections) return;
    const t = setTimeout(() => frameRef.current?.contentWindow?.postMessage({ type: 'course-page-preview', sections }, window.location.origin), 500);
    return () => clearTimeout(t);
  }, [sections]);

  // Desktop preview: a 1280px-wide page scaled to the preview column.
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / 1280)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [showPreview, device, data]);

  const issueFor = useCallback((field: string) => issues.find((i) => i.field === field)?.message || null, [issues]);
  const issueSections = useMemo(() => new Set(issues.map((i) => i.field.split('.')[0])), [issues]);

  if (loadError) return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">{loadError}</div>;
  if (!data || !sections) return <p className="p-6 text-sm text-slate-500">Loading course page…</p>;
  const { course, options } = data;
  const s = sections;
  const seoTitle = s.seo.title || course.metaTitle || course.title;
  const seoDesc = s.seo.description || course.metaDescription || course.shortDescription || '';

  // ---------------------------------------------------------------- section forms
  const forms: Record<SectionId, React.ReactNode> = {
    basic: (
      <div className="space-y-3 text-xs text-slate-700">
        <p>Basic information, pricing, the slug and the course&apos;s subjects are part of the course record. They are edited in the course form so that pricing, checkout and the Course Master stay consistent.</p>
        <dl className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
          <div><dt className="text-[10px] font-bold uppercase text-slate-500">Title</dt><dd className="font-semibold">{course.title}</dd></div>
          <div><dt className="text-[10px] font-bold uppercase text-slate-500">Public URL</dt><dd className="font-mono">{course.path}</dd></div>
          <div className="sm:col-span-2"><dt className="text-[10px] font-bold uppercase text-slate-500">Short description</dt><dd>{course.shortDescription || '—'}</dd></div>
          <div><dt className="text-[10px] font-bold uppercase text-slate-500">Status</dt><dd>{course.isActive ? 'Active' : 'Inactive / archived'}</dd></div>
        </dl>
        <Link href={`/admin/courses/${course.id}/edit`} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>Edit basic info in the course form <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></Link>
      </div>
    ),
    hero: (
      <div className="space-y-3">
        <Field label="Heading" hint={`Empty: the course title (“${course.title}”).`}>
          <input className={input} maxLength={160} value={s.hero.heading} placeholder={course.title} onChange={(e) => update('hero', { ...s.hero, heading: e.target.value })} />
        </Field>
        <Field label="Subheading" hint="Empty: the course's short description.">
          <textarea className={input} rows={2} maxLength={300} value={s.hero.subheading} placeholder={course.shortDescription} onChange={(e) => update('hero', { ...s.hero, subheading: e.target.value })} />
        </Field>
        <div className="space-y-1">
          <span className="text-[11px] font-bold text-slate-600">Description (optional)</span>
          <RichTextEditor value={s.hero.descriptionHtml} onChange={(v) => update('hero', { ...s.hero, descriptionHtml: v })} minHeight="110px" placeholder="A short paragraph under the subheading." />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="CTA text" hint="Without a destination this renames the Enroll button.">
            <input className={input} maxLength={60} value={s.hero.ctaText} placeholder="Enroll Now & Start Learning" onChange={(e) => update('hero', { ...s.hero, ctaText: e.target.value })} />
          </Field>
          <Field label="CTA destination (optional)" hint="/path, #section or https:// link. Adds a hero button." error={issueFor('hero.ctaHref')}>
            <input className={`${input} font-mono`} maxLength={500} value={s.hero.ctaHref} placeholder="#faq" onChange={(e) => update('hero', { ...s.hero, ctaHref: e.target.value })} />
          </Field>
        </div>
        <ImageField label="Desktop image" value={s.hero.desktopImage} onChange={(v) => update('hero', { ...s.hero, desktopImage: v })} error={issueFor('hero.desktopImage')} />
        <ImageField label="Mobile image (optional)" value={s.hero.mobileImage} onChange={(v) => update('hero', { ...s.hero, mobileImage: v })} error={issueFor('hero.mobileImage')} />
        <Field label="Image alternative text" error={issueFor('hero.imageAlt')}>
          <input className={input} maxLength={200} value={s.hero.imageAlt} onChange={(e) => update('hero', { ...s.hero, imageAlt: e.target.value })} />
        </Field>
        <Field label="Background" error={issueFor('hero.background')} hint="“image” uses the desktop image behind the hero text.">
          <select className={input} value={s.hero.background} onChange={(e) => update('hero', { ...s.hero, background: e.target.value })}>
            {options.heroBackgrounds.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </Field>
      </div>
    ),
    highlights: (
      <ListEditor
        items={s.highlights} max={12} addLabel="Add highlight" make={() => ({ title: '', text: '' })}
        empty={course.highlights.length ? `No highlights on the page yet. The course record has ${course.highlights.length} unpublished highlight(s); use “Copy from course record”.` : 'No highlights yet.'}
        onChange={(v) => update('highlights', v)}
        render={(h, set) => (
          <>
            <input className={input} maxLength={120} placeholder="Title" value={h.title} onChange={(e) => set({ ...h, title: e.target.value })} aria-label="Highlight title" />
            <textarea className={input} rows={2} maxLength={400} placeholder="Short text" value={h.text} onChange={(e) => set({ ...h, text: e.target.value })} aria-label="Highlight text" />
          </>
        )}
      />
    ),
    features: (
      <ListEditor
        items={s.features} max={12} addLabel="Add feature" make={() => ({ icon: 'check', title: '', text: '' })} empty="No feature cards. Add the features this course really offers."
        onChange={(v) => update('features', v)}
        render={(f, set) => (
          <>
            <div className="flex gap-2">
              <select className={`${input} w-32`} value={f.icon} onChange={(e) => set({ ...f, icon: e.target.value })} aria-label="Icon">
                {options.featureIcons.map((i) => <option key={i} value={i}>{i}</option>)}
              </select>
              <input className={input} maxLength={120} placeholder="Title" value={f.title} onChange={(e) => set({ ...f, title: e.target.value })} aria-label="Feature title" />
            </div>
            <textarea className={input} rows={2} maxLength={400} placeholder="Description" value={f.text} onChange={(e) => set({ ...f, text: e.target.value })} aria-label="Feature description" />
          </>
        )}
      />
    ),
    curriculum: (
      <div className="space-y-3">
        <p className="rounded-lg bg-blue-50 p-3 text-[11px] text-blue-900">Subjects, chapters, topics and lessons come from the Course Master and are not changed here. This section only adds a title and introduction and shows the counts.</p>
        <Field label="Section title"><input className={input} maxLength={160} placeholder="Course Curriculum" value={s.curriculum.title} onChange={(e) => update('curriculum', { ...s.curriculum, title: e.target.value })} /></Field>
        <div className="space-y-1">
          <span className="text-[11px] font-bold text-slate-600">Introduction</span>
          <RichTextEditor value={s.curriculum.introHtml} onChange={(v) => update('curriculum', { ...s.curriculum, introHtml: v })} minHeight="140px" placeholder="How the course is structured." />
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={s.curriculum.showCounts} onChange={(e) => update('curriculum', { ...s.curriculum, showCounts: e.target.checked })} /> Show subject / chapter / topic counts from the Course Master</label>
      </div>
    ),
    inclusions: (
      <div className="space-y-3">
        <p className="text-[11px] text-slate-600">Enter only what the batch really includes. Leave the list empty to keep the course record&apos;s list{course.batchInclusions.length ? ` (${course.batchInclusions.length} item(s): ${course.batchInclusions.slice(0, 3).join('; ')}${course.batchInclusions.length > 3 ? '…' : ''})` : ' (currently empty)'}.</p>
        <ListEditor
          items={s.inclusions} max={30} addLabel="Add inclusion" make={() => ''} onChange={(v) => update('inclusions', v)}
          render={(t, set) => <input className={input} maxLength={300} value={t} onChange={(e) => set(e.target.value)} aria-label="Inclusion" />}
        />
      </div>
    ),
    faqs: (
      <div className="space-y-3">
        <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={s.seo.faqSchema} onChange={(e) => update('seo', { ...s.seo, faqSchema: e.target.checked })} /> Add FAQ structured data (FAQPage) for these questions</label>
        <ListEditor
          items={s.faqs} max={40} addLabel="Add FAQ" make={() => ({ question: '', answer: '' })} onChange={(v) => update('faqs', v)}
          empty={course.faqs.length ? `The course record has ${course.faqs.length} FAQ(s) that are not shown publicly; use “Copy from course record”.` : 'No FAQs yet.'}
          render={(f, set, i) => (
            <>
              <input className={`${input} ${issueFor(`faqs.${i}`) ? 'border-red-400' : ''}`} maxLength={300} placeholder="Question" value={f.question} onChange={(e) => set({ ...f, question: e.target.value })} aria-label={`FAQ ${i + 1} question`} />
              <textarea className={input} rows={3} maxLength={3000} placeholder="Answer" value={f.answer} onChange={(e) => set({ ...f, answer: e.target.value })} aria-label={`FAQ ${i + 1} answer`} />
            </>
          )}
        />
      </div>
    ),
    testimonials: (
      <div className="space-y-3">
        <p className="text-[11px] text-slate-600">Only genuine testimonials you have permission to publish. Unpublished entries are kept but not shown.</p>
        <ListEditor
          items={s.testimonials} max={30} addLabel="Add testimonial" make={() => ({ name: '', context: '', quote: '', rating: null, published: false })} onChange={(v) => update('testimonials', v)}
          empty="No testimonials."
          render={(t, set, i) => (
            <>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input className={input} maxLength={100} placeholder="Student name" value={t.name} onChange={(e) => set({ ...t, name: e.target.value })} aria-label={`Testimonial ${i + 1} name`} />
                <input className={input} maxLength={160} placeholder="Context (e.g. BITSAT 2025, BITS Pilani)" value={t.context} onChange={(e) => set({ ...t, context: e.target.value })} aria-label={`Testimonial ${i + 1} context`} />
              </div>
              <textarea className={input} rows={3} maxLength={1500} placeholder="Quote" value={t.quote} onChange={(e) => set({ ...t, quote: e.target.value })} aria-label={`Testimonial ${i + 1} quote`} />
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-700">Rating
                  <select className={`${input} w-24`} value={t.rating ?? ''} onChange={(e) => set({ ...t, rating: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">None</option>
                    {[5, 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1].map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700"><input type="checkbox" checked={t.published} onChange={(e) => set({ ...t, published: e.target.checked })} /> Published</label>
              </div>
            </>
          )}
        />
      </div>
    ),
    seo: (
      <div className="space-y-3">
        <p className="text-[11px] text-slate-600">Every empty field keeps the course&apos;s existing (migrated) SEO value, shown in grey.</p>
        <SeoTextField id="seo-title" label="SEO title" value={s.seo.title} onChange={(v) => update('seo', { ...s.seo, title: v })} limit={SEO_LIMITS.title} fallback={course.metaTitle || course.title} />
        <SeoTextField id="seo-desc" label="Meta description" multiline value={s.seo.description} onChange={(v) => update('seo', { ...s.seo, description: v })} limit={SEO_LIMITS.description} fallback={course.metaDescription || course.shortDescription} />
        <Field label="Slug (course record)" hint="Changed in the course form; the old URL then needs a redirect."><input className={`${input} bg-slate-50 font-mono`} value={course.slug} readOnly /></Field>
        <Field label="Canonical path" hint={`Empty: ${course.path}`} error={issueFor('seo.canonical')}>
          <input className={`${input} font-mono`} value={s.seo.canonical} placeholder={course.path} onChange={(e) => update('seo', { ...s.seo, canonical: e.target.value })} />
        </Field>
        <SeoTextField id="og-title" label="Open Graph title" value={s.seo.ogTitle} onChange={(v) => update('seo', { ...s.seo, ogTitle: v })} limit={SEO_LIMITS.title} fallback={seoTitle} />
        <SeoTextField id="og-desc" label="Open Graph description" multiline value={s.seo.ogDescription} onChange={(v) => update('seo', { ...s.seo, ogDescription: v })} limit={SEO_LIMITS.description} fallback={seoDesc} />
        <ImageField label="Open Graph image (empty: course banner / image)" value={s.seo.ogImage} onChange={(v) => update('seo', { ...s.seo, ogImage: v })} error={issueFor('seo.ogImage')} />
        <div className="flex flex-wrap gap-4 text-xs text-slate-700">
          <label className="flex items-center gap-2"><input type="checkbox" checked={s.seo.robotsIndex} onChange={(e) => update('seo', { ...s.seo, robotsIndex: e.target.checked })} /> Allow indexing</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={s.seo.robotsFollow} onChange={(e) => update('seo', { ...s.seo, robotsFollow: e.target.checked })} /> Allow following links</label>
        </div>
        {!s.seo.robotsIndex && <p className="rounded-lg bg-amber-50 p-2 text-[11px] font-semibold text-amber-900">This course page will ask search engines not to index it once published.</p>}
        <p className="text-[11px] text-slate-600">Structured data: Course (with the PricingEngine offer) is always included; FAQPage is added for published FAQs when enabled in section G.</p>
        <SerpPreview title={`${seoTitle} | 10Q Challenge`} description={seoDesc} url={`${SITE}${s.seo.canonical || course.path}`} />
      </div>
    ),
    related: (
      <div className="space-y-3">
        <p className="text-[11px] text-slate-600">Only courses open for enrolment, public exams, publicly listed Test Series and Published blogs can be chosen. Empty lists keep the automatic related courses and the course record&apos;s related blogs.</p>
        <Checklist label="Related courses" options={options.courses.map((c) => ({ value: c.id, label: c.title }))} selected={s.related.courseIds} onChange={(v) => update('related', { ...s.related, courseIds: v })} empty="No other course is open for enrolment." />
        <Checklist label="Related exams" options={options.exams.map((e) => ({ value: e.slug, label: e.name }))} selected={s.related.examSlugs} onChange={(v) => update('related', { ...s.related, examSlugs: v })} empty="No public exams." />
        <Checklist label="Related Test Series" options={options.testSeries.map((t) => ({ value: t.id, label: t.title }))} selected={s.related.testSeriesIds} onChange={(v) => update('related', { ...s.related, testSeriesIds: v })} empty="No publicly listed Test Series." />
        <Checklist label="Related blogs" options={options.blogs.map((b) => ({ value: b.id, label: b.title }))} selected={s.related.blogIds} onChange={(v) => update('related', { ...s.related, blogIds: v })} empty="No Published blogs." />
      </div>
    ),
  };

  const copyFromCourse = () => {
    if (active === 'highlights') update('highlights', course.highlights.slice(0, 12).map((t) => ({ title: t, text: '' })));
    if (active === 'faqs') update('faqs', course.faqs.slice(0, 40));
    if (active === 'inclusions') update('inclusions', course.batchInclusions.slice(0, 30));
  };
  const canCopy = (active === 'highlights' && course.highlights.length > 0 && s.highlights.length === 0)
    || (active === 'faqs' && course.faqs.length > 0 && s.faqs.length === 0)
    || (active === 'inclusions' && course.batchInclusions.length > 0 && s.inclusions.length === 0);

  return (
    <div className="space-y-4">
      {/* Header / actions */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500"><Link href="/admin/courses" className="hover:underline">Courses</Link> › Course page</p>
          <h1 className="text-xl font-black text-[#172B4D]">{course.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
            <span className={`rounded-full px-2 py-0.5 font-black ${page?.status === 'PUBLISHED' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}`}>{page?.status === 'PUBLISHED' ? 'Published' : 'Not published'}</span>
            {page?.publishedAt && <span>Published {fmt(page.publishedAt)} by {page.publishedBy}</span>}
            <span aria-live="polite">
              {saving === 'autosave' ? 'Autosaving…' : dirty ? 'Unsaved changes' : lastAutosave ? `Draft autosaved ${fmt(lastAutosave)}` : page ? `Draft saved ${fmt(page.draftUpdatedAt)}` : 'No draft yet'}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={course.path} target="_blank" rel="noopener noreferrer" className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>View live <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></a>
          <button type="button" onClick={() => setShowRevisions(true)} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><History className="h-3.5 w-3.5" aria-hidden="true" /> Revisions ({page?.revisions.length || 0})</button>
          {page?.status === 'PUBLISHED' && (
            <button type="button" disabled={!!saving} onClick={() => setConfirmUnpublish(true)} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> Unpublish</button>
          )}
          <button type="button" disabled={!!saving} onClick={() => persist('save')} className={`${btn} border border-[#1455C0] bg-white text-[#1455C0] hover:bg-blue-50`}><Save className="h-3.5 w-3.5" aria-hidden="true" /> {saving === 'save' ? 'Saving…' : 'Save draft'}</button>
          <button type="button" disabled={!!saving} onClick={() => persist('publish')} className={`${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`}><Send className="h-3.5 w-3.5" aria-hidden="true" /> {saving === 'publish' ? 'Publishing…' : 'Publish'}</button>
        </div>
      </div>

      {notice && <div role={notice.tone === 'err' ? 'alert' : 'status'} className={`rounded-xl border px-4 py-3 text-xs font-semibold ${notice.tone === 'err' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>{notice.text}</div>}
      {issues.length > 0 && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <p className="font-black">Please fix before publishing:</p>
          <ul className="mt-1 list-disc pl-5">{issues.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
        </div>
      )}
      {unsavedSinceSave && page?.status === 'PUBLISHED' && <p className="text-[11px] font-semibold text-amber-700">The draft differs from the published page. Publish to make the changes live.</p>}

      <div className={`grid grid-cols-1 gap-4 ${showPreview ? 'xl:grid-cols-[180px_minmax(0,1fr)_minmax(0,1.1fr)]' : 'lg:grid-cols-[180px_minmax(0,1fr)]'}`}>
        {/* Section nav */}
        <nav aria-label="Page sections" className="flex gap-1 overflow-x-auto lg:flex-col">
          {SECTIONS.map((sec) => (
            <button key={sec.id} type="button" onClick={() => setActive(sec.id)} aria-current={active === sec.id ? 'page' : undefined}
              className={`whitespace-nowrap rounded-lg px-3 py-2 text-left text-xs font-bold ${active === sec.id ? 'bg-[#1455C0] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
              {sec.label}{issueSections.has(sec.id) || (sec.id === 'hero' && issueSections.has('hero')) ? <span className="ml-1 text-red-500" aria-label="has problems">•</span> : null}
            </button>
          ))}
          <button type="button" onClick={() => setShowPreview((v) => !v)} className="mt-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-xs font-bold text-slate-600 hover:bg-slate-100">{showPreview ? 'Hide preview' : 'Show preview'}</button>
        </nav>

        {/* Section form */}
        <section aria-label={SECTIONS.find((x) => x.id === active)?.label} className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-black text-slate-900">{SECTIONS.find((x) => x.id === active)?.label}</h2>
            {canCopy && <button type="button" onClick={copyFromCourse} className="text-[11px] font-bold text-[#1455C0] hover:underline">Copy from course record</button>}
          </div>
          {forms[active]}
        </section>

        {/* Live preview */}
        {showPreview && (
          <section aria-label="Live preview" className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Live preview (unsaved changes included)</span>
              <div className="flex gap-1" role="group" aria-label="Preview device">
                <button type="button" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')} className={`${btn} py-1 ${device === 'desktop' ? 'bg-slate-800 text-white' : 'border border-slate-300 bg-white text-slate-700'}`}><Monitor className="h-3.5 w-3.5" aria-hidden="true" /> Desktop</button>
                <button type="button" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')} className={`${btn} py-1 ${device === 'mobile' ? 'bg-slate-800 text-white' : 'border border-slate-300 bg-white text-slate-700'}`}><Smartphone className="h-3.5 w-3.5" aria-hidden="true" /> Mobile</button>
              </div>
            </div>
            <div className="overflow-hidden rounded-2xl border border-slate-300 bg-slate-100">
              {device === 'desktop' ? (
                <div ref={boxRef} className="relative h-[75vh] overflow-hidden">
                  <iframe ref={frameRef} title="Course page preview (desktop)" src={`/preview/course/${course.id}`} className="absolute left-0 top-0 origin-top-left border-0" style={{ width: '1280px', height: `${100 / scale}%`, transform: `scale(${scale})` }} />
                </div>
              ) : (
                <div className="flex justify-center py-3">
                  <iframe ref={frameRef} title="Course page preview (mobile)" src={`/preview/course/${course.id}`} className="h-[75vh] w-[390px] rounded-xl border border-slate-300 bg-white" />
                </div>
              )}
            </div>
            <p className="flex items-center gap-1 text-[10px] text-slate-500"><ImageIcon className="h-3 w-3" aria-hidden="true" /> The preview uses the same component as the public page; links inside it are not live navigation.</p>
          </section>
        )}
      </div>

      {/* Revisions */}
      <Modal isOpen={showRevisions} onClose={() => setShowRevisions(false)} size="lg" title="Revision history" description="Explicit saves, publishes, unpublishes and restores. Restoring copies a revision into the draft; publish it to make it live.">
        {!page || page.revisions.length === 0 ? <p className="text-xs text-slate-500">No revisions yet.</p> : (
          <ul className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto">
            {page.revisions.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                <div>
                  <p className="font-bold text-slate-800">#{r.id} · {r.action}{r.note ? ` · ${r.note}` : ''}</p>
                  <p className="text-[11px] text-slate-500">{fmt(r.at)} · {r.by}</p>
                </div>
                <button type="button" onClick={() => setConfirmRestore(r)} className={`${btn} border border-slate-300 bg-white py-1 text-slate-700 hover:bg-slate-50`}>Restore</button>
              </li>
            ))}
          </ul>
        )}
      </Modal>
      <Modal isOpen={!!confirmRestore} onClose={() => setConfirmRestore(null)} size="sm" title={`Restore revision #${confirmRestore?.id ?? ''}?`}>
        <div className="space-y-3 text-xs text-slate-700">
          <p>The current draft is replaced by this revision (the current draft stays available in the history if it was saved). The public page does not change until you publish.</p>
          {dirty && <p className="font-semibold text-amber-700">You have unsaved changes; they will be lost.</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmRestore(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
            <button type="button" disabled={!!saving} onClick={async () => { const r = confirmRestore; setConfirmRestore(null); setShowRevisions(false); if (r) await persist('restore', { revisionId: r.id }); }} className={`${btn} bg-[#1455C0] text-white`}>Restore into draft</button>
          </div>
        </div>
      </Modal>
      <Modal isOpen={confirmUnpublish} onClose={() => setConfirmUnpublish(false)} size="sm" title="Unpublish the course page?">
        <div className="space-y-3 text-xs text-slate-700">
          <p>The public page goes back to the course record&apos;s own content (title, description, batch details, inclusions, SEO). The course stays on sale; nothing is deleted and the draft is kept.</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmUnpublish(false)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
            <button type="button" onClick={async () => { setConfirmUnpublish(false); await persist('unpublish'); }} className={`${btn} bg-slate-800 text-white`}>Unpublish</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
