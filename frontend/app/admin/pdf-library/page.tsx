'use client';

// ==============================================================================
// PDF Library — the central list of every PDF (Document Master store), shared by Video Management
// and Test Series Management. Assignments (PDF → video / test series) are managed here; removing
// an assignment never deletes the PDF, and a PDF can be deleted only when nothing uses it.
// ==============================================================================
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Library, Search, RefreshCw, UploadCloud, Eye, Download, Video, FileCheck, X, Trash2, AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import BulkPdfUploadAssign, { PdfDestination, PdfTargetType, HierarchyOptions } from '@/components/admin/pdf-library/BulkPdfUploadAssign';

interface AssignmentView {
  id: number;
  targetType: PdfTargetType;
  targetId: number;
  targetTitle: string | null;
  targetStatus: string | null;
  targetCourseTitle: string | null;
  targetExists: boolean;
  assignedAt: string;
  assignedBy: string;
}
interface LibraryPdf {
  id: number;
  title: string;
  originalFilename: string;
  sizeLabel: string;
  pageCount?: number;
  status: string;
  libraryOnly: boolean;
  courseTitle: string | null;
  chapter: string | null;
  fileAvailable: boolean;
  createdAt: string;
  createdBy: string | null;
  assignmentCount: number;
  videoCount: number;
  testSeriesCount: number;
  assignments: AssignmentView[];
}

const fmtDate = (s: string) => { try { return new Date(s).toLocaleString(); } catch { return s; } };

