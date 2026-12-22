import React from 'react';
import { Link } from '@/src/compat/router';

// Original category artwork and subtitles, keyed by Exam Master slug.
const EXAM_ART = {
  jee: { image: '/site/assets/jee.png', subtitle: 'Most Popular' },
  bitsat: { image: '/site/assets/bitsat.png', subtitle: 'High Scoring' },
  viteee: { image: '/site/assets/viteee.png', subtitle: 'Speed Test' },
  'manipal-met': { image: '/site/assets/met.png', subtitle: 'Top Private' },
  comedk: { image: '/site/assets/comedk.png', subtitle: 'Karnataka Top' },
};

export function examArt(slug) {
  return EXAM_ART[slug] || { image: '/site/assets/board-exam.png', subtitle: null };
}

/** Original "Top Courses & Categories" section, listing the exams published in Exam Master. */
/** @param {Record<string, any>} props */
export default function CategorySection({ exams = [], showHeader = true, headingLevel = 'h2' }) {
  if (!exams.length) return null;
  const Heading = headingLevel;
  return (
    <section className="py-20 bg-slate-50 text-slate-900 relative border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Section Header */}
        {showHeader && (
          <div className="text-center max-w-3xl mx-auto mb-14 space-y-3">
            <span className="text-amber-600 font-extrabold text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full inline-block border border-amber-200">
              Our Categories
            </span>
            <Heading className="text-3xl sm:text-4xl font-black text-slate-900">
              Top Courses &amp; Categories
            </Heading>
            <p className="text-slate-600 text-base">
              The right course, guided by an expert mentor, can provide invaluable insights, practical skills
            </p>
          </div>
        )}

        {/* Category Items Grid */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-6">
          {exams.map((exam) => {
            const art = examArt(exam.slug);
            return (
              <Link
                key={exam.slug}
                to={`/exam/${exam.slug}`}
                className="group bg-white hover:bg-amber-50/40 border border-slate-200 hover:border-amber-400 p-6 rounded-2xl text-center transition-all transform hover:-translate-y-1 shadow-sm hover:shadow-md flex flex-col items-center justify-between"
              >
                <div className="w-20 h-20 rounded-full bg-slate-100 group-hover:bg-amber-100/60 border border-slate-200 group-hover:border-amber-300 flex items-center justify-center mb-4 transition-all p-3 overflow-hidden">
                  <img loading="lazy" decoding="async" src={art.image} alt="" className="w-full h-full object-contain group-hover:scale-110 transition-transform" />
                </div>
                <div>
                  <h3 className="font-bold text-lg text-slate-900 group-hover:text-amber-600 transition-colors">
                    {exam.name}
                  </h3>
                  {(exam.subtitle || art.subtitle) && (
                    <p className="text-xs text-slate-500 mt-1 font-medium">
                      {exam.subtitle || art.subtitle}
                    </p>
                  )}
                </div>
              </Link>
            );
          })}
        </div>

      </div>
    </section>
  );
}
