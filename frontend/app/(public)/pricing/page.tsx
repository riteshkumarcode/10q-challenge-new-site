import type { Metadata } from 'next';
import Link from 'next/link';
import { Sparkles, BadgePercent, ShieldCheck, FileText, ArrowRight } from 'lucide-react';
import LegacyCourseCard from '@/src/components/LegacyCourseCard';
import { listPublicCourses, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'Current prices for 10Q Challenge courses. The price shown is the final amount payable at checkout.',
  alternates: { canonical: '/pricing' },
  openGraph: { url: absoluteUrl('/pricing'), title: 'Pricing | 10Q Challenge' },
};

// Built from the original site components. Prices come from PricingEngine.calculatePrice —
// the same function checkout uses.
export default function PricingPage() {
  const courses = listPublicCourses().filter((c) => c.price);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-24 pb-20 selection:bg-amber-400 selection:text-slate-950">
      <section className="py-16 bg-gradient-to-b from-[#21174d] via-[#1c1340] to-[#150e30] text-white border-b border-purple-900/50 relative overflow-hidden">
        <div className="absolute top-0 right-10 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-4 relative z-10">
          <span className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-black uppercase tracking-wider bg-amber-400 text-slate-950 shadow-sm">
            <Sparkles className="w-3.5 h-3.5 fill-slate-950" />
            <span>Pricing</span>
          </span>
          <h1 className="text-3xl sm:text-5xl font-black text-white tracking-tight">Simple, Transparent Pricing</h1>
          <p className="text-purple-200 text-sm sm:text-base font-normal leading-relaxed">
            The price on each batch is the final amount payable at checkout — calculated by the same system that processes your payment.
          </p>
        </div>
      </section>

      <section className="py-16" aria-labelledby="plans">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 id="plans" className="sr-only">Courses open for enrolment</h2>
          {courses.length ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {courses.map((c) => <LegacyCourseCard key={c.id} course={c} />)}
            </div>
          ) : (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto shadow-xs space-y-3">
              <h3 className="text-lg font-extrabold text-slate-900">No Courses Open for Enrolment Right Now</h3>
              <Link href="/contact" className="inline-flex items-center gap-2 px-5 py-2.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold text-xs rounded-xl shadow-xs">
                Contact Us <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          )}

          <div className="mt-14 grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              { icon: BadgePercent, title: 'Offers & Coupons', body: 'Have a valid coupon code? Apply it at checkout — the discount and final amount are confirmed before you pay.' },
              { icon: ShieldCheck, title: 'Secure Payment', body: 'Payments are processed securely through PayU. Access is granted once the payment is verified.' },
              { icon: FileText, title: 'Invoices', body: 'An invoice for every successful payment is available in your student dashboard.' },
            ].map((b) => (
              <div key={b.title} className="bg-white p-6 rounded-3xl border border-slate-200 shadow-xs space-y-3">
                <div className="w-12 h-12 rounded-xl bg-amber-100 border border-amber-200 flex items-center justify-center">
                  <b.icon className="w-6 h-6 text-amber-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900">{b.title}</h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">{b.body}</p>
              </div>
            ))}
          </div>

          <div className="mt-14 p-8 sm:p-10 rounded-3xl bg-gradient-to-r from-slate-900 via-[#1e1448] to-slate-900 text-white border border-purple-900/50 flex flex-col md:flex-row items-center justify-between gap-6 shadow-xl">
            <div className="space-y-1.5 text-center md:text-left">
              <h3 className="text-xl sm:text-2xl font-black text-white">Looking for mock tests?</h3>
              <p className="text-purple-200 text-xs sm:text-sm font-normal max-w-xl">Test series purchases are not available online yet. See the published test series and register your interest.</p>
            </div>
            <Link href="/test-series" className="px-7 py-4 bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-sm rounded-2xl flex items-center gap-2 transition-all shadow-lg shrink-0">
              <span>View Test Series</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
