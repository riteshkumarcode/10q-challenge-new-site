import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { CheckCircle2, Clock, FileText, Award, Target, CalendarDays, ArrowRight } from 'lucide-react';
import LegacyTestSeriesCard from '@/src/components/LegacyTestSeriesCard';
import BuyTestSeriesButton from '@/components/test-series/BuyTestSeriesButton';
import { getPublicTestSeries, listPublicTestSeries, absoluteUrl, formatINR, SITE_NAME } from '@/lib/site/public-data';
import { publishedContent } from '@/lib/testseries/pages';
import { SeriesPageBlocks } from '@/components/test-series/SeriesPageBlocks';

// Published Detail Page Editor content (null = never published: the page renders exactly as before).
const pageFor = (id: number) => { try { return publishedContent(id); } catch { return null; } };

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const t = getPublicTestSeries(slug);
  if (!t) return { title: 'Test series not found', robots: { index: false } };
  const pg = pageFor(t.id);
  // Only SEO fields an administrator filled in and published replace the defaults.
  const description = pg?.seo.description || t.description || `${t.title}: exam-pattern mock test${t.examTag ? ` for ${t.examTag}` : ''}.`;
  const title = pg?.seo.title || t.title;
  const canonical = pg?.seo.canonical || `/test-series/${t.slug}`;
  return {
    title: { absolute: `${title} | ${SITE_NAME}` },
    description,
    alternates: { canonical },
    openGraph: { url: absoluteUrl(`/test-series/${t.slug}`), title, description, ...(pg?.seo.ogImage ? { images: [pg.seo.ogImage] } : {}) },
  };
}

