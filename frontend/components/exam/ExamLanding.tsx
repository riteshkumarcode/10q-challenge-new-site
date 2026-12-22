// Exam landing page (/exam/<slug>). Exactly four parts before the global footer:
//   1. compact hero  2. Our Courses  3. Related Blogs  4. admin-managed Website Content.
// Each listing is hidden when it has nothing real to show; Website Content appears only when an admin
// published it. No exam-pattern numbers, Test Series, benefit cards or promotional banners here.
import Link from 'next/link';
import { ArrowRight, ClipboardList, HelpCircle } from 'lucide-react';
import { BlogCard, CourseCard } from '@/components/site/ProductCards';
import type { ExamLandingProps } from '@/lib/site/exam-page-view';

function SectionHead({ id, title, sub, action }: { id: string; title: string; sub: string; action?: { label: string; href: string } | null }) {
  return (
    <div className="mb-7 flex flex-col gap-3 sm:mb-9 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-2xl">
        <h2 id={id} className="text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">{title}</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 sm:text-base">{sub}</p>
      </div>
      {action && (
        <Link href={action.href} prefetch={false} className="inline-flex shrink-0 items-center gap-1.5 text-sm font-bold text-purple-800 hover:text-purple-950">
          {action.label} <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      )}
    </div>
  );
}

function HeroVisual({ name, year, image, alt }: { name: string; year: string | null; image: string | null; alt: string }) {
  if (image) {
    return (
      <div className="overflow-hidden rounded-2xl border border-white/10 shadow-xl shadow-black/30">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image} alt={alt} className="aspect-[16/10] max-h-[210px] w-full object-cover" fetchPriority="high" />
      </div>
    );
  }
  // Compact branded exam tile (no stock imagery, no claims).
  return (
    <div aria-hidden className="relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#2c1f68] to-[#170f38] px-8 py-6 shadow-xl shadow-black/30">
      <div className="pointer-events-none absolute -right-12 -top-12 h-40 w-40 rounded-full bg-amber-400/15 blur-3xl" />
      <span className="relative rounded-full bg-amber-400 px-3 py-1 text-[11px] font-black uppercase tracking-widest text-slate-950">10Q Challenge</span>
      <p className="relative mt-5 text-5xl font-black tracking-tight text-white">{name}</p>
      <p className="relative mt-1.5 text-sm font-semibold text-purple-200">{year ? `Target ${year} · ` : ''}Preparation programme</p>
    </div>
  );
}

const ctaClass = {
  primary: 'inline-flex items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 py-3 text-sm font-black text-slate-950 shadow-lg shadow-amber-500/20 transition hover:bg-amber-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300',
  secondary: 'inline-flex items-center justify-center gap-2 rounded-xl border border-white/25 bg-white/5 px-5 py-3 text-sm font-bold text-white transition hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300',
};

