'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight, ExternalLink, Eye, FileUp, Link2, Pencil, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { Modal } from '@/components/admin/ui/Modal';
import { DestinationFields, DestinationList, DestinationRow, emptyDestination, HierarchyOptions, toPayload } from './DestinationPicker';

type Kind = 'videos' | 'documents';

interface Placement {
  key: string;
  assignmentId: number | null;
  kind: 'OWN' | 'ASSIGNMENT';
  courseId: number;
  courseTitle: string;
  subjectId: number | null;
  subjectName: string;
  chapterId: number | null;
  chapterName: string | null;
  level?: 'COURSE' | 'SUBJECT' | 'CHAPTER' | 'TOPIC';
  topicId: number | null;
  topicName: string | null;
  displayOrder: number;
  note?: string;
  valid: boolean;
  createdAt?: string;
  createdBy?: string;
}

interface Item {
  id: number;
  title: string;
  description: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string | null;
  placements: Placement[];
  assignmentCount: number;
  courseIds: number[];
  // video
  provider?: string;
  vimeoVideoId?: string;
  sourceUrl?: string;
  vimeoHash?: string | null;
  thumbnailUrl?: string | null;
  durationMinutes?: number;
  // document
  fileType?: string;
  originalFilename?: string | null;
  fileSizeBytes?: string | null;
  pageCount?: number | null;
  libraryOnly?: boolean;
  attachedToVideos?: number;
  attachedToTestSeries?: number;
  replacements?: number;
}

