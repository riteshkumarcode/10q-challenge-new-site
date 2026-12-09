'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Download } from 'lucide-react';
import { PageHeader } from '@/components/admin/ui/PageHeader';
import { Pagination } from '@/components/admin/ui/Pagination';
import { EmptyState } from '@/components/admin/ui/EmptyState';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { apiClient } from '@/lib/apiClient';

interface ReportMeta { key: string; title: string }
interface SummaryItem { label: string; value: number | string; kind?: 'currency' | 'count' }
interface Breakdown { label: string; rows: Array<{ key: string; count: number; amount?: number }> }
interface ReportData {
  report: string;
  title: string;
  summary: SummaryItem[];
  breakdown?: Breakdown[];
  columns: Array<{ key: string; label: string }>;
  rows: Record<string, unknown>[];
  total: number;
  notes: string[];
}

const PAGE_SIZE = 50;
const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmt = (s: SummaryItem) => (s.kind === 'currency' ? inr(Number(s.value)) : typeof s.value === 'number' ? s.value.toLocaleString('en-IN') : String(s.value));
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const istDaysAgo = (d: number) => new Date(Date.now() + 330 * 60000 - d * 86400000).toISOString().slice(0, 10);
const COURSE_FILTERED = new Set(['enrolments', 'orders', 'payments', 'revenue', 'refunds', 'coupons', 'doubts']);
const EXAM_FILTERED = new Set(['registrations', 'enrolments', 'orders', 'payments', 'revenue', 'refunds', 'coupons', 'tests', 'doubts']);

function cell(v: unknown) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toLocaleString('en-IN');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

