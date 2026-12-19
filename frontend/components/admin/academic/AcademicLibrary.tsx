'use client';
// ==============================================================================
// Subject / Chapter / Topic Library: reusable academic masters with their usage.
// One master record, many placements. Archive keeps every existing placement working but blocks new
// ones; removing a placement never deletes the master. Every action is server-validated; the
// screen only reports success after the server confirmed it.
// ==============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Archive, ArchiveRestore, Link2, Pencil, Plus, RefreshCw, Search, X } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { Modal } from '@/components/admin/ui/Modal';
import type { HierarchyOptions } from '@/components/admin/library/DestinationPicker';

type Kind = 'subjects' | 'chapters' | 'topics';

interface PlacementChip {
  placementId: number | null;
  origin: boolean;
  courseId: number;
  courseTitle: string;
  subjectName?: string;
  chapterName?: string;
}

interface Row {
  id: number;
  name: string;
  code: string;
  description: string;
  isActive: boolean;
  archived: boolean;
  updatedAt?: string;
  usageCount: number;
  courses?: Array<{ id: number; title: string }>;
  placements?: PlacementChip[];
  subjectName?: string;
  chapterName?: string;
  chapters?: number;
  topics?: number;
  videos: number;
  documents: number;
}

const META: Record<Kind, { title: string; noun: string; masterHref: string; blurb: string }> = {
  subjects: { title: 'Subject Library', noun: 'subject', masterHref: '/admin/subjects', blurb: 'One subject master, assigned to any number of courses. Removing a subject from a course never deletes the subject.' },
  chapters: { title: 'Chapter Library', noun: 'chapter', masterHref: '/admin/chapters', blurb: 'Reusable chapter masters. Place an existing chapter in another course (same id, no copy); every course keeps its own order and resources.' },
  topics: { title: 'Topic Library', noun: 'topic', masterHref: '/admin/topics', blurb: 'Reusable topic masters. A topic can appear once per course, under any chapter placed in that course; progress is kept per course.' },
};

