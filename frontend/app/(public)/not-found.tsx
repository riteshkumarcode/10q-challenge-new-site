import Link from 'next/link';
import { BookOpen, ArrowRight } from 'lucide-react';

// 404 for public pages, in the original site's "not found" card style
// (rendered inside the public layout, so the Navbar and Footer remain).
export default function PublicNotFound() {
  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-28 pb-20 flex items-center justify-center px-4">
      <div className="bg-white rounded-3xl border border-slate-200 p-10 max-w-md w-full text-center shadow-sm space-y-4">
        <BookOpen className="w-12 h-12 text-amber-500 mx-auto" aria-hidden="true" />
        <p className="text-xs font-black uppercase tracking-widest text-amber-700">Error 404</p>
        <h1 className="text-2xl font-black text-slate-900">Page Not Found</h1>
        <p className="text-xs text-slate-500 leading-relaxed">It may have moved, been unpublished or never existed.</p>
        <nav aria-label="Helpful links" className="flex flex-wrap justify-center gap-2 pt-2">
          <Link href="/courses" className="inline-flex items-center gap-2 px-6 py-3 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all">
            <span>Browse Courses</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
          <Link href="/blog" className="px-5 py-3 bg-slate-100 hover:bg-slate-200 text-slate-900 font-bold text-xs rounded-xl border border-slate-200">Read the Blog</Link>
          <Link href="/contact" className="px-5 py-3 bg-slate-100 hover:bg-slate-200 text-slate-900 font-bold text-xs rounded-xl border border-slate-200">Contact Us</Link>
        </nav>
      </div>
    </main>
  );
}
