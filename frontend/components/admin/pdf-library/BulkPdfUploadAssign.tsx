'use client';

// ==============================================================================
// Bulk PDF upload → bulk assignment (shared by Video Management, Test Series Management and the
// PDF Library page). Uploads go one file per request (own progress / result / retry); nothing is
// kept in browser storage — every upload and assignment is persisted by the server.
// ==============================================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X, UploadCloud, FileText, CheckCircle2, AlertCircle, RotateCcw, Loader2, Search, Trash2, Link2, ChevronLeft, Library,
} from 'lucide-react';
import { apiClient, getCsrfToken } from '@/lib/apiClient';

export type PdfTargetType = 'VIDEO' | 'TEST_SERIES';

export interface PdfDestination {
  id: number;
  title: string;
  status: string;
  courseId: number | null;
  courseTitle: string | null;
  subjectId?: number | null;
  subjectName?: string | null;
  chapterId?: number | null;
  chapterName?: string | null;
}

export interface HierarchyOptions {
  courses: Array<{ id: number; title: string }>;
  subjects: Array<{ id: number; subjectName: string }>;
  chapters: Array<{ id: number; courseId: number; subjectId: number; chapterName: string }>;
}

interface LibraryPdf {
  id: number;
  title: string;
  originalFilename: string;
  sizeLabel: string;
  status: string;
  libraryOnly: boolean;
  courseTitle: string | null;
  fileAvailable: boolean;
  assignmentCount: number;
}

type RowStatus = 'queued' | 'uploading' | 'uploaded' | 'duplicate' | 'failed' | 'invalid';
interface UploadRow {
  key: string;
  file: File;
  status: RowStatus;
  progress: number;
  error?: string;
  documentId?: number;
  documentTitle?: string;
}

