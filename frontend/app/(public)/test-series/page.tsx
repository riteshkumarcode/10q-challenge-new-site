import type { Metadata } from 'next';
import '@/app/site-content.css';
import Link from 'next/link';
import { ArrowRight, BarChart3, ChevronRight, ClipboardList, Clock, FileSearch, Search, Sparkles, Target, Timer } from 'lucide-react';
import { listPublicTestSeries, relatedBlogsForExam, absoluteUrl, type PublicTestSeries } from '@/lib/site/public-data';
import { TestSeriesCard, BlogCard } from '@/components/site/ProductCards';
import SortSelect from '@/components/test-series/SortSelect';
import { serializeJsonLd } from '@/lib/content/json-ld';

export const dynamic = 'force-dynamic';

/** Exam filters offered on the catalogue (?exam=<slug>), the exam tag each matches and its exam page. */
const EXAM_FILTERS = [
  { slug: 'bitsat', label: 'BITSAT', tag: 'bitsat', examPage: '/exam/bitsat' },
  { slug: 'jee-main', label: 'JEE Main', tag: 'jee main', examPage: '/exam/jee' },
  { slug: 'viteee', label: 'VITEEE', tag: 'viteee', examPage: '/exam/viteee' },
] as const;

const SORTS = [
  { value: 'featured', label: 'Featured first' },
  { value: 'newest', label: 'Newest' },
  { value: 'price-asc', label: 'Price: low to high' },
  { value: 'price-desc', label: 'Price: high to low' },
  { value: 'title', label: 'Title A–Z' },
] as const;
type SortKey = (typeof SORTS)[number]['value'];

type Search = { exam?: string | string[]; q?: string | string[]; sort?: string | string[] };
type Props = { searchParams: Promise<Search> };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || '';

function readQuery(sp: Search) {
  const filter = EXAM_FILTERS.find((f) => f.slug === first(sp.exam)) || null;
  const q = first(sp.q).replace(/\s+/g, ' ').trim().slice(0, 80);
  const sortRaw = first(sp.sort);
  const sort: SortKey = (SORTS.some((s) => s.value === sortRaw) ? sortRaw : 'featured') as SortKey;
  return { filter, q, sort };
}

/** URL for a catalogue view; defaults are left out so each view has one address. */
function viewHref(v: { exam?: string | null; q?: string; sort?: SortKey }) {
  const p = new URLSearchParams();
  if (v.exam) p.set('exam', v.exam);
  if (v.q) p.set('q', v.q);
  if (v.sort && v.sort !== 'featured') p.set('sort', v.sort);
  const s = p.toString();
  return s ? `/test-series?${s}` : '/test-series';
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { filter, q, sort } = readQuery(await searchParams);
  const title = filter ? `${filter.label} Test Series & Mock Tests` : 'Test Series';
  const description = filter
    ? `${filter.label} computer-based mock tests and practice test series from 10Q Challenge.`
    : 'Exam-pattern computer-based mock tests for BITSAT, JEE Main and other engineering entrance exams.';
  // Every filtered, searched or sorted view is the same catalogue: one canonical address, and
  // search / sort result pages are kept out of the index (links are still followed).
  return {
    title,
    description,
    alternates: { canonical: '/test-series' },
    ...(q || sort !== 'featured' ? { robots: { index: false, follow: true } } : {}),
    openGraph: { url: absoluteUrl('/test-series'), title: `${title} | 10Q Challenge`, description },
  };
}

function matchesQuery(t: PublicTestSeries, q: string) {
  if (!q) return true;
  const hay = `${t.title} ${t.examTag || ''} ${t.targetYear || ''} ${t.description || ''}`.toLowerCase();
  return q.toLowerCase().split(' ').every((w) => hay.includes(w));
}

const effectivePrice = (t: PublicTestSeries) => (t.isFree ? 0 : t.includedInCourse ? null : t.price);

