// Exam landing page (/exam/<slug>): hero, introduction, preparation benefits, courses, chapter-wise
// practice & resources, Test Series, exam-specific video testimonials, related blogs, FAQs, final CTA.
// Section order / visibility comes from Exam Master > Website Content. No exam-pattern numbers are
// shown here (the CBT configuration stays in the Test Series exam patterns).
import Link from 'next/link';
import {
  ArrowRight, BarChart3, BookOpen, CalendarDays, CheckCircle2, ClipboardList, ExternalLink, FileCheck2,
  GraduationCap, HelpCircle, MessageCircleQuestion, PlayCircle, RefreshCcw, ShieldCheck, Target, Trophy, Users,
} from 'lucide-react';
import StudentVideoTestimonials from '@/components/home/StudentVideoTestimonials';
import { BlogCard, CourseCard, TestSeriesCard } from '@/components/site/ProductCards';
import type { ExamLandingProps } from '@/lib/site/exam-page-view';

const ICONS: Record<string, any> = {
  target: Target, book: BookOpen, test: ClipboardList, chart: BarChart3, solution: FileCheck2, refresh: RefreshCcw,
  video: PlayCircle, doubt: MessageCircleQuestion, mentor: Users, calendar: CalendarDays, trophy: Trophy, shield: ShieldCheck,
};

function SectionHead({ id, eyebrow, title, sub, action }: { id: string; eyebrow: string; title: string; sub?: string; action?: { label: string; href: string } }) {
  return (
    <div className="mb-8 flex flex-col gap-4 sm:mb-10 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-2xl">
        <p className="mb-2 text-xs font-black uppercase tracking-[0.16em] text-amber-600">{eyebrow}</p>
        <h2 id={id} className="text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">{title}</h2>
        {sub && <p className="mt-2 text-sm leading-relaxed text-slate-600 sm:text-base">{sub}</p>}
      </div>
      {action && (
        <Link href={action.href} prefetch={false} className="inline-flex shrink-0 items-center gap-1.5 text-sm font-bold text-purple-800 hover:text-purple-950">
          {action.label} <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      )}
    </div>
  );
}

const Wrap = ({ children, tone = 'white', id, labelledBy }: { children: React.ReactNode; tone?: 'white' | 'soft'; id?: string; labelledBy: string }) => (
  <section id={id} aria-labelledby={labelledBy} className={`scroll-mt-28 border-t border-slate-200/70 py-14 sm:py-20 ${tone === 'soft' ? 'bg-[#f7f5fc]' : 'bg-white'}`}>
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">{children}</div>
  </section>
);

