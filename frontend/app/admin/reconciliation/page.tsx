'use client';

// Payment Reconciliation — SUPER ADMIN ONLY.
// Late successful payments, payments for cancelled orders and duplicate payments that the
// settlement procedure could not turn into access. This page only records the refund /
// resolution status; refunds are made in the PayU dashboard. No action here grants or removes
// course access. Access: /admin/reconciliation is not mapped to a module, so AdminShell and the
// sidebar show it to Super Admins only; the API refuses every other role (403).

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Eye, RefreshCw, RotateCcw, Scale, Search, ShieldAlert, X } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { Pagination } from '@/components/admin/ui/Pagination';

type Status = 'OPEN' | 'REFUND_INITIATED' | 'REFUNDED' | 'CLOSED';
interface CaseItem {
  id: string;
  caseType: string;
  status: Status;
  reason: string;
  student: { id: number; name: string | null; email: string | null };
  course: { id: string; title: string };
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  paymentState: string;
  gatewayPaymentId: string;
  merchantTxnId: string | null;
  verifiedAmount: number;
  orderExpiresAt: string | null;
  callbackReceivedAt: string;
  resolvedAt: string | null;
  resolvedBy: { id: number; name: string | null } | null;
  resolutionReference: string | null;
  resolutionNote: string | null;
  hasExistingAccess: boolean;
}
interface HistoryItem {
  id: string;
  eventType: string;
  severity: string;
  source: string;
  at: string;
  details: Record<string, string | number | boolean>;
  actor: { id: number; name: string | null } | null;
}

