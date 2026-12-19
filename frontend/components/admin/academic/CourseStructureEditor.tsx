'use client';
// ==============================================================================
// Course Structure editor: Course -> Subjects -> Chapters -> Topics, with videos and documents
// placed at every level. Reuses library masters (no copies), keeps order per context (saved on
// the server through /api/admin/ordering) and removes placements without deleting any master.
// ==============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChevronDown, ChevronRight, FileText, ListOrdered, Plus, RefreshCw, Search, Video, X } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { Modal } from '@/components/admin/ui/Modal';
import { ReorderList } from '@/components/admin/ordering/ReorderList';

type Level = 'COURSE' | 'SUBJECT' | 'CHAPTER' | 'TOPIC';
interface Res { key: string; kind: 'VIDEO' | 'DOCUMENT'; resourceId: number; assignmentId: number | null; title: string; status: string; level: Level; displayOrder: number; own: boolean }
interface TopicNode { topicId: number; topicName: string; placementId: number | null; origin: boolean; archived: boolean; isActive: boolean; displayOrder: number; resources: Res[] }
interface ChapterNode { chapterId: number; chapterName: string; placementId: number | null; origin: boolean; homeCourseId: number; archived: boolean; isActive: boolean; displayOrder: number; resources: Res[]; topics: TopicNode[] }
interface SubjectNode { subjectId: number; subjectName: string; archived: boolean; displayOrder: number; resources: Res[]; chapters: ChapterNode[] }
interface Structure { course: { id: number; title: string; isActive: boolean }; resources: Res[]; subjects: SubjectNode[]; unassignedChapters: Array<{ chapterId: number; chapterName: string; subjectId: number }> }
interface Ctx { level: Level; subjectId?: number; chapterId?: number; topicId?: number; label: string }

