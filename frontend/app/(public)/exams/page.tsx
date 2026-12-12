import type { Metadata } from 'next';
import { Sparkles } from 'lucide-react';
import CategorySection from '@/src/components/CategoryCard';
import { listNavigationExams, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Exams',
  description: 'Preparation resources for BITSAT, JEE Main, COMEDK, MET and VITEEE: courses, mock tests and guidance.',
  alternates: { canonical: '/exams' },
  openGraph: { url: absoluteUrl('/exams'), title: 'Exams | 10Q Challenge' },
};

// Built from the original site components: the catalogue hero banner and the
// "Top Courses & Categories" exam grid.
export default function ExamsPage() {
  // Exam lists shown to visitors follow Exam Master's "Display in Website Exam Dropdown" setting.
  const exams = listNavigationExams().map((e) => ({ slug: e.slug, name: e.name }));

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-24 selection:bg-amber-400 selection:text-slate-950">
      <section className="py-14 bg-gradient-to-b from-[#21174d] via-[#1c1340] to-[#150e30] text-white border-b border-purple-900/50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-2">
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider bg-amber-400 text-slate-950 shadow-sm">
            <Sparkles className="w-3.5 h-3.5 fill-slate-950" />
            <span>Exams We Prepare You For</span>
          </span>
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-white tracking-tight">Engineering Entrance Exams</h1>
          <p className="text-purple-200 text-sm sm:text-base font-normal max-w-2xl leading-relaxed">
            Choose your exam to see its pattern, the courses and mock tests built for it, and mentorship options.
          </p>
        </div>
      </section>

      {exams.length > 0 ? (
        <CategorySection exams={exams} showHeader={false} headingLevel="h2" />
      ) : (
        <section className="py-20">
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto shadow-xs space-y-2">
            <h2 className="text-lg font-extrabold text-slate-900">Exam guides are being published</h2>
            <p className="text-xs text-slate-500 leading-relaxed">Please check back soon.</p>
          </div>
        </section>
      )}
    </main>
  );
}