export default function PdfLibraryPage() {
  const [items, setItems] = useState<LibraryPdf[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [videos, setVideos] = useState<PdfDestination[]>([]);
  const [series, setSeries] = useState<PdfDestination[]>([]);
  const [hierarchy, setHierarchy] = useState<HierarchyOptions | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [usage, setUsage] = useState<'ALL' | 'UNASSIGNED' | 'VIDEO' | 'TEST_SERIES'>('ALL');
  const [source, setSource] = useState<'ALL' | 'LIBRARY' | 'CHAPTER'>('ALL');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [modal, setModal] = useState<{ targetType: PdfTargetType; docIds?: number[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<LibraryPdf | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [lib, v, t, c, s, ch] = await Promise.all([
        apiClient('/api/admin/pdf-library', { cache: 'no-store' }),
        apiClient('/api/admin/videos'),
        apiClient('/api/admin/test-series'),
        apiClient('/api/admin/courses'),
        apiClient('/api/admin/subjects'),
        apiClient('/api/admin/chapters'),
      ]);
      const lj = await lib.json();
      if (!lib.ok || !lj.success) throw new Error(lj.error || `HTTP ${lib.status}`);
      setItems(lj.data);
      const cj = c.ok ? await c.json() : { data: [] };
      const courses: Array<{ id: number; title: string }> = (cj.data || []).map((x: any) => ({ id: Number(x.id), title: x.title }));
      const courseTitle = (id: any) => courses.find((x) => x.id === Number(id))?.title || null;
      const sj = s.ok ? await s.json() : { data: [] };
      const chj = ch.ok ? await ch.json() : { data: [] };
      setHierarchy({ courses, subjects: sj.data || [], chapters: chj.data || [] });
      if (v.ok) {
        const vj = await v.json();
        setVideos((vj.data || []).map((x: any) => ({ id: Number(x.id), title: x.title, status: x.status, courseId: x.courseId ? Number(x.courseId) : null, courseTitle: x.courseTitle || courseTitle(x.courseId), subjectId: x.subjectId ?? null, subjectName: x.subject, chapterId: x.chapterId ?? null, chapterName: x.chapter })));
      }
      if (t.ok) {
        const tj = await t.json();
        setSeries((tj.data || tj.testSeries || []).map((x: any) => ({ id: Number(x.id), title: x.title, status: x.status, courseId: x.courseId ? Number(x.courseId) : null, courseTitle: x.courseTitle || courseTitle(x.courseId) })));
      }
    } catch (e: any) {
      setError(e?.message || 'Could not load the PDF library.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((d) =>
      (!q || d.title.toLowerCase().includes(q) || d.originalFilename.toLowerCase().includes(q) || d.assignments.some((a) => (a.targetTitle || '').toLowerCase().includes(q))) &&
      (usage === 'ALL' || (usage === 'UNASSIGNED' ? d.assignmentCount === 0 : usage === 'VIDEO' ? d.videoCount > 0 : d.testSeriesCount > 0)) &&
      (source === 'ALL' || (source === 'LIBRARY' ? d.libraryOnly : !d.libraryOnly))
    );
  }, [items, search, usage, source]);

  const removeAssignment = async (a: AssignmentView, doc: LibraryPdf) => {
    if (!window.confirm(`Remove "${doc.title}" from ${a.targetType === 'VIDEO' ? 'video' : 'test series'} "${a.targetTitle || `#${a.targetId}`}"?\nThe PDF itself stays in the library.`)) return;
    setBusy(`a${a.id}`);
    try {
      const res = await apiClient(`/api/admin/pdf-library/assignments?targetType=${a.targetType}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignmentIds: [a.id] }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) setError(j.error || `Could not remove the assignment (HTTP ${res.status}).`);
      else setNotice('Assignment removed. The PDF is still in the library.');
      await load();
    } finally {
      setBusy(null);
    }
  };

  const deletePdf = async (doc: LibraryPdf) => {
    setBusy(`d${doc.id}`);
    try {
      const res = await apiClient(`/api/admin/documents/${doc.id}`, { method: 'DELETE' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) setError(j.error || `Could not delete the PDF (HTTP ${res.status}).`);
      else setNotice(`"${doc.title}" was deleted (it can be restored from the Recycle Bin).`);
      setConfirmDelete(null);
      await load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-purple-50 text-purple-700 rounded-xl"><Library className="w-7 h-7" /></div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">PDF Library</h1>
            <p className="text-sm text-slate-500">Every PDF is stored once and can be assigned to any number of videos and test series. Used by <Link className="text-purple-700 hover:underline" href="/admin/videos">Video Management</Link> and <Link className="text-purple-700 hover:underline" href="/admin/test-series">Test Series Management</Link>.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={load} disabled={loading} className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
          <button onClick={() => setModal({ targetType: 'VIDEO' })} className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-purple-600 hover:bg-purple-700 rounded-xl"><UploadCloud className="w-4 h-4" /> Upload PDFs for videos</button>
          <button onClick={() => setModal({ targetType: 'TEST_SERIES' })} className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-purple-700 bg-purple-50 hover:bg-purple-100 rounded-xl"><UploadCloud className="w-4 h-4" /> Upload PDFs for test series</button>
        </div>
      </div>

      {error && <div className="flex items-start gap-2 p-3 rounded-xl bg-red-50 text-red-800 text-sm"><AlertCircle className="w-4 h-4 mt-0.5" /><span className="flex-1">{error}</span><button onClick={() => setError(null)} aria-label="Dismiss"><X className="w-4 h-4" /></button></div>}
      {notice && <div className="flex items-start gap-2 p-3 rounded-xl bg-emerald-50 text-emerald-800 text-sm"><CheckCircle2 className="w-4 h-4 mt-0.5" /><span className="flex-1">{notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss"><X className="w-4 h-4" /></button></div>}

      <div className="bg-white p-4 rounded-2xl border border-slate-200 grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="relative md:col-span-2">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by PDF name, file name or destination" className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-xl" />
        </div>
        <select value={usage} onChange={(e) => setUsage(e.target.value as any)} className="text-sm border border-slate-200 rounded-xl px-3 py-2" aria-label="Filter by usage">
          <option value="ALL">All PDFs</option>
          <option value="UNASSIGNED">Not assigned</option>
          <option value="VIDEO">Assigned to videos</option>
          <option value="TEST_SERIES">Assigned to test series</option>
        </select>
        <select value={source} onChange={(e) => setSource(e.target.value as any)} className="text-sm border border-slate-200 rounded-xl px-3 py-2" aria-label="Filter by source">
          <option value="ALL">All sources</option>
          <option value="LIBRARY">PDF Library uploads</option>
          <option value="CHAPTER">Chapter study material</option>
        </select>
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-purple-50 text-sm">
          <span className="font-semibold text-purple-800">{selected.size} selected</span>
          <button onClick={() => setModal({ targetType: 'VIDEO', docIds: [...selected] })} className="px-3 py-1.5 rounded-lg bg-white border border-purple-200 text-purple-700">Assign to videos</button>
          <button onClick={() => setModal({ targetType: 'TEST_SERIES', docIds: [...selected] })} className="px-3 py-1.5 rounded-lg bg-white border border-purple-200 text-purple-700">Assign to test series</button>
          <button onClick={() => setSelected(new Set())} className="text-slate-600 hover:underline">Clear</button>
        </div>
      )}

      <div className="space-y-3">
        {loading && items.length === 0 && <div className="p-8 text-center text-slate-500"><Loader2 className="w-6 h-6 mx-auto animate-spin" /></div>}
        {!loading && visible.length === 0 && <div className="p-8 text-center text-slate-500 bg-white rounded-2xl border border-slate-200">No PDFs match.</div>}
        {visible.map((d) => (
          <div key={d.id} className="bg-white rounded-2xl border border-slate-200 p-4" data-testid={`pdf-row-${d.id}`}>
            <div className="flex flex-col lg:flex-row lg:items-start gap-3">
              <input type="checkbox" className="mt-1" aria-label={`Select ${d.title}`} checked={selected.has(d.id)} onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(d.id)) n.delete(d.id); else n.add(d.id); return n; })} />
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900">{d.title}</span>
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${d.status === 'Published' ? 'bg-emerald-50 text-emerald-700' : d.status === 'Draft' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>{d.status}</span>
                  {!d.fileAvailable && <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-50 text-red-700">File missing</span>}
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600">{d.libraryOnly ? 'PDF Library upload' : `Chapter material${d.courseTitle ? ` · ${d.courseTitle}` : ''}`}</span>
                </div>
                <div className="text-xs text-slate-500 mt-0.5 break-all">
                  {d.originalFilename} · {d.sizeLabel}{d.pageCount ? ` · ~${d.pageCount} page${d.pageCount === 1 ? '' : 's'}` : ''} · uploaded {fmtDate(d.createdAt)}{d.createdBy ? ` by ${d.createdBy}` : ''}
                </div>
                <div className="mt-2 text-xs text-slate-600">
                  <span className="font-semibold">{d.assignmentCount} assignment(s)</span> · {d.videoCount} video(s) · {d.testSeriesCount} test series
                </div>
                {d.assignments.length > 0 && (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {d.assignments.map((a) => (
                      <li key={a.id} className={`inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full text-[11px] border ${a.targetExists ? 'bg-slate-50 border-slate-200 text-slate-700' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
                        {a.targetType === 'VIDEO' ? <Video className="w-3 h-3" /> : <FileCheck className="w-3 h-3" />}
                        <span className="max-w-[16rem] truncate" title={`Assigned ${fmtDate(a.assignedAt)} by ${a.assignedBy}`}>
                          {a.targetExists ? a.targetTitle : `Deleted ${a.targetType === 'VIDEO' ? 'video' : 'test series'} #${a.targetId}`}{a.targetCourseTitle ? ` · ${a.targetCourseTitle}` : ''}
                        </span>
                        <button onClick={() => removeAssignment(a, d)} disabled={busy === `a${a.id}`} className="p-0.5 rounded-full hover:bg-red-100 hover:text-red-700" aria-label={`Remove assignment to ${a.targetTitle || a.targetId}`}>
                          {busy === `a${a.id}` ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="flex flex-wrap lg:flex-col gap-1.5 lg:w-44">
                <a href={`/api/admin/documents/${d.id}/preview`} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-slate-200 text-slate-700 hover:bg-slate-50 ${!d.fileAvailable ? 'pointer-events-none opacity-40' : ''}`}><Eye className="w-3.5 h-3.5" /> Preview</a>
                <a href={`/api/admin/documents/${d.id}/preview?download=1`} className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-slate-200 text-slate-700 hover:bg-slate-50 ${!d.fileAvailable ? 'pointer-events-none opacity-40' : ''}`}><Download className="w-3.5 h-3.5" /> Download</a>
                <button onClick={() => setModal({ targetType: 'VIDEO', docIds: [d.id] })} disabled={d.status === 'Archived'} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-purple-200 text-purple-700 hover:bg-purple-50 disabled:opacity-40"><Video className="w-3.5 h-3.5" /> Assign to videos</button>
                <button onClick={() => setModal({ targetType: 'TEST_SERIES', docIds: [d.id] })} disabled={d.status === 'Archived'} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-purple-200 text-purple-700 hover:bg-purple-50 disabled:opacity-40"><FileCheck className="w-3.5 h-3.5" /> Assign to test series</button>
                <button onClick={() => setConfirmDelete(d)} disabled={d.assignmentCount > 0} title={d.assignmentCount > 0 ? 'Remove all assignments before deleting this PDF.' : 'Delete this PDF'} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-40"><Trash2 className="w-3.5 h-3.5" /> Delete</button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full space-y-3">
            <h2 className="text-lg font-bold text-slate-900">Delete this PDF?</h2>
            <p className="text-sm text-slate-600">"{confirmDelete.title}" is not assigned to any video or test series. It will be moved to the Recycle Bin (it can be restored from there).</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmDelete(null)} className="px-4 py-2 rounded-xl border border-slate-200 text-sm">Cancel</button>
              <button onClick={() => deletePdf(confirmDelete)} disabled={busy === `d${confirmDelete.id}`} className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-semibold disabled:opacity-50">{busy === `d${confirmDelete.id}` ? 'Deleting…' : 'Delete PDF'}</button>
            </div>
          </div>
        </div>
      )}

      {modal && (
        <BulkPdfUploadAssign
          targetType={modal.targetType}
          destinations={modal.targetType === 'VIDEO' ? videos : series}
          hierarchy={modal.targetType === 'VIDEO' ? hierarchy : hierarchy ? { courses: hierarchy.courses, subjects: [], chapters: [] } : undefined}
          initialDocumentIds={modal.docIds}
          onClose={() => { setModal(null); setSelected(new Set()); load(); }}
          onChanged={() => { /* refreshed on close */ }}
        />
      )}
    </div>
  );
}
