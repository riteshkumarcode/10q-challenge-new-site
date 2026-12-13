'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { UserCheck, ShieldAlert } from 'lucide-react';
import { PageHeader } from '@/components/admin/ui/PageHeader';
import { SearchInput } from '@/components/admin/ui/SearchInput';
import { Pagination } from '@/components/admin/ui/Pagination';
import { EmptyState } from '@/components/admin/ui/EmptyState';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { apiClient } from '@/lib/apiClient';
import { useAuth } from '@/contexts/AuthContext';

interface Enrolment {
  id: string;
  student: { id: number; fullName: string | null; email: string | null; isActive: boolean | null };
  course: { id: string; title: string; enrolmentOpenUntil: string | null };
  accessState: string;
  source: string;
  settlementStatus: string;
  enrolledAt: string;
  order: { orderNumber: string; status: string; amount: number } | null;
  payment: { amount: number; settledAt: string } | null;
}
interface ReviewItem {
  enrollmentId: string; userId: number; studentName: string | null; studentEmail: string | null; courseId: string; courseTitle: string;
  source: string; accessState: string; enrolledAt: string; accessPreserved: boolean; reviewNotes: number;
  evidence: { classification: string; settledPayments: any[]; payuSuccessAttempts: any[] };
}
interface Correction {
  id: number; action: string; enrollmentId: string | null; userId: number; courseId: string; previousAccessState: string | null; newAccessState: string | null;
  reason: string; effectiveAt: string; actorAdminId: number; noticeEmailStatus: string | null; noticeEmailError: string | null;
}
type Action = 'COMPLIMENTARY_GRANT' | 'REVOKE_FULL_REFUND' | 'SUSPEND_CHARGEBACK' | 'REVIEW_NOTE' | 'CHARGEBACK_WON' | 'CHARGEBACK_LOST' | 'TEST_ENROLMENT_GRANT' | 'TEST_ENROLMENT_REVOKE';
const needsStudentAndCourse = (a: Action) => a === 'COMPLIMENTARY_GRANT' || a === 'TEST_ENROLMENT_GRANT';
const TEST_SOURCE = 'OWNER_TEST';
const isResolution = (a: Action) => a === 'CHARGEBACK_WON' || a === 'CHARGEBACK_LOST';
interface Dialog { action: Action; enrolment?: { id: string; label: string } }

const PAGE_SIZE = 25;
const inr = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(n || 0);
const label = (s: string) => String(s || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const hasAccess = (s: string) => s === 'ACTIVE' || s === 'PROVISIONED';
const ACTION_TEXT: Record<Action, { title: string; button: string; help: string }> = {
  COMPLIMENTARY_GRANT: { title: 'Grant complimentary access', button: 'Grant access', help: 'Super Admin only. Creates a new enrolment with no order or payment. The reason is stored permanently.' },
  REVOKE_FULL_REFUND: { title: 'Revoke access after a full refund', button: 'Revoke access', help: 'Allowed only when confirmed refunds cover every settled payment for this enrolment. Pending or partial refunds keep access. The student is notified with this reason.' },
  SUSPEND_CHARGEBACK: { title: 'Suspend access for a confirmed chargeback', button: 'Suspend access', help: 'Access is suspended pending investigation. The student is notified with this reason.' },
  REVIEW_NOTE: { title: 'Add a review note', button: 'Save note', help: 'Records an investigation note. Access is not changed.' },
  CHARGEBACK_WON: { title: 'Chargeback resolved in favour of 10Q Challenge', button: 'Reinstate access', help: 'Reinstates this suspended enrolment after verification: the suspension must come from a recorded chargeback and the payment must still be settled and not fully refunded. The student is notified with this reason.' },
  TEST_ENROLMENT_GRANT: { title: 'Give test access', button: 'Give test access', help: 'Super Admin only, for testing the student experience. The account gets classroom access to the course, including an inactive course that is not on sale. No order, payment or invoice is created, and the enrolment is marked TEST everywhere. Use a test student account you control.' },
  TEST_ENROLMENT_REVOKE: { title: 'Revoke test access', button: 'Revoke test access', help: 'Ends this test access. The record is kept and marked revoked. No student notice is sent.' },
  CHARGEBACK_LOST: { title: 'Chargeback lost (funds returned to the student)', button: 'Revoke access', help: 'Revokes this suspended enrolment. The revoked enrolment is never reactivated; a later verified purchase creates a new enrolment. The student is notified with this reason.' },
};
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);

