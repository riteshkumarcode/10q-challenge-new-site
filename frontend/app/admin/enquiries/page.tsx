'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { Inbox } from 'lucide-react';
import { PageHeader } from '@/components/admin/ui/PageHeader';
import { SearchInput } from '@/components/admin/ui/SearchInput';
import { Pagination } from '@/components/admin/ui/Pagination';
import { EmptyState } from '@/components/admin/ui/EmptyState';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { apiClient } from '@/lib/apiClient';
import { useAuth } from '@/contexts/AuthContext';
import { canAdmin } from '@/lib/auth/adminAccess';

interface Enquiry {
  id: number;
  reference: string;
  name: string;
  email: string;
  phone: string | null;
  topic: string | null;
  message: string;
  source_path: string | null;
  status: 'NEW' | 'IN_PROGRESS' | 'CLOSED';
  created_at: string;
}

const PAGE_SIZE = 25;
const STATUS_LABEL: Record<string, string> = { NEW: 'New', IN_PROGRESS: 'In progress', CLOSED: 'Closed' };
const STATUS_STYLE: Record<string, string> = {
  NEW: 'bg-amber-50 text-amber-800 border-amber-200',
  IN_PROGRESS: 'bg-blue-50 text-blue-800 border-blue-200',
  CLOSED: 'bg-slate-100 text-slate-600 border-slate-200',
};

export default function AdminEnquiriesPage() {
  const { user } = useAuth();
  const canUpdate = canAdmin(user?.permissions, 'ENQUIRIES', 'update');
  const [items, setItems] = useState<Enquiry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => { setDebounced(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
      if (status) qs.set('status', status);
      if (debounced) qs.set('search', debounced);
      const res = await apiClient(`/api/admin/enquiries?${qs.toString()}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Could not load enquiries.');
      setItems(j.data || []);
      setTotal(j.total || 0);
    } catch (e: any) {
      setError(e.message || 'Could not load enquiries.');
    } finally {
      setLoading(false);
    }
  }, [page, status, debounced]);

  useEffect(() => { load(); }, [load]);

  const changeStatus = async (e: Enquiry, next: string) => {
    if (next === e.status) return;
    setBusyId(e.id);
    setNotice(null);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/enquiries/${e.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: next }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Could not update the enquiry.');
      setNotice(`${e.reference} marked as ${STATUS_LABEL[next].toLowerCase()}.`);
      await load();
    } catch (err: any) {
      setError(err.message || 'Could not update the enquiry.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Contact Enquiries" description="Messages submitted through the public Contact page." breadcrumbs={[{ label: 'Dashboard', href: '/admin/dashboard' }, { label: 'Enquiries' }]} />

      <div className="flex flex-col sm:flex-row gap-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, email, reference or topic…" className="flex-1" onClear={() => setSearch('')} />
        <label className="sr-only" htmlFor="enq-status">Filter by status</label>
        <select id="enq-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm">
          <option value="">All statuses</option>
          <option value="NEW">New</option>
          <option value="IN_PROGRESS">In progress</option>
          <option value="CLOSED">Closed</option>
        </select>
      </div>

      {notice && <div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center"><LoadingSpinner size="lg" /></div>
        ) : items.length === 0 ? (
          <EmptyState icon={Inbox} title="No enquiries found" description={debounced || status ? 'No enquiries match the current filters.' : 'Enquiries from the Contact page will appear here.'} />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                <tr>
                  <th scope="col" className="py-3 px-4">Reference</th>
                  <th scope="col" className="py-3 px-4">From</th>
                  <th scope="col" className="py-3 px-4">Topic</th>
                  <th scope="col" className="py-3 px-4">Received</th>
                  <th scope="col" className="py-3 px-4">Status</th>
                  <th scope="col" className="py-3 px-4 text-right">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((e) => (
                  <React.Fragment key={e.id}>
                    <tr className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-slate-800">{e.reference}</td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{e.name}</div>
                        <a href={`mailto:${e.email}`} className="text-indigo-700 hover:underline">{e.email}</a>
                        {e.phone && <div className="text-slate-500">{e.phone}</div>}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{e.topic || '—'}</td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{new Date(e.created_at).toLocaleString('en-IN')}</td>
                      <td className="py-3 px-4">
                        {canUpdate ? (
                          <>
                            <label className="sr-only" htmlFor={`status-${e.id}`}>Status for {e.reference}</label>
                            <select id={`status-${e.id}`} value={e.status} disabled={busyId === e.id} onChange={(ev) => changeStatus(e, ev.target.value)} className={`px-2 py-1 rounded-lg border text-[11px] font-bold ${STATUS_STYLE[e.status] || ''}`}>
                              <option value="NEW">New</option>
                              <option value="IN_PROGRESS">In progress</option>
                              <option value="CLOSED">Closed</option>
                            </select>
                          </>
                        ) : (
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_STYLE[e.status] || ''}`}>{STATUS_LABEL[e.status] || e.status}</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button type="button" onClick={() => setExpanded(expanded === e.id ? null : e.id)} aria-expanded={expanded === e.id} className="px-3 py-1.5 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">
                          {expanded === e.id ? 'Hide' : 'View'}
                        </button>
                      </td>
                    </tr>
                    {expanded === e.id && (
                      <tr className="bg-slate-50/60">
                        <td colSpan={6} className="px-4 py-4">
                          <p className="whitespace-pre-wrap text-sm text-slate-800 leading-relaxed">{e.message}</p>
                          {e.source_path && <p className="mt-2 text-[11px] text-slate-500">Submitted from {e.source_path}</p>}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loading && total > PAGE_SIZE && (
          <div className="border-t border-slate-100 p-3">
            <Pagination currentPage={page} totalEntries={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
          </div>
        )}
      </div>
    </div>
  );
}
