'use client';

import React, { useEffect, useState, use } from 'react';
import Link from 'next/link';
import { CheckCircle2, ArrowRight, XCircle, Loader2 } from 'lucide-react';

interface VerifyMailProps {
  params: Promise<{ code: string }>;
}

type State = { phase: 'checking' } | { phase: 'verified' } | { phase: 'failed'; message: string };

// The result shown here is the server's answer for this link: the page never claims a
// verification that the server did not confirm.
export default function VerifyMailPage({ params }: VerifyMailProps) {
  const { code } = use(params);
  const [state, setState] = useState<State>({ phase: 'checking' });
  // A product chosen before sign-up stays in the saved cart: offer to continue to checkout.
  const [hasCart, setHasCart] = useState(false);
  useEffect(() => {
    try { const v = JSON.parse(localStorage.getItem('10q_cart_items_fresh_v1') || '[]'); setHasCart(Array.isArray(v) && v.length > 0); } catch { setHasCart(false); }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/auth/verify-email/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: decodeURIComponent(code || '') }),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && data.success) setState({ phase: 'verified' });
        else setState({ phase: 'failed', message: data.error || 'This verification link is invalid or has expired.' });
      } catch {
        if (!cancelled) setState({ phase: 'failed', message: 'We could not reach the server. Please try again.' });
      }
    })();
    return () => { cancelled = true; };
  }, [code]);

  return (
    <div className="w-full text-center space-y-6">
      {state.phase === 'checking' && (
        <>
          <div className="w-16 h-16 rounded-full bg-[#F6F4FF] text-[#3F328A] flex items-center justify-center mx-auto">
            <Loader2 size={32} className="animate-spin" />
          </div>
          <h1 className="text-2xl font-extrabold text-[#17152A]">Verifying your e-mail…</h1>
        </>
      )}

      {state.phase === 'verified' && (
        <>
          <div className="w-16 h-16 rounded-full bg-[#E8FAF0] text-[#20D66B] flex items-center justify-center mx-auto shadow-inner">
            <CheckCircle2 size={36} />
          </div>
          <div className="space-y-2">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-[#17152A]">Email Verified Successfully!</h1>
            <p className="text-xs sm:text-sm text-[#6E6990]">Your e-mail address has been confirmed for your 10Q Challenge account.</p>
          </div>
        </>
      )}

      {state.phase === 'failed' && (
        <>
          <div className="w-16 h-16 rounded-full bg-[#FFF1F1] text-[#E5484D] flex items-center justify-center mx-auto">
            <XCircle size={36} />
          </div>
          <div className="space-y-2">
            <h1 className="text-2xl font-extrabold text-[#17152A]">Verification failed</h1>
            <p className="text-xs sm:text-sm text-[#6E6990]">{state.message}</p>
          </div>
        </>
      )}

      {state.phase !== 'checking' && (
        <Link
          href={state.phase === 'verified' ? (hasCart ? '/checkout' : '/student/dashboard') : '/login'}
          className="w-full py-3.5 rounded-xl bg-[#3F328A] hover:bg-[#2D246B] text-white font-bold text-sm transition-all flex items-center justify-center gap-2 shadow-md"
        >
          <span>{state.phase === 'verified' ? (hasCart ? 'Continue to checkout' : 'Go to Dashboard') : 'Go to Login'}</span>
          <ArrowRight size={16} />
        </Link>
      )}
    </div>
  );
}
