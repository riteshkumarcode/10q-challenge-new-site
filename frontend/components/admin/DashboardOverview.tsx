'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  GraduationCap, BookOpen, ClipboardList, BookMarked, Layers, HelpCircle, Video, FileText, Ticket, Bell, Edit3,
  Globe, MessageSquare, FileCheck, Receipt, ArrowRight, Users, ShoppingCart, AlertTriangle, Inbox, Clock, UserCheck,
} from 'lucide-react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from './ui/Card';
import { Badge } from './ui/Badge';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/apiClient';
import { canReadAdminPath } from '@/lib/auth/adminAccess';

type Section<T> = ({ available: true } & T) | { available: false; reason: string } | null;

interface Overview {
  counts: { courses: number; exams: number; subjects: number; chapters: number; topics: number; questions: number };
  operations: {
    students: Section<{ total: number; active: number; newLast7Days: number; newLast30Days: number; recent: Array<{ id: number; fullName: string; email: string; targetExam: string | null; createdAt: string }> }>;
    enrolments: Section<{ byAccessState: Record<string, number>; activeByCourse: Array<{ courseId: string; courseTitle: string; active: number }> }>;
    commerce: Section<{
      ordersByStatus: Record<string, number>; paymentAttemptsByStatus: Record<string, number>;
      settledPayments: { count: number; amount: number }; confirmedRefunds: { count: number; amount: number }; netRecognisedRevenue: number;
      recentOrders: Array<{ id: string; orderNumber: string; courseTitle: string; amount: number; status: string; createdAt: string }>;
    }>;
    doubts: Section<{ metrics: Record<string, number>; oldestOpen: Array<{ id: number; title: string; status: string; createdAt: string }> }>;
    tests: Section<{ totalAttempts: number; completed: number; inProgress: number; startedLast7Days: number }>;
    content: Section<{ blogs?: { published: number; draft: number; scheduled: number; inReview: number }; testSeries?: { published: number; draft: number } }>;
    enquiries: Section<{ total: number; new: number; last7Days: number }>;
  };
  generatedAt: string;
}

const inr = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(n || 0);
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const ok = <T,>(s: Section<T>): s is { available: true } & T => Boolean(s && (s as any).available);

function Unavailable({ s }: { s: Section<unknown> }) {
  if (!s || (s as any).available) return null;
  return <p className="text-xs text-amber-700">{(s as any).reason}</p>;
}

function Stat({ label, value, href }: { label: string; value: React.ReactNode; href?: string }) {
  const body = (
    <div className="rounded-xl border border-[#E3E8F0] bg-white p-3.5 h-full hover:border-[#1455C0]/40 transition-colors">
      <div className="text-xl font-black text-[#172B4D] tracking-tight">{value}</div>
      <div className="text-[11px] font-semibold text-[#6B7890] mt-0.5">{label}</div>
    </div>
  );
  return href ? <Link href={href} className="block h-full">{body}</Link> : body;
}