function sortSeries(list: PublicTestSeries[], sort: SortKey) {
  const out = [...list];
  const byPrice = (dir: 1 | -1) => (a: PublicTestSeries, b: PublicTestSeries) => {
    const pa = effectivePrice(a), pb = effectivePrice(b);
    if (pa == null && pb == null) return 0;
    if (pa == null) return 1; // series without a separate price go last either way
    if (pb == null) return -1;
    return (pa - pb) * dir;
  };
  if (sort === 'newest') out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  else if (sort === 'price-asc') out.sort(byPrice(1));
  else if (sort === 'price-desc') out.sort(byPrice(-1));
  else if (sort === 'title') out.sort((a, b) => a.title.localeCompare(b.title));
  else out.sort((a, b) => Number(b.featured) - Number(a.featured)); // stable: keeps catalogue order otherwise
  return out;
}

const BENEFITS = [
  { icon: Timer, title: 'Real exam conditions', text: 'Timed computer-based tests with section navigation, question palette and mark-for-review, as in the actual exam.' },
  { icon: Target, title: 'Exam-pattern marking', text: 'Each test is scored with the marking scheme configured for its exam, including negative marking where the exam uses it.' },
  { icon: BarChart3, title: 'Performance analysis', text: 'See your score, accuracy and time per section after every attempt to find where marks are being lost.' },
  { icon: FileSearch, title: 'Detailed solutions', text: 'Review each question with its correct answer and explanation once the attempt is submitted.' },
];

const FAQS = [
  { q: 'How do I take a test?', a: 'Sign in, open the test series from your dashboard and start a test. Tests run in the browser with an on-screen timer; your answers are saved as you go and the test is submitted when you finish or when time runs out.' },
  { q: 'Which test series can I access?', a: 'Free series are open to every signed-in student. Series included with a course are available to students enrolled in that course. Other series are bought separately from their own page.' },
  { q: 'Where can I see my results?', a: 'After you submit a test, the result with your score, accuracy and solutions is available from the Tests section of your student dashboard.' },
  { q: 'Do I need to install anything?', a: 'No. Tests run in a modern web browser on a computer, tablet or phone. A computer is recommended to practise in conditions closest to the real computer-based exam.' },
];

