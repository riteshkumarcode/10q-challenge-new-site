import Link from 'next/link';
import { ArrowRight, CalendarDays, CircleAlert, PlayCircle, Target } from 'lucide-react';
import type { PublicLegacyCoursePage } from '@/lib/site/legacy-pages';

// Information page for a course of the legacy website that has no course in the new LMS.
// Original content, FAQs and image are shown at the original URL. It is never purchasable:
// no price, no cart, no checkout. Old prices are not displayed.

const RICH_TEXT =
  'space-y-4 text-slate-600 leading-relaxed text-sm sm:text-base font-normal [&_a]:font-bold [&_a]:text-amber-700 [&_a]:underline [&_h2]:text-xl [&_h2]:font-black [&_h2]:text-slate-900 [&_h3]:text-lg [&_h3]:font-bold [&_h3]:text-slate-900 [&_h4]:font-bold [&_h4]:text-slate-900 [&_li]:mt-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:text-slate-800 [&_b]:text-slate-800 [&_ul]:list-disc [&_ul]:pl-5 [&_img]:max-w-full [&_img]:h-auto [&_table]:w-full [&_table]:text-sm [&_td]:border [&_td]:border-slate-200 [&_td]:p-2 [&_th]:border [&_th]:border-slate-200 [&_th]:p-2 break-words';

function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00+05:30`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

export function LegacyCourseInfoPage({ page, askHref, examName }: { page: PublicLegacyCoursePage; askHref: string; examName: string | null }) {
  const examHref = page.examSlug ? `/exam/${page.examSlug}` : '/courses';
  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-20 pb-20 selection:bg-amber-400 selection:text-slate-950">
      <header className="relative bg-gradient-to-b from-[#2b1f63] via-[#241952] to-[#1c1340] text-white pt-10 pb-16 border-b border-purple-900/40 overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-x-2 text-xs text-purple-200/80 mb-6">
            <Link href="/" className="hover:text-amber-400 transition-colors font-medium">Home</Link>
            <span aria-hidden="true">/</span>
            <Link href="/courses" className="hover:text-amber-400 transition-colors font-medium">Courses</Link>
            {page.examSlug && examName && (
              <>
                <span aria-hidden="true">/</span>
                <Link href={examHref} className="hover:text-amber-400 transition-colors font-medium">{examName}</Link>
              </>
            )}
            <span aria-hidden="true">/</span>
            <span className="text-amber-400 font-bold truncate max-w-xs" aria-current="page">{page.title}</span>
          </nav>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-7 space-y-6">
              {examName && (
                <span className="inline-block bg-amber-400 text-slate-950 font-black text-xs px-3.5 py-1 rounded-full uppercase tracking-wider shadow-sm">
                  For {examName} aspirants
                </span>
              )}
              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-white leading-tight tracking-tight">{page.title}</h1>
              <div className="flex flex-wrap gap-3.5">
                {page.validTill && (
                  <div className="bg-[#36277b]/60 border border-purple-700/40 rounded-2xl px-4 py-3 backdrop-blur-sm">
                    <div className="flex items-center gap-2 text-amber-400 mb-0.5">
                      <CalendarDays className="w-4 h-4" aria-hidden="true" />
                      <span className="text-[11px] font-bold uppercase tracking-wider text-purple-200">Valid till</span>
                    </div>
                    <div className="text-sm font-black text-white">{formatDate(page.validTill)}</div>
                  </div>
                )}
                {examName && (
                  <div className="bg-[#36277b]/60 border border-purple-700/40 rounded-2xl px-4 py-3 backdrop-blur-sm">
                    <div className="flex items-center gap-2 text-amber-400 mb-0.5">
                      <Target className="w-4 h-4" aria-hidden="true" />
                      <span className="text-[11px] font-bold uppercase tracking-wider text-purple-200">Exam</span>
                    </div>
                    <div className="text-sm font-black text-white">{examName}</div>
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-5">
              <aside aria-label="Enrolment" className="bg-white rounded-3xl p-6 sm:p-7 border border-slate-200/90 shadow-2xl space-y-5 text-slate-900">
                {page.image && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={page.image} alt={page.imageAlt} className="w-full rounded-2xl border border-slate-200 aspect-video object-cover" loading="eager" />
                )}
                {page.closed ? (
                  <>
                    <p className="flex items-start gap-2 text-sm font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                      <CircleAlert className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                      <span>Enrolment for this batch has closed.</span>
                    </p>
                    <Link
                      href={examHref}
                      className="w-full py-4 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-base rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2"
                    >
                      <span>{examName ? `See current ${examName} courses` : 'See current courses'}</span>
                      <ArrowRight className="w-5 h-5" aria-hidden="true" />
                    </Link>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-slate-600">Talk to our team for fees, batch dates and enrolment for this programme.</p>
                    <a
                      href={askHref}
                      className="w-full py-4 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-base rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2"
                    >
                      <span>Enquire about this programme</span>
                      <ArrowRight className="w-5 h-5" aria-hidden="true" />
                    </a>
                  </>
                )}
                {page.introVideoUrl && (
                  <a
                    href={page.introVideoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-3.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 font-bold text-sm rounded-2xl transition-all flex items-center justify-center gap-2"
                  >
                    <PlayCircle className="w-4 h-4" aria-hidden="true" />
                    Watch the course introduction
                  </a>
                )}
              </aside>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14 space-y-10">
        {page.descriptionHtml && (
          <section aria-labelledby="overview-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <h2 id="overview-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">About {page.title}</h2>
            <div className={RICH_TEXT} dangerouslySetInnerHTML={{ __html: page.descriptionHtml }} />
          </section>
        )}
        {page.faqs.length > 0 && (
          <section aria-labelledby="faq-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <h2 id="faq-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">Course FAQs</h2>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-2xl">
              {page.faqs.map((f) => (
                <details key={f.question} className="group p-5">
                  <summary className="cursor-pointer font-bold text-slate-900 list-none flex justify-between gap-4">
                    <span>{f.question}</span>
                    <span className="text-amber-600 group-open:rotate-45 transition-transform" aria-hidden="true">+</span>
                  </summary>
                  <div className={`${RICH_TEXT} mt-3`} dangerouslySetInnerHTML={{ __html: f.answerHtml }} />
                </details>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