// Test series detail, built from the original site's design language (dark hero, metric
// cards, white sticky action card). Only safe catalogue fields are rendered.
export default async function TestSeriesDetailPage({ params }: Props) {
  const { slug } = await params;
  const t = getPublicTestSeries(slug);
  if (!t) notFound();
  if (t.slug !== slug) permanentRedirect(`/test-series/${t.slug}`);
  const pg = pageFor(t.id);
  const heroTitle = pg?.title || t.title;
  const heroText = pg?.shortDescription || t.description;
  const examLabel = pg?.examName || t.examTag;
  const related = listPublicTestSeries(t.examTag ? { exam: t.examTag } : undefined).filter((x) => x.id !== t.id).slice(0, 2);

  const metrics = [
    t.totalQuestions && { icon: FileText, k: 'Questions', v: String(t.totalQuestions) },
    t.durationMinutes && { icon: Clock, k: 'Duration', v: `${t.durationMinutes} minutes` },
    t.totalMarks && { icon: Award, k: 'Total marks', v: String(t.totalMarks) },
    t.examTag && { icon: Target, k: 'Exam', v: t.examTag },
    t.targetYear && { icon: CalendarDays, k: 'Target year', v: t.targetYear },
  ].filter(Boolean) as Array<{ icon: typeof FileText; k: string; v: string }>;

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-20 pb-20 selection:bg-amber-400 selection:text-slate-950">
      <header className="relative bg-gradient-to-b from-[#2b1f63] via-[#241952] to-[#1c1340] text-white pt-10 pb-16 border-b border-purple-900/40 overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-x-2 text-xs text-purple-200/80 mb-6">
            <Link href="/" className="hover:text-amber-400 transition-colors font-medium">Home</Link>
            <span aria-hidden="true">/</span>
            <Link href="/test-series" className="hover:text-amber-400 transition-colors font-medium">Test Series</Link>
            <span aria-hidden="true">/</span>
            <span className="text-amber-400 font-bold truncate max-w-xs" aria-current="page">{t.title}</span>
          </nav>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-7 space-y-6">
              <span className="inline-block bg-amber-400 text-slate-950 font-black text-xs px-3.5 py-1 rounded-full uppercase tracking-wider shadow-sm">
                {examLabel ? `${examLabel} CBT Test Series` : 'CBT Test Series'}{pg?.patternYear ? ` · ${pg.patternYear}` : ''}
              </span>
              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-white leading-tight tracking-tight">{heroTitle}</h1>
              {heroText && <p className="text-slate-200 text-base sm:text-lg leading-relaxed">{heroText}</p>}
              {metrics.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 pt-2">
                  {metrics.map((m) => (
                    <div key={m.k} className="bg-[#36277b]/60 border border-purple-700/40 rounded-2xl p-3.5 backdrop-blur-sm">
                      <div className="flex items-center space-x-2 text-amber-400 mb-1">
                        <m.icon className="w-4 h-4" />
                        <span className="text-[11px] font-bold uppercase tracking-wider text-purple-200">{m.k}</span>
                      </div>
                      <div className="text-sm font-black text-white">{m.v}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-5">
              <aside aria-label="Access" className="bg-white rounded-3xl p-6 sm:p-7 border border-slate-200/90 shadow-2xl space-y-5 text-slate-900">
                {t.isFree ? (
                  <>
                    <div className="text-3xl font-black text-emerald-600">Free</div>
                    <p className="text-sm text-slate-600">Attempt this test from your student dashboard.</p>
                    <Link
                      href={`/login?redirect=${encodeURIComponent('/student/tests')}`}
                      className="w-full py-4 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-base rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2"
                    >
                      <span>Log in to Attempt</span>
                      <ArrowRight className="w-5 h-5" />
                    </Link>
                  </>
                ) : t.includedInCourse ? (
                  <>
                    <div className="text-xl font-black text-slate-900">Included with a course</div>
                    <p className="text-sm text-slate-600">
                      This test series is part of <strong>{t.includedInCourse.title}</strong>. Students enrolled in that course get it
                      automatically in their student dashboard; it is not sold separately.
                    </p>
                    {t.includedInCourse.path && (
                      <Link
                        href={t.includedInCourse.path}
                        className="w-full py-4 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-base rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2"
                      >
                        <span>View the course</span>
                        <ArrowRight className="w-5 h-5" />
                      </Link>
                    )}
                    <Link
                      href={`/login?redirect=${encodeURIComponent('/student/tests')}`}
                      className="w-full py-3.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 font-bold text-sm rounded-2xl transition-all flex items-center justify-center gap-2"
                    >
                      Already enrolled? Open your tests
                    </Link>
                  </>
                ) : (
                  <>
                    <div className="flex flex-wrap items-baseline gap-3">
                      {t.price != null && <span className="text-3xl sm:text-4xl font-black text-slate-900">{formatINR(t.price)}</span>}
                      {t.price != null && pg?.originalPrice != null && pg.originalPrice > Number(t.price) && <span className="text-lg font-bold text-slate-400 line-through">{formatINR(pg.originalPrice)}</span>}
                    </div>
                    <p className="text-sm text-slate-600">One-time purchase. After payment is verified, the test unlocks in your student dashboard.</p>
                    {t.purchasable ? (
                      <BuyTestSeriesButton paperId={t.id} title={t.title} price={Number(t.price) || 0} examTag={t.examTag || null} />
                    ) : (
                      <p className="text-sm font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">Not available for purchase at the moment.</p>
                    )}
                    <Link
                      href={`/contact?topic=${encodeURIComponent(t.title)}`}
                      className="w-full py-3.5 border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-950 font-bold text-sm rounded-2xl transition-all flex items-center justify-center gap-2"
                    >
                      Ask a Question
                    </Link>
                  </>
                )}
              </aside>
            </div>
          </div>
        </div>
      </header>

      {t.sections.length > 0 && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14" aria-labelledby="sections-title">
          <div className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <h2 id="sections-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">Test Sections</h2>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {t.sections.map((s) => (
                <li key={s.name} className="flex items-center justify-between gap-3 p-4 bg-slate-50 rounded-2xl border border-slate-200/80">
                  <span className="flex items-center gap-2.5 text-sm font-bold text-slate-800">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />{s.name}
                  </span>
                  {s.questionCount != null && <span className="text-xs font-bold text-amber-700">{s.questionCount} questions</span>}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {pg && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14">
          {pg.bannerImage && <img src={pg.bannerImage} alt="" className="mb-8 w-full max-h-80 rounded-3xl border border-slate-200 object-cover" />}
          <SeriesPageBlocks c={pg} />
        </div>
      )}

      {related.length > 0 && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-14" aria-labelledby="related-tests">
          <h2 id="related-tests" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight mb-6">More Test Series</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {related.map((r) => <LegacyTestSeriesCard key={r.id} series={r} />)}
          </div>
        </section>
      )}
    </main>
  );
}