export default async function TestSeriesPage({ searchParams }: Props) {
  const { filter, q, sort } = readQuery(await searchParams);
  let all: PublicTestSeries[] = [];
  let failed = false;
  try {
    // Safe catalogue fields only (no question ids, answers or content).
    all = listPublicTestSeries(filter ? { exam: filter.tag } : undefined);
  } catch {
    failed = true;
  }
  const results = sortSeries(all.filter((t) => matchesQuery(t, q)), sort);
  const showFeatured = !q && sort === 'featured' && results.some((t) => t.featured) && results.length > 3;
  const featured = showFeatured ? results.filter((t) => t.featured).slice(0, 3) : [];
  const rest = showFeatured ? results.filter((t) => !featured.includes(t)) : results;
  const blogs = relatedBlogsForExam(
    filter ? { name: filter.label, slug: filter.slug } : { name: 'Test Series', slug: 'mock-test', aliases: ['mock tests', 'test series', 'cbt'] },
    [],
    3,
  );
  const filtered = Boolean(filter || q);

  const breadcrumbs = [
    { name: 'Home', href: '/' },
    { name: 'Test Series', href: '/test-series' },
    ...(filter ? [{ name: filter.label, href: viewHref({ exam: filter.slug }) }] : []),
  ];
  const jsonLd = [
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: breadcrumbs.slice(0, 2).map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: absoluteUrl(b.href) })) },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQS.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
  ];

  return (
    <main className="min-h-screen bg-white pt-20 text-slate-900">
      {jsonLd.map((d, i) => <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(d) }} />)}

      {/* Hero */}
      <section className="relative overflow-hidden bg-gradient-to-br from-[#2a1d63] via-[#21164d] to-[#150e30] text-white on-dark">
        <div className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-amber-400/10 blur-3xl" aria-hidden />
        <div className="relative mx-auto max-w-7xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
          <nav aria-label="Breadcrumb">
            <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-white/70">
              {breadcrumbs.map((b, i) => (
                <li key={b.href} className="flex items-center gap-1">
                  {i > 0 && <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
                  {i === breadcrumbs.length - 1 ? <span aria-current="page" className="text-white">{b.name}</span> : <Link href={b.href} className="hover:text-amber-300">{b.name}</Link>}
                </li>
              ))}
            </ol>
          </nav>
          <span className="mt-6 inline-flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-amber-400/10 px-3 py-1 text-xs font-extrabold uppercase tracking-widest text-amber-300">
            <ClipboardList className="h-3.5 w-3.5" aria-hidden />CBT Test Series
          </span>
          <h1 className="mt-4 max-w-3xl text-3xl font-black leading-tight tracking-tight sm:text-5xl">
            {filter ? `${filter.label} Test Series & Mock Tests` : 'Turn your preparation into exam-day performance'}
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-white/80 sm:text-lg">
            Practise with exam-pattern, computer-based tests. Find knowledge gaps, improve accuracy and build speed before examination day.
          </p>

          {/* Search + sort (GET form: the URL is the state) */}
          <form action="/test-series" method="get" role="search" className="mt-8 flex max-w-3xl flex-col gap-2 rounded-2xl bg-white p-2 shadow-xl sm:flex-row">
            {filter && <input type="hidden" name="exam" value={filter.slug} />}
            <label className="relative flex-1">
              <span className="sr-only">Search test series</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input type="search" name="q" defaultValue={q} maxLength={80} placeholder="Search by exam, year or title" className="h-11 w-full rounded-xl border border-slate-200 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-purple-600 focus:outline-none focus:ring-2 focus:ring-purple-100" />
            </label>
            <SortSelect value={sort} options={SORTS.map((s) => ({ value: s.value, label: s.label }))} />
            <button type="submit" className="h-11 rounded-xl bg-amber-400 px-5 text-sm font-extrabold text-slate-950 hover:bg-amber-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-700">Search</button>
          </form>
        </div>
      </section>

      {/* Exam filters */}
      <section className="sticky top-16 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <nav aria-label="Filter test series by exam" className="mx-auto flex max-w-7xl gap-2 overflow-x-auto px-4 py-3 sm:px-6 lg:px-8">
          {[{ slug: null as string | null, label: 'All exams' }, ...EXAM_FILTERS].map((f) => {
            const active = (f.slug || null) === (filter?.slug || null);
            return (
              <Link
                key={f.slug || 'all'}
                href={viewHref({ exam: f.slug, q, sort })}
                aria-current={active ? 'page' : undefined}
                className={`shrink-0 rounded-full border px-4 py-2 text-sm font-bold transition-colors ${active ? 'border-[#21164D] bg-[#21164D] text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-[#302064] hover:text-[#302064]'}`}
              >
                {f.label}
              </Link>
            );
          })}
        </nav>
      </section>

      {/* Catalogue */}
      <section className="bg-slate-50 py-12 sm:py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {failed ? (
            <div role="alert" className="mx-auto max-w-md rounded-3xl border border-red-200 bg-white p-10 text-center">
              <h2 className="text-xl font-extrabold text-slate-900">Test series could not be loaded</h2>
              <p className="mt-2 text-sm text-slate-600">Please refresh the page in a moment.</p>
            </div>
          ) : results.length === 0 ? (
            <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center shadow-sm">
              <ClipboardList className="mx-auto h-12 w-12 text-amber-500" aria-hidden />
              <h2 className="mt-4 text-xl font-extrabold text-slate-900">
                {q ? `No test series match “${q}”` : filter ? `No ${filter.label} test series published yet` : 'No test series published yet'}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                {q ? 'Try a different search, or clear the filters to see the full catalogue.' : filter ? `${filter.label} test series will appear here once they are published. Meanwhile, explore the other exams or our courses.` : 'Mock test series will appear here once they are published.'}
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                {filtered && <Link href="/test-series" className="rounded-xl border border-slate-300 px-5 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50">Clear filters</Link>}
                <Link href="/courses" className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-extrabold text-slate-950 hover:bg-amber-300">View courses <ArrowRight className="h-4 w-4" aria-hidden /></Link>
              </div>
            </div>
          ) : (
            <>
              {featured.length > 0 && (
                <div className="mb-12">
                  <h2 className="flex items-center gap-2 text-xl font-black text-slate-900"><Sparkles className="h-5 w-5 text-amber-500" aria-hidden />Featured</h2>
                  <ul className="mt-5 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                    {featured.map((t) => <li key={t.id}><TestSeriesCard series={t} /></li>)}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 className="text-xl font-black text-slate-900">{featured.length ? 'All test series' : filter ? `${filter.label} test series` : 'All test series'}</h2>
                <p className="text-sm font-semibold text-slate-500" aria-live="polite">
                  {results.length} {results.length === 1 ? 'series' : 'series'}{q ? ` for “${q}”` : ''}
                  {filtered && <> · <Link href="/test-series" className="text-purple-800 hover:underline">Clear filters</Link></>}
                </p>
              </div>
              <ul className="mt-5 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {rest.map((t) => <li key={t.id}><TestSeriesCard series={t} /></li>)}
              </ul>
              {filter && (
                <p className="mt-8 text-sm text-slate-600">
                  Preparing for {filter.label}? See the <Link href={filter.examPage} className="font-bold text-purple-800 hover:underline">{filter.label} preparation page</Link> for courses, practice resources and FAQs.
                </p>
              )}
            </>
          )}
        </div>
      </section>

      {/* Benefits */}
      <section className="py-14 sm:py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <h2 className="max-w-2xl text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">Why practise with 10Q test series</h2>
          <ul className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {BENEFITS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-purple-50 text-purple-800"><Icon className="h-5 w-5" aria-hidden /></span>
                <h3 className="mt-4 text-base font-extrabold text-slate-900">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* FAQs */}
      <section className="bg-[#f6f3ff] py-14 sm:py-20">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
          <h2 className="text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">Frequently asked questions</h2>
          <div className="mt-6 divide-y divide-purple-100 rounded-2xl border border-purple-100 bg-white">
            {FAQS.map((f) => (
              <details key={f.q} className="group p-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-bold text-slate-900">
                  {f.q}<ChevronRight className="h-4 w-4 shrink-0 text-purple-700 transition-transform group-open:rotate-90" aria-hidden />
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-slate-600">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Related articles (only real matches) */}
      {blogs.length > 0 && (
        <section className="py-14 sm:py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">Preparation articles</h2>
              <Link href="/blog" className="text-sm font-bold text-purple-800 hover:underline">All articles</Link>
            </div>
            <ul className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {blogs.map((b) => <li key={b.id}><BlogCard blog={b} /></li>)}
            </ul>
          </div>
        </section>
      )}

      {/* CTA */}
      <section className="bg-gradient-to-br from-[#2a1d63] to-[#150e30] py-14 text-white on-dark sm:py-16">
        <div className="mx-auto flex max-w-5xl flex-col items-start gap-6 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div>
            <h2 className="text-2xl font-black tracking-tight sm:text-3xl">Want guided preparation as well?</h2>
            <p className="mt-2 text-white/80">Our courses combine lessons, practice and test series for complete exam preparation.</p>
          </div>
          <Link href="/courses" className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-amber-400 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-amber-300">Explore courses <ArrowRight className="h-4 w-4" aria-hidden /></Link>
        </div>
      </section>
    </main>
  );
}