function HeroVisual({ name, year, image, alt }: { name: string; year: string | null; image: string | null; alt: string }) {
  if (image) {
    return (
      <div className="relative overflow-hidden rounded-3xl border border-white/10 shadow-2xl shadow-black/30">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image} alt={alt} className="aspect-[4/3] w-full object-cover" fetchPriority="high" />
      </div>
    );
  }
  // Branded exam panel (no stock imagery, no claims).
  const items = [
    { icon: BookOpen, label: 'Chapter-wise practice' },
    { icon: ClipboardList, label: 'Full-length mock tests' },
    { icon: BarChart3, label: 'Performance analysis' },
  ];
  return (
    <div aria-hidden className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-[#2c1f68] via-[#241858] to-[#160f36] p-7 shadow-2xl shadow-black/30 sm:p-9">
      <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-amber-400/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-20 -left-10 h-56 w-56 rounded-full bg-purple-400/20 blur-3xl" />
      <div className="relative flex items-center justify-between">
        <span className="rounded-full bg-amber-400 px-3 py-1 text-[11px] font-black uppercase tracking-widest text-slate-950">10Q Challenge</span>
        {year && <span className="text-sm font-bold text-purple-200">Target {year}</span>}
      </div>
      <p className="relative mt-10 text-5xl font-black tracking-tight text-white sm:text-6xl">{name}</p>
      <p className="relative mt-2 text-sm font-semibold text-purple-200">Preparation programme</p>
      <ul className="relative mt-8 grid gap-3">
        {items.map(({ icon: Icon, label }) => (
          <li key={label} className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3 text-sm font-bold text-white">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-400/15"><Icon className="h-4.5 w-4.5 text-amber-300" /></span>
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}

const ctaClass = {
  primary: 'inline-flex items-center justify-center gap-2 rounded-2xl bg-amber-400 px-6 py-3.5 text-sm font-black text-slate-950 shadow-lg shadow-amber-500/20 transition hover:bg-amber-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300',
  secondary: 'inline-flex items-center justify-center gap-2 rounded-2xl border border-white/25 bg-white/5 px-6 py-3.5 text-sm font-bold text-white transition hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300',
};

export default function ExamLanding(p: ExamLandingProps) {
  const { exam, hero } = p;
  const filterHref = `/test-series?exam=${encodeURIComponent(exam.slug === 'jee' ? 'jee-main' : exam.slug)}`;

  const render = (key: string, i: number) => {
    const tone: 'white' | 'soft' = i % 2 === 0 ? 'white' : 'soft';
    switch (key) {
      case 'intro':
        if (!p.introHtml) return null;
        return (
          <Wrap key={key} tone={tone} labelledBy="exam-intro-title">
            <div className="grid grid-cols-1 gap-10 lg:grid-cols-[1.4fr_1fr] lg:items-start">
              <div>
                <p className="mb-2 text-xs font-black uppercase tracking-[0.16em] text-amber-600">About the exam</p>
                <h2 id="exam-intro-title" className="text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">Introduction to {exam.name}</h2>
                <div className="rich-prose mt-5" dangerouslySetInnerHTML={{ __html: p.introHtml }} />
              </div>
              {p.official && (
                <aside className="rounded-2xl border border-purple-100 bg-[#f7f5fc] p-6">
                  <p className="flex items-center gap-2 text-sm font-extrabold text-slate-900"><ShieldCheck className="h-4.5 w-4.5 text-purple-700" aria-hidden />Official information</p>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">Always confirm dates, eligibility and the latest exam details on the official website.</p>
                  <a href={p.official.href} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-purple-800 hover:text-purple-950">
                    {p.official.label} <ExternalLink className="h-4 w-4" aria-hidden />
                  </a>
                </aside>
              )}
            </div>
          </Wrap>
        );
      case 'benefits':
        if (!p.benefits.length) return null;
        return (
          <Wrap key={key} tone={tone} labelledBy="exam-benefits-title">
            <SectionHead id="exam-benefits-title" eyebrow="Why prepare with 10Q" title={`How we help you prepare for ${exam.name}`} />
            <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {p.benefits.map((b) => {
                const Icon = ICONS[b.icon] || CheckCircle2;
                return (
                  <li key={b.id} className="group rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition hover:-translate-y-0.5 hover:border-purple-200 hover:shadow-md">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#2c1f68] to-[#21164d] text-amber-300 shadow-sm"><Icon className="h-5.5 w-5.5" aria-hidden /></span>
                    <h3 className="mt-5 text-base font-extrabold text-slate-900">{b.title}</h3>
                    {b.text && <p className="mt-2 text-sm leading-relaxed text-slate-600">{b.text}</p>}
                  </li>
                );
              })}
            </ul>
          </Wrap>
        );
      case 'courses':
        return (
          <Wrap key={key} tone={tone} id="exam-courses" labelledBy="exam-courses-title">
            <SectionHead id="exam-courses-title" eyebrow="Preparation options" title={`${exam.name} courses`} sub="Structured programmes with video lessons, practice and doubt support." action={{ label: 'All courses', href: '/courses' }} />
            {p.courses.length ? (
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">{p.courses.map((c) => <CourseCard key={c.id} course={c} />)}</div>
            ) : (
              <div className="mx-auto max-w-md rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
                <GraduationCap className="mx-auto h-9 w-9 text-amber-500" aria-hidden />
                <p className="mt-3 text-base font-extrabold text-slate-900">New {exam.name} batches are on their way</p>
                <p className="mt-1 text-sm text-slate-500">Published courses will appear here.</p>
                <Link href="/courses" prefetch={false} className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-purple-800">Browse all courses <ArrowRight className="h-4 w-4" aria-hidden /></Link>
              </div>
            )}
          </Wrap>
        );
      case 'resources': {
        const blocks = p.resources;
        return (
          <Wrap key={key} tone={tone} labelledBy="exam-resources-title">
            <SectionHead id="exam-resources-title" eyebrow="Practice & learning resources" title="Chapter-wise practice and learning resources" />
            {blocks.length ? (
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {blocks.map((r) => (
                  <article key={r.id} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                    {r.title && <h3 className="text-base font-extrabold text-slate-900">{r.title}</h3>}
                    {r.bodyHtml && <div className="rich-prose mt-3 text-sm" dangerouslySetInnerHTML={{ __html: r.bodyHtml }} />}
                  </article>
                ))}
              </div>
            ) : (
              <ul className="grid grid-cols-1 gap-5 md:grid-cols-3">
                {[
                  { icon: ClipboardList, title: 'Chapter-wise & full-length tests', text: `Practise ${exam.name} questions in the 10Q computer-based test interface.`, href: filterHref, label: 'View Test Series' },
                  { icon: PlayCircle, title: 'Video lessons & study material', text: 'Learn concepts chapter by chapter inside your enrolled course.', href: '#exam-courses', label: 'See courses' },
                  { icon: BookOpen, title: 'Preparation guides', text: 'Strategy articles and revision guidance from the 10Q blog.', href: '/blog', label: 'Read the blog' },
                ].map(({ icon: Icon, title, text, href, label }) => (
                  <li key={title} className="flex flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                    <Icon className="h-6 w-6 text-purple-700" aria-hidden />
                    <h3 className="mt-4 text-base font-extrabold text-slate-900">{title}</h3>
                    <p className="mt-2 flex-1 text-sm leading-relaxed text-slate-600">{text}</p>
                    <Link href={href} prefetch={false} className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-purple-800 hover:text-purple-950">{label} <ArrowRight className="h-4 w-4" aria-hidden /></Link>
                  </li>
                ))}
              </ul>
            )}
          </Wrap>
        );
      }
      case 'testSeries':
        if (!p.testSeries.length) return null;
        return (
          <Wrap key={key} tone={tone} id="exam-test-series" labelledBy="exam-tests-title">
            <SectionHead id="exam-tests-title" eyebrow="Mock tests" title={`${exam.name} Test Series`} sub="Exam-style computer-based tests with instant results and detailed solutions." action={{ label: 'All Test Series', href: filterHref }} />
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">{p.testSeries.map((t) => <TestSeriesCard key={t.id} series={t} />)}</div>
          </Wrap>
        );
      case 'testimonials':
        if (!p.testimonials.length) return null;
        return (
          <div key={key} className="exam-testimonials">
            <StudentVideoTestimonials items={p.testimonials} eyebrow={`${exam.name} students`} heading="Hear it from our students." sub={`Preparation journeys shared by students who prepared for ${exam.name} with 10Q Challenge.`} />
          </div>
        );
      case 'blogs':
        if (!p.blogs.length) return null;
        return (
          <Wrap key={key} tone={tone} labelledBy="exam-blogs-title">
            <SectionHead id="exam-blogs-title" eyebrow="From the blog" title={`${exam.name} preparation articles`} action={{ label: 'All articles', href: '/blog' }} />
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">{p.blogs.map((b) => <BlogCard key={b.id} blog={b} />)}</div>
          </Wrap>
        );
      case 'faqs':
        if (!p.faqs.length) return null;
        return (
          <Wrap key={key} tone={tone} labelledBy="exam-faqs-title">
            <div className="mx-auto max-w-3xl">
              <SectionHead id="exam-faqs-title" eyebrow="FAQs" title={`${exam.name} preparation FAQs`} />
              <div className="space-y-3">
                {p.faqs.map((f) => (
                  <details key={f.question} className="group rounded-2xl border border-slate-200 bg-white p-5 shadow-sm open:shadow-md">
                    <summary className="flex cursor-pointer list-none items-start justify-between gap-4 font-bold text-slate-900 [&::-webkit-details-marker]:hidden">
                      <span className="flex gap-3"><HelpCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-purple-700" aria-hidden />{f.question}</span>
                      <span aria-hidden className="text-xl leading-none text-amber-600 transition-transform group-open:rotate-45">+</span>
                    </summary>
                    <p className="mt-3 pl-7.5 text-sm leading-relaxed text-slate-600 whitespace-pre-line">{f.answer}</p>
                  </details>
                ))}
              </div>
            </div>
          </Wrap>
        );
      case 'cta': {
        const c = p.cta;
        return (
          <section key={key} aria-labelledby="exam-cta-title" className="bg-white px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
            <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-gradient-to-br from-[#2c1f68] via-[#21164d] to-[#150e30] px-6 py-12 text-center text-white on-dark sm:px-12 sm:py-16">
              <div className="pointer-events-none absolute -right-20 -top-20 h-64 w-64 rounded-full bg-amber-400/15 blur-3xl" />
              <h2 id="exam-cta-title" className="relative text-2xl font-black tracking-tight text-white sm:text-4xl">{c.headline || `Start your ${exam.name} preparation today`}</h2>
              <p className="relative mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-purple-200 sm:text-base">{c.text || 'Choose a course or begin with exam-style mock tests. Your progress is saved in your 10Q account.'}</p>
              <div className="relative mt-8 flex flex-col justify-center gap-3 sm:flex-row">
                {c.label && c.href ? (
                  <Link href={c.href} prefetch={false} className={ctaClass.primary}>{c.label} <ArrowRight className="h-4 w-4" aria-hidden /></Link>
                ) : (
                  <>
                    <Link href="#exam-courses" className={ctaClass.primary}>Explore Courses <ArrowRight className="h-4 w-4" aria-hidden /></Link>
                    <Link href={filterHref} prefetch={false} className={ctaClass.secondary}>Explore Test Series</Link>
                  </>
                )}
              </div>
            </div>
          </section>
        );
      }
      default:
        if (key.startsWith('custom:')) {
          const s = p.sections.find((x) => x.key === key);
          if (!s) return null;
          const hid = `exam-${key.replace(/[^a-z0-9]/gi, '-')}-title`;
          return (
            <Wrap key={key} tone={tone} labelledBy={hid}>
              <div className="mx-auto max-w-4xl">
                {s.title && <h2 id={hid} className="text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">{s.title}</h2>}
                {s.bodyHtml && <div className="rich-prose mt-5" dangerouslySetInnerHTML={{ __html: s.bodyHtml }} />}
              </div>
            </Wrap>
          );
        }
        return null;
    }
  };

  let visibleIndex = 0;
  return (
    <main className="min-h-screen bg-white text-slate-900">
      <section aria-labelledby="exam-hero-title" className="relative overflow-hidden bg-gradient-to-b from-[#21174d] via-[#1c1340] to-[#150e30] pb-16 pt-32 text-white on-dark sm:pb-20 lg:pt-36">
        <div className="pointer-events-none absolute right-0 top-0 h-[28rem] w-[28rem] rounded-full bg-amber-500/10 blur-3xl" />
        <div className="relative mx-auto grid max-w-7xl gap-12 px-4 sm:px-6 lg:grid-cols-[1.1fr_0.9fr] lg:items-center lg:gap-16 lg:px-8">
          <div>
            <nav aria-label="Breadcrumb" className="mb-6 text-xs text-purple-200/80">
              <ol className="flex flex-wrap items-center gap-x-2">
                <li><Link href="/" className="font-medium hover:text-amber-400">Home</Link></li>
                <li aria-hidden>/</li>
                <li><Link href="/exams" className="font-medium hover:text-amber-400">Exams</Link></li>
                <li aria-hidden>/</li>
                <li aria-current="page" className="font-bold text-amber-400">{exam.name}</li>
              </ol>
            </nav>
            <p className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/10 px-3.5 py-1 text-xs font-black uppercase tracking-widest text-amber-300">
              {exam.name} preparation{hero.targetYear ? ` · ${hero.targetYear}` : ''}
            </p>
            <h1 id="exam-hero-title" className="mt-5 text-4xl font-black leading-[1.08] tracking-tight text-white sm:text-5xl lg:text-[3.4rem]">{hero.title}</h1>
            {hero.description && <p className="mt-5 max-w-xl text-base leading-relaxed text-purple-200 sm:text-lg">{hero.description}</p>}
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link href={hero.primaryCta.href} prefetch={false} className={ctaClass.primary}>{hero.primaryCta.label} <ArrowRight className="h-4 w-4" aria-hidden /></Link>
              <Link href={hero.secondaryCta.href} prefetch={false} className={ctaClass.secondary}><ClipboardList className="h-4 w-4" aria-hidden />{hero.secondaryCta.label}</Link>
            </div>
          </div>
          <HeroVisual name={exam.name} year={hero.targetYear} image={hero.image} alt={hero.imageAlt} />
        </div>
      </section>
      {p.sections.map((s) => {
        const node = render(s.key, visibleIndex);
        if (node) visibleIndex++;
        return node;
      })}
    </main>
  );
}
