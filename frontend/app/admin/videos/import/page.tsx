'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, FileUp, RefreshCw, CheckCircle2, AlertCircle, XCircle, History, Trash2, Loader2 } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

// ------------------------------------------------------------------ types
interface Course { id: number; title: string; isActive?: boolean; archivedAt?: string | null }
interface Subject { id: number; subjectName: string }
interface Chapter { id: number; courseId: number; subjectId: number; chapterName: string }
interface Row {
  key: string;
  rowNo: number;
  sequence: string;
  course: string;
  subject: string;
  chapter: string;
  topic: string;
  title: string;
  url: string;
  description: string;
  topicId: number | null; // manual choice
  action: 'auto' | 'create' | 'update' | 'skip';
  updateVideoId: number | null;
  confirmUpdate: boolean;
}
interface PreviewRow {
  rowNo: number;
  vimeo: { ok: boolean; id: string | null; hash: string | null; canonicalUrl: string | null; embedUrl: string | null; error: string | null };
  match: { topicId: number | null; topicName: string | null; method: string | null; candidates: Array<{ id: number; topicName: string }>; inactive: boolean };
  hierarchy: { courseTitle: string; subjectName: string; chapterName: string };
  duplicates: Array<{ videoId: number; title: string; topicId: number | null; topicName: string | null; chapter: string; description: string; status: string; updatedAt: string }>;
  status: string;
  problems: string[];
  sequence: number | null;
}
interface HistoryRecord {
  id: string;
  fileName: string;
  importedAt: string;
  admin: { name: string; email: string };
  scope: { courseTitle: string; subjectName: string; chapterName: string };
  videoStatus: string;
  totals: { detected: number; created: number; updated: number; skipped: number; failed: number };
  rows: Array<{ rowNo: number; result: string; videoId: number | null; vimeoId: string | null; title: string; message: string; changes?: Record<string, { from: unknown; to: unknown }> }>;
}

