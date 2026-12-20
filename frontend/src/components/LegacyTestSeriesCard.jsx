import React from 'react';
import { Link } from '@/src/compat/router';
import { CheckCircle2 } from 'lucide-react';
import { formatINR } from '@/lib/site/format';

/** Facts published for a test series (safe catalogue fields only). */
export function seriesFacts(t) {
  return [
    t.totalQuestions && `${t.totalQuestions} questions`,
    t.durationMinutes && `${t.durationMinutes} minutes`,
    t.totalMarks && `${t.totalMarks} marks`,
    t.sections.length > 0 && t.sections.map((s) => s.name).join(', '),
  ].filter(Boolean);
}

/** Original test-series package card, bound to a published test series. */
/** @param {Record<string, any>} props */
export default function LegacyTestSeriesCard({ series, headingLevel = 'h3' }) {
  const Heading = headingLevel;
  const facts = seriesFacts(series);
  const href = `/test-series/${series.slug}`;
  return (
    <div className="bg-white p-8 rounded-3xl border border-slate-200 hover:border-amber-400 shadow-lg hover:shadow-xl transition-all flex flex-col justify-between h-full">
      <div className="space-y-4">
        {series.thumbnailUrl ? (
          // Optional series image (set by an administrator); cards without one render exactly as before.
          <img src={series.thumbnailUrl} alt="" loading="lazy" className="-mx-2 -mt-2 mb-2 aspect-[16/9] w-[calc(100%+1rem)] rounded-2xl object-cover" />
        ) : null}
        <span className="text-xs font-bold text-amber-900 uppercase tracking-widest bg-amber-100 px-3 py-1 rounded-full border border-amber-200 inline-block">
          {series.examTag ? `${series.examTag} CBT Test Series` : 'CBT Test Series'}
        </span>
        <Heading className="text-2xl font-extrabold text-slate-900 leading-snug">
          <Link to={href} className="hover:text-amber-600 transition-colors">{series.title}</Link>
        </Heading>

        <div className="flex items-baseline space-x-2 pt-2">
          {series.includedInCourse ? (
            <span className="text-base font-black text-slate-900">Included with {series.includedInCourse.title}</span>
          ) : series.isFree ? (
            <span className="text-3xl font-black text-emerald-600">Free</span>
          ) : series.price != null ? (
            <span className="text-3xl font-black text-slate-900">{formatINR(series.price)}</span>
          ) : null}
          {!series.isFree && !series.includedInCourse && (
            <span className="text-[10px] font-black uppercase tracking-wider text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-full">
              Purchase coming soon
            </span>
          )}
        </div>

        {series.description && <p className="text-sm text-slate-600 line-clamp-3 leading-relaxed">{series.description}</p>}

        {facts.length > 0 && (
          <ul className="space-y-3 pt-4 border-t border-slate-100">
            {facts.map((feat) => (
              <li key={feat} className="flex items-start space-x-3 text-sm text-slate-600">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
                <span>{feat}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-8 grid grid-cols-2 gap-3">
        {series.includedInCourse && series.includedInCourse.path ? (
          <Link
            to={series.includedInCourse.path}
            className="py-3.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-center rounded-xl transition-all shadow-md block cursor-pointer text-sm"
          >
            View Course
          </Link>
        ) : series.isFree ? (
          <Link
            to={`/login?redirect=${encodeURIComponent('/student/tests')}`}
            className="py-3.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-center rounded-xl transition-all shadow-md block cursor-pointer text-sm"
          >
            Attempt Free
          </Link>
        ) : (
          <Link
            to={`/contact?topic=${encodeURIComponent(series.title)}`}
            className="py-3.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-center rounded-xl transition-all shadow-md block cursor-pointer text-sm"
          >
            Register Interest
          </Link>
        )}
        <Link
          to={href}
          className="py-3.5 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-center rounded-xl transition-all shadow-sm block cursor-pointer text-sm"
        >
          Explore
        </Link>
      </div>
    </div>
  );
}
