import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type { PublicLegacyCoursePage } from '@/lib/site/legacy-pages';

// Programmes preserved from the legacy website (information pages at /course-detail/<slug>).
// Open ones are listed as cards; closed batches as a compact list so the pages stay reachable.
export function LegacyProgrammes({ pages, examName, heading }: { pages: PublicLegacyCoursePage[]; examName: string; heading?: string }) {
  const open = pages.filter((p) => !p.closed);
  const closed = pages.filter((p) => p.closed);
  if (!pages.length) return null;
  return (
    <section className="py-14 bg-white text-slate-900 border-t border-slate-200" aria-labelledby="legacy-programmes-title">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        <h2 id="legacy-programmes-title" className="text-2xl sm:text-3xl font-black text-slate-900">
          {heading || `More ${examName} programmes`}
        </h2>
        {open.length > 0 && (
          <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {open.map((p) => (
              <li key={p.slug} className="bg-slate-50 rounded-3xl border border-slate-200 overflow-hidden flex flex-col">
                {p.image && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.image} alt={p.imageAlt} className="w-full aspect-video object-cover" loading="lazy" />
                )}
                <div className="p-5 flex flex-col gap-3 flex-1">
                  <h3 className="text-base font-black text-slate-900">
                    <Link href={`/course-detail/${p.slug}`} className="hover:text-amber-700">{p.title}</Link>
                  </h3>
                  <Link href={`/course-detail/${p.slug}`} className="mt-auto inline-flex items-center gap-1.5 text-xs font-bold text-amber-700 hover:text-amber-800">
                    View programme <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
        {closed.length > 0 && (
          <div className="space-y-3">
            <h3 className="text-sm font-black uppercase tracking-wider text-slate-500">Past batches (enrolment closed)</h3>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
              {closed.map((p) => (
                <li key={p.slug}>
                  <Link href={`/course-detail/${p.slug}`} className="font-semibold text-slate-700 underline hover:text-amber-700">{p.title}</Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
