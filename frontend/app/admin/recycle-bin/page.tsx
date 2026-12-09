'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore } from 'lucide-react';
import { PageHeader } from '@/components/admin/ui/PageHeader';
import { Pagination } from '@/components/admin/ui/Pagination';
import { EmptyState } from '@/components/admin/ui/EmptyState';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { apiClient } from '@/lib/apiClient';

interface Entry {
  id: string;
  entityType: string;
  entityId: number;
  label: string;
  status: 'DELETED' | 'RESTORED';
  deletedAt: string;
  deletedBy: string;
  restoredAt: string | null;
  restoredBy: string | null;
  hasFile: boolean;
  canRestore: boolean;
  preview: Record<string, unknown>;
}

const TYPE_LABEL: Record<string, string> = {
  exam: 'Exam', subject: 'Subject', chapter: 'Chapter', topic: 'Topic', question: 'Question',
  test_series: 'Test paper', video: 'Video', document: 'Document',
};
const PAGE_SIZE = 25;

export default function AdminRecycleBinPage() {
  const [items, setItems] = useState<Entry[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [type, setType] = useState('');
  const [status, setStatus] = useState<'DELETED' | 'RESTORED' | 'ALL'>('DELETED');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Entry | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ status, page: String(page), pageSize: String(PAGE_SIZE) });
      if (type) qs.set('type', type);
      const res = await apiClient(`/api/admin/recycle-bin?${qs.toString()}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Could not load the recycle bin.');
      setAvailable(j.available !== false);
      setItems(j.data || []);
      setTotal(j.total || 0);
      setTypes(j.types || []);
    } catch (e: any) {
      setError(e.message || 'Could not load the recycle bin.');
    } finally {
      setLoading(false);
    }
  }, [type, status, page]);

  useEffect(() => { load(); }, [load]);

  const restore = async (e: Entry) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient(`/api/admin/recycle-bin/${e.id}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Restore failed.');
      setNotice(j.message || `${e.label} restored.`);
      setConfirm(null);
      await load();
    } catch (err: any) {
      setError(err.message || 'Restore failed.');
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const select = 'px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm';

  return (
    <div className="space-y-5">
      <PageHeader title="Recycle Bin" description="Deleted academic records. Restoring puts the record back with its original ID after checking that its parent records still exist." breadcrumbs={[{ label: 'Dashboard', href: '/admin/dashboard' }, { label: 'Recycle Bin' }]} />

      <div className="flex flex-col sm:flex-row gap-3">
        <label className="sr-only" htmlFor="rb-type">Record type</label>
        <select id="rb-type" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} className={select}>
          <option value="">All record types</option>
          {types.map((t) => <option key={t} value={t}>{TYPE_LABEL[t] || t}</option>)}
        </select>
        <label className="sr-only" htmlFor="rb-status">Status</label>
        <select id="rb-status" value={status} onChange={(e) => { setStatus(e.target.value as any); setPage(1); }} className={select}>
          <option value="DELETED">Deleted (restorable)</option>
          <option value="RESTORED">Already restored</option>
          <option value="ALL">All</option>
        </select>
      </div>

      {notice && <div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}
      {!available && <div role="alert" className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold">Recovery storage is not configured on this server, so deletions are currently blocked.</div>}

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center"><LoadingSpinner size="lg" /></div>
        ) : items.length === 0 ? (
          <EmptyState icon={ArchiveRestore} title={status === 'DELETED' ? 'Nothing to restore' : 'No records'} description={status === 'DELETED' ? 'Records you delete from the academic modules appear here and can be restored.' : 'No records match these filters.'} />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                <tr>
                  <th scope="col" className="py-3 px-4">Record</th>
                  <th scope="col" className="py-3 px-4">Type</th>
                  <th scope="col" className="py-3 px-4">Deleted</th>
                  <th scope="col" className="py-3 px-4">Status</th>
                  <th scope="col" className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((e) => (
                  <React.Fragment key={e.id}>
                    <tr className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 max-w-xs">
                        <div className="font-bold text-slate-900 truncate" title={e.label}>{e.label}</div>
                        <div className="text-slate-500">ID #{e.entityId}{e.hasFile ? ' · PDF kept' : ''}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{TYPE_LABEL[e.entityType] || e.entityType}</td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        <div>{new Date(e.deletedAt).toLocaleString('en-IN')}</div>
                        <div className="text-slate-500">by {e.deletedBy}</div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {e.status === 'RESTORED'
                          ? <span className="px-2 py-0.5 rounded-full border text-[10px] font-bold bg-emerald-50 text-emerald-700 border-emerald-200" title={`by ${e.restoredBy}`}>Restored {e.restoredAt ? new Date(e.restoredAt).toLocaleDateString('en-IN') : ''}</span>
                          : <span className="px-2 py-0.5 rounded-full border text-[10px] font-bold bg-slate-100 text-slate-700 border-slate-200">Deleted</span>}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                        <button type="button" onClick={() => setExpanded(expanded === e.id ? null : e.id)} aria-expanded={expanded === e.id} className="px-3 py-1.5 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">
                          {expanded === e.id ? 'Hide' : 'Details'}
                        </button>
                        {e.canRestore && (
                          <button type="button" onClick={() => setConfirm(e)} className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-bold hover:bg-indigo-700">Restore</button>
                        )}
                      </td>
                    </tr>
                    {expanded === e.id && (
                      <tr className="bg-slate-50/60">
                        <td colSpan={5} className="px-4 py-3">
                          <pre className="text-[11px] text-slate-700 whitespace-pre-wrap break-words max-h-64 overflow-y-auto">{JSON.stringify(e.preview, null, 2)}</pre>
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

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40" role="dialog" aria-modal="true" aria-labelledby="restore-title">
          <div className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl p-6 space-y-4">
            <h2 id="restore-title" className="text-base font-bold text-slate-900">Restore this record?</h2>
            <p className="text-sm text-slate-700"><span className="font-bold">{confirm.label}</span> will be put back with ID #{confirm.entityId}. The restore is refused if that ID is now in use or a parent record no longer exists.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirm(null)} disabled={busy} className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="button" onClick={() => restore(confirm)} disabled={busy} className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50">{busy ? 'Restoring…' : 'Restore'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
