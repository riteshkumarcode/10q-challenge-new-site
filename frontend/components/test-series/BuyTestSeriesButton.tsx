'use client';
// Test-series purchase hand-off: the cart becomes exactly this paid test series (product key
// "TS:<paperId>"), then /checkout. The price shown here is display only; the server prices the
// order from the test-series store and never trusts the browser.
import React, { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Loader2 } from 'lucide-react';
import { useCart } from '@/contexts/CartContext';

export default function BuyTestSeriesButton({ paperId, title, price, examTag }: { paperId: number; title: string; price: number; examTag?: string | null }) {
  const router = useRouter();
  const { enrollInCourse } = useCart();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const buy = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    enrollInCourse({ courseId: `TS:${paperId}`, courseTitle: title, courseSlug: `test-series-${paperId}`, price, originalPrice: price, examTag: examTag || '', category: 'TEST_SERIES' });
    router.push('/checkout');
  };
  return (
    <button
      type="button"
      onClick={buy}
      disabled={busy}
      className="w-full py-4 bg-amber-400 hover:bg-amber-500 disabled:opacity-70 text-slate-950 font-black text-base rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2"
    >
      {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : null}
      <span>Buy Test Series</span>
      {!busy && <ArrowRight className="w-5 h-5" />}
    </button>
  );
}