const btn = 'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-colors disabled:opacity-50';
const input = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-[#1455C0] focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20';

export function CourseStructureEditor({ courseId }: { courseId: number }) {
  const [data, setData] = useState<Structure | null>(null);
  const [allSubjects, setAllSubjects] = useState<Array<{ id: number; name: string; archived?: boolean }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [reorder, setReorder] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [picker, setPicker] = useState<Ctx | null>(null);
  const [addChapterFor, setAddChapterFor] = useState<SubjectNode | null>(null);
  const [addTopicFor, setAddTopicFor] = useState<ChapterNode | null>(null);
  const [newSubject, setNewSubject] = useState('');
  const [confirm, setConfirm] = useState<{ title: string; body: string; run: () => Promise<void> } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/academic/structure/${courseId}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      setData(j.data);
      setAllSubjects(j.options?.subjects || []);
    } catch (e: any) {
      setError(e?.message || 'The course structure could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [courseId]);

  useEffect(() => { void load(); }, [load]);

  const refresh = async () => { setToken((t) => t + 1); await load(); };
  const flash = (m: string) => { setNotice(m); setTimeout(() => setNotice(null), 6000); };
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const call = async (url: string, init: RequestInit, okMsg: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient(url, init);
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.success === false) throw new Error(j.error || `HTTP ${res.status}`);
      flash(okMsg);
      await refresh();
      return true;
    } catch (e: any) {
      setError(e?.message || 'The change was not saved.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const ask = (title: string, body: string, run: () => Promise<void>) => setConfirm({ title, body, run });

  const unassigned = useMemo(() => {
    const have = new Set((data?.subjects || []).map((s) => s.subjectId));
    return allSubjects.filter((s) => !have.has(s.id) && !s.archived);
  }, [data, allSubjects]);

  const resourceList = (list: Res[], ctx: Ctx) => {
    const rk = `res:${ctx.level}:${ctx.subjectId || ''}:${ctx.chapterId || ''}:${ctx.topicId || ''}`;
    return (
      <div className="space-y-1.5" data-resources={rk}>
        {list.length === 0 && <p className="text-[11px] text-slate-500">No videos or documents at this level.</p>}
        {list.map((r) => (
          <div key={`${r.kind}-${r.key}`} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
            <span className="flex min-w-0 items-center gap-1.5">
              {r.kind === 'VIDEO' ? <Video className="h-3.5 w-3.5 shrink-0 text-indigo-600" aria-hidden="true" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-rose-600" aria-hidden="true" />}
              <span className="truncate font-semibold text-slate-800">{r.title}</span>
              {r.status !== 'Published' && <span className="rounded bg-amber-100 px-1 text-[9px] font-black uppercase text-amber-800">{r.status}</span>}
              {r.own && <span className="rounded bg-slate-200 px-1 text-[9px] font-black uppercase text-slate-600" title="Placed by the master record itself (edit it in the Video / Document Master)">own</span>}
            </span>
            {r.assignmentId ? (
              <button type="button" disabled={busy} aria-label={`Remove ${r.title} from ${ctx.label}`} onClick={() => ask(`Remove '${r.title}' from ${ctx.label}?`, 'Only this placement is removed. The master record, its file or Vimeo link, its other placements and student progress history are kept.', async () => { await call(`/api/admin/library/${r.kind === 'VIDEO' ? 'videos' : 'documents'}/assignments/${r.assignmentId}`, { method: 'DELETE' }, `Removed from ${ctx.label}.`); })} className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700"><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
            ) : null}
          </div>
        ))}
        <div className="flex flex-wrap gap-1.5 pt-1">
          <button type="button" onClick={() => setPicker(ctx)} className={`${btn} border border-dashed border-[#1455C0] text-[#1455C0] hover:bg-blue-50`}><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add videos / documents</button>
          {list.some((r) => r.kind === 'VIDEO') && <button type="button" onClick={() => setReorder(reorder === `${rk}:VIDEO` ? null : `${rk}:VIDEO`)} className={`${btn} border border-slate-300 text-slate-700`}><ListOrdered className="h-3.5 w-3.5" aria-hidden="true" /> Order videos</button>}
          {list.some((r) => r.kind === 'DOCUMENT') && <button type="button" onClick={() => setReorder(reorder === `${rk}:DOCUMENT` ? null : `${rk}:DOCUMENT`)} className={`${btn} border border-slate-300 text-slate-700`}><ListOrdered className="h-3.5 w-3.5" aria-hidden="true" /> Order documents</button>}
        </div>
        {(['VIDEO', 'DOCUMENT'] as const).map((kind) => reorder === `${rk}:${kind}` && (
          <ReorderList key={kind} scope="resources" title={`${kind === 'VIDEO' ? 'Video' : 'Document'} order — ${ctx.label}`} reloadToken={token}
            context={{ kind, courseId, level: ctx.level, subjectId: ctx.subjectId, chapterId: ctx.chapterId, topicId: ctx.topicId }} onSaved={() => void load()} />
        ))}
      </div>
    );
  };

  if (loading && !data) return <p className="p-6 text-sm text-slate-500">Loading course structure…</p>;
  if (!data) return <p role="alert" className="p-6 text-sm font-semibold text-red-700">{error}</p>;

  return (
    <div className="space-y-5" data-course-structure={courseId}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link href="/admin/courses/structure" className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800"><ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> All courses</Link>
          <h1 className="text-xl font-black text-[#172B4D]">Course structure · {data.course.title}</h1>
          <p className="mt-1 max-w-2xl text-xs text-slate-600">Subjects, chapters and topics come from the libraries and are reused, not copied. Order is saved per course; removing something here never deletes the master record.</p>
        </div>
        <button type="button" onClick={() => void refresh()} className={`${btn} border border-slate-300 bg-white text-slate-700`}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh</button>
      </div>

      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">{notice}</div>}
      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-800">{error}</div>}

      <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="course-res">
        <h2 id="course-res" className="mb-2 text-sm font-black text-slate-900">Course resources</h2>
        <p className="mb-2 text-[11px] text-slate-500">Shown to students first, above all subjects.</p>
        {resourceList(data.resources, { level: 'COURSE', label: 'the course' })}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3" aria-labelledby="subjects-h">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="subjects-h" className="text-sm font-black text-slate-900">Subjects ({data.subjects.length})</h2>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Subject to assign" className={input} value={newSubject} onChange={(e) => setNewSubject(e.target.value)}>
              <option value="">Assign a subject…</option>
              {unassigned.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <button type="button" disabled={!newSubject || busy} onClick={async () => { if (await call('/api/admin/academic/course-subjects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseId, subjectId: Number(newSubject) }) }, 'Subject assigned.')) setNewSubject(''); }} className={`${btn} bg-[#1455C0] text-white`}><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Assign</button>
            <button type="button" onClick={() => setReorder(reorder === 'subjects' ? null : 'subjects')} className={`${btn} border border-slate-300 text-slate-700`}><ListOrdered className="h-3.5 w-3.5" aria-hidden="true" /> Order subjects</button>
          </div>
        </div>
        {reorder === 'subjects' && <ReorderList scope="course-subjects" title="Subject order in this course" context={{ courseId }} reloadToken={token} onSaved={() => void load()} />}
        {data.unassignedChapters.length > 0 && (
          <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">{data.unassignedChapters.length} chapter(s) sit under a subject that is no longer assigned to this course: {data.unassignedChapters.map((c) => c.chapterName).join(', ')}. Re-assign the subject to show them.</p>
        )}

        {data.subjects.map((s) => {
          const sk = `s${s.subjectId}`;
          return (
            <div key={s.subjectId} className="rounded-xl border border-slate-200" data-subject={s.subjectId}>
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2">
                <button type="button" onClick={() => toggle(sk)} aria-expanded={open.has(sk)} className="flex items-center gap-1.5 text-sm font-black text-slate-900">
                  {open.has(sk) ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                  {s.subjectName}
                  <span className="text-[11px] font-semibold text-slate-500">· {s.chapters.length} chapter(s)</span>
                  {s.archived && <span className="rounded bg-slate-200 px-1 text-[9px] font-black uppercase text-slate-600">archived</span>}
                </button>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => setAddChapterFor(s)} className={`${btn} border border-dashed border-[#1455C0] text-[#1455C0]`}><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add chapter</button>
                  <button type="button" onClick={() => setReorder(reorder === `ch:${s.subjectId}` ? null : `ch:${s.subjectId}`)} className={`${btn} border border-slate-300 text-slate-700`}><ListOrdered className="h-3.5 w-3.5" aria-hidden="true" /> Order chapters</button>
                  <button type="button" disabled={busy} onClick={() => ask(`Remove '${s.subjectName}' from this course?`, 'The subject master is not deleted. The server refuses this while chapters or subject-level resources are still placed under it in this course.', async () => { await call(`/api/admin/academic/course-subjects?courseId=${courseId}&subjectId=${s.subjectId}`, { method: 'DELETE' }, 'Subject removed from the course.'); })} className={`${btn} border border-red-200 text-red-700`}><X className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                </div>
              </div>
              {reorder === `ch:${s.subjectId}` && <div className="p-3"><ReorderList scope="chapters" title={`Chapter order — ${s.subjectName}`} context={{ courseId, subjectId: s.subjectId }} reloadToken={token} onSaved={() => void load()} /></div>}
              {open.has(sk) && (
                <div className="space-y-3 p-3">
                  <div className="rounded-lg bg-slate-50/70 p-2.5">
                    <h3 className="mb-1.5 text-[11px] font-black uppercase tracking-wider text-slate-500">Subject resources</h3>
                    {resourceList(s.resources, { level: 'SUBJECT', subjectId: s.subjectId, label: s.subjectName })}
                  </div>
                  {s.chapters.length === 0 && <p className="text-[11px] text-slate-500">No chapters yet. Use “Add chapter”.</p>}
                  {s.chapters.map((c, ci) => {
                    const ck = `c${c.chapterId}`;
                    return (
                      <div key={c.chapterId} className="rounded-lg border border-slate-200" data-chapter={c.chapterId}>
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <button type="button" onClick={() => toggle(ck)} aria-expanded={open.has(ck)} className="flex min-w-0 items-center gap-1.5 text-xs font-black text-slate-900">
                            {open.has(ck) ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                            <span className="text-slate-400">{ci + 1}.</span> <span className="truncate">{c.chapterName}</span>
                            <span className="text-[11px] font-semibold text-slate-500">· {c.topics.length} topic(s) · {c.resources.length} resource(s)</span>
                            {c.origin ? <span className="rounded bg-slate-200 px-1 text-[9px] font-black uppercase text-slate-600">home</span> : <span className="rounded bg-indigo-100 px-1 text-[9px] font-black uppercase text-indigo-700">reused</span>}
                            {c.archived && <span className="rounded bg-slate-200 px-1 text-[9px] font-black uppercase text-slate-600">archived</span>}
                            {!c.isActive && <span className="rounded bg-amber-100 px-1 text-[9px] font-black uppercase text-amber-800">inactive</span>}
                          </button>
                          <div className="flex flex-wrap gap-1.5">
                            <button type="button" onClick={() => setAddTopicFor(c)} className={`${btn} border border-dashed border-[#1455C0] text-[#1455C0]`}><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add topic</button>
                            <button type="button" onClick={() => setReorder(reorder === `tp:${c.chapterId}` ? null : `tp:${c.chapterId}`)} className={`${btn} border border-slate-300 text-slate-700`}><ListOrdered className="h-3.5 w-3.5" aria-hidden="true" /> Order topics</button>
                            {!c.origin && c.placementId && (
                              <button type="button" disabled={busy} onClick={() => ask(`Remove '${c.chapterName}' from this course?`, 'Only this placement is removed; the chapter master and its home course are unchanged. Remove its topics and resources in this course first.', async () => { await call(`/api/admin/academic/placements/chapter/${c.placementId}`, { method: 'DELETE' }, 'Chapter removed from this course.'); })} className={`${btn} border border-red-200 text-red-700`}><X className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                            )}
                          </div>
                        </div>
                        {reorder === `tp:${c.chapterId}` && <div className="px-3 pb-3"><ReorderList scope="topics" title={`Topic order — ${c.chapterName}`} context={{ courseId, chapterId: c.chapterId }} reloadToken={token} onSaved={() => void load()} /></div>}
                        {open.has(ck) && (
                          <div className="space-y-2 border-t border-slate-100 p-3">
                            <div className="rounded-lg bg-slate-50/70 p-2.5">
                              <h4 className="mb-1.5 text-[11px] font-black uppercase tracking-wider text-slate-500">Chapter resources</h4>
                              {resourceList(c.resources, { level: 'CHAPTER', subjectId: s.subjectId, chapterId: c.chapterId, label: c.chapterName })}
                            </div>
                            {c.topics.map((t, ti) => {
                              const tk = `t${c.chapterId}-${t.topicId}`;
                              return (
                                <div key={t.topicId} className="rounded-lg border border-slate-100 bg-white" data-topic={t.topicId}>
                                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                                    <button type="button" onClick={() => toggle(tk)} aria-expanded={open.has(tk)} className="flex min-w-0 items-center gap-1.5 text-xs font-bold text-slate-800">
                                      {open.has(tk) ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                                      <span className="text-slate-400">{ti + 1}.</span> <span className="truncate">{t.topicName}</span>
                                      <span className="text-[11px] font-semibold text-slate-500">· {t.resources.length} resource(s)</span>
                                      {!t.origin && <span className="rounded bg-indigo-100 px-1 text-[9px] font-black uppercase text-indigo-700">reused</span>}
                                      {t.archived && <span className="rounded bg-slate-200 px-1 text-[9px] font-black uppercase text-slate-600">archived</span>}
                                    </button>
                                    {!t.origin && t.placementId && (
                                      <button type="button" disabled={busy} onClick={() => ask(`Remove '${t.topicName}' from this course?`, 'Only this placement is removed; the topic master and its home course are unchanged.', async () => { await call(`/api/admin/academic/placements/topic/${t.placementId}`, { method: 'DELETE' }, 'Topic removed from this course.'); })} className={`${btn} border border-red-200 text-red-700`}><X className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                                    )}
                                  </div>
                                  {open.has(tk) && (
                                    <div className="border-t border-slate-100 p-2.5">
                                      {resourceList(t.resources, { level: 'TOPIC', subjectId: s.subjectId, chapterId: c.chapterId, topicId: t.topicId, label: t.topicName })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </section>

      {picker && <ResourcePicker courseId={courseId} ctx={picker} onClose={() => setPicker(null)} onDone={async (m) => { setPicker(null); flash(m); await refresh(); }} />}
      {addChapterFor && <AddMasterModal mode="chapter" courseId={courseId} subject={addChapterFor} existing={new Set(data.subjects.flatMap((x) => x.chapters.map((c) => c.chapterId)))} onClose={() => setAddChapterFor(null)} onDone={async (m) => { setAddChapterFor(null); flash(m); await refresh(); }} />}
      {addTopicFor && <AddMasterModal mode="topic" courseId={courseId} chapter={addTopicFor} existing={new Set(data.subjects.flatMap((x) => x.chapters.flatMap((c) => c.topics.map((t) => t.topicId))))} onClose={() => setAddTopicFor(null)} onDone={async (m) => { setAddTopicFor(null); flash(m); await refresh(); }} />}

      <Modal isOpen={!!confirm} onClose={() => setConfirm(null)} size="sm" title={confirm?.title || ''}>
        {confirm && (
          <div className="space-y-4">
            <p className="text-xs text-slate-700">{confirm.body}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirm(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy} onClick={async () => { const c = confirm; setConfirm(null); await c.run(); }} className={`${btn} bg-[#1455C0] text-white`}>Confirm</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

/** Add existing videos / documents from the libraries to one context (bulk, all-or-nothing). */
function ResourcePicker({ courseId, ctx, onClose, onDone }: { courseId: number; ctx: Ctx; onClose: () => void; onDone: (msg: string) => void }) {
  const [kind, setKind] = useState<'videos' | 'documents'>('videos');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Array<{ id: number; title: string; status: string; vimeoVideoId?: string; originalFilename?: string | null }>>([]);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const res = await apiClient(`/api/admin/library/${kind}?q=${encodeURIComponent(q)}`, { cache: 'no-store' });
        const j = await res.json();
        if (res.ok && j.success) setItems(j.data.filter((i: any) => i.status !== 'Archived'));
      } catch { setErr('The library could not be loaded.'); }
    }, 250);
    return () => clearTimeout(t);
  }, [kind, q]);

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiClient(`/api/admin/library/${kind}/bulk-assign`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resourceIds: [...sel], destinations: [{ courseId, subjectId: ctx.subjectId ?? null, chapterId: ctx.chapterId ?? null, topicId: ctx.topicId ?? null }] }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) { setErr((j.errors && j.errors.join(' · ')) || j.error || `HTTP ${res.status}`); return; }
      onDone(`${j.created + j.reactivated} ${kind === 'videos' ? 'video' : 'document'}(s) added to ${ctx.label}. Same master records, no copies.`);
    } catch {
      setErr('Network error: nothing was saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="lg" title={`Add to ${ctx.label}`} description="Select one or more library records. They are added at the end of this level's order.">
      <div className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="inline-flex rounded-lg border border-slate-300 p-0.5" role="tablist">
            {(['videos', 'documents'] as const).map((k) => (
              <button key={k} role="tab" aria-selected={kind === k} type="button" onClick={() => { setKind(k); setSel(new Set()); }} className={`rounded-md px-3 py-1.5 text-xs font-bold ${kind === k ? 'bg-[#1455C0] text-white' : 'text-slate-700'}`}>{k === 'videos' ? 'Videos' : 'Documents'}</button>
            ))}
          </div>
          <label className="relative flex-1">
            <span className="sr-only">Search</span>
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <input className={`${input} w-full pl-8`} placeholder="Search the library…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        </div>
        <ul className="max-h-[50vh] space-y-1 overflow-y-auto">
          {items.map((i) => (
            <li key={i.id}>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-50">
                <input type="checkbox" checked={sel.has(i.id)} onChange={(e) => setSel((s) => { const n = new Set(s); e.target.checked ? n.add(i.id) : n.delete(i.id); return n; })} />
                <span className="min-w-0 flex-1 truncate font-semibold text-slate-800">#{i.id} · {i.title}</span>
                {i.status !== 'Published' && <span className="rounded bg-amber-100 px-1 text-[9px] font-black uppercase text-amber-800">{i.status}</span>}
              </label>
            </li>
          ))}
          {items.length === 0 && <li className="p-3 text-xs text-slate-500">Nothing found.</li>}
        </ul>
        {err && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">{err}</p>}
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button type="button" onClick={onClose} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
          <button type="button" disabled={busy || sel.size === 0} onClick={submit} className={`${btn} bg-[#1455C0] text-white`}>{busy ? 'Adding…' : `Add ${sel.size} selected`}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Add an existing Chapter (under a subject) or Topic (under a chapter) master to this course. */
function AddMasterModal(props: { mode: 'chapter' | 'topic'; courseId: number; subject?: SubjectNode; chapter?: ChapterNode; existing: Set<number>; onClose: () => void; onDone: (msg: string) => void }) {
  const { mode, courseId, subject, chapter, existing, onClose, onDone } = props;
  const [rows, setRows] = useState<Array<{ id: number; name: string; archived: boolean; subjectName?: string; chapterName?: string; usageCount: number }>>([]);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<number | null>(null);
  const [includeTopics, setIncludeTopics] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const res = await apiClient(`/api/admin/academic/library/${mode === 'chapter' ? 'chapters' : 'topics'}?status=active&q=${encodeURIComponent(q)}`, { cache: 'no-store' });
        const j = await res.json();
        if (res.ok && j.success) setRows(j.data.filter((r: any) => !existing.has(r.id)));
      } catch { setErr('The library could not be loaded.'); }
    }, 250);
    return () => clearTimeout(t);
  }, [mode, q, existing]);

  const submit = async () => {
    if (!pick) return;
    setBusy(true);
    setErr(null);
    try {
      const body = mode === 'chapter'
        ? { type: 'chapter', courseId, subjectId: subject!.subjectId, chapterId: pick, includeTopics }
        : { type: 'topic', courseId, chapterId: chapter!.chapterId, topicId: pick };
      const res = await apiClient('/api/admin/academic/placements', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) { setErr(j.error || `HTTP ${res.status}`); return; }
      onDone(mode === 'chapter' ? `Chapter added${j.data?.topicsPlaced ? ` with ${j.data.topicsPlaced} topic(s)` : ''}. Same master, no copy.` : 'Topic added. Same master, no copy.');
    } catch {
      setErr('Network error: nothing was saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="lg" title={mode === 'chapter' ? `Add an existing chapter to ${subject?.subjectName}` : `Add an existing topic to ${chapter?.chapterName}`} description="Pick a master from the library. To create a brand-new one, use the Chapter / Topic Master first.">
      <div className="space-y-3">
        <label className="relative block">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <input className={`${input} w-full pl-8`} placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <ul className="max-h-[45vh] space-y-1 overflow-y-auto" role="radiogroup">
          {rows.map((r) => (
            <li key={r.id}>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-50">
                <input type="radio" name="pick" checked={pick === r.id} onChange={() => setPick(r.id)} />
                <span className="min-w-0 flex-1 truncate font-semibold text-slate-800">#{r.id} · {r.name}</span>
                <span className="shrink-0 text-[10px] text-slate-500">{r.subjectName || r.chapterName} · used {r.usageCount}×</span>
              </label>
            </li>
          ))}
          {rows.length === 0 && <li className="p-3 text-xs text-slate-500">Nothing to add.</li>}
        </ul>
        {mode === 'chapter' && (
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700"><input type="checkbox" checked={includeTopics} onChange={(e) => setIncludeTopics(e.target.checked)} /> Also add the chapter&apos;s topics</label>
        )}
        {err && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">{err}</p>}
        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button type="button" onClick={onClose} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
          <button type="button" disabled={busy || !pick} onClick={submit} className={`${btn} bg-[#1455C0] text-white`}>{busy ? 'Adding…' : 'Add'}</button>
        </div>
      </div>
    </Modal>
  );
}