const STATUS_TEXT: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' }> = {
  READY: { label: 'Ready', tone: 'ok' },
  DUPLICATE_EXISTING: { label: 'Already in Video Master', tone: 'warn' },
  DUPLICATE_IN_FILE: { label: 'Repeated in this file', tone: 'bad' },
  INVALID_URL: { label: 'Invalid Vimeo URL', tone: 'bad' },
  UNMATCHED_TOPIC: { label: 'Topic not matched', tone: 'bad' },
  AMBIGUOUS_TOPIC: { label: 'Topic ambiguous', tone: 'bad' },
  MISSING_TITLE: { label: 'Title missing', tone: 'bad' },
  HIERARCHY_MISMATCH: { label: 'Different chapter in PDF', tone: 'bad' },
};
const tone = (t: 'ok' | 'warn' | 'bad') => (t === 'ok' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : t === 'warn' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-red-50 text-red-700 border-red-200');
const newToken = () => `vimp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 8)}`;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
let keySeq = 0;

export default function VideoBulkImportPage() {
  const [courses, setCourses] = useState<Course[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [courseId, setCourseId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [chapterId, setChapterId] = useState('');

  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<{ code: string; message: string } | null>(null);
  const [extractInfo, setExtractInfo] = useState<{ fileName: string; fileSha256: string; pageCount: number; layout: string; warnings: string[]; defaults: { course: string; subject: string; chapter: string }; textLines: Array<{ page: number; text: string }> } | null>(null);
  const [showText, setShowText] = useState(false);

  const [rows, setRows] = useState<Row[]>([]);
  const [preview, setPreview] = useState<Map<number, PreviewRow>>(new Map());
  const [topics, setTopics] = useState<Array<{ id: number; topicName: string; isActive: boolean }>>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [stale, setStale] = useState(true);
  const [videoStatus, setVideoStatus] = useState<'Published' | 'Draft'>('Published');
  const [token, setToken] = useState(newToken());
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [result, setResult] = useState<HistoryRecord | null>(null);
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    Promise.all([apiClient('/api/admin/courses'), apiClient('/api/admin/subjects'), apiClient('/api/admin/chapters')])
      .then(async ([c, s, ch]) => {
        const [cj, sj, chj] = await Promise.all([c.json(), s.json(), ch.json()]);
        if (cj.success) setCourses(cj.data);
        if (sj.success) setSubjects(sj.data);
        if (chj.success) setChapters(chj.data);
      })
      .catch(() => {});
  }, []);

  const loadHistory = useCallback(() => {
    apiClient('/api/admin/videos/import/history', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => j.success && setHistory(j.data))
      .catch(() => {});
  }, []);
  useEffect(loadHistory, [loadHistory]);

  const courseSubjects = useMemo(() => {
    const ids = new Set(chapters.filter((c) => String(c.courseId) === courseId).map((c) => Number(c.subjectId)));
    return subjects.filter((s) => ids.has(Number(s.id)));
  }, [chapters, subjects, courseId]);
  const subjectChapters = useMemo(() => chapters.filter((c) => String(c.courseId) === courseId && String(c.subjectId) === subjectId), [chapters, courseId, subjectId]);
  const scopeReady = !!(courseId && subjectId && chapterId);

  // ---------------------------------------------------------------- extraction
  const extract = async (f: File) => {
    setFile(f);
    setExtracting(true);
    setExtractError(null);
    setExtractInfo(null);
    setRows([]);
    setPreview(new Map());
    setResult(null);
    try {
      const form = new FormData();
      form.append('file', f);
      const res = await apiClient('/api/admin/videos/import/extract', { method: 'POST', body: form });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) {
        setExtractError({ code: j.code || 'ERROR', message: j.error || 'The PDF could not be read.' });
        return;
      }
      const d = j.data;
      setExtractInfo({ fileName: d.fileName, fileSha256: d.fileSha256, pageCount: d.pageCount, layout: d.layout, warnings: d.warnings || [], defaults: d.defaults, textLines: d.textLines || [] });
      setRows((d.rows || []).map((r: any) => ({ key: `r${++keySeq}`, rowNo: r.rowNo, sequence: r.sequence || '', course: r.course || '', subject: r.subject || '', chapter: r.chapter || '', topic: r.topic || '', title: r.title || '', url: r.url || '', description: r.description || '', topicId: null, action: 'auto', updateVideoId: null, confirmUpdate: false })));
      // Pre-select the scope from "Course: / Subject: / Chapter:" lines when nothing is selected yet.
      if (!courseId && d.defaults?.course) {
        const c = courses.find((x) => norm(x.title) === norm(d.defaults.course));
        if (c) {
          setCourseId(String(c.id));
          const s = subjects.find((x) => norm(x.subjectName) === norm(d.defaults.subject || ''));
          if (s) {
            setSubjectId(String(s.id));
            const ch = chapters.find((x) => x.courseId === c.id && x.subjectId === s.id && norm(x.chapterName) === norm(d.defaults.chapter || ''));
            if (ch) setChapterId(String(ch.id));
          }
        }
      }
      setStale(true);
    } catch {
      setExtractError({ code: 'NETWORK', message: 'The upload failed. Check your connection and retry.' });
    } finally {
      setExtracting(false);
    }
  };

  // ---------------------------------------------------------------- preview
  const runPreview = useCallback(async () => {
    if (!scopeReady || rows.length === 0) return;
    setPreviewing(true);
    setPreviewError(null);
    try {
      const res = await apiClient('/api/admin/videos/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: Number(courseId), subjectId: Number(subjectId), chapterId: Number(chapterId), rows: rows.map(({ key, action, updateVideoId, confirmUpdate, ...r }) => r) }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) { setPreviewError(j.error || 'Preview failed.'); return; }
      setPreview(new Map(j.data.rows.map((p: PreviewRow) => [p.rowNo, p])));
      setTopics(j.data.topics || []);
      setStale(false);
      setToken(newToken());
    } catch {
      setPreviewError('Preview failed (network).');
    } finally {
      setPreviewing(false);
    }
  }, [scopeReady, rows, courseId, subjectId, chapterId]);

  useEffect(() => {
    if (stale && scopeReady && rows.length && !previewing) runPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale, scopeReady, rows.length]);
  useEffect(() => { setStale(true); }, [courseId, subjectId, chapterId]);

  const patch = (key: string, p: Partial<Row>, invalidates = true) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
    if (invalidates) setStale(true);
  };
  const removeRow = (key: string) => { setRows((rs) => rs.filter((r) => r.key !== key)); setStale(true); };

  const effectiveAction = (r: Row, p?: PreviewRow): 'create' | 'update' | 'skip' => {
    if (r.action === 'skip') return 'skip';
    if (r.action === 'update') return 'update';
    return p && p.status === 'READY' ? 'create' : 'skip';
  };
  const plan = rows.map((r) => ({ r, p: preview.get(r.rowNo), a: effectiveAction(r, preview.get(r.rowNo)) }));
  const toCreate = plan.filter((x) => x.a === 'create').length;
  const toUpdate = plan.filter((x) => x.a === 'update' && x.r.confirmUpdate).length;
  const unconfirmedUpdates = plan.filter((x) => x.a === 'update' && !x.r.confirmUpdate).length;

  // ---------------------------------------------------------------- commit
  const commit = async () => {
    if (stale || committing) return;
    setCommitting(true);
    setCommitError(null);
    try {
      const res = await apiClient('/api/admin/videos/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          importToken: token,
          fileName: extractInfo?.fileName || file?.name || 'import.pdf',
          fileSha256: extractInfo?.fileSha256 || null,
          courseId: Number(courseId), subjectId: Number(subjectId), chapterId: Number(chapterId),
          videoStatus,
          rows: plan.map(({ r, p, a }) => ({
            rowNo: r.rowNo, sequence: r.sequence, course: r.course, subject: r.subject, chapter: r.chapter, topic: r.topic, title: r.title, url: r.url, description: r.description,
            topicId: r.topicId, action: a,
            updateVideoId: a === 'update' ? r.updateVideoId : null,
            confirmUpdate: a === 'update' ? r.confirmUpdate : false,
            expectedUpdatedAt: a === 'update' ? p?.duplicates.find((d) => d.videoId === r.updateVideoId)?.updatedAt || null : null,
          })),
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) { setCommitError(j.error || 'Import failed.'); return; }
      setResult(j.data);
      loadHistory();
    } catch {
      setCommitError('Import request failed (network). Nothing is duplicated if you retry: existing Vimeo ids are detected.');
    } finally {
      setCommitting(false);
    }
  };

  const retryFailed = () => {
    if (!result) return;
    const failed = new Set(result.rows.filter((x) => x.result === 'FAILED').map((x) => x.rowNo));
    setRows((rs) => rs.filter((r) => failed.has(r.rowNo)));
    setResult(null);
    setStale(true);
  };

  // ---------------------------------------------------------------- render
  const select = 'w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-500';
  const cell = 'w-full px-2 py-1 border border-slate-200 rounded text-xs';

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div>
          <Link href="/admin/videos" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-purple-700"><ArrowLeft className="w-3.5 h-3.5" /> Video Master</Link>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-1">Bulk Import Videos via PDF</h1>
          <p className="text-sm text-slate-500 max-w-3xl">
            Upload one PDF listing Topic, Video Title and Vimeo URL. Every row is matched to an <strong>existing</strong> topic of the chapter you choose; nothing is saved until you confirm.
            The PDF is only read for this import: it is not stored and never becomes student material (use the PDF Library for study material).
          </p>
        </div>
      </div>

      {/* Step 1 + 2 */}
      <section className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        <h2 className="font-bold text-slate-900">1. Where do these videos belong?</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label className="text-xs font-semibold text-slate-700">Course
            <select className={select} value={courseId} onChange={(e) => { setCourseId(e.target.value); setSubjectId(''); setChapterId(''); }}>
              <option value="">Select course</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.title}{c.isActive === false || c.archivedAt ? ' (archived)' : ''}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-700">Subject
            <select className={select} value={subjectId} disabled={!courseId} onChange={(e) => { setSubjectId(e.target.value); setChapterId(''); }}>
              <option value="">Select subject</option>
              {courseSubjects.map((s) => <option key={s.id} value={s.id}>{s.subjectName}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-700">Chapter
            <select className={select} value={chapterId} disabled={!subjectId} onChange={(e) => setChapterId(e.target.value)}>
              <option value="">Select chapter</option>
              {subjectChapters.map((c) => <option key={c.id} value={c.id}>{c.chapterName}</option>)}
            </select>
          </label>
        </div>

        <h2 className="font-bold text-slate-900 pt-2">2. Upload the import PDF</h2>
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) extract(f); }}
          className={`border-2 border-dashed rounded-2xl p-8 text-center transition ${dragOver ? 'border-purple-500 bg-purple-50' : 'border-slate-200 bg-slate-50'}`}
        >
          <FileUp className="w-8 h-8 mx-auto text-purple-600" />
          <p className="text-sm text-slate-700 mt-2">Drag and drop the PDF here, or</p>
          <button type="button" onClick={() => inputRef.current?.click()} className="mt-2 px-4 py-2 rounded-xl bg-purple-600 text-white text-sm font-semibold hover:bg-purple-700">Choose PDF</button>
          <input ref={inputRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) extract(f); e.target.value = ''; }} />
          <p className="text-[11px] text-slate-500 mt-3">Expected columns: Topic | Video Title | Vimeo URL (optional: S. No., Description, Course, Subject, Chapter). Max 10 MB. Text PDFs only (scanned PDFs need OCR first).</p>
        </div>
        {extracting && <p className="text-sm text-slate-600 inline-flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Reading {file?.name}…</p>}
        {extractError && (
          <div className="p-3 rounded-xl border border-red-200 bg-red-50 text-sm text-red-800 flex items-start justify-between gap-3">
            <span><strong>{extractError.code === 'OCR_REQUIRED' ? 'OCR required: ' : 'Could not read the PDF: '}</strong>{extractError.message}</span>
            {file && <button onClick={() => extract(file)} className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-semibold"><RefreshCw className="w-3.5 h-3.5" /> Retry</button>}
          </div>
        )}
        {extractInfo && (
          <div className="text-xs text-slate-600 space-y-1">
            <p>Read <strong>{extractInfo.fileName}</strong>: {extractInfo.pageCount} page(s), {rows.length} row(s) found ({extractInfo.layout === 'TABLE_HEADER' ? 'table with header' : extractInfo.layout === 'LINE_BY_LINE' ? 'line by line' : 'no rows'}).
              {file && <button onClick={() => extract(file)} className="ml-2 text-purple-700 hover:underline">Re-read PDF</button>}
              <button onClick={() => setShowText((v) => !v)} className="ml-2 text-purple-700 hover:underline">{showText ? 'Hide' : 'Show'} extracted text</button>
            </p>
            {(extractInfo.defaults.course || extractInfo.defaults.subject || extractInfo.defaults.chapter) && (
              <p>PDF header: {[extractInfo.defaults.course, extractInfo.defaults.subject, extractInfo.defaults.chapter].filter(Boolean).join(' › ')}</p>
            )}
            {extractInfo.warnings.map((w) => <p key={w} className="text-amber-800">⚠ {w}</p>)}
            {showText && <pre className="max-h-64 overflow-auto bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] whitespace-pre-wrap">{extractInfo.textLines.map((l) => `p${l.page}  ${l.text.replace(/\t/g, '  |  ')}`).join('\n')}</pre>}
          </div>
        )}
      </section>

      {/* Step 3 */}
      {rows.length > 0 && !result && (
        <section className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-bold text-slate-900">3. Review and correct ({rows.length} rows)</h2>
            <div className="flex items-center gap-2">
              {!scopeReady && <span className="text-xs text-amber-800">Select course, subject and chapter to match topics.</span>}
              <button onClick={runPreview} disabled={!scopeReady || previewing} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold disabled:opacity-50">
                <RefreshCw className={`w-3.5 h-3.5 ${previewing ? 'animate-spin' : ''}`} /> Re-check rows
              </button>
            </div>
          </div>
          {previewError && <p className="text-sm text-red-700">{previewError}</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs align-top">
              <thead className="bg-slate-50 text-slate-600 uppercase">
                <tr>
                  <th className="py-2 px-2">#</th>
                  <th className="py-2 px-2 min-w-[150px]">Topic (PDF)</th>
                  <th className="py-2 px-2 min-w-[160px]">Video title</th>
                  <th className="py-2 px-2 min-w-[200px]">Vimeo URL</th>
                  <th className="py-2 px-2 min-w-[140px]">Course › Subject › Chapter</th>
                  <th className="py-2 px-2 min-w-[170px]">Matched topic</th>
                  <th className="py-2 px-2 min-w-[180px]">Validation</th>
                  <th className="py-2 px-2 min-w-[150px]">Import</th>
                  <th className="py-2 px-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {plan.map(({ r, p, a }) => {
                  const st = p ? STATUS_TEXT[p.status] || { label: p.status, tone: 'bad' as const } : null;
                  const dup = p?.duplicates.find((d) => d.videoId === r.updateVideoId);
                  return (
                    <tr key={r.key}>
                      <td className="py-2 px-2 text-slate-500">
                        {r.rowNo}
                        <input className={`${cell} mt-1 w-12`} value={r.sequence} title="Sequence / order" onChange={(e) => patch(r.key, { sequence: e.target.value })} />
                      </td>
                      <td className="py-2 px-2"><input className={cell} value={r.topic} onChange={(e) => patch(r.key, { topic: e.target.value, topicId: null })} /></td>
                      <td className="py-2 px-2">
                        <input className={cell} value={r.title} onChange={(e) => patch(r.key, { title: e.target.value })} />
                        <input className={`${cell} mt-1`} placeholder="Description (optional)" value={r.description} onChange={(e) => patch(r.key, { description: e.target.value })} />
                      </td>
                      <td className="py-2 px-2">
                        <input className={`${cell} font-mono`} value={r.url} onChange={(e) => patch(r.key, { url: e.target.value })} />
                        {p?.vimeo.ok && (
                          <p className="text-[10px] text-slate-500 mt-0.5 break-all">
                            Vimeo id {p.vimeo.id}{p.vimeo.hash ? ` · privacy hash ${p.vimeo.hash} (unlisted link)` : ' · no privacy hash (works only if the video is public)'}
                            <br />Plays as: <span className="font-mono">{p.vimeo.embedUrl}</span>
                          </p>
                        )}
                      </td>
                      <td className="py-2 px-2 text-slate-600">
                        {p ? `${p.hierarchy.courseTitle} › ${p.hierarchy.subjectName} › ${p.hierarchy.chapterName}` : '—'}
                        {(r.course || r.subject || r.chapter) && (
                          <div className="mt-1 space-y-1">
                            {(['course', 'subject', 'chapter'] as const).filter((k) => r[k]).map((k) => (
                              <input key={k} className={cell} title={`${k} named in the PDF`} value={r[k]} onChange={(e) => patch(r.key, { [k]: e.target.value } as any)} />
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <select className={cell} value={r.topicId ?? (p?.match.topicId ?? '')} onChange={(e) => patch(r.key, { topicId: e.target.value ? Number(e.target.value) : null })}>
                          <option value="">— choose topic —</option>
                          {topics.map((t) => <option key={t.id} value={t.id}>{t.topicName}{t.isActive ? '' : ' (inactive)'}</option>)}
                        </select>
                        {p?.match.method && <p className="text-[10px] text-slate-500 mt-0.5">{p.match.method === 'EXACT' ? 'Exact name match' : p.match.method === 'NORMALIZED' ? 'Matched ignoring case / spaces' : 'Chosen manually'}</p>}
                        {p && !p.match.topicId && p.match.candidates.length > 0 && <p className="text-[10px] text-slate-500 mt-0.5">Closest: {p.match.candidates.map((c) => c.topicName).join(', ')}</p>}
                      </td>
                      <td className="py-2 px-2">
                        {stale || !p ? <span className="text-slate-400">checking…</span> : (
                          <>
                            <span className={`inline-block px-2 py-0.5 rounded border font-semibold ${tone(st!.tone)}`}>{st!.label}</span>
                            {p.problems.map((m) => <p key={m} className="text-[10px] text-slate-600 mt-1">{m}</p>)}
                          </>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <select
                          className={cell}
                          value={r.action === 'update' ? `update:${r.updateVideoId}` : r.action}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v.startsWith('update:')) patch(r.key, { action: 'update', updateVideoId: Number(v.slice(7)), confirmUpdate: false }, false);
                            else patch(r.key, { action: v as Row['action'], updateVideoId: null, confirmUpdate: false }, false);
                          }}
                        >
                          <option value="auto">{p?.status === 'READY' ? 'Create video' : 'Skip (not ready)'}</option>
                          <option value="skip">Skip this row</option>
                          {(p?.duplicates || []).map((d) => <option key={d.videoId} value={`update:${d.videoId}`}>Update existing #{d.videoId}</option>)}
                        </select>
                        {a === 'update' && dup && p && (
                          <div className="mt-1 p-2 rounded bg-amber-50 border border-amber-200 text-[10px] space-y-0.5">
                            <p className="font-semibold">Changes to video #{dup.videoId}:</p>
                            {dup.title !== (r.title || r.topic) && <p>Title: “{dup.title}” → “{r.title || r.topic}”</p>}
                            {p.match.topicId !== dup.topicId && <p>Topic: “{dup.topicName || 'none'}” → “{p.match.topicName || '?'}”</p>}
                            {r.description && r.description !== dup.description && <p>Description: “{dup.description || 'empty'}” → “{r.description}”</p>}
                            <label className="inline-flex items-center gap-1 mt-1 font-semibold">
                              <input type="checkbox" checked={r.confirmUpdate} onChange={(e) => patch(r.key, { confirmUpdate: e.target.checked }, false)} /> I confirm these changes
                            </label>
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2"><button onClick={() => removeRow(r.key)} title="Remove row" className="p-1 text-slate-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <label className="text-xs font-semibold text-slate-700 inline-flex items-center gap-2">Status of new videos
              <select className="px-2 py-1 border border-slate-200 rounded text-xs" value={videoStatus} onChange={(e) => setVideoStatus(e.target.value as any)}>
                <option value="Published">Published (visible to enrolled students)</option>
                <option value="Draft">Draft (hidden until published)</option>
              </select>
            </label>
            <div className="flex items-center gap-3">
              <span className="text-xs text-slate-600">{toCreate} to create · {toUpdate} to update · {rows.length - toCreate - toUpdate - unconfirmedUpdates} to skip{unconfirmedUpdates ? ` · ${unconfirmedUpdates} update(s) not confirmed` : ''}</span>
              <button
                onClick={commit}
                disabled={stale || committing || !scopeReady || toCreate + toUpdate === 0 || unconfirmedUpdates > 0}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-purple-600 text-white text-sm font-semibold hover:bg-purple-700 disabled:opacity-50"
              >
                {committing && <Loader2 className="w-4 h-4 animate-spin" />} Confirm import
              </button>
            </div>
          </div>
          {commitError && <p className="text-sm text-red-700">{commitError}</p>}
        </section>
      )}

      {/* Result */}
      {result && (
        <section className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <h2 className="font-bold text-slate-900">Import result — {result.fileName}</h2>
          <p className="text-sm text-slate-700">
            {result.totals.detected} rows · <span className="text-emerald-700 font-semibold">{result.totals.created} created</span> · {result.totals.updated} updated · {result.totals.skipped} skipped · <span className={result.totals.failed ? 'text-red-700 font-semibold' : ''}>{result.totals.failed} failed</span>
          </p>
          <ResultTable rows={result.rows} />
          <div className="flex gap-3">
            {result.totals.failed > 0 && <button onClick={retryFailed} className="px-4 py-2 rounded-xl bg-amber-500 text-white text-sm font-semibold">Retry failed rows</button>}
            <Link href="/admin/videos" className="px-4 py-2 rounded-xl bg-slate-100 text-sm font-semibold">Open Video Master</Link>
          </div>
        </section>
      )}

      {/* History */}
      <section className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <h2 className="font-bold text-slate-900 inline-flex items-center gap-2"><History className="w-4 h-4" /> Import history</h2>
        {history.length === 0 ? <p className="text-sm text-slate-500">No imports yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase">
                <tr><th className="py-2 px-2">Date</th><th className="py-2 px-2">File</th><th className="py-2 px-2">Chapter</th><th className="py-2 px-2">Admin</th><th className="py-2 px-2">Rows</th><th className="py-2 px-2">Created</th><th className="py-2 px-2">Updated</th><th className="py-2 px-2">Skipped</th><th className="py-2 px-2">Failed</th><th /></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((h) => <HistoryRow key={h.id} h={h} />)}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function ResultTable({ rows }: { rows: HistoryRecord['rows'] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="bg-slate-50 text-slate-600 uppercase"><tr><th className="py-1.5 px-2">Row</th><th className="py-1.5 px-2">Result</th><th className="py-1.5 px-2">Video</th><th className="py-1.5 px-2">Title</th><th className="py-1.5 px-2">Details</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.rowNo}>
              <td className="py-1.5 px-2">{r.rowNo}</td>
              <td className="py-1.5 px-2">
                {r.result === 'CREATED' || r.result === 'UPDATED' ? <CheckCircle2 className="w-3.5 h-3.5 inline text-emerald-600" /> : r.result === 'FAILED' ? <XCircle className="w-3.5 h-3.5 inline text-red-600" /> : <AlertCircle className="w-3.5 h-3.5 inline text-slate-400" />} {r.result}
              </td>
              <td className="py-1.5 px-2">{r.videoId ? `#${r.videoId}` : '—'}{r.vimeoId ? ` (Vimeo ${r.vimeoId})` : ''}</td>
              <td className="py-1.5 px-2">{r.title}</td>
              <td className="py-1.5 px-2 text-slate-600">{r.message}{r.changes ? ` ${Object.entries(r.changes).map(([k, v]) => `${k}: “${String(v.from ?? '')}” → “${String(v.to ?? '')}”`).join('; ')}` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HistoryRow({ h }: { h: HistoryRecord }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr>
        <td className="py-2 px-2 whitespace-nowrap">{new Date(h.importedAt).toLocaleString()}</td>
        <td className="py-2 px-2">{h.fileName}</td>
        <td className="py-2 px-2">{h.scope.courseTitle} › {h.scope.subjectName} › {h.scope.chapterName}</td>
        <td className="py-2 px-2">{h.admin.name}<div className="text-slate-500">{h.admin.email}</div></td>
        <td className="py-2 px-2">{h.totals.detected}</td>
        <td className="py-2 px-2 text-emerald-700 font-semibold">{h.totals.created}</td>
        <td className="py-2 px-2">{h.totals.updated}</td>
        <td className="py-2 px-2">{h.totals.skipped}</td>
        <td className="py-2 px-2">{h.totals.failed}</td>
        <td className="py-2 px-2"><button onClick={() => setOpen((v) => !v)} className="text-purple-700 hover:underline">{open ? 'Hide' : 'Rows'}</button></td>
      </tr>
      {open && <tr><td colSpan={10} className="p-2 bg-slate-50"><ResultTable rows={h.rows} /></td></tr>}
    </>
  );
}
