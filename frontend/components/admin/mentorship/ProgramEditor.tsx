'use client';

// Admin > Mentorship Programs > program editor (create / edit). All public program content is
// entered here; sessions and resources are private to enrolled students.
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ExternalLink, Info, Loader2, Plus, Save } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import RichEditor from '@/components/editor/RichEditor';
import MediaLibraryDialog from '@/components/editor/MediaLibraryDialog';
import { Field, FaqList, ImageField, RowTools, StringList, TitledList, input, labelCls, move, uid } from './fields';

type Program = Record<string, any>;
type Choices = { exams: Array<{ slug: string; name: string }>; testimonials: Array<{ id: number; studentName: string; title: string; exam: string; shown: boolean }> };

const EMPTY: Program = {
  name: '', slug: '', shortDescription: '', descriptionHtml: '', thumbnail: '', banner: '', examSlugs: [], studentLevel: '', duration: '',
  mentor: { name: '', title: '', bioHtml: '', photo: '', credentials: '' },
  whoShouldJoin: [], objectives: [], benefits: [], structure: [], sessionCount: null, sessionLengthMinutes: null, sessionFrequency: '',
  format: 'ONLINE', scheduleText: '', startDate: '', fee: 0, originalFee: null, seats: null, enrollmentStatus: 'COMING_SOON', featured: false,
  faqs: [], termsHtml: '', testimonialIds: [], seo: { title: '', description: '', ogImage: '' }, visibility: 'DRAFT', sessions: [], resources: [],
};

const TABS = [
  ['basics', 'Basics'], ['content', 'Overview & audience'], ['mentor', 'Mentor'], ['structure', 'Structure & sessions'],
  ['pricing', 'Pricing & enrolment'], ['faqs', 'FAQs & terms'], ['private', 'Students only'], ['seo', 'SEO'],
] as const;
type Tab = (typeof TABS)[number][0];

const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));