export const DashboardOverview: React.FC = () => {
  const { user } = useAuth();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/admin/overview');
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(json.error || 'Could not load dashboard data.');
        setData(json.data);
      } catch (err: any) {
        setError(err.message || 'Could not load dashboard data.');
      } finally {
        setIsLoading(false);
      }
    })();
  }, []);

  const perms = user?.permissions;
  const show = (href: string) => canReadAdminPath(perms, href);
  const counts = data?.counts;
  const ops = data?.operations;

  const academicCards = [
    { title: 'Exams', count: counts?.exams, href: '/admin/exams', icon: <GraduationCap className="w-5 h-5 text-indigo-600" /> },
    { title: 'Courses', count: counts?.courses, href: '/admin/courses', icon: <BookOpen className="w-5 h-5 text-[#1455C0]" /> },
    { title: 'Subjects', count: counts?.subjects, href: '/admin/subjects', icon: <ClipboardList className="w-5 h-5 text-emerald-600" /> },
    { title: 'Chapters', count: counts?.chapters, href: '/admin/chapters', icon: <BookMarked className="w-5 h-5 text-amber-600" /> },
    { title: 'Topics', count: counts?.topics, href: '/admin/topics', icon: <Layers className="w-5 h-5 text-purple-600" /> },
    { title: 'Questions', count: counts?.questions, href: '/admin/questions', icon: <HelpCircle className="w-5 h-5 text-rose-600" /> },
  ].filter((c) => show(c.href));

  const shortcuts = [
    { name: 'Students', href: '/admin/students', icon: <Users className="w-4 h-4 text-slate-600" /> },
    { name: 'Enrolments', href: '/admin/enrollments', icon: <UserCheck className="w-4 h-4 text-slate-600" /> },
    { name: 'Orders', href: '/admin/orders', icon: <ShoppingCart className="w-4 h-4 text-slate-600" /> },
    { name: 'Test Series', href: '/admin/test-series', icon: <FileCheck className="w-4 h-4 text-slate-600" /> },
    { name: 'Videos', href: '/admin/videos', icon: <Video className="w-4 h-4 text-slate-600" /> },
    { name: 'Documents', href: '/admin/documents', icon: <FileText className="w-4 h-4 text-slate-600" /> },
    { name: 'Coupons', href: '/admin/coupons', icon: <Ticket className="w-4 h-4 text-slate-600" /> },
    { name: 'Notifications', href: '/admin/notifications', icon: <Bell className="w-4 h-4 text-slate-600" /> },
    { name: 'Blog', href: '/admin/blogs', icon: <Edit3 className="w-4 h-4 text-slate-600" /> },
    { name: 'SEO', href: '/admin/seo', icon: <Globe className="w-4 h-4 text-slate-600" /> },
    { name: 'Doubts', href: '/admin/doubts', icon: <MessageSquare className="w-4 h-4 text-slate-600" /> },
    { name: 'Enquiries', href: '/admin/enquiries', icon: <Inbox className="w-4 h-4 text-slate-600" /> },
    { name: 'Attempted Tests', href: '/admin/attempted-tests', icon: <Clock className="w-4 h-4 text-slate-600" /> },
    { name: 'Invoices', href: '/admin/invoices', icon: <Receipt className="w-4 h-4 text-slate-600" /> },
  ].filter((m) => show(m.href));

  // Alerts derived only from real counts.
  const alerts: Array<{ text: string; href: string }> = [];
  if (ok(ops?.doubts ?? null)) {
    const m = (ops!.doubts as any).metrics || {};
    const open = Number(m.open || 0) + Number(m.reopened || 0);
    if (open > 0) alerts.push({ text: `${open} student doubt${open === 1 ? '' : 's'} awaiting a response`, href: '/admin/doubts' });
  }
  if (ok(ops?.enquiries ?? null) && (ops!.enquiries as any).new > 0) {
    const n = (ops!.enquiries as any).new;
    alerts.push({ text: `${n} new contact enquir${n === 1 ? 'y' : 'ies'}`, href: '/admin/enquiries' });
  }
  if (ok(ops?.commerce ?? null)) {
    const pend = Number((ops!.commerce as any).ordersByStatus?.PENDING_PAYMENT || 0);
    const refundReq = Number((ops!.commerce as any).ordersByStatus?.REFUND_REQUESTED || 0);
    if (refundReq > 0) alerts.push({ text: `${refundReq} order${refundReq === 1 ? '' : 's'} with a refund request`, href: '/admin/refunds' });
    if (pend > 0) alerts.push({ text: `${pend} order${pend === 1 ? '' : 's'} pending payment`, href: '/admin/orders' });
  }
  if (ok(ops?.content ?? null)) {
    const c = ops!.content as any;
    const drafts = (c.blogs?.draft || 0) + (c.blogs?.inReview || 0);
    if (drafts > 0) alerts.push({ text: `${drafts} blog article${drafts === 1 ? '' : 's'} in draft or review`, href: '/admin/blogs' });
    if (c.testSeries?.draft > 0) alerts.push({ text: `${c.testSeries.draft} test series in draft`, href: '/admin/test-series' });
  }

  const v = (n: number | undefined) => (isLoading ? '…' : n === undefined ? '—' : n.toLocaleString('en-IN'));

  return (
    <div className="space-y-6">
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white rounded-2xl p-6 sm:p-8 shadow-md border border-slate-700">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-1.5">
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">Welcome back, {user?.fullName || 'Administrator'}</h1>
            <p className="text-xs text-slate-300">
              {user?.adminRole ? `Signed in as ${user.adminRole.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}. ` : ''}
              Figures below are calculated from live records{data?.generatedAt ? ` at ${when(data.generatedAt)}` : ''}.
            </p>
          </div>
          <Link href="/" target="_blank" className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold text-center flex items-center justify-center gap-2 border border-white/10 self-start md:self-auto">
            <span>View Public Website</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>

      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      {!isLoading && alerts.length > 0 && (
        <Card className="border-l-4 border-l-amber-500">
          <CardHeader>
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-600" />
              <CardTitle>Needs attention</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <ul className="divide-y divide-[#EDF1F7]">
              {alerts.map((a) => (
                <li key={a.text}>
                  <Link href={a.href} className="flex items-center justify-between py-2.5 text-xs font-semibold text-[#172B4D] hover:text-[#1455C0]">
                    <span>{a.text}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {(ops?.students || ops?.enrolments || ops?.commerce || ops?.tests || ops?.enquiries) && (
        <section aria-labelledby="ops-heading" className="space-y-3">
          <h2 id="ops-heading" className="text-sm font-bold text-[#172B4D]">Operations</h2>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {ops?.students && (ok(ops.students) ? (
              <>
                <Stat label="Registered students" value={v(ops.students.total)} href="/admin/students" />
                <Stat label="New in last 7 days" value={v(ops.students.newLast7Days)} href="/admin/students" />
              </>
            ) : <Unavailable s={ops.students} />)}
            {ops?.enrolments && (ok(ops.enrolments) ? (
              <Stat label="Enrolments with course access" value={v((ops.enrolments.byAccessState.ACTIVE || 0) + (ops.enrolments.byAccessState.PROVISIONED || 0))} href="/admin/enrollments" />
            ) : <Unavailable s={ops.enrolments} />)}
            {ops?.commerce && (ok(ops.commerce) ? (
              <>
                <Stat label="Paid orders" value={v(ops.commerce.ordersByStatus.PAID || 0)} href="/admin/orders" />
                <Stat label="Net recognised revenue (settled − refunded)" value={isLoading ? '…' : inr(ops.commerce.netRecognisedRevenue)} href="/admin/payments" />
              </>
            ) : <Unavailable s={ops.commerce} />)}
            {ops?.tests && (ok(ops.tests) ? <Stat label="Test attempts (last 7 days)" value={v(ops.tests.startedLast7Days)} href="/admin/attempted-tests" /> : <Unavailable s={ops.tests} />)}
            {ops?.enquiries && (ok(ops.enquiries) ? <Stat label="New enquiries" value={v(ops.enquiries.new)} href="/admin/enquiries" /> : <Unavailable s={ops.enquiries} />)}
          </div>
        </section>
      )}

      {academicCards.length > 0 && (
        <section aria-labelledby="academic-heading" className="space-y-3">
          <h2 id="academic-heading" className="text-sm font-bold text-[#172B4D]">Academic records</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
            {academicCards.map((card) => (
              <Link key={card.title} href={card.href} className="group block">
                <Card className="h-full border border-[#E3E8F0] hover:border-[#1455C0]/40 transition-all">
                  <CardContent className="p-4 space-y-2">
                    <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[#F6F8FC] border border-[#E3E8F0]">{card.icon}</div>
                    <div className="text-2xl font-black text-[#172B4D] tracking-tight">{v(card.count)}</div>
                    <p className="text-xs font-semibold text-[#172B4D] group-hover:text-[#1455C0]">{card.title}</p>
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {ok(ops?.students ?? null) && (
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Recent registrations</CardTitle>
                <CardDescription>Newest student accounts</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {(ops!.students as any).recent.length === 0 ? (
                <p className="p-4 text-xs text-[#6B7890]">No student accounts yet.</p>
              ) : (
                <ul className="divide-y divide-[#EDF1F7]">
                  {(ops!.students as any).recent.map((s: any) => (
                    <li key={s.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#172B4D] truncate">{s.fullName}{s.targetExam ? <span className="text-[#6B7890] font-normal"> · {s.targetExam}</span> : null}</span>
                      <span className="text-[#6B7890] shrink-0 ml-3">{when(s.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}
        {ok(ops?.commerce ?? null) && (
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Recent orders</CardTitle>
                <CardDescription>
                  {`${(ops!.commerce as any).settledPayments.count} settled payment(s) · ${(ops!.commerce as any).confirmedRefunds.count} confirmed refund(s)`}
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {(ops!.commerce as any).recentOrders.length === 0 ? (
                <p className="p-4 text-xs text-[#6B7890]">No orders yet.</p>
              ) : (
                <ul className="divide-y divide-[#EDF1F7]">
                  {(ops!.commerce as any).recentOrders.map((o: any) => (
                    <li key={o.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                      <span className="min-w-0">
                        <span className="font-mono text-[#172B4D]">{o.orderNumber}</span>
                        <span className="text-[#6B7890]"> · {o.courseTitle}</span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        <span className="font-semibold">{inr(o.amount)}</span>
                        <Badge size="sm" variant={o.status === 'PAID' ? 'success' : o.status === 'PENDING_PAYMENT' ? 'warning' : 'neutral'}>{o.status.replace(/_/g, ' ')}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {shortcuts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Modules</CardTitle>
          </CardHeader>
          <CardContent className="p-5 pt-0">
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-7 gap-3">
              {shortcuts.map((m) => (
                <Link key={m.name} href={m.href} className="p-3 rounded-xl border border-[#EDF1F7] bg-[#FDFDFE] hover:bg-[#F6F8FC] hover:border-[#CBD5E1] transition-all flex items-center gap-2 text-xs font-bold text-[#172B4D]">
                  {m.icon}
                  <span className="truncate">{m.name}</span>
                </Link>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