const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / (1024 * 1024)).toFixed(1)} MB`);
const LABEL: Record<PdfTargetType, { one: string; many: string }> = {
  VIDEO: { one: 'video', many: 'videos' },
  TEST_SERIES: { one: 'test series', many: 'test series' },
};

/** One multipart upload with progress (XHR: fetch has no upload progress). */
function uploadOne(file: File, csrf: string, onProgress: (p: number) => void): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/pdf-library');
    xhr.withCredentials = true;
    if (csrf) xhr.setRequestHeader('x-csrf-token', csrf);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* non-JSON */ }
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => resolve({ status: 0, body: { error: 'Network error: the upload was interrupted. Nothing was stored for this file; retry it.' } });
    xhr.onabort = () => resolve({ status: 0, body: { error: 'Upload cancelled.' } });
    xhr.ontimeout = () => resolve({ status: 0, body: { error: 'The upload timed out. Retry it.' } });
    const form = new FormData();
    form.append('file', file, file.name);
    xhr.send(form);
  });
}

export default function BulkPdfUploadAssign(props: {
  targetType: PdfTargetType;
  destinations: PdfDestination[];
  hierarchy?: HierarchyOptions;
  /** Start at the assignment step with these existing library PDFs selected (reuse). */
  initialDocumentIds?: number[];
  onClose: () => void;
  /** Called after uploads or assignments changed server data (parent refreshes counts). */
  onChanged?: () => void;
}) {
  const { targetType, destinations, hierarchy, initialDocumentIds, onClose, onChanged } = props;
  const L = LABEL[targetType];
  const [step, setStep] = useState<'upload' | 'assign' | 'done'>(initialDocumentIds?.length ? 'assign' : 'upload');
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [uploading, setUploading] = useState(false);
  const [maxBytes, setMaxBytes] = useState<number>(25 * 1024 * 1024);
  const [library, setLibrary] = useState<LibraryPdf[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [selectedDocs, setSelectedDocs] = useState<Set<number>>(new Set(initialDocumentIds || []));
  const [librarySearch, setLibrarySearch] = useState('');
  const [selectedTargets, setSelectedTargets] = useState<Set<number>>(new Set());
  const [destSearch, setDestSearch] = useState('');
  const [fCourse, setFCourse] = useState('');
  const [fSubject, setFSubject] = useState('');
  const [fChapter, setFChapter] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [result, setResult] = useState<{ created: number; skipped: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadLibrary = useCallback(async () => {
    try {
      const res = await apiClient('/api/admin/pdf-library', { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      setLibrary(j.data);
      if (j.maxUploadBytes) setMaxBytes(j.maxUploadBytes);
      setLibraryError(null);
    } catch (e: any) {
      setLibraryError(e?.message || 'Could not load the PDF library.');
    }
  }, []);
  useEffect(() => { loadLibrary(); }, [loadLibrary]);

  // ---------------------------------------------------------------- upload step
  const addFiles = (list: FileList | File[]) => {
    const incoming = Array.from(list);
    setRows((prev) => {
      const keys = new Set(prev.map((r) => r.key));
      const next = [...prev];
      for (const f of incoming) {
        const key = `${f.name}|${f.size}|${f.lastModified}`;
        if (keys.has(key)) continue; // same file picked twice
        keys.add(key);
        let status: RowStatus = 'queued';
        let error: string | undefined;
        if (!f.name.toLowerCase().endsWith('.pdf')) { status = 'invalid'; error = 'Not a PDF (.pdf) file.'; }
        else if (f.type && !['application/pdf', 'application/x-pdf', 'application/octet-stream'].includes(f.type)) { status = 'invalid'; error = `File type ${f.type} is not PDF.`; }
        else if (f.size === 0) { status = 'invalid'; error = 'Empty file.'; }
        else if (f.size > maxBytes) { status = 'invalid'; error = `Larger than the ${fmtSize(maxBytes)} limit.`; }
        next.push({ key, file: f, status, progress: 0, error });
      }
      return next;
    });
  };

  const patchRow = (key: string, patch: Partial<UploadRow>) => setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const runUploads = async (keys: string[]) => {
    if (!keys.length) return;
    setUploading(true);
    let csrf = '';
    try { csrf = await getCsrfToken(); } catch { /* the server will refuse; shown per file */ }
    const uploadedIds: number[] = [];
    for (const key of keys) {
      const row = rows.find((r) => r.key === key);
      if (!row) continue;
      patchRow(key, { status: 'uploading', progress: 0, error: undefined });
      const { status, body } = await uploadOne(row.file, csrf, (p) => patchRow(key, { progress: p }));
      if ((status === 200 || status === 201) && body?.success && body?.data?.id) {
        uploadedIds.push(Number(body.data.id));
        patchRow(key, { status: body.duplicate ? 'duplicate' : 'uploaded', progress: 100, documentId: Number(body.data.id), documentTitle: body.data.title });
      } else {
        patchRow(key, { status: 'failed', progress: 0, error: body?.error || `Upload failed (HTTP ${status || 'network'}).` });
      }
    }
    setUploading(false);
    if (uploadedIds.length) {
      setSelectedDocs((prev) => new Set([...prev, ...uploadedIds]));
      onChanged?.();
      loadLibrary();
    }
  };

  // Auto-open the assignment step once every file has been stored (or reused).
  const succeeded = rows.filter((r) => r.status === 'uploaded' || r.status === 'duplicate');
  const failed = rows.filter((r) => r.status === 'failed');
  const pending = rows.filter((r) => r.status === 'queued' || r.status === 'uploading');
  const allSettled = rows.length > 0 && pending.length === 0 && !uploading;
  const autoAdvanced = useRef(false);
  useEffect(() => {
    if (step === 'upload' && allSettled && succeeded.length > 0 && failed.length === 0 && rows.every((r) => r.status !== 'invalid') && !autoAdvanced.current) {
      autoAdvanced.current = true;
      setStep('assign');
    }
  }, [step, allSettled, succeeded.length, failed.length, rows]);

  // ---------------------------------------------------------------- assign step
  const sessionDocIds = new Set(succeeded.map((r) => r.documentId!));
  const libraryChoices = useMemo(() => {
    const q = librarySearch.trim().toLowerCase();
    return library
      .filter((d) => d.status !== 'Archived' && d.fileAvailable && !sessionDocIds.has(d.id))
      .filter((d) => !q || d.title.toLowerCase().includes(q) || d.originalFilename.toLowerCase().includes(q));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library, librarySearch, succeeded.length]);

  const subjectsForCourse = useMemo(() => {
    if (!hierarchy) return [];
    const ids = new Set(hierarchy.chapters.filter((c) => !fCourse || String(c.courseId) === fCourse).map((c) => c.subjectId));
    return hierarchy.subjects.filter((s) => ids.has(s.id));
  }, [hierarchy, fCourse]);
  const chaptersForFilter = useMemo(() => {
    if (!hierarchy) return [];
    return hierarchy.chapters.filter((c) => (!fCourse || String(c.courseId) === fCourse) && (!fSubject || String(c.subjectId) === fSubject));
  }, [hierarchy, fCourse, fSubject]);

  const visibleDestinations = useMemo(() => {
    const q = destSearch.trim().toLowerCase();
    return destinations.filter((d) =>
      (!q || d.title.toLowerCase().includes(q) || (d.courseTitle || '').toLowerCase().includes(q) || (d.chapterName || '').toLowerCase().includes(q)) &&
      (!fCourse || String(d.courseId) === fCourse) &&
      (!fSubject || String(d.subjectId) === fSubject) &&
      (!fChapter || String(d.chapterId) === fChapter) &&
      (!fStatus || d.status === fStatus) &&
      !(targetType === 'TEST_SERIES' && d.status === 'Archived')
    );
  }, [destinations, destSearch, fCourse, fSubject, fChapter, fStatus, targetType]);

  const toggle = (set: Set<number>, id: number) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };
  const allVisibleSelected = visibleDestinations.length > 0 && visibleDestinations.every((d) => selectedTargets.has(d.id));

  const docTitle = (id: number) => succeeded.find((r) => r.documentId === id)?.documentTitle || library.find((d) => d.id === id)?.title || `PDF #${id}`;
  const destTitle = (id: number) => destinations.find((d) => d.id === id)?.title || `#${id}`;

  const confirmAssignment = async () => {
    setAssignError(null);
    if (selectedDocs.size === 0) { setAssignError('Select at least one PDF.'); return; }
    if (selectedTargets.size === 0) { setAssignError(`Select at least one ${L.one}.`); return; }
    setAssigning(true);
    try {
      const res = await apiClient(`/api/admin/pdf-library/assignments?targetType=${targetType}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentIds: [...selectedDocs], targetIds: [...selectedTargets] }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) { setAssignError(j.error || `Assignment failed (HTTP ${res.status}). Nothing was changed.`); return; }
      setResult({ created: j.created, skipped: j.skippedExisting });
      setStep('done');
      onChanged?.();
    } catch (e: any) {
      setAssignError(e?.message || 'Assignment failed. Nothing was changed.');
    } finally {
      setAssigning(false);
    }
  };

  // ---------------------------------------------------------------- render
  const badge = (s: RowStatus) => {
    const map: Record<RowStatus, [string, string]> = {
      queued: ['Ready', 'bg-slate-100 text-slate-600'],
      uploading: ['Uploading', 'bg-blue-50 text-blue-700'],
      uploaded: ['Uploaded', 'bg-emerald-50 text-emerald-700'],
      duplicate: ['Already in library (reused)', 'bg-indigo-50 text-indigo-700'],
      failed: ['Failed', 'bg-red-50 text-red-700'],
      invalid: ['Not accepted', 'bg-amber-50 text-amber-800'],
    };
    return <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${map[s][1]}`}>{map[s][0]}</span>;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="bulk-pdf-title">
      <div className="bg-white w-full sm:max-w-5xl max-h-[100vh] sm:max-h-[92vh] rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div>
            <h2 id="bulk-pdf-title" className="text-lg font-bold text-slate-900">
              {step === 'upload' ? 'Upload PDFs' : step === 'assign' ? `Assign PDFs to ${L.many}` : 'Assignment complete'}
            </h2>
            <p className="text-xs text-slate-500">
              {step === 'upload'
                ? `Select several PDF files (max ${fmtSize(maxBytes)} each). Each file is uploaded and validated separately.`
                : step === 'assign'
                ? `Choose the PDFs and the ${L.many} they belong to. Every selected PDF is assigned to every selected ${L.one}.`
                : 'The PDFs are stored once in the PDF Library and linked to the selected destinations.'}
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>

        {step === 'upload' && (
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files); }}
              className={`border-2 border-dashed rounded-2xl p-6 text-center transition ${dragOver ? 'border-purple-500 bg-purple-50' : 'border-slate-200'}`}
            >
              <UploadCloud className="w-9 h-9 mx-auto text-purple-500" />
              <p className="mt-2 text-sm text-slate-700">Drag PDF files here, or</p>
              <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
                className="mt-2 px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-sm font-semibold disabled:opacity-50">
                Choose PDF files
              </button>
              <input ref={inputRef} type="file" accept="application/pdf,.pdf" multiple className="hidden" data-testid="bulk-pdf-input"
                onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
            </div>

            {rows.length > 0 && (
              <ul className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
                {rows.map((r) => (
                  <li key={r.key} className="p-3 flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <FileText className="w-4 h-4 text-red-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-800 truncate">{r.file.name}</div>
                        <div className="text-[11px] text-slate-500">{fmtSize(r.file.size)}{r.error && <span className="text-red-600"> · {r.error}</span>}</div>
                        {r.status === 'uploading' && (
                          <div className="mt-1 h-1.5 w-full sm:w-64 bg-slate-100 rounded-full overflow-hidden">
                            <div className="h-full bg-purple-500 transition-all" style={{ width: `${r.progress}%` }} />
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {r.status === 'uploading' ? <Loader2 className="w-4 h-4 animate-spin text-blue-600" /> : null}
                      {badge(r.status)}
                      {r.status === 'failed' && (
                        <button onClick={() => runUploads([r.key])} disabled={uploading} className="inline-flex items-center gap-1 text-xs font-semibold text-purple-700 hover:underline disabled:opacity-50">
                          <RotateCcw className="w-3.5 h-3.5" /> Retry
                        </button>
                      )}
                      {(r.status === 'queued' || r.status === 'failed' || r.status === 'invalid') && (
                        <button onClick={() => setRows((p) => p.filter((x) => x.key !== r.key))} disabled={uploading} className="p-1 text-slate-400 hover:text-red-600" aria-label={`Remove ${r.file.name}`}>
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {rows.length > 0 && (
              <p className="text-xs text-slate-600">
                {rows.length} selected · {succeeded.length} stored · {failed.length} failed · {rows.filter((r) => r.status === 'invalid').length} not accepted
              </p>
            )}
          </div>
        )}

        {step === 'assign' && (
          <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Uploaded / chosen documents */}
            <section className="space-y-3">
              <h3 className="text-sm font-bold text-slate-800">Uploaded documents</h3>
              {succeeded.length === 0 && selectedDocs.size === 0 && <p className="text-xs text-slate-500">No uploads in this session. Choose PDFs from the library below.</p>}
              <ul className="space-y-1.5">
                {succeeded.map((r) => (
                  <li key={r.key}>
                    <label className="flex items-center gap-2 p-2 rounded-lg border border-slate-100 hover:bg-slate-50 cursor-pointer">
                      <input type="checkbox" checked={selectedDocs.has(r.documentId!)} onChange={() => setSelectedDocs((s) => toggle(s, r.documentId!))} />
                      <span className="text-sm text-slate-800 truncate flex-1">{r.file.name}</span>
                      <span className="text-[11px] text-slate-500">{fmtSize(r.file.size)}</span>
                      {badge(r.status)}
                    </label>
                  </li>
                ))}
              </ul>
              <div className="pt-2 border-t border-slate-100">
                <h4 className="text-xs font-bold text-slate-700 flex items-center gap-1"><Library className="w-3.5 h-3.5" /> Reuse PDFs already in the library</h4>
                <div className="relative mt-2">
                  <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
                  <input value={librarySearch} onChange={(e) => setLibrarySearch(e.target.value)} placeholder="Search the PDF library"
                    className="w-full pl-8 pr-3 py-2 text-sm border border-slate-200 rounded-lg" />
                </div>
                {libraryError && <p className="text-xs text-red-600 mt-1">{libraryError}</p>}
                <ul className="mt-2 max-h-56 overflow-y-auto space-y-1">
                  {libraryChoices.map((d) => (
                    <li key={d.id}>
                      <label className="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-50 cursor-pointer">
                        <input type="checkbox" checked={selectedDocs.has(d.id)} onChange={() => setSelectedDocs((s) => toggle(s, d.id))} />
                        <span className="text-sm text-slate-800 truncate flex-1">{d.title}</span>
                        <span className="text-[11px] text-slate-500 whitespace-nowrap">{d.sizeLabel}{d.courseTitle ? ` · ${d.courseTitle}` : ''}</span>
                      </label>
                    </li>
                  ))}
                  {libraryChoices.length === 0 && <li className="text-xs text-slate-400 p-2">No other PDFs match.</li>}
                </ul>
              </div>
              <p className="text-xs font-semibold text-purple-700">{selectedDocs.size} PDF(s) selected</p>
            </section>

            {/* Destinations */}
            <section className="space-y-3">
              <h3 className="text-sm font-bold text-slate-800">Assignment destinations ({L.many})</h3>
              <div className="relative">
                <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
                <input value={destSearch} onChange={(e) => setDestSearch(e.target.value)} placeholder={`Search ${L.many} by name`}
                  className="w-full pl-8 pr-3 py-2 text-sm border border-slate-200 rounded-lg" aria-label={`Search ${L.many}`} />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <select value={fCourse} onChange={(e) => { setFCourse(e.target.value); setFSubject(''); setFChapter(''); }} className="text-sm border border-slate-200 rounded-lg px-2 py-1.5" aria-label="Filter by course">
                  <option value="">All courses</option>
                  {(hierarchy?.courses || [...new Map(destinations.filter((d) => d.courseId).map((d) => [d.courseId, { id: d.courseId!, title: d.courseTitle || `Course #${d.courseId}` }])).values()])
                    .map((c) => <option key={c.id} value={String(c.id)}>{c.title}</option>)}
                </select>
                {targetType === 'VIDEO' && hierarchy ? (
                  <>
                    <select value={fSubject} onChange={(e) => { setFSubject(e.target.value); setFChapter(''); }} className="text-sm border border-slate-200 rounded-lg px-2 py-1.5" aria-label="Filter by subject">
                      <option value="">All subjects</option>
                      {subjectsForCourse.map((s) => <option key={s.id} value={String(s.id)}>{s.subjectName}</option>)}
                    </select>
                    <select value={fChapter} onChange={(e) => setFChapter(e.target.value)} className="text-sm border border-slate-200 rounded-lg px-2 py-1.5" aria-label="Filter by chapter">
                      <option value="">All chapters</option>
                      {chaptersForFilter.map((c) => <option key={c.id} value={String(c.id)}>{c.chapterName}</option>)}
                    </select>
                  </>
                ) : (
                  <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} className="text-sm border border-slate-200 rounded-lg px-2 py-1.5" aria-label="Filter by status">
                    <option value="">All statuses</option>
                    <option value="Published">Published</option>
                    <option value="Draft">Draft</option>
                  </select>
                )}
              </div>
              <div className="flex items-center justify-between text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={allVisibleSelected}
                    onChange={() => setSelectedTargets((s) => { const n = new Set(s); if (allVisibleSelected) visibleDestinations.forEach((d) => n.delete(d.id)); else visibleDestinations.forEach((d) => n.add(d.id)); return n; })} />
                  Select all shown ({visibleDestinations.length})
                </label>
                <button onClick={() => setSelectedTargets(new Set())} className="text-slate-500 hover:underline">Clear selection</button>
              </div>
              <ul className="max-h-72 overflow-y-auto space-y-1 border border-slate-100 rounded-xl p-1">
                {visibleDestinations.map((d) => (
                  <li key={d.id}>
                    <label className="flex items-start gap-2 p-2 rounded-lg hover:bg-slate-50 cursor-pointer">
                      <input type="checkbox" className="mt-0.5" checked={selectedTargets.has(d.id)} onChange={() => setSelectedTargets((s) => toggle(s, d.id))} />
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm text-slate-800 truncate">{d.title}</span>
                        <span className="block text-[11px] text-slate-500 truncate">
                          {d.courseTitle || 'No course'}{d.subjectName ? ` › ${d.subjectName}` : ''}{d.chapterName ? ` › ${d.chapterName}` : ''} · {d.status}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
                {visibleDestinations.length === 0 && <li className="text-xs text-slate-400 p-3">No {L.many} match the filters.</li>}
              </ul>
              <p className="text-xs font-semibold text-purple-700">{selectedTargets.size} {selectedTargets.size === 1 ? L.one : L.many} selected</p>
            </section>

            {/* Summary */}
            <section className="lg:col-span-2 bg-slate-50 rounded-xl p-4 text-sm" aria-live="polite">
              <h3 className="font-bold text-slate-800 mb-2">Review before confirming</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="text-xs font-semibold text-slate-600">PDFs ({selectedDocs.size})</div>
                  <ul className="list-disc list-inside text-slate-700">
                    {[...selectedDocs].slice(0, 8).map((id) => <li key={id} className="truncate">{docTitle(id)}</li>)}
                    {selectedDocs.size > 8 && <li className="list-none text-slate-500">…and {selectedDocs.size - 8} more</li>}
                  </ul>
                </div>
                <div>
                  <div className="text-xs font-semibold text-slate-600">{L.many} ({selectedTargets.size})</div>
                  <ul className="list-disc list-inside text-slate-700">
                    {[...selectedTargets].slice(0, 8).map((id) => <li key={id} className="truncate">{destTitle(id)}</li>)}
                    {selectedTargets.size > 8 && <li className="list-none text-slate-500">…and {selectedTargets.size - 8} more</li>}
                  </ul>
                </div>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                {selectedDocs.size * selectedTargets.size} assignment(s) will be checked; any that already exist are skipped, never duplicated.
              </p>
              {assignError && <p className="mt-2 text-sm text-red-700 flex items-start gap-1"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />{assignError}</p>}
            </section>
          </div>
        )}

        {step === 'done' && result && (
          <div className="flex-1 p-8 text-center space-y-2">
            <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-600" />
            <p className="text-base font-semibold text-slate-900">{result.created} assignment(s) created</p>
            {result.skipped > 0 && <p className="text-sm text-slate-600">{result.skipped} already existed and were skipped (no duplicates).</p>}
          </div>
        )}

        <div className="px-5 py-4 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            {step === 'assign' && !initialDocumentIds?.length && (
              <button onClick={() => setStep('upload')} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"><ChevronLeft className="w-4 h-4" /> Back to uploads</button>
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            {step === 'upload' && (
              <>
                {failed.length > 0 && (
                  <button onClick={() => runUploads(failed.map((r) => r.key))} disabled={uploading}
                    className="inline-flex justify-center items-center gap-1 px-4 py-2 rounded-xl border border-purple-200 text-purple-700 text-sm font-semibold disabled:opacity-50">
                    <RotateCcw className="w-4 h-4" /> Retry failed ({failed.length})
                  </button>
                )}
                {rows.some((r) => r.status === 'queued') && (
                  <button onClick={() => runUploads(rows.filter((r) => r.status === 'queued').map((r) => r.key))} disabled={uploading}
                    className="inline-flex justify-center items-center gap-1 px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-sm font-semibold disabled:opacity-50">
                    {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
                    Upload {rows.filter((r) => r.status === 'queued').length} file(s)
                  </button>
                )}
                {allSettled && succeeded.length > 0 && (
                  <button onClick={() => setStep('assign')}
                    className="inline-flex justify-center items-center gap-1 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold">
                    <Link2 className="w-4 h-4" /> Continue to assignment ({succeeded.length} stored)
                  </button>
                )}
                {rows.length === 0 && (
                  <button onClick={() => setStep('assign')} className="px-4 py-2 rounded-xl border border-slate-200 text-sm text-slate-700">
                    Assign existing library PDFs instead
                  </button>
                )}
              </>
            )}
            {step === 'assign' && (
              <button onClick={confirmAssignment} disabled={assigning || selectedDocs.size === 0 || selectedTargets.size === 0}
                className="inline-flex justify-center items-center gap-1 px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-sm font-semibold disabled:opacity-50">
                {assigning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
                Confirm assignment
              </button>
            )}
            {step === 'done' && (
              <>
                <button onClick={() => { setResult(null); setSelectedTargets(new Set()); setStep('assign'); }} className="px-4 py-2 rounded-xl border border-slate-200 text-sm text-slate-700">Assign more</button>
                <button onClick={onClose} className="px-5 py-2 rounded-xl bg-purple-600 text-white text-sm font-semibold">Done</button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