const input = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-[#1455C0] focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20';
const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-colors disabled:opacity-50';
const fmtDate = (s?: string) => (s ? new Date(s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const vimeoEmbed = (id?: string, hash?: string | null) => (id && /^\d+$/.test(id) ? `https://player.vimeo.com/video/${id}${hash ? `?h=${encodeURIComponent(hash)}` : ''}` : null);

function placementPath(p: Placement) {
  if (!p.chapterId) return p.subjectId ? [p.courseTitle, p.subjectName, 'Subject level'].join(' › ') : [p.courseTitle, 'Course level'].join(' › ');
  return [p.courseTitle, p.subjectName, p.chapterName, p.topicName || 'Chapter level'].join(' › ');
}

export function LibraryManager({ kind }: { kind: Kind }) {
  const isVideo = kind === 'videos';
  const noun = isVideo ? 'video' : 'document';
  const [items, setItems] = useState<Item[]>([]);
  const [options, setOptions] = useState<HierarchyOptions>({ courses: [], subjects: [], chapters: [], topics: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filters, setFilters] = useState({ q: '', platform: '', status: '', courseId: '', subjectId: '', chapterId: '', topicId: '' });
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const [assignFor, setAssignFor] = useState<Item | null>(null);
  // Bulk assignment: several selected masters -> the same destination(s), all-or-nothing.
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [assignRows, setAssignRows] = useState<DestinationRow[]>([emptyDestination()]);
  const [assignErrors, setAssignErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const [reassign, setReassign] = useState<{ item: Item; p: Placement; row: DestinationRow } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<{ item: Item; p: Placement } | null>(null);
  const [editFor, setEditFor] = useState<Item | null>(null);
  const [editForm, setEditForm] = useState({ title: '', description: '', url: '' });
  const [editConfirm, setEditConfirm] = useState(false);
  const [previewFor, setPreviewFor] = useState<Item | null>(null);
  const [replaceFor, setReplaceFor] = useState<Item | null>(null);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [archiveFor, setArchiveFor] = useState<Item | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sp = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][]);
      const res = await apiClient(`/api/admin/library/${kind}?${sp.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      setItems(json.data);
      setOptions(json.options);
    } catch (e: any) {
      setError(e?.message || 'The library could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [kind, filters]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 5000);
  };

  const filterChapters = useMemo(() => options.chapters.filter((c) => (!filters.courseId || c.courseId === Number(filters.courseId)) && (!filters.subjectId || c.subjectId === Number(filters.subjectId))), [options, filters.courseId, filters.subjectId]);
  const filterTopics = useMemo(() => options.topics.filter((t) => !filters.chapterId || t.chapterId === Number(filters.chapterId)).filter((t) => !filters.courseId || t.courseId === Number(filters.courseId)), [options, filters.chapterId, filters.courseId]);

  // ---------------------------------------------------------------- actions
  const submitAssign = async () => {
    if (!assignFor) return;
    setBusy(true);
    setAssignErrors([]);
    try {
      const res = await apiClient(`/api/admin/library/${kind}/${assignFor.id}/assignments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destinations: assignRows.map(toPayload) }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setAssignErrors(json.errors?.length ? json.errors : [json.error || `HTTP ${res.status}`]);
        return;
      }
      flash(`"${assignFor.title}" assigned to ${json.created + json.reactivated} destination(s). One master ${noun}; no copies were made.`);
      setAssignFor(null);
      await load();
    } catch (e: any) {
      setAssignErrors([e?.message || 'Network error.']);
    } finally {
      setBusy(false);
    }
  };

  const submitBulk = async () => {
    setBusy(true);
    setAssignErrors([]);
    try {
      const res = await apiClient(`/api/admin/library/${kind}/bulk-assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resourceIds: [...selected], destinations: assignRows.map(toPayload) }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setAssignErrors(json.errors?.length ? json.errors : [json.error || `HTTP ${res.status}`]);
        return;
      }
      flash(`${selected.size} ${noun}(s) assigned: ${json.created + json.reactivated} placement(s) created. No copies were made.`);
      setBulkOpen(false);
      setSelected(new Set());
      await load();
    } catch (e: any) {
      setAssignErrors([e?.message || 'Network error.']);
    } finally {
      setBusy(false);
    }
  };

  const submitReassign = async () => {
    if (!reassign) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/library/${kind}/assignments/${reassign.p.assignmentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toPayload(reassign.row)),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      flash('Assignment updated.');
      setReassign(null);
      await load();
    } catch (e: any) {
      setError(e?.message || 'The assignment could not be updated.');
    } finally {
      setBusy(false);
    }
  };

  const submitRemove = async () => {
    if (!removeTarget) return;
    setBusy(true);
    try {
      const res = await apiClient(`/api/admin/library/${kind}/assignments/${removeTarget.p.assignmentId}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      flash(`Assignment removed from ${removeTarget.p.courseTitle}. The ${noun} and its other placements are unchanged.`);
      setRemoveTarget(null);
      await load();
    } catch (e: any) {
      setError(e?.message || 'The assignment could not be removed.');
      setRemoveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const openEdit = (it: Item) => {
    setEditFor(it);
    setEditForm({ title: it.title, description: it.description || '', url: it.sourceUrl || it.vimeoVideoId || '' });
    setEditConfirm(false);
  };

  const urlChanged = Boolean(editFor && isVideo && editForm.url.trim() !== (editFor.sourceUrl || editFor.vimeoVideoId || ''));

  const submitEdit = async () => {
    if (!editFor) return;
    if (urlChanged && !editConfirm) {
      setEditConfirm(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body: any = { title: editForm.title, description: editForm.description };
      if (urlChanged) body.vimeoVideoId = editForm.url.trim();
      const res = await apiClient(`/api/admin/${kind}/${editFor.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      if (urlChanged) {
        // Ask Vimeo whether the new link can be embedded (never changes the record).
        try {
          const c = await apiClient('/api/admin/videos/vimeo-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoIds: [editFor.id] }) });
          const cj = await c.json();
          const r = Array.isArray(cj.data) ? cj.data[0] : null;
          flash(`Saved. Vimeo check: ${r ? r.message || r.status : 'not available'}. All ${editFor.assignmentCount} placement(s) now use the new link.`);
        } catch {
          flash(`Saved. All ${editFor.assignmentCount} placement(s) use the updated master record.`);
        }
      } else {
        flash(`Saved. All ${editFor.assignmentCount} placement(s) use the updated master record.`);
      }
      setEditFor(null);
      await load();
    } catch (e: any) {
      setError(e?.message || 'The changes could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const submitReplace = async () => {
    if (!replaceFor || !replaceFile || !replaceConfirmed) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', replaceFile);
      fd.append('confirm', 'REPLACE');
      const res = await apiClient(`/api/admin/library/documents/${replaceFor.id}/replace`, { method: 'POST', body: fd });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      flash(json.unchanged ? 'The file is identical to the current one; nothing changed.' : `File replaced. ${replaceFor.assignmentCount} placement(s) now serve the new file; the previous file is kept.`);
      setReplaceFor(null);
      await load();
    } catch (e: any) {
      setError(e?.message || 'The file could not be replaced.');
    } finally {
      setBusy(false);
    }
  };

  const submitArchive = async () => {
    if (!archiveFor) return;
    const next = archiveFor.status === 'Archived' ? 'Published' : 'Archived';
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/${kind}/${archiveFor.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: next }) });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      flash(next === 'Archived' ? `Archived. Students no longer see it in any placement; its ${archiveFor.assignmentCount} placement(s), files and progress history are kept.` : 'Restored to Published.');
      setArchiveFor(null);
      await load();
    } catch (e: any) {
      setError(e?.message || 'The status could not be changed.');
      setArchiveFor(null);
    } finally {
      setBusy(false);
    }
  };

  const uploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
    let created = 0, duplicates = 0;
    const failures: string[] = [];
    for (const f of Array.from(files)) {
      const fd = new FormData();
      fd.append('file', f);
      try {
        const res = await apiClient('/api/admin/pdf-library', { method: 'POST', body: fd });
        const json = await res.json();
        if (!res.ok || !json.success) failures.push(`${f.name}: ${json.error || res.status}`);
        else if (json.duplicate) duplicates++;
        else created++;
      } catch {
        failures.push(`${f.name}: network error`);
      }
    }
    setBusy(false);
    if (failures.length) setError(failures.join(' · '));
    flash(`${created} uploaded, ${duplicates} already in the library (reused, not stored twice).`);
    await load();
  };

  const toggle = (id: number) => setExpanded((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  // ---------------------------------------------------------------- render
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-black text-[#172B4D]">{isVideo ? 'Video Library' : 'Document Library'}</h1>
          <p className="mt-1 max-w-2xl text-xs text-slate-600">
            One master {noun}, many placements. Assign a {noun} to several courses, subjects, chapters and topics without creating copies.
            Students reach it only through a course they are enrolled in, and progress is kept separately for every placement.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isVideo ? (
            <>
              <Link href="/admin/videos" className={`${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`}><Upload className="h-3.5 w-3.5" aria-hidden="true" /> Add video</Link>
              <Link href="/admin/videos/import" className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><FileUp className="h-3.5 w-3.5" aria-hidden="true" /> Import history / bulk import</Link>
            </>
          ) : (
            <label className={`${btn} cursor-pointer bg-[#1455C0] text-white hover:bg-[#0f4399]`}>
              <Upload className="h-3.5 w-3.5" aria-hidden="true" /> Upload PDFs
              <input type="file" accept="application/pdf,.pdf" multiple className="sr-only" disabled={busy} onChange={(e) => { uploadFiles(e.target.files); e.target.value = ''; }} />
            </label>
          )}
          <button type="button" onClick={load} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh</button>
        </div>
      </div>

      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">{notice}</div>}
      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-800">{error}</div>}

      {selected.size > 0 && (
        <div className="sticky top-2 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-bold text-indigo-900" role="region" aria-label="Bulk actions">
          <span>{selected.size} {noun}(s) selected</span>
          <span className="flex gap-2">
            <button type="button" onClick={() => setSelected(new Set())} className={`${btn} border border-indigo-300 bg-white text-indigo-800`}>Clear</button>
            <button type="button" onClick={() => { setBulkOpen(true); setAssignRows([emptyDestination()]); setAssignErrors([]); }} className={`${btn} bg-[#1455C0] text-white`}><Link2 className="h-3.5 w-3.5" aria-hidden="true" /> Assign selected</button>
          </span>
        </div>
      )}

      {/* Filters */}
      <div className="grid grid-cols-1 gap-2 rounded-2xl border border-slate-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-7">
        <label className="relative lg:col-span-2">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <input className={`${input} w-full pl-8`} placeholder={isVideo ? 'Search title, Vimeo id…' : 'Search title, file name…'} value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
        </label>
        {isVideo ? (
          <select aria-label="Platform" className={input} value={filters.platform} onChange={(e) => setFilters({ ...filters, platform: e.target.value })}>
            <option value="">All platforms</option>
            {['VIMEO', 'YOUTUBE', 'CUSTOM', 'HLS'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        ) : (
          <select aria-label="Status" className={input} value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
            <option value="">All statuses</option>
            {['Published', 'Draft', 'Archived'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
        <select aria-label="Course" className={input} value={filters.courseId} onChange={(e) => setFilters({ ...filters, courseId: e.target.value, chapterId: '', topicId: '' })}>
          <option value="">All courses</option>
          {options.courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        <select aria-label="Subject" className={input} value={filters.subjectId} onChange={(e) => setFilters({ ...filters, subjectId: e.target.value, chapterId: '', topicId: '' })}>
          <option value="">All subjects</option>
          {options.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select aria-label="Chapter" className={input} value={filters.chapterId} onChange={(e) => setFilters({ ...filters, chapterId: e.target.value, topicId: '' })}>
          <option value="">All chapters</option>
          {filterChapters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select aria-label="Topic" className={input} value={filters.topicId} onChange={(e) => setFilters({ ...filters, topicId: e.target.value })}>
          <option value="">All topics</option>
          {filterTopics.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="min-w-full text-left text-xs">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-2.5 w-8">
                <input type="checkbox" aria-label={`Select all ${noun}s shown`} checked={items.length > 0 && items.filter((i) => i.status !== 'Archived').every((i) => selected.has(i.id))} onChange={(e) => setSelected(e.target.checked ? new Set(items.filter((i) => i.status !== 'Archived').map((i) => i.id)) : new Set())} />
              </th>
              <th className="px-3 py-2.5 w-8" />
              <th className="px-3 py-2.5">{isVideo ? 'Video' : 'Document'}</th>
              <th className="px-3 py-2.5">{isVideo ? 'Platform / id' : 'File'}</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Placements</th>
              <th className="px-3 py-2.5">Updated</th>
              <th className="px-3 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && items.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-10 text-center text-slate-500">Loading…</td></tr>
            )}
            {!loading && items.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-10 text-center text-slate-500">No {noun}s match these filters.</td></tr>
            )}
            {items.map((it) => (
              <React.Fragment key={it.id}>
                <tr className="align-top hover:bg-slate-50/60">
                  <td className="px-3 py-3">
                    <input type="checkbox" aria-label={`Select ${it.title}`} disabled={it.status === 'Archived'} checked={selected.has(it.id)} onChange={(e) => setSelected((s) => { const n = new Set(s); e.target.checked ? n.add(it.id) : n.delete(it.id); return n; })} />
                  </td>
                  <td className="px-3 py-3">
                    <button type="button" aria-label={expanded.has(it.id) ? 'Hide placements' : 'Show placements'} aria-expanded={expanded.has(it.id)} onClick={() => toggle(it.id)} className="text-slate-500 hover:text-slate-800">
                      {expanded.has(it.id) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                  </td>
                  <td className="px-3 py-3">
                    <p className="font-black text-slate-900">#{it.id} · {it.title}</p>
                    {it.description && <p className="mt-0.5 line-clamp-2 max-w-md text-[11px] text-slate-500">{it.description.replace(/<[^>]+>/g, ' ')}</p>}
                    <p className="mt-1 text-[10px] text-slate-400">Created {fmtDate(it.createdAt)}{it.createdBy ? ` by ${it.createdBy}` : ''}</p>
                  </td>
                  <td className="px-3 py-3">
                    {isVideo ? (
                      <>
                        <p className="font-bold text-slate-700">{it.provider}</p>
                        <p className="font-mono text-[11px] text-slate-600">{it.vimeoVideoId || '—'}</p>
                        {it.vimeoHash && <p className="text-[10px] font-bold text-emerald-700">Privacy hash kept</p>}
                        {it.durationMinutes ? <p className="text-[10px] text-slate-500">{it.durationMinutes} min</p> : null}
                      </>
                    ) : (
                      <>
                        <p className="max-w-[200px] truncate font-bold text-slate-700" title={it.originalFilename || ''}>{it.originalFilename || it.fileType}</p>
                        <p className="text-[11px] text-slate-500">{it.fileSizeBytes || '—'}{it.pageCount ? ` · ${it.pageCount} pages` : ''}</p>
                        {(it.attachedToVideos || it.attachedToTestSeries) ? <p className="text-[10px] text-slate-500">Attached to {it.attachedToVideos} video(s), {it.attachedToTestSeries} test series</p> : null}
                        {it.replacements ? <p className="text-[10px] text-slate-500">Replaced {it.replacements}×</p> : null}
                      </>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${it.status === 'Published' ? 'bg-emerald-100 text-emerald-800' : it.status === 'Archived' ? 'bg-slate-200 text-slate-600' : 'bg-amber-100 text-amber-800'}`}>{it.status}</span>
                  </td>
                  <td className="px-3 py-3">
                    <p className="font-black text-slate-900">{it.assignmentCount}</p>
                    <p className="text-[10px] text-slate-500">{it.courseIds.length} course(s)</p>
                  </td>
                  <td className="px-3 py-3 text-slate-600">{fmtDate(it.updatedAt)}</td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <button type="button" onClick={() => setPreviewFor(it)} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><Eye className="h-3.5 w-3.5" aria-hidden="true" /> Preview</button>
                      <button type="button" onClick={() => openEdit(it)} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit</button>
                      {!isVideo && (
                        <button type="button" onClick={() => { setReplaceFor(it); setReplaceFile(null); setReplaceConfirmed(false); }} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}><FileUp className="h-3.5 w-3.5" aria-hidden="true" /> Replace file</button>
                      )}
                      <button type="button" onClick={() => setArchiveFor(it)} className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>{it.status === 'Archived' ? 'Restore' : 'Archive'}</button>
                      <button type="button" disabled={it.status === 'Archived'} onClick={() => { setAssignFor(it); setAssignRows([emptyDestination()]); setAssignErrors([]); }} className={`${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`}><Link2 className="h-3.5 w-3.5" aria-hidden="true" /> Assign</button>
                    </div>
                  </td>
                </tr>
                {expanded.has(it.id) && (
                  <tr className="bg-slate-50/70">
                    <td />
                    <td />
                    <td colSpan={6} className="px-3 pb-4 pt-1">
                      {it.placements.length === 0 ? (
                        <p className="py-2 text-[11px] text-slate-500">Not placed in any course yet. Use Assign to add it to courses and topics.</p>
                      ) : (
                        <ul className="space-y-1.5">
                          {it.placements.map((p) => (
                            <li key={p.key} className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                              <div>
                                <span className={`mr-2 rounded px-1.5 py-0.5 text-[9px] font-black uppercase ${p.kind === 'OWN' ? 'bg-slate-200 text-slate-700' : 'bg-blue-100 text-blue-800'}`}>{p.kind === 'OWN' ? 'Own placement' : `Assignment #${p.assignmentId}`}</span>
                                <span className="font-semibold text-slate-800">{placementPath(p)}</span>
                                <span className="ml-2 text-[10px] text-slate-500">order {p.displayOrder}</span>
                                {p.note && <span className="ml-2 text-[10px] italic text-slate-500">“{p.note}”</span>}
                                {!p.valid && <span className="ml-2 text-[10px] font-bold text-red-600">Hierarchy changed: not shown to students</span>}
                              </div>
                              {p.kind === 'ASSIGNMENT' ? (
                                <div className="flex gap-1.5">
                                  <button type="button" onClick={() => setReassign({ item: it, p, row: { courseId: p.courseId, subjectId: p.subjectId || '', chapterId: p.chapterId || '', topicId: p.topicId || '', displayOrder: p.displayOrder, note: p.note || '' } })} className={`${btn} border border-slate-300 bg-white py-1 text-slate-700 hover:bg-slate-50`}>Reassign / order</button>
                                  <button type="button" onClick={() => setRemoveTarget({ item: it, p })} className={`${btn} border border-red-200 bg-white py-1 text-red-700 hover:bg-red-50`}><Trash2 className="h-3 w-3" aria-hidden="true" /> Remove</button>
                                </div>
                              ) : (
                                <Link href={isVideo ? '/admin/videos' : '/admin/documents'} className="text-[11px] font-bold text-[#1455C0] hover:underline">Change in {isVideo ? 'Video' : 'Document'} Master</Link>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {/* Assign */}
      <Modal isOpen={!!assignFor} onClose={() => setAssignFor(null)} size="xl" title={`Assign "${assignFor?.title || ''}"`} description="Add this master record to one or more destinations. Every destination is validated against the Course Master; nothing is saved unless all are valid.">
        {assignFor && (
          <div className="space-y-4">
            {assignErrors.length > 0 && (
              <ul role="alert" className="list-disc space-y-0.5 rounded-xl border border-red-200 bg-red-50 py-2 pl-7 pr-3 text-xs font-semibold text-red-800">
                {assignErrors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}
            <DestinationList rows={assignRows} options={options} onChange={setAssignRows} />
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setAssignFor(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy} onClick={submitAssign} className={`${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`}>{busy ? 'Assigning…' : `Assign to ${assignRows.length} destination(s)`}</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Bulk assign */}
      <Modal isOpen={bulkOpen} onClose={() => setBulkOpen(false)} size="xl" title={`Assign ${selected.size} ${noun}(s)`} description={`Every selected ${noun} is placed in every destination below, in one all-or-nothing step. Leave the order empty to add them at the end.`}>
        <div className="space-y-4">
          <DestinationList rows={assignRows} options={options} onChange={setAssignRows} />
          {assignErrors.length > 0 && (
            <ul role="alert" className="list-disc space-y-1 rounded-lg border border-red-200 bg-red-50 py-2 pl-7 pr-3 text-xs font-semibold text-red-800">{assignErrors.slice(0, 12).map((e, i) => <li key={i}>{e}</li>)}</ul>
          )}
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
            <button type="button" onClick={() => setBulkOpen(false)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
            <button type="button" disabled={busy} onClick={submitBulk} className={`${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`}>{busy ? 'Assigning…' : `Assign ${selected.size} ${noun}(s)`}</button>
          </div>
        </div>
      </Modal>

      {/* Reassign */}
      <Modal isOpen={!!reassign} onClose={() => setReassign(null)} size="xl" title="Reassign assignment" description="Move this assignment to another destination or change its display order. Student progress for this placement is kept.">
        {reassign && (
          <div className="space-y-4">
            <DestinationFields row={reassign.row} options={options} index={0} onChange={(row) => setReassign({ ...reassign, row })} />
            <label className="block space-y-1">
              <span className="text-[11px] font-bold text-slate-600">Topic-specific note (optional)</span>
              <input className={`${input} w-full`} maxLength={500} value={reassign.row.note} onChange={(e) => setReassign({ ...reassign, row: { ...reassign.row, note: e.target.value } })} />
            </label>
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setReassign(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy} onClick={submitReassign} className={`${btn} bg-[#1455C0] text-white`}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Remove */}
      <Modal isOpen={!!removeTarget} onClose={() => setRemoveTarget(null)} size="md" title="Remove this assignment?">
        {removeTarget && (
          <div className="space-y-4 text-xs text-slate-700">
            <p>Students of <strong>{removeTarget.p.courseTitle}</strong> will no longer see “{removeTarget.item.title}” in <strong>{placementPath(removeTarget.p)}</strong>.</p>
            <p>The master {noun}, its file and its {removeTarget.item.assignmentCount - 1} other placement(s) are not changed. Existing student progress is kept.</p>
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setRemoveTarget(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy} onClick={submitRemove} className={`${btn} bg-red-600 text-white hover:bg-red-700`}>{busy ? 'Removing…' : 'Remove assignment'}</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Edit master */}
      <Modal isOpen={!!editFor} onClose={() => setEditFor(null)} size="lg" title={`Edit master ${noun}`} description={`Changes apply to all ${editFor?.assignmentCount ?? 0} placement(s); no copies are created.`}>
        {editFor && (
          <div className="space-y-3">
            <label className="block space-y-1"><span className="text-[11px] font-bold text-slate-600">Title</span>
              <input className={`${input} w-full`} value={editForm.title} maxLength={200} onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} /></label>
            <label className="block space-y-1"><span className="text-[11px] font-bold text-slate-600">Description</span>
              <textarea className={`${input} w-full`} rows={4} value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} /></label>
            {isVideo && editFor.provider === 'VIMEO' && (
              <label className="block space-y-1"><span className="text-[11px] font-bold text-slate-600">Vimeo link or id (an unlisted video&apos;s privacy hash is kept from the link)</span>
                <input className={`${input} w-full font-mono`} value={editForm.url} onChange={(e) => { setEditForm({ ...editForm, url: e.target.value }); setEditConfirm(false); }} /></label>
            )}
            {editConfirm && (
              <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-black">Changing the Vimeo link changes playback in every placement:</p>
                <ul className="mt-1 list-disc pl-5">{editFor.placements.map((p) => <li key={p.key}>{placementPath(p)}</li>)}</ul>
                <p className="mt-1">The link is validated when you save and checked with Vimeo afterwards. Press “Confirm and save” to continue.</p>
              </div>
            )}
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setEditFor(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy || !editForm.title.trim()} onClick={submitEdit} className={`${btn} bg-[#1455C0] text-white`}>{busy ? 'Saving…' : editConfirm ? 'Confirm and save' : 'Save changes'}</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Preview */}
      <Modal isOpen={!!previewFor} onClose={() => setPreviewFor(null)} size="xl" title={previewFor?.title}>
        {previewFor && (isVideo ? (
          vimeoEmbed(previewFor.vimeoVideoId, previewFor.vimeoHash) && previewFor.provider === 'VIMEO' ? (
            <div className="aspect-video w-full overflow-hidden rounded-xl bg-black">
              <iframe title={previewFor.title} src={vimeoEmbed(previewFor.vimeoVideoId, previewFor.vimeoHash)!} className="h-full w-full" allow="autoplay; fullscreen; picture-in-picture" allowFullScreen />
            </div>
          ) : <p className="text-xs text-slate-600">Preview is available for Vimeo videos. Source: {previewFor.sourceUrl || previewFor.vimeoVideoId}</p>
        ) : (
          <div className="space-y-2">
            <iframe title={previewFor.title} src={`/api/admin/documents/${previewFor.id}/preview`} className="h-[70vh] w-full rounded-xl border border-slate-200" />
            <a href={`/api/admin/documents/${previewFor.id}/preview`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-bold text-[#1455C0]"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Open in a new tab</a>
          </div>
        ))}
      </Modal>

      {/* Archive / restore */}
      <Modal isOpen={!!archiveFor} onClose={() => setArchiveFor(null)} size="md" title={archiveFor?.status === 'Archived' ? `Restore "${archiveFor?.title}"?` : `Archive "${archiveFor?.title || ''}"?`}>
        {archiveFor && (
          <div className="space-y-3 text-xs text-slate-700">
            {archiveFor.status === 'Archived' ? (
              <p>The {noun} becomes Published again and reappears in its {archiveFor.assignmentCount} placement(s).</p>
            ) : (
              <>
                <p>Archiving hides the {noun} from students in every placement. Nothing is deleted: the record, {isVideo ? 'its Vimeo link' : 'its file'}, placements and student progress are kept, and you can restore it later.</p>
                {archiveFor.placements.length > 0 && <ul className="list-disc pl-5">{archiveFor.placements.map((p) => <li key={p.key}>{placementPath(p)}</li>)}</ul>}
              </>
            )}
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setArchiveFor(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy} onClick={submitArchive} className={`${btn} bg-slate-800 text-white`}>{archiveFor.status === 'Archived' ? 'Restore' : 'Archive'}</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Replace document file */}
      <Modal isOpen={!!replaceFor} onClose={() => setReplaceFor(null)} size="lg" title={`Replace the file of "${replaceFor?.title || ''}"`}>
        {replaceFor && (
          <div className="space-y-3 text-xs text-slate-700">
            <p>The new file will be served in <strong>every</strong> placement of this document:</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {replaceFor.placements.map((p) => <li key={p.key}>{placementPath(p)}</li>)}
              {replaceFor.attachedToVideos ? <li>{replaceFor.attachedToVideos} video attachment(s)</li> : null}
              {replaceFor.attachedToTestSeries ? <li>{replaceFor.attachedToTestSeries} test series attachment(s)</li> : null}
              {replaceFor.placements.length === 0 && !replaceFor.attachedToVideos && !replaceFor.attachedToTestSeries && <li>No placements yet.</li>}
            </ul>
            <p>The current file ({replaceFor.originalFilename || 'unnamed'}) is kept on the server and recorded in the document&apos;s history.</p>
            <input type="file" accept="application/pdf,.pdf" onChange={(e) => setReplaceFile(e.target.files?.[0] || null)} className="block text-xs" />
            <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5">
              <input type="checkbox" checked={replaceConfirmed} onChange={(e) => setReplaceConfirmed(e.target.checked)} className="mt-0.5" />
              <span>I understand that all the courses and topics listed above will receive the new file.</span>
            </label>
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" onClick={() => setReplaceFor(null)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="button" disabled={busy || !replaceFile || !replaceConfirmed} onClick={submitReplace} className={`${btn} bg-[#1455C0] text-white`}>{busy ? 'Replacing…' : 'Replace file'}</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
