import type { Metadata } from 'next';
import Link from 'next/link';
import { BookOpen, ArrowRight } from 'lucide-react';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false, follow: true } };

// Root 404 (outside the public layout), in the original site's dark brand style.
export default function NotFound() {
  return (
    <main id="main-content" className="min-h-screen bg-gradient-to-b from-[#21174d] via-[#1c1340] to-[#150e30] flex items-center justify-center px-4 py-20">
      <div className="bg-white rounded-3xl border border-slate-200 p-10 max-w-md w-full text-center shadow-2xl space-y-4">
        <img src="/site/assets/logo_yellow.png" alt="10Q Challenge" className="h-12 w-auto mx-auto" />
        <BookOpen className="w-10 h-10 text-amber-500 mx-auto" aria-hidden="true" />
        <p className="text-xs font-black uppercase tracking-widest text-amber-700">Error 404</p>
        <h1 className="text-2xl font-black text-slate-900">Page Not Found</h1>
        <p className="text-xs text-slate-500 leading-relaxed">The page may have moved or no longer exists.</p>
        <nav aria-label="Helpful links" className="flex flex-wrap justify-center gap-2 pt-2">
          <Link href="/" className="inline-flex items-center gap-2 px-6 py-3 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-md">
            <span>Go to Homepage</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
          <Link href="/courses" className="px-5 py-3 bg-slate-100 hover:bg-slate-200 text-slate-900 font-bold text-xs rounded-xl border border-slate-200">Browse Courses</Link>
        </nav>
      </div>
    </main>
  );
}
