'use client';

// Enrol call to action for a mentorship program.
//   visitor      -> register (or log in) and come back to this program (safe in-site redirect)
//   free program -> POST /api/student/mentorship/<id>/enroll (server checks: student account,
//                   verified e-mail, published, open, seats)
//   paid program -> cart = "MP:<id>" -> /checkout (the server prices the order, checks e-mail
//                   verification and seats, and grants access only after verified payment)
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, CheckCircle2, Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useCart } from '@/contexts/CartContext';
import { apiClient } from '@/lib/apiClient';

type Props = { programId: number; slug: string; name: string; fee: number; enrolable: boolean; enrollmentStatus: string; examLabel?: string };

export default function EnrollButton({ programId, slug, name, fee, enrolable, enrollmentStatus, examLabel = '' }: Props) {
  const { user, isAuthenticated } = useAuth() as any;
  const { enrollInCourse } = useCart();
  const router = useRouter();
  const [enrolled, setEnrolled] = useState<boolean | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const back = `/mentorship/${slug}`;
  const isStudent = isAuthenticated && String(user?.role || '').toUpperCase() === 'STUDENT';

  useEffect(() => {
    if (!isStudent) return;
    let cancelled = false;
    (async () => {
      try {
        const [a, b] = await Promise.all([apiClient('/api/student/mentorship'), apiClient('/api/auth/verify-email/request')]);
        const ja = await a.json().catch(() => ({}));
        const jb = await b.json().catch(() => ({}));
        if (cancelled) return;
        setEnrolled(Boolean(ja?.programs?.some((p: any) => p.id === programId)));
        setVerified(jb?.data?.verified === true);
      } catch {
        if (!cancelled) setEnrolled(false);
      }
    })();
    return () => { cancelled = true; };
  }, [isStudent, programId]);

  const primary = 'inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-400 px-6 py-4 text-base font-black text-slate-950 shadow-lg transition hover:bg-amber-300 disabled:opacity-60';

  if (enrolled) {
    return (
      <div className="space-y-2">
        <p className="flex items-center gap-2 text-sm font-bold text-emerald-700"><CheckCircle2 className="h-5 w-5" />You are enrolled in this program.</p>
        <Link href="/student/dashboard#mentorship" className={primary}>Open my dashboard <ArrowRight className="h-5 w-5" /></Link>
      </div>
    );
  }
  if (!enrolable) {
    const label = enrollmentStatus === 'WAITLIST' ? 'Join the waitlist' : enrollmentStatus === 'COMING_SOON' ? 'Register interest' : null;
    return label ? (
      <Link href={`/contact?topic=${encodeURIComponent(`Mentorship - ${name}`)}`} className={primary}>{label} <ArrowRight className="h-5 w-5" /></Link>
    ) : <p className="rounded-xl bg-slate-100 px-4 py-3 text-center text-sm font-bold text-slate-600">Enrolment is closed{enrollmentStatus === 'OPEN' ? ' (all seats are taken)' : ''}.</p>;
  }
  if (!isAuthenticated) {
    return (
      <div className="space-y-2">
        <Link href={`/register?redirect=${encodeURIComponent(back)}`} className={primary}>{fee > 0 ? 'Enrol now' : 'Enrol free'} <ArrowRight className="h-5 w-5" /></Link>
        <p className="text-center text-xs text-slate-500">Already have an account? <Link href={`/login?redirect=${encodeURIComponent(back)}`} className="font-bold text-purple-800 hover:underline">Log in</Link></p>
      </div>
    );
  }
  if (!isStudent) return <p className="rounded-xl bg-slate-100 px-4 py-3 text-center text-sm font-semibold text-slate-600">Sign in with a student account to enrol.</p>;
  if (verified === false) {
    return (
      <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p className="font-bold">Verify your e-mail address to enrol.</p>
        <p>We send a verification link to the e-mail on your account. Open your profile to request it.</p>
        <Link href={`/student/profile?verify=1&redirect=${encodeURIComponent(back)}`} className="inline-flex items-center gap-1 font-bold text-purple-800 hover:underline">Verify e-mail <ArrowRight className="h-4 w-4" /></Link>
      </div>
    );
  }

  const enrol = async () => {
    setBusy(true);
    setMsg(null);
    if (fee > 0) {
      enrollInCourse({ courseId: `MP:${programId}`, courseTitle: `Mentorship: ${name}`, courseSlug: `mentorship-${programId}`, price: fee, originalPrice: fee, examTag: examLabel, category: 'MENTORSHIP' } as any);
      router.push('/checkout');
      return;
    }
    try {
      const res = await apiClient(`/api/student/mentorship/${programId}/enroll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Enrolment failed. Please try again.');
      setEnrolled(true);
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <button type="button" onClick={enrol} disabled={busy || enrolled === null} className={primary}>
        {busy || enrolled === null ? <Loader2 className="h-5 w-5 animate-spin" /> : null}
        {fee > 0 ? 'Enrol now' : 'Enrol free'}
        {!busy && enrolled !== null && <ArrowRight className="h-5 w-5" />}
      </button>
      {msg && <p role="alert" className="text-sm font-semibold text-red-700">{msg}</p>}
    </div>
  );
}