export default function AdminEnrollmentsPage() {
  const { user } = useAuth();
  const isSuper = user?.adminRole === 'SUPER_ADMIN';
  const [tab, setTab] = useState<'register' | 'review' | 'history'>('register');
  const [items, setItems] = useState<Enrolment[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [courseId, setCourseId] = useState('');
  const [accessState, setAccessState] = useState('');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filters, setFilters] = useState<{ accessStates: string[]; sources: string[]; courses: Array<{ id: string; title: string; isActive?: boolean; archived?: boolean }>; testSeries?: Array<{ id: string; title: string; status: string; independent: boolean; courseTitle: string | null; archived: boolean }> }>({ accessStates: [], sources: [], courses: [], testSeries: [] });
  const [review, setReview] = useState<ReviewItem[]>([]);
  const [history, setHistory] = useState<Correction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [form, setForm] = useState({ reason: '', chargebackReference: '', studentEmail: '', courseId: '', key: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => { setDebounced(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 'register') {
        const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
        if (courseId) qs.set('courseId', courseId);
        if (accessState) qs.set('accessState', accessState);
        if (source) qs.set('source', source);
        if (debounced) qs.set('search', debounced);
        const res = await apiClient(`/api/admin/enrollments?${qs.toString()}`);
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.success) throw new Error(j.error || 'Could not load enrolments.');
        setItems(j.data || []);
        setTotal(j.total || 0);
        if (j.filters) setFilters(j.filters);
      } else {
        const url = tab === 'review' ? `/api/admin/enrollments/review?page=${page}&pageSize=${PAGE_SIZE}` : `/api/admin/enrollments/corrections?page=${page}&pageSize=${PAGE_SIZE}`;
        const res = await apiClient(url);
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.success) throw new Error(j.error || 'Could not load.');
        if (tab === 'review') setReview(j.data || []); else setHistory(j.data || []);
        setTotal(j.total || 0);
      }
    } catch (e: any) {
      setError(e.message || 'Could not load.');
    } finally {
      setLoading(false);
    }
  }, [tab, page, courseId, accessState, source, debounced]);

  useEffect(() => { load(); }, [load]);

  const open = (d: Dialog) => {
    setDialog(d);
    setForm({ reason: '', chargebackReference: '', studentEmail: '', courseId: '', key: newKey() });
    setNotice(null);
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dialog) return;
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { action: dialog.action, reason: form.reason, idempotencyKey: form.key };
      if (needsStudentAndCourse(dialog.action)) {
        const res = await apiClient(`/api/admin/students?search=${encodeURIComponent(form.studentEmail.trim())}&pageSize=5`);
        const j = await res.json().catch(() => ({}));
        const match = (j.data || []).find((s: any) => String(s.email).toLowerCase() === form.studentEmail.trim().toLowerCase());
        if (!match) throw new Error('No student account was found with that email.');
        body.userId = match.id;
        body.courseId = form.courseId;
      } else {
        body.enrollmentId = dialog.enrolment!.id;
        if (dialog.action === 'SUSPEND_CHARGEBACK') body.chargebackReference = form.chargebackReference;
        if (isResolution(dialog.action)) {
          body.action = 'RESOLVE_CHARGEBACK';
          body.outcome = dialog.action === 'CHARGEBACK_WON' ? 'WON' : 'LOST';
          body.resolutionReference = form.chargebackReference;
        }
      }
      const res = await apiClient('/api/admin/enrollments/corrections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'The correction was not applied.');
      const mail = j.notice ? ` Student notice e-mail: ${label(j.notice.emailStatus)}.` : '';
      setNotice(`${ACTION_TEXT[dialog.action].title}: done${j.duplicate ? ' (already applied earlier — no second change was made)' : ''}.${mail}`);
      setDialog(null);
      await load();
    } catch (err: any) {
      setError(err.message || 'The correction was not applied.');
    } finally {
      setBusy(false);
    }
  };

  const select = 'px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm';
  const tabBtn = (t: typeof tab, text: string) => (
    <button type="button" role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setPage(1); }} className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${tab === t ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>{text}</button>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Enrolments"
        description="Course enrolments with access state, source and linked payment. Corrections follow the agreed rules, are Super Admin only and are permanently recorded."
        breadcrumbs={[{ label: 'Dashboard', href: '/admin/dashboard' }, { label: 'Enrolments' }]}
      />

      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Enrolment views" className="flex flex-wrap gap-2">
          {tabBtn('register', 'Register')}
          {tabBtn('review', 'Historical review queue')}
          {tabBtn('history', 'Correction history')}
        </div>
        {isSuper && (
          <div className="ml-auto flex flex-wrap gap-2">
            <button type="button" onClick={() => open({ action: 'TEST_ENROLMENT_GRANT' })} className="px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 text-amber-800 text-xs font-bold hover:bg-amber-100">
              Test enrolment
            </button>
            <button type="button" onClick={() => open({ action: 'COMPLIMENTARY_GRANT' })} className="px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700">
              Grant complimentary access
            </button>
          </div>
        )}
      </div>

      {tab === 'register' && (
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] [&>*]:min-w-0">
          <SearchInput value={search} onChange={setSearch} placeholder="Search student name or email…" onClear={() => setSearch('')} />
          <label className="sr-only" htmlFor="enr-course">Course</label>
          <select id="enr-course" value={courseId} onChange={(e) => { setCourseId(e.target.value); setPage(1); }} className={select}>
            <option value="">All courses</option>
            {filters.courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
          <label className="sr-only" htmlFor="enr-access">Access state</label>
          <select id="enr-access" value={accessState} onChange={(e) => { setAccessState(e.target.value); setPage(1); }} className={select}>
            <option value="">All access states</option>
            {filters.accessStates.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
          <label className="sr-only" htmlFor="enr-source">Source</label>
          <select id="enr-source" value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }} className={select}>
            <option value="">All sources</option>
            {filters.sources.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
        </div>
      )}
      {tab === 'review' && (
        <p className="text-xs text-slate-600 flex items-start gap-2"><ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />Unverified historical enrolments are quarantined for review. Existing access is preserved until investigated and nothing is granted automatically. Payment evidence is shown for each one.</p>
      )}

      {notice && <div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">{notice}</div>}
      {error && !dialog && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center"><LoadingSpinner size="lg" /></div>
        ) : tab === 'register' ? (
          items.length === 0 ? (
            <EmptyState icon={UserCheck} title="No enrolments found" description={debounced || courseId || accessState || source ? 'No enrolments match the current filters.' : 'Enrolments appear here once students complete a verified purchase.'} />
          ) : (
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="py-3 px-4">Student</th>
                    <th scope="col" className="py-3 px-4">Course</th>
                    <th scope="col" className="py-3 px-4">Access</th>
                    <th scope="col" className="py-3 px-4">Source</th>
                    <th scope="col" className="py-3 px-4">Order / payment</th>
                    <th scope="col" className="py-3 px-4">Enrolled</th>
                    {isSuper && <th scope="col" className="py-3 px-4 text-right">Corrections</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((e) => {
                    const target = { id: e.id, label: `${e.student.fullName || `Student #${e.student.id}`} — ${e.course.title}` };
                    return (
                      <tr key={e.id} className="hover:bg-slate-50/80 align-top">
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900">{e.student.fullName || `Student #${e.student.id}`}</div>
                          <div className="text-slate-500">{e.student.email || 'Account not found in the auth database'}</div>
                          {e.student.isActive === false && <div className="text-[10px] font-bold text-rose-700">Account deactivated</div>}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-800">{e.course.title}</div>
                          {e.course.enrolmentOpenUntil && <div className="text-[10px] text-slate-500">Enrolment open until {new Date(e.course.enrolmentOpenUntil).toLocaleDateString('en-IN')}</div>}
                        </td>
                        <td className="py-3 px-4">
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${hasAccess(e.accessState) ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>{label(e.accessState)}</span>
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {e.source === TEST_SOURCE ? <span className="px-2 py-0.5 rounded-full border border-amber-300 bg-amber-50 text-amber-800 text-[10px] font-bold">TEST · no payment</span> : label(e.source)}
                          {e.settlementStatus !== 'SETTLED' && <div className="text-[10px] text-amber-700">{label(e.settlementStatus)}</div>}
                        </td>
                        <td className="py-3 px-4">
                          {e.order ? (
                            <>
                              <Link href="/admin/orders" className="font-mono text-indigo-700 hover:underline">{e.order.orderNumber}</Link>
                              <div className="text-slate-500">{label(e.order.status)} · {inr(e.order.amount)}</div>
                              {e.payment && <div className="text-[10px] text-emerald-700">Paid {inr(e.payment.amount)} on {new Date(e.payment.settledAt).toLocaleDateString('en-IN')}</div>}
                            </>
                          ) : (
                            <span className="text-slate-400">{e.source === TEST_SOURCE ? 'Test access: no order, payment or invoice' : 'No linked order'}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{new Date(e.enrolledAt).toLocaleString('en-IN')}</td>
                        {isSuper && (
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-1">
                            {e.order && e.accessState !== 'REVOKED' && <button type="button" onClick={() => open({ action: 'REVOKE_FULL_REFUND', enrolment: target })} className="px-2 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">Refund revoke</button>}
                            {e.order && hasAccess(e.accessState) && <button type="button" onClick={() => open({ action: 'SUSPEND_CHARGEBACK', enrolment: target })} className="px-2 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">Chargeback</button>}
                            {e.accessState === 'SUSPENDED' && <button type="button" onClick={() => open({ action: 'CHARGEBACK_WON', enrolment: target })} className="px-2 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">Chargeback won</button>}
                            {e.accessState === 'SUSPENDED' && <button type="button" onClick={() => open({ action: 'CHARGEBACK_LOST', enrolment: target })} className="px-2 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">Chargeback lost</button>}
                            {e.source === TEST_SOURCE && e.accessState !== 'REVOKED' && <button type="button" onClick={() => open({ action: 'TEST_ENROLMENT_REVOKE', enrolment: target })} className="px-2 py-1 rounded-lg border border-amber-300 font-bold text-amber-800 hover:bg-amber-50">Revoke test access</button>}
                            <button type="button" onClick={() => open({ action: 'REVIEW_NOTE', enrolment: target })} className="px-2 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">Note</button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'review' ? (
          review.length === 0 ? (
            <EmptyState icon={UserCheck} title="Nothing to review" description="There are no unverified historical enrolments." />
          ) : (
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="py-3 px-4">Student</th>
                    <th scope="col" className="py-3 px-4">Course</th>
                    <th scope="col" className="py-3 px-4">Access</th>
                    <th scope="col" className="py-3 px-4">Payment evidence</th>
                    <th scope="col" className="py-3 px-4">Notes</th>
                    {isSuper && <th scope="col" className="py-3 px-4 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {review.map((r) => (
                    <tr key={r.enrollmentId} className="align-top">
                      <td className="py-3 px-4"><div className="font-bold text-slate-900">{r.studentName || `Student #${r.userId}`}</div><div className="text-slate-500">{r.studentEmail || '—'}</div></td>
                      <td className="py-3 px-4 text-slate-800">{r.courseTitle}<div className="text-[10px] text-slate-500">{label(r.source)}</div></td>
                      <td className="py-3 px-4">{label(r.accessState)}{r.accessPreserved && <div className="text-[10px] text-emerald-700">Preserved</div>}</td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-800">{label(r.evidence.classification)}</div>
                        {r.evidence.settledPayments.map((p, i) => <div key={i} className="text-[10px] text-slate-600">{p.orderNumber} · {inr(p.amount)}</div>)}
                        {r.evidence.payuSuccessAttempts.map((a, i) => <div key={`a${i}`} className="text-[10px] text-slate-600">PayU {a.gatewayPaymentId}</div>)}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{r.reviewNotes}</td>
                      {isSuper && <td className="py-3 px-4 text-right"><button type="button" onClick={() => open({ action: 'REVIEW_NOTE', enrolment: { id: r.enrollmentId, label: `${r.studentName || `Student #${r.userId}`} — ${r.courseTitle}` } })} className="px-2 py-1 rounded-lg border border-slate-200 font-bold text-slate-700 hover:bg-slate-100">Add note</button></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : history.length === 0 ? (
          <EmptyState icon={UserCheck} title="No corrections yet" description="Every enrolment correction is permanently recorded here." />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                <tr>
                  <th scope="col" className="py-3 px-4">When</th>
                  <th scope="col" className="py-3 px-4">Action</th>
                  <th scope="col" className="py-3 px-4">Student / course</th>
                  <th scope="col" className="py-3 px-4">Access change</th>
                  <th scope="col" className="py-3 px-4">Reason</th>
                  <th scope="col" className="py-3 px-4">Student notice</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((c) => (
                  <tr key={c.id} className="align-top">
                    <td className="py-3 px-4 whitespace-nowrap text-slate-600">{new Date(c.effectiveAt).toLocaleString('en-IN')}<div className="text-[10px]">by admin #{c.actorAdminId}</div></td>
                    <td className="py-3 px-4 font-bold text-slate-800">{label(c.action)}</td>
                    <td className="py-3 px-4 text-slate-700">Student #{c.userId} · Course #{c.courseId}</td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{c.previousAccessState ? label(c.previousAccessState) : '—'} → {c.newAccessState ? label(c.newAccessState) : '—'}</td>
                    <td className="py-3 px-4 text-slate-700 max-w-xs">{c.reason}</td>
                    <td className="py-3 px-4 text-slate-600">{c.noticeEmailStatus ? label(c.noticeEmailStatus) : '—'}{c.noticeEmailError && <div className="text-[10px] text-rose-700">{c.noticeEmailError}</div>}</td>
                  </tr>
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

      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40" role="dialog" aria-modal="true" aria-labelledby="corr-title">
          <form onSubmit={submit} className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h2 id="corr-title" className="text-base font-bold text-slate-900">{ACTION_TEXT[dialog.action].title}</h2>
            {dialog.enrolment && <p className="text-sm text-slate-700">{dialog.enrolment.label}</p>}
            <p className="text-xs text-slate-600">{ACTION_TEXT[dialog.action].help}</p>
            {needsStudentAndCourse(dialog.action) && (
              <>
                <label className="block text-xs font-bold text-slate-700">{dialog.action === 'TEST_ENROLMENT_GRANT' ? 'Test student account email' : 'Student email'}
                  <input type="email" required value={form.studentEmail} onChange={(e) => setForm({ ...form, studentEmail: e.target.value })} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" />
                </label>
                <label className="block text-xs font-bold text-slate-700">Course or test series
                  <select required value={form.courseId} onChange={(e) => setForm({ ...form, courseId: e.target.value })} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white">
                    <option value="">Select a course or test series</option>
                    <optgroup label="Courses (also open every published test series linked to the course)">
                      {filters.courses
                        .filter((c) => !c.archived && (dialog.action === 'TEST_ENROLMENT_GRANT' || c.isActive !== false))
                        .map((c) => <option key={c.id} value={c.id}>{c.title}{c.isActive === false ? ' (inactive, not on sale)' : ''}</option>)}
                    </optgroup>
                    <optgroup label="Test series (individual access)">
                      {(filters.testSeries || [])
                        .filter((t) => !t.archived)
                        .map((t) => <option key={t.id} value={t.id}>{t.title}{t.independent ? ' (independent)' : ` (in ${t.courseTitle || 'a course'})`}{t.status !== 'Published' ? ` — ${t.status}` : ''}</option>)}
                    </optgroup>
                  </select>
                </label>
              </>
            )}
            {(dialog.action === 'SUSPEND_CHARGEBACK' || isResolution(dialog.action)) && (
              <label className="block text-xs font-bold text-slate-700">{isResolution(dialog.action) ? 'Gateway chargeback resolution reference' : 'Confirmed chargeback reference'}
                <input required minLength={3} maxLength={100} value={form.chargebackReference} onChange={(e) => setForm({ ...form, chargebackReference: e.target.value })} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono" />
              </label>
            )}
            <label className="block text-xs font-bold text-slate-700">Reason{dialog.action === 'REVOKE_FULL_REFUND' || dialog.action === 'SUSPEND_CHARGEBACK' || isResolution(dialog.action) ? ' (shown to the student)' : ''}
              <textarea required minLength={10} maxLength={1000} rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className="mt-1 w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" />
            </label>
            {error && <div role="alert" className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setDialog(null); setError(null); }} disabled={busy} className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50">{busy ? 'Working…' : ACTION_TEXT[dialog.action].button}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
