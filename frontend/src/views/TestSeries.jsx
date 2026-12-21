'use client';
import React from 'react';
import { Link } from '@/src/compat/router';
import { FileText, ArrowRight } from 'lucide-react';
import LegacyTestSeriesCard from '../components/LegacyTestSeriesCard';

/** Original "Online CBT Mock Test Series" page, rendered from published test series. */
/** @param {Record<string, any>} props */
export default function TestSeries({ series = [], heading = null, filters = [], activeFilter = null, activeLabel = null }) {
  return (
    <main className="min-h-screen bg-white text-slate-900 pt-24 pb-16">
      {/* Hero Header */}
      <section className="py-16 bg-slate-50 border-b border-slate-200">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <span className="text-amber-700 font-extrabold text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full inline-block mb-3 border border-amber-200">
            CBT Test Engine
          </span>
          <h1 className="text-3xl sm:text-5xl font-black text-slate-900 tracking-tight">
            {heading || 'Turn Your Preparation Into Practice.'}
          </h1>
          <p className="text-slate-600 text-base sm:text-lg mt-3 font-normal">
            Practice with exam-oriented tests and question sets to identify knowledge gaps, improve accuracy and build confidence before examination day.
          </p>
        </div>
      </section>

      {/* Packages */}
      <section className="py-16 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          {filters.length > 0 && (
            <nav aria-label="Filter test series by exam" className="flex flex-wrap items-center justify-center gap-2 mb-10">
              {[{ slug: null, label: 'All exams' }, ...filters].map((f) => {
                const active = (f.slug || null) === activeFilter;
                return (
                  <Link
                    key={f.slug || 'all'}
                    to={f.slug ? `/test-series?exam=${f.slug}` : '/test-series'}
                    aria-current={active ? 'page' : undefined}
                    className={`px-4 py-2 rounded-lg text-sm font-semibold border transition-colors ${
                      active ? 'bg-[#21164D] border-[#21164D] text-white' : 'bg-white border-slate-200 text-slate-700 hover:border-[#302064] hover:text-[#302064]'
                    }`}
                  >
                    {f.label}
                  </Link>
                );
              })}
            </nav>
          )}
          {series.length === 0 ? (
            <div className="bg-slate-50 rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto shadow-xs space-y-4">
              <FileText className="w-12 h-12 text-amber-500 mx-auto" />
              <h2 className="text-xl font-extrabold text-slate-900">
                {activeLabel ? `No ${activeLabel} Test Series Published Yet` : 'No Test Series Published Yet'}
              </h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                {activeLabel
                  ? `${activeLabel} test series will appear here once they are published. Meanwhile, explore the other exams or our courses.`
                  : 'Mock test series packages will appear here once they are published.'}
              </p>
              <Link
                to="/courses"
                className="inline-flex items-center gap-2 px-6 py-3 bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-xs rounded-xl shadow-sm transition-all"
              >
                <span>View All Courses</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                {series.map((pkg) => (
                  <LegacyTestSeriesCard key={pkg.id} series={pkg} headingLevel="h2" />
                ))}
              </div>
              <p className="mt-10 text-center text-xs text-slate-500">
                Online purchase of paid test series is not open yet — use <span className="font-bold">Register Interest</span> and we will notify you when it opens.
              </p>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