const input = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-[#1455C0] focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20';
const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-colors disabled:opacity-50';

export function AcademicLibrary({ kind }: { kind: Kind }) {
  const meta = META[kind];
  const [rows, setRows] = useState<Row[]>([]);
  const [options, setOptions] = useState<HierarchyOptions & { courseSubjects?: any[] }>({ courses: [], subjects: [], chapters: [], topics: [] });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'archived'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [assignFor, setAssignFor] = useState<Row | null>(null);
  const [form, setForm] = useState({ courseId: '', subjectId: '', chapterId: '', includeTopics: true });
  const [formError, setFormError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; body: string; run: () => Promise<void> } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/academic/library/${kind}?q=${encodeURIComponent(q)}&status=${status}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      setRows(j.data);
      setOptions(j.options);
    } catch (e: any) {
      setError(e?.message || 'The library could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [kind, q, status]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const flash = (m: string) => { setNotice(m); setTimeout(() => setNotice(null), 6000); };

  const call = async (url: string, init: RequestInit, okMsg: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient(url, init);
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.success === false) throw new Error(j.error || `HTTP ${res.status}`);
      flash(okMsg);
      await load();
      return true;
    } catch (e: any) {
      setError(e?.message || 'The change was not saved.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const setArchived = (r: Row, archived: boolean) =>
    setConfirm({
      title: archived ? `Archive '${r.name}'?` : `Restore '${r.name}'?`,
      body: archived
        ? `Its ${r.usageCount} existing placement(s), resources and student progress stay exactly as they are. An archived ${meta.noun} cannot be newly assigned until it is restored.`
        : `'${r.name}' can be assigned to courses again.`,
      run: async () => { await call(`/api/admin/${kind}/${r.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived }) }, archived ? 'Archived. Existing placements are unchanged.' : 'Restored.'); },
    });

  const removePlacement = (r: Row, p: PlacementChip) =>
    setConfirm({
      title: `Remove '${r.name}' from ${p.courseTitle}?`,
      body: `Only this placement is removed. The ${meta.noun} master, its other placements and all historical student progress are kept.`,
      run: async () => {
        if (kind === 'subjects') {
          await call(`/api/admin/academic/course-subjects?courseId=${p.courseId}&subjectId=${r.id}`, { method: 'DELETE' }, `Removed from ${p.courseTitle}. The subject master is unchanged.`);
        } else {
          await call(`/api/admin/academic/placements/${kind === 'chapters' ? 'chapter' : 'topic'}/${p.placementId}`, { method: 'DELETE' }, `Removed from ${p.courseTitle}. The ${meta.noun} master is unchanged.`);
        }
      },
    });

  const submitAssign = async () => {
    if (!assignFor) return;
    setFormError(null);
    const courseId = Number(form.courseId);
    if (!courseId) return setFormError('Select a course.');
    let url = '';
    let body: any = {};
    if (kind === 'subjects') {
      url = '/api/admin/academic/course-subjects';
      body = { courseId, subjectId: assignFor.id };
    } else if (kind === 'chapters') {
      if (!Number(form.subjectId)) return setFormError('Select the subject this chapter goes under in that course.');
      url = '/api/admin/academic/placements';
      body = { type: 'chapter', courseId, subjectId: Number(form.subjectId), chapterId: assignFor.id, includeTopics: form.includeTopics };
    } else {
      if (!Number(form.chapterId)) return setFormError('Select the chapter this topic goes under in that course.');
      url = '/api/admin/academic/placements';
      body = { type: 'topic', courseId, chapterId: Number(form.chapterId), topicId: assignFor.id };
    }
    setBusy(true);
    try {
      const res = await apiClient(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) { setFormError(j.error || `HTTP ${res.status}`); return; }
      const extra = kind === 'chapters' && j.data?.topicsPlaced ? ` ${j.data.topicsPlaced} topic(s) placed with it.` : '';
      flash(`'${assignFor.name}' added to ${options.courses.find((c) => c.id === courseId)?.title || 'the course'}.${extra} Same master record, no copy.`);
      setAssignFor(null);
      await load();
    } catch (e: any) {
      setFormError(e?.message || 'Network error: nothing was saved.');
    } finally {
      setBusy(false);
    }
  };

  const courseSubjects = useMemo(() => {
    const ids = new Set((options.courseSubjects || []).filter((j: any) => j.courseId === Number(form.courseId)).map((j: any) => j.subjectId));
    return options.subjects.filter((s) => ids.has(s.id) && !s.archived);
  }, [options, form.courseId]);
  const courseChapters = useMemo(() => options.chapters.filter((c) => c.courseId === Number(form.courseId) && !c.archived), [options, form.courseId]);

  const chipsOf = (r: Row): PlacementChip[] =>
    kind === 'subjects'
      ? (r.courses || []).map((c) => ({ placementId: null, origin: false, courseId: c.id, courseTitle: c.title }))
      : r.placements || [];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-black text-[#172B4D]">{meta.title}</h1>
          <p className="mt-1 max-w-2xl text-xs text-slate-600">{meta.blurb}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`${meta.masterHref}?new=1`} className={`${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`}><Plus className="h-3.5 w-3.5" aria-hidden="true" /> New {meta.noun}</Link>
          <button type="button" onClick={load} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh</button>
        </div>
      </div>

      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">{notice}</div>}
      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-800">{error}</div>}

      <div className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-3 sm:flex-row">
        <label className="relative flex-1">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <input className={`${input} w-full pl-8`} placeholder={`Search ${meta.noun}s by name, code or id…`} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <select aria-label="Status" className={input} value={status} onChange={(e) => setStatus(e.target.value as any)}>
          <option value="all">All</option>
          <option value="active">Not archived</option>
          <option value="archived">Archived</option>
        </select>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="min-w-full text-left text-xs">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-2.5">{meta.noun}</th>
              {kind !== 'subjects' && <th className="px-3 py-2.5">{kind === 'chapters' ? 'Subject' : 'Home chapter'}</th>}
              <th className="px-3 py-2.5">Used in</th>
              <th className="px-3 py-2.5">Content</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && rows.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-slate-500">Loading…</td></tr>}
            {!loading && rows.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-slate-500">No {meta.noun}s match.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id} className="align-top hover:bg-slate-50/60" data-row-id={r.id}>
                <td className="px-3 py-3">
                  <p className="font-black text-slate-900">#{r.id} · {r.name}</p>
                  {r.code && <p className="font-mono text-[11px] text-slate-500">{r.code}</p>}
                </td>
                {kind !== 'subjects' && <td className="px-3 py-3 text-slate-700">{kind === 'chapters' ? r.subjectName : r.chapterName}</td>}
                <td className="px-3 py-3">
                  <p className="mb-1 font-black text-slate-900">{r.usageCount} {kind === 'subjects' ? 'course(s)' : 'placement(s)'}</p>
                  <ul className="flex max-w-md flex-wrap gap-1">
                    {chipsOf(r).map((p, i) => (
                      <li key={`${p.courseId}-${p.placementId ?? i}`} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                        <span>{p.courseTitle}{p.subjectName && kind === 'chapters' ? ` › ${p.subjectName}` : ''}{p.chapterName && kind === 'topics' ? ` › ${p.chapterName}` : ''}</span>
                        {p.origin && <span className="rounded bg-slate-200 px-1 text-[9px] font-black uppercase text-slate-600" title="The master's own (home) placement">home</span>}
                        {(kind === 'subjects' || (!p.origin && p.placementId)) && (
                          <button type="button" aria-label={`Remove from ${p.courseTitle}`} disabled={busy} onClick={() => removePlacement(r, p)} className="rounded-full p-0.5 hover:bg-red-100 hover:text-red-700"><X className="h-3 w-3" aria-hidden="true" /></button>
                        )}
                      </li>
                    ))}
                  </ul>
                </td>
                <td className="px-3 py-3 text-[11px] text-slate-600">
                  {kind === 'subjects' && <p>{r.chapters} chapter(s)</p>}
                  {kind === 'chapters' && <p>{r.topics} topic(s)</p>}
                  <p>{r.videos} video(s) · {r.documents} document(s)</p>
                </td>
                <td className="px-3 py-3">
                  {r.archived ? <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-black text-slate-600">Archived</span>
                    : r.isActive ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-black text-emerald-800">Active</span>
                    : <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-black text-amber-800">Inactive</span>}
                </td>
                <td className="px-3 py-3">
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <Link href={`${meta.masterHref}?edit=${r.id}`} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit</Link>
                    <button type="button" disabled={busy} onClick={() => setArchived(r, !r.archived)} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
                      {r.archived ? <><ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" /> Restore</> : <><Archive className="h-3.5 w-3.5" aria-hidden="true" /> Archive</>}
                    </button>
                    <button type="button" disabled={busy || r.archived} onClick={() => { setAssignFor(r); setForm({ courseId: '', subjectId: '', chapterId: '', includeTopics: true }); setFormError(null); }} className={`${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`}>
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" /> {kind === 'subjects' ? 'Assign to course' : 'Add to course'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal isOpen={!!assignFor} onClose={() => setAssignFor(null)} size="md" title={assignFor ? `Add '${assignFor.name}' to a course` : ''} description="The same master record is reused (same id). Nothing is copied; the course gets its own order for it.">
        {assignFor && (
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-bold text-slate-600">Course</span>
              <select className={`${input} w-full`} value={form.courseId} onChange={(e) => setForm({ ...form, courseId: e.target.value, subjectId: '', chapterId: '' })}>
                <option value="">Select course…</option>
                {options.courses.map((c) => <option key={c.id} value={c.id}>{c.title}{c.isActive ? '' : ' (inactive)'}</option>)}
              </select>
            </label>
            {kind === 'chapters' && (
              <>
                <label className="block space-y-1">
                  <span className="text-[11px] font-bold text-slate-600">Subject in that course</span>
                  <select className={`${input} w-full`} value={form.subjectId} disabled={!form.courseId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                    <option value="">{form.courseId && courseSubjects.length === 0 ? 'No subjects assigned to this course' : 'Select subject…'}</option>
                    {courseSubjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <input type="checkbox" checked={form.includeTopics} onChange={(e) => setForm({ ...form, includeTopics: e.target.checked })} />
                  Also add this chapter&apos;s topics
                </label>
              </>
            )}
            {kind === 'topics' && (
              <label className="block space-y-1">
                <span className="text-[11px] font-bold text-slate-600">Chapter in that course</span>
                <select className={`${input} w-full`} value={form.chapterId} disabled={!form.courseId} onChange={(e) => setForm({ ...form, chapterId: e.target.value })}>
                  <option value="">{form.courseId && courseChapters.length === 0 ? 'No chapters in this course' : 'Select chapter…'}</option>
                  {courseChapters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            )}
            {formError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">{formError}</p>}
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setAssignFor(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy} onClick={submitAssign} className={`${btn} bg-[#1455C0] text-white`}>{busy ? 'Saving…' : 'Add to course'}</button>
            </div>
          </div>
        )}
      </Modal>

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