export default function ProgramEditor({ programId }: { programId: number | null }) {
  const router = useRouter();
  const [p, setP] = useState<Program | null>(programId ? null : { ...EMPTY });
  const [saved, setSaved] = useState(programId ? '' : JSON.stringify(EMPTY));
  const [choices, setChoices] = useState<Choices>({ exams: [], testimonials: [] });
  const [tab, setTab] = useState<Tab>('basics');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [issues, setIssues] = useState<Array<{ field: string; message: string }>>([]);
  const [imageFor, setImageFor] = useState<null | 'thumbnail' | 'banner' | 'mentor' | 'og'>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/admin/mentorship-programs');
        const j = await res.json();
        if (res.ok && j.success) setChoices(j.choices);
        if (programId) {
          const r2 = await apiClient(`/api/admin/mentorship-programs/${programId}`);
          const j2 = await r2.json();
          if (!r2.ok || !j2.success) throw new Error(j2.error || `HTTP ${r2.status}`);
          const prog = { ...EMPTY, ...j2.program, startDate: j2.program.startDate || '' };
          setP(prog);
          setSaved(JSON.stringify(prog));
        }
      } catch (e: any) {
        setNotice({ tone: 'error', text: e.message || 'Could not load the program.' });
      }
    })();
  }, [programId]);

  const dirty = p ? JSON.stringify(p) !== saved : false;
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!p) return <div className="p-6">{notice ? <p className="rounded-lg bg-red-50 p-4 text-sm font-semibold text-red-700">{notice.text}</p> : <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>}</div>;
  const set = (patch: Partial<Program>) => setP((x) => (x ? { ...x, ...patch } : x));
  const setMentor = (patch: Record<string, unknown>) => setP((x) => (x ? { ...x, mentor: { ...x.mentor, ...patch } } : x));

  const save = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const body = { ...p, fee: Number(p.fee) || 0 };
      const res = await apiClient(programId ? `/api/admin/mentorship-programs/${programId}` : '/api/admin/mentorship-programs', {
        method: programId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await res.json();
      setIssues(j.issues || []);
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      const prog = { ...EMPTY, ...j.program, startDate: j.program.startDate || '' };
      setP(prog);
      setSaved(JSON.stringify(prog));
      setNotice({ tone: 'ok', text: j.issues?.length ? 'Saved. Some values were cleared — see below.' : 'Saved.' });
      if (!programId) router.replace(`/admin/mentorship/${j.program.id}`);
    } catch (e: any) {
      setNotice({ tone: 'error', text: e.message || 'The program could not be saved.' });
    } finally {
      setBusy(false);
    }
  };

  const pickImage = (src: string) => {
    if (imageFor === 'thumbnail') set({ thumbnail: src });
    else if (imageFor === 'banner') set({ banner: src });
    else if (imageFor === 'mentor') setMentor({ photo: src });
    else if (imageFor === 'og') set({ seo: { ...p.seo, ogImage: src } });
    setImageFor(null);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link href="/admin/mentorship" className="mb-2 inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-purple-800"><ArrowLeft className="h-3.5 w-3.5" />Mentorship Programs</Link>
          <h1 className="text-2xl font-black text-slate-900">{programId ? p.name || 'Program' : 'New mentorship program'}</h1>
          <p className="mt-1 text-sm text-slate-500">
            <span className={`mr-2 inline-flex rounded-full px-2 py-0.5 text-[11px] font-black ${p.visibility === 'PUBLISHED' ? 'bg-emerald-100 text-emerald-800' : p.visibility === 'HIDDEN' ? 'bg-slate-200 text-slate-700' : 'bg-amber-100 text-amber-800'}`}>{p.visibility === 'PUBLISHED' ? 'Published' : p.visibility === 'HIDDEN' ? 'Hidden' : 'Draft'}</span>
            {dirty && <span className="font-bold text-amber-700">Unsaved changes</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {programId && p.visibility === 'PUBLISHED' && p.slug && <a href={`/mentorship/${p.slug}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><ExternalLink className="h-4 w-4" />View page</a>}
          <select aria-label="Visibility" value={p.visibility} onChange={(e) => set({ visibility: e.target.value })} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold">
            <option value="DRAFT">Draft</option>
            <option value="PUBLISHED">Published</option>
            <option value="HIDDEN">Hidden</option>
          </select>
          <button type="button" disabled={busy} onClick={save} className="inline-flex items-center gap-1.5 rounded-xl bg-purple-800 px-4 py-2 text-sm font-bold text-white hover:bg-purple-900 disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}Save</button>
        </div>
      </div>

      <p className="flex items-start gap-2 rounded-xl border border-purple-100 bg-purple-50/60 p-3 text-xs text-purple-900"><Info className="mt-0.5 h-4 w-4 shrink-0" />Draft and Hidden programs are not shown on the website. Published programs appear on /mentorship. Enter only real mentor details and outcomes — never invented credentials, results or reviews.</p>
      {notice && <p role="status" className={`rounded-xl px-4 py-3 text-sm font-semibold ${notice.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>{notice.text}</p>}
      {issues.length > 0 && <ul className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{issues.map((x, i) => <li key={i}><strong>{x.field}:</strong> {x.message}</li>)}</ul>}

      <div className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex gap-1 overflow-x-auto border-b border-slate-200 px-3" role="tablist">
          {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`-mb-px shrink-0 border-b-2 px-3 py-3 text-sm font-bold ${tab === id ? 'border-purple-700 text-purple-800' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{label}</button>)}
        </div>
        <div className="space-y-5 p-5">
          {tab === 'basics' && (
            <>
              <Field label="Program name" count={p.name.length} max={140}><input className={input} value={p.name} onChange={(e) => set({ name: e.target.value })} /></Field>
              <Field label="URL slug" hint={`/mentorship/${p.slug || '…'} — empty = made from the name. Exam slugs (bitsat, jee, …) are reserved for exam mentorship pages.`}><input className={`${input} font-mono`} value={p.slug} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} /></Field>
              <Field label="Short description" hint="Shown on program cards and in search results." count={p.shortDescription.length} max={400}><textarea className={`${input} min-h-[80px]`} value={p.shortDescription} onChange={(e) => set({ shortDescription: e.target.value })} /></Field>
              <div>
                <span className={labelCls}>Target exams</span>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {choices.exams.map((x) => {
                    const on = p.examSlugs.includes(x.slug);
                    return <label key={x.slug} className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={on} onChange={() => set({ examSlugs: on ? p.examSlugs.filter((s: string) => s !== x.slug) : [...p.examSlugs, x.slug] })} />{x.name}</label>;
                  })}
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Student level" hint="e.g. Class 12, Dropper, Class 11 & 12"><input className={input} value={p.studentLevel} maxLength={80} onChange={(e) => set({ studentLevel: e.target.value })} /></Field>
                <Field label="Duration" hint="e.g. 12 weeks, 6 months"><input className={input} value={p.duration} maxLength={80} onChange={(e) => set({ duration: e.target.value })} /></Field>
              </div>
              <label className="inline-flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={p.featured} onChange={(e) => set({ featured: e.target.checked })} />Featured (shown first on /mentorship)</label>
              <div className="grid gap-5 sm:grid-cols-2">
                <ImageField label="Thumbnail (cards)" value={p.thumbnail} onPick={() => setImageFor('thumbnail')} onClear={() => set({ thumbnail: '' })} />
                <ImageField label="Banner (program page)" value={p.banner} onPick={() => setImageFor('banner')} onClear={() => set({ banner: '' })} />
              </div>
            </>
          )}

          {tab === 'content' && (
            <>
              <Field label="Full description / overview"><RichEditor label="Program overview" value={p.descriptionHtml} onChange={(html) => set({ descriptionHtml: html })} minHeight={220} /></Field>
              <div><span className={labelCls}>Who should join</span><StringList value={p.whoShouldJoin} onChange={(v) => set({ whoShouldJoin: v })} placeholder="e.g. Class 12 students targeting BITSAT 2027" max={12} /></div>
              <div><span className={labelCls}>Learning objectives</span><StringList value={p.objectives} onChange={(v) => set({ objectives: v })} placeholder="e.g. A week-by-week revision plan for the full syllabus" /></div>
              <div><span className={labelCls}>Benefits</span><TitledList value={p.benefits} onChange={(v) => set({ benefits: v })} prefix="b" /></div>
              <div>
                <span className={labelCls}>Student testimonials shown on this program</span>
                <p className="mb-2 text-[11px] text-slate-500">Only approved, active video testimonials appear publicly. Manage them in Homepage Content.</p>
                <div className="flex flex-col gap-1.5">
                  {choices.testimonials.length === 0 && <p className="text-sm text-slate-500">No video testimonials yet.</p>}
                  {choices.testimonials.map((t) => {
                    const on = p.testimonialIds.includes(t.id);
                    return <label key={t.id} className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={on} onChange={() => set({ testimonialIds: on ? p.testimonialIds.filter((x: number) => x !== t.id) : [...p.testimonialIds, t.id] })} />{t.studentName} — {t.title} <span className="text-xs text-slate-400">({t.exam}{t.shown ? '' : ', not approved / inactive'})</span></label>;
                  })}
                </div>
              </div>
            </>
          )}

          {tab === 'mentor' && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Mentor name"><input className={input} value={p.mentor.name} maxLength={100} onChange={(e) => setMentor({ name: e.target.value })} /></Field>
                <Field label="Role / title"><input className={input} value={p.mentor.title} maxLength={140} onChange={(e) => setMentor({ title: e.target.value })} /></Field>
              </div>
              <ImageField label="Mentor photo" value={p.mentor.photo} onPick={() => setImageFor('mentor')} onClear={() => setMentor({ photo: '' })} />
              <Field label="Credentials" hint="Only verifiable facts (qualifications, years of teaching). Shown as written."><textarea className={`${input} min-h-[70px]`} value={p.mentor.credentials} maxLength={600} onChange={(e) => setMentor({ credentials: e.target.value })} /></Field>
              <Field label="Mentor bio"><RichEditor compact label="Mentor bio" value={p.mentor.bioHtml} onChange={(html) => setMentor({ bioHtml: html })} minHeight={140} /></Field>
            </>
          )}

          {tab === 'structure' && (
            <>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Number of sessions"><input type="number" min={1} className={input} value={p.sessionCount ?? ''} onChange={(e) => set({ sessionCount: numOrNull(e.target.value) })} /></Field>
                <Field label="Session length (minutes)"><input type="number" min={5} className={input} value={p.sessionLengthMinutes ?? ''} onChange={(e) => set({ sessionLengthMinutes: numOrNull(e.target.value) })} /></Field>
                <Field label="Frequency" hint="e.g. Weekly, Twice a week"><input className={input} value={p.sessionFrequency} maxLength={80} onChange={(e) => set({ sessionFrequency: e.target.value })} /></Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Format">
                  <select className={input} value={p.format} onChange={(e) => set({ format: e.target.value })}>
                    <option value="ONLINE">Online</option><option value="OFFLINE">In person</option><option value="HYBRID">Online + in person</option>
                  </select>
                </Field>
                <Field label="Start date (optional)"><input type="date" className={input} value={p.startDate || ''} onChange={(e) => set({ startDate: e.target.value })} /></Field>
              </div>
              <Field label="Schedule" hint="Shown publicly, e.g. Saturdays 6–7 pm IST from 5 January."><textarea className={`${input} min-h-[60px]`} value={p.scheduleText} maxLength={600} onChange={(e) => set({ scheduleText: e.target.value })} /></Field>
              <div><span className={labelCls}>Program structure (modules / phases)</span><TitledList value={p.structure} onChange={(v) => set({ structure: v })} prefix="s" max={24} titleLabel="Module / phase" textLabel="What happens in it" /></div>
            </>
          )}

          {tab === 'pricing' && (
            <>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Fee (₹, GST inclusive)" hint="0 = free program (enrolment without payment)."><input type="number" min={0} step="1" className={input} value={p.fee} onChange={(e) => set({ fee: e.target.value })} /></Field>
                <Field label="Original fee (optional)" hint="Shown struck through when higher than the fee."><input type="number" min={0} className={input} value={p.originalFee ?? ''} onChange={(e) => set({ originalFee: numOrNull(e.target.value) })} /></Field>
                <Field label="Seats (optional)" hint="Empty = no limit."><input type="number" min={1} className={input} value={p.seats ?? ''} onChange={(e) => set({ seats: numOrNull(e.target.value) })} /></Field>
              </div>
              <Field label="Enrolment status">
                <select className={input} value={p.enrollmentStatus} onChange={(e) => set({ enrollmentStatus: e.target.value })}>
                  <option value="OPEN">Open</option><option value="WAITLIST">Waitlist (enquiries only)</option><option value="CLOSED">Closed</option><option value="COMING_SOON">Coming soon</option>
                </select>
              </Field>
              <p className="text-[11px] text-slate-500">Paid programs are bought through the normal checkout; access is granted only after the payment is verified by the server. Online payments follow the site&apos;s payment settings.</p>
            </>
          )}

          {tab === 'faqs' && (
            <>
              <div><span className={labelCls}>FAQs</span><FaqList value={p.faqs} onChange={(v) => set({ faqs: v })} /></div>
              <Field label="Terms and conditions"><RichEditor compact label="Program terms" value={p.termsHtml} onChange={(html) => set({ termsHtml: html })} minHeight={140} /></Field>
            </>
          )}

          {tab === 'private' && (
            <>
              <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">Visible only to enrolled students in their dashboard. Meeting links must be https links and are never shown on public pages.</p>
              <div className="space-y-3">
                <span className={labelCls}>Sessions</span>
                {p.sessions.map((s: any, i: number) => (
                  <div key={s.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
                    <div className="flex items-center gap-2">
                      <input className={input} placeholder="Session title" value={s.title} maxLength={140} onChange={(e) => set({ sessions: p.sessions.map((x: any) => (x.id === s.id ? { ...x, title: e.target.value } : x)) })} />
                      <RowTools i={i} n={p.sessions.length} onMove={(d) => set({ sessions: move(p.sessions, i, d) })} onDelete={() => set({ sessions: p.sessions.filter((x: any) => x.id !== s.id) })} />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-[1fr_120px_1.5fr]">
                      <input type="datetime-local" aria-label="Starts at" className={input} value={s.startsAt ? toLocal(s.startsAt) : ''} onChange={(e) => set({ sessions: p.sessions.map((x: any) => (x.id === s.id ? { ...x, startsAt: e.target.value ? new Date(e.target.value).toISOString() : null } : x)) })} />
                      <input type="number" aria-label="Minutes" placeholder="Minutes" className={input} value={s.durationMinutes ?? ''} onChange={(e) => set({ sessions: p.sessions.map((x: any) => (x.id === s.id ? { ...x, durationMinutes: numOrNull(e.target.value) } : x)) })} />
                      <input aria-label="Meeting link" placeholder="https://meet…" className={input} value={s.meetingUrl} onChange={(e) => set({ sessions: p.sessions.map((x: any) => (x.id === s.id ? { ...x, meetingUrl: e.target.value } : x)) })} />
                    </div>
                  </div>
                ))}
                <button type="button" onClick={() => set({ sessions: [...p.sessions, { id: uid('sess'), title: '', startsAt: null, durationMinutes: p.sessionLengthMinutes, meetingUrl: '', notes: '' }] })} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Plus className="h-3.5 w-3.5" />Add session</button>
              </div>
              <div className="space-y-3">
                <span className={labelCls}>Resources</span>
                {p.resources.map((r: any, i: number) => (
                  <div key={r.id} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input className={input} placeholder="Title" value={r.title} maxLength={140} onChange={(e) => set({ resources: p.resources.map((x: any) => (x.id === r.id ? { ...x, title: e.target.value } : x)) })} />
                    <input className={input} placeholder="/student/… or https://…" value={r.url} onChange={(e) => set({ resources: p.resources.map((x: any) => (x.id === r.id ? { ...x, url: e.target.value } : x)) })} />
                    <RowTools i={i} n={p.resources.length} onMove={(d) => set({ resources: move(p.resources, i, d) })} onDelete={() => set({ resources: p.resources.filter((x: any) => x.id !== r.id) })} />
                  </div>
                ))}
                <button type="button" onClick={() => set({ resources: [...p.resources, { id: uid('res'), title: '', url: '' }] })} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"><Plus className="h-3.5 w-3.5" />Add resource</button>
              </div>
            </>
          )}

          {tab === 'seo' && (
            <>
              <Field label="SEO title" hint="Empty = “<program name> | 10Q Challenge”." count={p.seo.title.length} max={60}><input className={input} value={p.seo.title} maxLength={120} onChange={(e) => set({ seo: { ...p.seo, title: e.target.value } })} /></Field>
              <Field label="Meta description" hint="Empty = the short description." count={p.seo.description.length} max={160}><textarea className={`${input} min-h-[70px]`} value={p.seo.description} maxLength={320} onChange={(e) => set({ seo: { ...p.seo, description: e.target.value } })} /></Field>
              <ImageField label="Social image" value={p.seo.ogImage} onPick={() => setImageFor('og')} onClear={() => set({ seo: { ...p.seo, ogImage: '' } })} hint="Empty = the banner or thumbnail." />
            </>
          )}
        </div>
      </div>

      <MediaLibraryDialog open={imageFor !== null} simple title="Choose image" onClose={() => setImageFor(null)} onSelect={(r) => pickImage(r.src)} />
    </div>
  );
}

function toLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