export default function AdminReportsPage() {
  const [reports, setReports] = useState<ReportMeta[]>([]);
  const [active, setActive] = useState<string>('');
  const [from, setFrom] = useState(istDaysAgo(29));
  const [to, setTo] = useState(istToday());
  const [courseId, setCourseId] = useState('');
  const [exam, setExam] = useState('');
  const [courses, setCourses] = useState<Array<{ id: string; title: string; exam: string }>>([]);
  const [data, setData] = useState<ReportData | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/admin/reports');
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.success) throw new Error(j.error || 'Could not load reports.');
        setReports(j.reports || []);
        if ((j.reports || []).length) setActive(j.reports[0].key);
        else setLoading(false);
      } catch (e: any) {
        setError(e.message || 'Could not load reports.');
        setLoading(false);
      }
      try {
        const res = await apiClient('/api/admin/courses');
        const j = await res.json().catch(() => ({}));
        const list = (j.data || j.courses || []) as any[];
        setCourses(list.map((c) => ({ id: String(c.id), title: String(c.title), exam: String(c.exam || c.examTag || '') })));
      } catch {
        setCourses([]);
      }
    })();
  }, []);

  const exams = useMemo(() => [...new Set(courses.map((c) => c.exam).filter(Boolean))].sort(), [courses]);

  const query = useCallback((extra: Record<string, string> = {}) => {
    const qs = new URLSearchParams({ report: active });
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    if (courseId && COURSE_FILTERED.has(active)) qs.set('courseId', courseId);
    if (exam && EXAM_FILTERED.has(active)) qs.set('exam', exam);
    for (const [k, v] of Object.entries(extra)) qs.set(k, v);
    return qs.toString();
  }, [active, from, to, courseId, exam]);

  const load = useCallback(async () => {
    if (!active) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/reports?${query({ page: String(page), pageSize: String(PAGE_SIZE) })}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Could not run the report.');
      setData(j.data);
    } catch (e: any) {
      setData(null);
      setError(e.message || 'Could not run the report.');
    } finally {
      setLoading(false);
    }
  }, [active, page, query]);

  useEffect(() => { load(); }, [load]);

  const downloadCsv = async () => {
    setDownloading(true);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/reports?${query({ format: 'csv' })}`);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'Export failed.');
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || `10q-${active}-report.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: any) {
      setError(e.message || 'Export failed.');
    } finally {
      setDownloading(false);
    }
  };

  const input = 'px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm min-w-0';

  return (
    <div className="space-y-5">
      <PageHeader title="Reports" description="Figures computed from live records. Dates are calendar days in India Standard Time." breadcrumbs={[{ label: 'Dashboard', href: '/admin/dashboard' }, { label: 'Reports' }]} />

      {reports.length > 0 && (
        <div role="tablist" aria-label="Report" className="flex flex-wrap gap-2">
          {reports.map((r) => (
            <button key={r.key} type="button" role="tab" aria-selected={active === r.key} onClick={() => { setActive(r.key); setPage(1); }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${active === r.key ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
              {r.title}
            </button>
          ))}
        </div>
      )}

      {reports.length > 0 && (
        <form className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end" onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }}>
          <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">From
            <input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} className={input} />
          </label>
          <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">To
            <input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} className={input} />
          </label>
          <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">Course
            <select value={courseId} disabled={!COURSE_FILTERED.has(active)} onChange={(e) => { setCourseId(e.target.value); setPage(1); }} className={`${input} disabled:bg-slate-50 disabled:text-slate-400`}>
              <option value="">All courses</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </label>
          <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">Exam
            <select value={exam} disabled={!EXAM_FILTERED.has(active)} onChange={(e) => { setExam(e.target.value); setPage(1); }} className={`${input} disabled:bg-slate-50 disabled:text-slate-400`}>
              <option value="">All exams</option>
              {exams.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
          <div className="flex gap-2">
            <button type="button" onClick={() => { setFrom(''); setTo(''); setPage(1); }} className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">All time</button>
            <button type="button" onClick={downloadCsv} disabled={downloading || loading || !data} className="flex-1 px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-50 inline-flex items-center justify-center gap-1.5">
              <Download className="w-4 h-4" aria-hidden="true" /> {downloading ? 'Preparing…' : 'Export CSV'}
            </button>
          </div>
        </form>
      )}

      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      {!loading && reports.length === 0 && !error && (
        <div className="bg-white rounded-2xl border border-slate-200"><EmptyState icon={BarChart3} title="No reports available" description="Your administrator role does not include any report data." /></div>
      )}

      {loading ? (
        <div className="p-12 text-center"><LoadingSpinner size="lg" /></div>
      ) : data && (
        <>
          <section aria-label="Summary" className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
            {data.summary.map((s) => (
              <div key={s.label} className="p-4 rounded-2xl bg-white border border-slate-200 min-w-0">
                <div className="text-[11px] font-bold text-slate-500 leading-snug">{s.label}</div>
                <div className="text-xl font-black text-slate-900 mt-1 break-words">{fmt(s)}</div>
              </div>
            ))}
          </section>

          {data.notes.length > 0 && (
            <ul className="text-[11px] text-slate-500 space-y-1 list-disc pl-5">{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          )}

          {data.breakdown && data.breakdown.some((b) => b.rows.length > 0) && (
            <section aria-label="Breakdowns" className="grid gap-3 md:grid-cols-2">
              {data.breakdown.filter((b) => b.rows.length > 0).map((b) => (
                <div key={b.label} className="bg-white rounded-2xl border border-slate-200 p-4 min-w-0">
                  <h2 className="text-xs font-bold text-slate-900 mb-2">{b.label}</h2>
                  <ul className="divide-y divide-slate-100 text-xs max-h-64 overflow-y-auto">
                    {b.rows.slice(0, 30).map((r) => (
                      <li key={r.key} className="flex items-center justify-between gap-3 py-1.5">
                        <span className="text-slate-700 truncate" title={r.key}>{r.key}</span>
                        <span className="font-bold text-slate-900 whitespace-nowrap">{r.count.toLocaleString('en-IN')}{r.amount !== undefined ? ` · ${inr(r.amount)}` : ''}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            {data.total === 0 ? (
              <EmptyState icon={BarChart3} title="No records in this period" description="Nothing matches these filters. Try a wider date range or clear the course and exam filters." />
            ) : (
              <div className="relative overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    <tr>{data.columns.map((c) => <th key={c.key} scope="col" className="py-3 px-4 whitespace-nowrap">{c.label}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.rows.map((r, i) => (
                      <tr key={i} className="hover:bg-slate-50/80">
                        {data.columns.map((c) => <td key={c.key} className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{cell(r[c.key])}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.total > PAGE_SIZE && (
              <div className="border-t border-slate-100 p-3">
                <Pagination currentPage={page} totalEntries={data.total} pageSize={PAGE_SIZE} onPageChange={setPage} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