const PAGE_SIZE = 25;
const CASE_TYPE_LABEL: Record<string, string> = {
  LATE_PAYMENT_EXPIRED_ORDER: 'Late payment — order expired',
  LATE_PAYMENT_CANCELLED_ORDER: 'Late payment — order cancelled',
  LATE_PAYMENT_COURSE_ARCHIVED: 'Late payment — course archived',
  DUPLICATE_PAYMENT_EXISTING_ACCESS: 'Duplicate payment — already has access',
};
const STATUS_LABEL: Record<Status, string> = { OPEN: 'Open', REFUND_INITIATED: 'Refund initiated', REFUNDED: 'Refunded', CLOSED: 'Resolved' };
const STATUS_STYLE: Record<Status, string> = {
  OPEN: 'bg-amber-100 text-amber-800 border-amber-200',
  REFUND_INITIATED: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  REFUNDED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  CLOSED: 'bg-slate-100 text-slate-700 border-slate-200',
};
const ACTIONS: Record<Status, { to: Status; label: string; needsReference: boolean }[]> = {
  OPEN: [
    { to: 'REFUND_INITIATED', label: 'Mark refund initiated', needsReference: true },
    { to: 'REFUNDED', label: 'Mark refund completed', needsReference: true },
    { to: 'CLOSED', label: 'Resolve without refund', needsReference: false },
  ],
  REFUND_INITIATED: [
    { to: 'REFUNDED', label: 'Mark refund completed', needsReference: true },
    { to: 'CLOSED', label: 'Resolve without refund', needsReference: false },
  ],
  REFUNDED: [],
  CLOSED: [],
};
const fmtDate = (v: string | null) => (v ? new Date(v).toLocaleString('en-IN') : '—');
const fmtInr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function StatusBadge({ status }: { status: Status }) {
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_STYLE[status] || STATUS_STYLE.CLOSED}`}>{STATUS_LABEL[status] || status}</span>;
}

export default function AdminReconciliationPage() {
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('OPEN');
  const [caseType, setCaseType] = useState('ALL');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detail, setDetail] = useState<{ case: CaseItem; history: HistoryItem[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [action, setAction] = useState<{ to: Status; label: string; needsReference: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const fetchCases = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (status !== 'ALL') q.set('status', status);
      if (caseType !== 'ALL') q.set('caseType', caseType);
      if (appliedSearch) q.set('search', appliedSearch);
      const res = await apiClient(`/api/admin/payments/reconciliation?${q.toString()}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) {
        setError(res.status === 403 ? 'Payment reconciliation is restricted to Super Admins.' : j.error || 'Could not load reconciliation cases.');
        setCases([]);
        setTotal(0);
        return;
      }
      setCases(j.data || []);
      setTotal(Number(j.total) || 0);
      setCounts(j.counts || {});
    } catch {
      setError('Could not load reconciliation cases.');
    } finally {
      setIsLoading(false);
    }
  }, [page, status, caseType, appliedSearch]);

  useEffect(() => { fetchCases(); }, [fetchCases]);

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    setActionMsg(null);
    setAction(null);
    try {
      const res = await apiClient(`/api/admin/payments/reconciliation?caseId=${encodeURIComponent(id)}`);
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.success) setDetail({ case: j.case, history: j.history || [] });
      else setActionMsg({ text: j.error || 'Could not load the case.', isError: true });
    } finally {
      setDetailLoading(false);
    }
  };

  const startAction = (a: { to: Status; label: string; needsReference: boolean }) => {
    setAction(a);
    setNote('');
    setReference(detail?.case.resolutionReference || '');
    setActionMsg(null);
  };

  const noteOk = note.trim().length >= 10 && note.trim().length <= 2000;
  const refOk = !action?.needsReference || /^[A-Za-z0-9._:/-]{3,100}$/.test(reference.trim());

  const submitAction = async () => {
    if (!detail || !action || !noteOk || !refOk || submitting) return;
    setSubmitting(true);
    setActionMsg(null);
    try {
      const res = await apiClient('/api/admin/payments/reconciliation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId: detail.case.id, status: action.to, note: note.trim(), reference: reference.trim() || undefined }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.success) {
        setActionMsg({ text: j.duplicate ? 'No change: the case already had this status.' : `Case moved from ${STATUS_LABEL[j.previousStatus as Status] || j.previousStatus} to ${STATUS_LABEL[j.case.status as Status] || j.case.status}.`, isError: false });
        setAction(null);
        await openDetail(detail.case.id);
        fetchCases();
      } else {
        setActionMsg({ text: j.error || 'The case could not be updated.', isError: true });
      }
    } catch {
      setActionMsg({ text: 'The case could not be updated. No change was made.', isError: true });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">Payment Reconciliation</h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-300">Super Admin</span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Verified payments that did not grant access: late payments, payments for cancelled orders and duplicate payments.
            Refunds are made in the PayU dashboard; record them here. Nothing on this page grants or removes course access.
          </p>
        </div>
        <button
          onClick={() => fetchCases()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition shadow-sm"
        >
          <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {([
          ['OPEN', 'Open cases', AlertTriangle, 'text-amber-600'],
          ['REFUND_INITIATED', 'Refund initiated', RotateCcw, 'text-indigo-600'],
          ['REFUNDED', 'Refunded', CheckCircle2, 'text-emerald-600'],
          ['CLOSED', 'Resolved', Scale, 'text-slate-700'],
        ] as const).map(([key, label, Icon, color]) => (
          <button
            key={key}
            onClick={() => { setStatus(key); setPage(1); }}
            className={`p-4 rounded-2xl bg-white border shadow-sm text-left transition ${status === key ? 'border-amber-400 ring-2 ring-amber-500/20' : 'border-slate-200 hover:border-slate-300'}`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{label}</span>
              <Icon size={18} className={color} />
            </div>
            <p className={`text-2xl font-black mt-2 ${color}`}>{counts[key] ?? 0}</p>
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="p-4 bg-white border border-slate-200 rounded-2xl shadow-sm flex flex-col lg:flex-row items-center justify-between gap-3">
        <form
          onSubmit={(e) => { e.preventDefault(); setPage(1); setAppliedSearch(search.trim()); }}
          className="relative w-full lg:w-96"
        >
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            maxLength={100}
            placeholder="Search order #, PayU ID, txn ID, student name or email…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 transition"
          />
        </form>
        <div className="flex flex-col sm:flex-row items-center gap-2 w-full lg:w-auto">
          <select
            aria-label="Status"
            value={status}
            onChange={(e) => { setStatus(e.target.value); setPage(1); }}
            className="w-full sm:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 transition cursor-pointer"
          >
            <option value="ALL">All statuses</option>
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <select
            aria-label="Case type"
            value={caseType}
            onChange={(e) => { setCaseType(e.target.value); setPage(1); }}
            className="w-full sm:w-auto px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 transition cursor-pointer"
          >
            <option value="ALL">All case types</option>
            {Object.entries(CASE_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2">
            <LoadingSpinner size="md" />
            <p className="text-xs font-semibold text-slate-400">Loading reconciliation cases…</p>
          </div>
        ) : error ? (
          <div className="py-16 text-center text-rose-700">
            <ShieldAlert size={32} className="mx-auto mb-2 opacity-60" />
            <p className="text-xs font-semibold">{error}</p>
          </div>
        ) : cases.length === 0 ? (
          <div className="py-16 text-center text-slate-400">
            <CheckCircle2 size={32} className="mx-auto mb-2 opacity-50 text-slate-300" />
            <p className="text-xs font-semibold">No reconciliation cases match these filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-3 px-4">Student</th>
                  <th className="py-3 px-4">Course</th>
                  <th className="py-3 px-4">Order ID</th>
                  <th className="py-3 px-4">PayU reference</th>
                  <th className="py-3 px-4 text-right">Verified amount</th>
                  <th className="py-3 px-4">Order expiry</th>
                  <th className="py-3 px-4">Callback received</th>
                  <th className="py-3 px-4">Case reason</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">View</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                {cases.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/50 transition align-top">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">{c.student.name || `User #${c.student.id}`}</div>
                      <div className="text-[10px] text-slate-400">{c.student.email || '—'}</div>
                    </td>
                    <td className="py-3.5 px-4 max-w-[180px]"><div className="truncate" title={c.course.title}>{c.course.title}</div></td>
                    <td className="py-3.5 px-4 font-mono text-[11px] font-bold text-slate-900">{c.orderNumber}</td>
                    <td className="py-3.5 px-4 font-mono text-[11px]">
                      <div className="font-bold text-slate-900">{c.gatewayPaymentId}</div>
                      <div className="text-[10px] text-slate-400">Txn: {c.merchantTxnId || 'N/A'}</div>
                    </td>
                    <td className="py-3.5 px-4 text-right font-bold text-slate-900">{fmtInr(c.verifiedAmount)}</td>
                    <td className="py-3.5 px-4 text-[11px] text-slate-500">{fmtDate(c.orderExpiresAt)}</td>
                    <td className="py-3.5 px-4 text-[11px] text-slate-500">{fmtDate(c.callbackReceivedAt)}</td>
                    <td className="py-3.5 px-4 text-[11px]">{CASE_TYPE_LABEL[c.caseType] || c.caseType}</td>
                    <td className="py-3.5 px-4"><StatusBadge status={c.status} /></td>
                    <td className="py-3.5 px-4 text-right">
                      <button
                        onClick={() => openDetail(c.id)}
                        className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition"
                        title="View case"
                        aria-label={`View case for order ${c.orderNumber}`}
                      >
                        <Eye size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isLoading && !error && total > 0 && (
          <div className="border-t border-slate-100 px-4 py-3">
            <Pagination currentPage={page} totalEntries={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
          </div>
        )}
      </div>

      {detailLoading && !detail && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center"><LoadingSpinner size="md" /></div>
      )}

      {/* Case detail */}
      {detail && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-3xl w-full max-h-[90vh] overflow-y-auto border border-slate-200 shadow-2xl p-6 space-y-5">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3 gap-4">
              <div>
                <h3 className="font-bold text-slate-900 text-base">{CASE_TYPE_LABEL[detail.case.caseType] || detail.case.caseType}</h3>
                <p className="text-[11px] text-slate-500 font-mono">Order {detail.case.orderNumber} · PayU {detail.case.gatewayPaymentId}</p>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={detail.case.status} />
                <button onClick={() => { setDetail(null); setAction(null); setActionMsg(null); }} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-xl" aria-label="Close">
                  <X size={18} />
                </button>
              </div>
            </div>

            <p className="text-xs text-slate-700 bg-amber-50 border border-amber-200 rounded-xl p-3">{detail.case.reason}</p>

            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-100 text-xs">
              {([
                ['Student', `${detail.case.student.name || `User #${detail.case.student.id}`}${detail.case.student.email ? ` (${detail.case.student.email})` : ''}`],
                ['Course', detail.case.course.title],
                ['Verified amount', fmtInr(detail.case.verifiedAmount)],
                ['Order status', detail.case.orderStatus],
                ['Payment state', detail.case.paymentState],
                ['Merchant txn ID', detail.case.merchantTxnId || 'N/A'],
                ['Order expiry', fmtDate(detail.case.orderExpiresAt)],
                ['Callback received (server time)', fmtDate(detail.case.callbackReceivedAt)],
                ['Student already had access', detail.case.hasExistingAccess ? 'Yes (existing enrolment unchanged)' : 'No'],
                ['Refund / resolution reference', detail.case.resolutionReference || '—'],
                ['Resolved by', detail.case.resolvedBy ? detail.case.resolvedBy.name || `Admin #${detail.case.resolvedBy.id}` : '—'],
                ['Resolved at', fmtDate(detail.case.resolvedAt)],
              ] as const).map(([k, v]) => (
                <div key={k}>
                  <span className="text-[10px] uppercase font-bold text-slate-400">{k}</span>
                  <div className="font-semibold text-slate-900 break-words">{v}</div>
                </div>
              ))}
            </div>
            {detail.case.resolutionNote && (
              <div className="text-xs"><span className="text-[10px] uppercase font-bold text-slate-400">Latest note</span><p className="text-slate-800 whitespace-pre-wrap">{detail.case.resolutionNote}</p></div>
            )}

            {actionMsg && (
              <div className={`p-3 rounded-xl border text-xs font-semibold ${actionMsg.isError ? 'bg-rose-50 text-rose-800 border-rose-200' : 'bg-emerald-50 text-emerald-800 border-emerald-200'}`}>{actionMsg.text}</div>
            )}

            {/* Actions */}
            {ACTIONS[detail.case.status].length > 0 && !action && (
              <div className="flex flex-wrap gap-2">
                {ACTIONS[detail.case.status].map((a) => (
                  <button
                    key={a.to}
                    onClick={() => startAction(a)}
                    className={`px-3 py-2 rounded-xl text-xs font-bold border transition ${a.to === 'CLOSED' ? 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50' : 'bg-slate-900 text-white border-slate-900 hover:bg-slate-800'}`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            )}
            {action && (
              <div className="space-y-3 border border-slate-200 rounded-2xl p-4">
                <p className="text-xs font-bold text-slate-900">{action.label}</p>
                {action.needsReference && (
                  <label className="block text-xs">
                    <span className="font-semibold text-slate-600">PayU refund reference (required)</span>
                    <input
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                      maxLength={100}
                      className="mt-1 w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                    />
                    {!refOk && reference && <span className="text-[10px] text-rose-600">3–100 letters, digits or . _ : / -</span>}
                  </label>
                )}
                <label className="block text-xs">
                  <span className="font-semibold text-slate-600">Reason (required, at least 10 characters)</span>
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={2000}
                    rows={3}
                    className="mt-1 w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                  />
                </label>
                <p className="text-[10px] text-slate-500">This records the status only. It does not issue a refund and does not change the student&apos;s course access.</p>
                <div className="flex justify-end gap-2">
                  <button onClick={() => setAction(null)} className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs transition">Cancel</button>
                  <button
                    onClick={submitAction}
                    disabled={!noteOk || !refOk || submitting}
                    className="px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold text-xs transition disabled:opacity-50"
                  >
                    {submitting ? 'Saving…' : 'Confirm'}
                  </button>
                </div>
              </div>
            )}

            {/* Audit history */}
            <div>
              <h4 className="text-xs font-bold text-slate-900 mb-2 flex items-center gap-1.5"><Clock size={14} /> Audit history</h4>
              {detail.history.length === 0 ? (
                <p className="text-xs text-slate-400">No events recorded.</p>
              ) : (
                <ol className="space-y-2">
                  {detail.history.map((h) => (
                    <li key={h.id} className="text-xs border border-slate-100 rounded-xl p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-900">{h.eventType}</span>
                        <span className="text-[10px] text-slate-400">{fmtDate(h.at)} · {h.source}</span>
                      </div>
                      {h.eventType === 'RECONCILIATION_STATUS_CHANGED' ? (
                        <div className="text-slate-700 mt-1 space-y-0.5">
                          <div>{STATUS_LABEL[h.details.from as Status] || String(h.details.from)} → {STATUS_LABEL[h.details.to as Status] || String(h.details.to)} by {h.actor ? h.actor.name || `Admin #${h.actor.id}` : 'unknown'}</div>
                          {h.details.reference ? <div className="font-mono text-[11px]">Reference: {String(h.details.reference)}</div> : null}
                          {h.details.note ? <div className="whitespace-pre-wrap text-slate-600">{String(h.details.note)}</div> : null}
                        </div>
                      ) : Object.keys(h.details).length > 0 ? (
                        <div className="text-[11px] text-slate-500 mt-1 font-mono break-words">
                          {Object.entries(h.details).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