export default function ExamLanding(p: ExamLandingProps) {
  const { exam, hero } = p;
  return (
    <main className="bg-white text-slate-900">
      {/* 1. Compact hero */}
      <section aria-labelledby="exam-hero-title" className="relative overflow-hidden bg-gradient-to-b from-[#21174d] to-[#170f38] pb-9 pt-[6.25rem] text-white on-dark sm:pb-10 lg:pb-11 lg:pt-[7rem]">
        <div className="pointer-events-none absolute right-0 top-0 h-80 w-80 rounded-full bg-amber-500/10 blur-3xl" />
        <div className="relative mx-auto grid max-w-7xl grid-cols-1 gap-8 px-4 sm:px-6 lg:grid-cols-[1.25fr_0.75fr] lg:items-center lg:gap-14 lg:px-8">
          <div className="min-w-0">
            <nav aria-label="Breadcrumb" className="mb-3 text-xs text-purple-200/80">
              <ol className="flex flex-wrap items-center gap-x-2">
                <li><Link href="/" className="font-medium hover:text-amber-400">Home</Link></li>
                <li aria-hidden>/</li>
                <li><Link href="/exams" className="font-medium hover:text-amber-400">Exams</Link></li>
                <li aria-hidden>/</li>
                <li aria-current="page" className="font-bold text-amber-400">{exam.name}</li>
              </ol>
            </nav>
            <p className="inline-flex items-center rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-0.5 text-[11px] font-black uppercase tracking-widest text-amber-300">
              {exam.name} preparation
            </p>
            <h1 id="exam-hero-title" className="mt-3 text-3xl font-black leading-tight tracking-tight text-white sm:text-4xl lg:text-[2.6rem]">{hero.title}</h1>
            <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-purple-200 sm:text-base">{hero.description}</p>
            <div className="mt-5 flex flex-col gap-3 sm:flex-row">
              <Link href={hero.primaryCta.href} prefetch={false} className={ctaClass.primary}>{hero.primaryCta.label} <ArrowRight className="h-4 w-4" aria-hidden /></Link>
              <Link href={hero.secondaryCta.href} prefetch={false} className={ctaClass.secondary}><ClipboardList className="h-4 w-4" aria-hidden />{hero.secondaryCta.label}</Link>
            </div>
          </div>
          <div className="hidden lg:block">
            <HeroVisual name={exam.name} year={hero.targetYear} image={hero.image} alt={hero.imageAlt} />
          </div>
        </div>
      </section>

      {/* 2. Our Courses */}
      {p.courses.length > 0 && (
        <section id="exam-courses" aria-labelledby="exam-courses-title" className="scroll-mt-28 bg-white py-12 sm:py-16">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <SectionHead
              id="exam-courses-title"
              title="Our Courses"
              sub="Explore structured courses designed to help you prepare for your target examination."
              action={p.coursesMore ? { label: 'View All Courses', href: '/courses' } : null}
            />
            <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {p.courses.map((c) => <li key={c.id} className="min-w-0"><CourseCard course={c} /></li>)}
            </ul>
          </div>
        </section>
      )}

      {/* 3. Related Blogs */}
      {p.blogs.length > 0 && (
        <section id="exam-blogs" aria-labelledby="exam-blogs-title" className="scroll-mt-28 border-t border-slate-200/70 bg-[#f7f5fc] py-12 sm:py-16">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <SectionHead
              id="exam-blogs-title"
              title="Related Blogs"
              sub="Explore useful preparation guides, strategies and exam-related articles."
              action={p.blogsMore ? { label: 'View All Blogs', href: '/blog' } : null}
            />
            <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {p.blogs.map((b) => <li key={b.id} className="min-w-0"><BlogCard blog={b} /></li>)}
            </ul>
          </div>
        </section>
      )}

      {/* 4. Admin-managed Website Content (published only) */}
      {p.content.length > 0 && (
        <section id="exam-content" aria-label={`${exam.name} preparation information`} className="border-t border-slate-200/70 bg-white py-12 sm:py-16">
          <div className="mx-auto max-w-4xl space-y-12 px-4 sm:px-6 lg:px-8">
            {p.content.map((b) => {
              const hid = `exam-${b.key.replace(/[^a-z0-9]/gi, '-')}-title`;
              if (b.kind === 'faqs') {
                return (
                  <div key={b.key} aria-labelledby={hid}>
                    <h2 id={hid} className="mb-5 text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">Frequently asked questions</h2>
                    <div className="space-y-3">
                      {b.faqs.map((f) => (
                        <details key={f.question} className="group rounded-2xl border border-slate-200 bg-white p-5 shadow-sm open:shadow-md">
                          <summary className="flex cursor-pointer list-none items-start justify-between gap-4 font-bold text-slate-900 [&::-webkit-details-marker]:hidden">
                            <span className="flex gap-3"><HelpCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-purple-700" aria-hidden />{f.question}</span>
                            <span aria-hidden className="text-xl leading-none text-amber-600 transition-transform group-open:rotate-45">+</span>
                          </summary>
                          <p className="mt-3 whitespace-pre-line pl-7.5 text-sm leading-relaxed text-slate-600">{f.answer}</p>
                        </details>
                      ))}
                    </div>
                  </div>
                );
              }
              return (
                <div key={b.key} aria-labelledby={b.title ? hid : undefined}>
                  {b.title && <h2 id={hid} className="mb-5 text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">{b.title}</h2>}
                  {b.html && <div className="rich-prose" dangerouslySetInnerHTML={{ __html: b.html }} />}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}
