// Public mentorship views (Server Components). All text comes from the admin-managed stores.
import Link from 'next/link';
import { ArrowRight, CalendarDays, CheckCircle2, ChevronRight, Clock, GraduationCap, Layers, MonitorSmartphone, Sparkles, Target, Users } from 'lucide-react';
import { formatINR } from '@/lib/site/format';
import type { PublicProgram, MentorshipPageDoc } from '@/lib/mentorship/public';
import type { PublicVideoTestimonial } from '@/lib/site/homepage-content';
import StudentVideoTestimonials from '@/components/home/StudentVideoTestimonials';
import EnrollButton from './EnrollButton';

const FORMAT: Record<string, string> = { ONLINE: 'Online', OFFLINE: 'In person', HYBRID: 'Online + in person' };
const ENROL: Record<string, { label: string; cls: string }> = {
  OPEN: { label: 'Enrolment open', cls: 'bg-emerald-500 text-white' },
  WAITLIST: { label: 'Waitlist', cls: 'bg-sky-500 text-white' },
  CLOSED: { label: 'Enrolment closed', cls: 'bg-slate-600 text-white' },
  COMING_SOON: { label: 'Coming soon', cls: 'bg-amber-400 text-slate-950' },
};

function Price({ p, large = false }: { p: PublicProgram; large?: boolean }) {
  return (
    <div>
      <p className={`${large ? 'text-3xl' : 'text-xl'} font-black text-slate-900`}>{p.fee > 0 ? formatINR(p.fee) : 'Free'}</p>
      {p.originalFee && p.originalFee > p.fee && <p className="text-xs text-slate-400 line-through">{formatINR(p.originalFee)}</p>}
    </div>
  );
}

function Breadcrumb({ items }: { items: Array<{ name: string; href?: string }> }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-white/70">
        {items.map((b, i) => (
          <li key={b.name} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
            {b.href ? <Link href={b.href} className="hover:text-amber-300">{b.name}</Link> : <span aria-current="page" className="text-white">{b.name}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Faqs({ items }: { items: Array<{ id: string; question: string; answer: string }> }) {
  return (
    <div className="divide-y divide-purple-100 rounded-2xl border border-purple-100 bg-white">
      {items.map((f) => (
        <details key={f.id} className="group p-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-bold text-slate-900">
            {f.question}<ChevronRight className="h-4 w-4 shrink-0 text-purple-700 transition-transform group-open:rotate-90" aria-hidden />
          </summary>
          <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-slate-600">{f.answer}</p>
        </details>
      ))}
    </div>
  );
}

export function ProgramCard({ p, exams }: { p: PublicProgram; exams: Map<string, string> }) {
  const enrol = ENROL[p.enrollmentStatus] || ENROL.COMING_SOON;
  const examLabel = p.examSlugs.map((s) => exams.get(s) || s.toUpperCase()).join(' · ');
  return (
    <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg">
      <Link href={p.path} prefetch={false} tabIndex={-1} aria-hidden className="relative block aspect-[16/9] overflow-hidden bg-slate-100">
        {p.thumbnail || p.banner ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.thumbnail || p.banner} alt="" loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]" />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#2a1d63] via-[#21164d] to-[#150e30] text-white on-dark"><Users className="h-8 w-8 text-amber-400" aria-hidden /><span className="px-4 text-center text-sm font-extrabold">{p.name}</span></div>
        )}
        <span className={`absolute left-3 top-3 rounded-md px-2 py-0.5 text-[11px] font-black uppercase tracking-wide ${enrol.cls}`}>{enrol.label}</span>
        {p.featured && <span className="absolute right-3 top-3 rounded-md bg-white/90 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-purple-800">Featured</span>}
      </Link>
      <div className="flex flex-1 flex-col gap-3 p-5">
        {examLabel && <p className="text-xs font-black uppercase tracking-wider text-purple-700">{examLabel}</p>}
        <h3 className="text-lg font-extrabold leading-snug text-slate-900"><Link href={p.path} prefetch={false} className="hover:text-purple-800">{p.name}</Link></h3>
        {p.shortDescription && <p className="line-clamp-3 text-sm leading-relaxed text-slate-600">{p.shortDescription}</p>}
        <ul className="flex flex-wrap gap-2 text-xs font-semibold text-slate-600">
          {p.duration && <li className="inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2.5 py-1"><Clock className="h-3.5 w-3.5 text-purple-700" aria-hidden />{p.duration}</li>}
          <li className="inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2.5 py-1"><MonitorSmartphone className="h-3.5 w-3.5 text-purple-700" aria-hidden />{FORMAT[p.format]}</li>
          {p.studentLevel && <li className="inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2.5 py-1"><GraduationCap className="h-3.5 w-3.5 text-purple-700" aria-hidden />{p.studentLevel}</li>}
          {p.seatsLeft !== null && p.enrollmentStatus === 'OPEN' && <li className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-amber-800"><Users className="h-3.5 w-3.5" aria-hidden />{p.seatsLeft > 0 ? `${p.seatsLeft} seats left` : 'Full'}</li>}
        </ul>
        {p.mentor.name && <p className="text-xs text-slate-500">Mentor: <span className="font-bold text-slate-700">{p.mentor.name}</span>{p.mentor.title ? `, ${p.mentor.title}` : ''}</p>}
        <div className="mt-auto flex items-end justify-between gap-3 border-t border-slate-100 pt-4">
          <Price p={p} />
          <Link href={p.path} prefetch={false} aria-label={`View program: ${p.name}`} className="inline-flex items-center gap-1.5 rounded-xl bg-[#21164d] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#302064]">View program <ArrowRight className="h-4 w-4" aria-hidden /></Link>
        </div>
      </div>
    </article>
  );
}

type Filters = { exam: string; level: string; format: string };

export function MentorshipListing({ page, programs, all, exams, filters, testimonials }: { page: MentorshipPageDoc; programs: PublicProgram[]; all: PublicProgram[]; exams: Map<string, string>; filters: Filters; testimonials: PublicVideoTestimonial[] }) {
  const examOptions = Array.from(new Set(all.flatMap((p) => p.examSlugs))).map((s) => ({ slug: s, name: exams.get(s) || s.toUpperCase() }));
  const levels = Array.from(new Set(all.map((p) => p.studentLevel).filter(Boolean)));
  const formats = Array.from(new Set(all.map((p) => p.format)));
  const mentors = Array.from(new Map(all.filter((p) => p.mentor.name).map((p) => [p.mentor.name, p.mentor])).values());
  const filtered = Boolean(filters.exam || filters.level || filters.format);
  return (
    <main className="min-h-screen bg-white pt-20 text-slate-900">
      <section className="relative overflow-hidden bg-gradient-to-br from-[#2a1d63] via-[#21164d] to-[#150e30] text-white on-dark">
        <div className="relative mx-auto grid max-w-7xl items-center gap-10 px-4 py-14 sm:px-6 sm:py-20 lg:grid-cols-[1.2fr_1fr] lg:px-8">
          <div>
            <Breadcrumb items={[{ name: 'Home', href: '/' }, { name: 'Mentorship' }]} />
            {page.hero.eyebrow && <span className="mt-6 inline-flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-amber-400/10 px-3 py-1 text-xs font-extrabold uppercase tracking-widest text-amber-300"><Sparkles className="h-3.5 w-3.5" aria-hidden />{page.hero.eyebrow}</span>}
            <h1 className="mt-4 text-3xl font-black leading-tight tracking-tight sm:text-5xl">{page.hero.headline}</h1>
            {page.hero.description && <p className="mt-4 max-w-2xl text-base leading-relaxed text-white/80 sm:text-lg">{page.hero.description}</p>}
            <a href="#programs" className="mt-8 inline-flex items-center gap-2 rounded-xl bg-amber-400 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-amber-300">Explore programs <ArrowRight className="h-4 w-4" aria-hidden /></a>
          </div>
          {page.hero.image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={page.hero.image} alt={page.hero.imageAlt || ''} className="w-full rounded-3xl object-cover shadow-2xl" />
          )}
        </div>
      </section>

      {page.introHtml && (
        <section className="py-12 sm:py-16"><div className="rich-prose mx-auto max-w-3xl px-4 sm:px-6" dangerouslySetInnerHTML={{ __html: page.introHtml }} /></section>
      )}

      <section id="programs" className="scroll-mt-24 bg-slate-50 py-12 sm:py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <h2 className="text-2xl font-black tracking-tight sm:text-3xl">Mentorship programs</h2>
            {(examOptions.length > 1 || levels.length > 1 || formats.length > 1) && (
              <form action="/mentorship" method="get" className="flex flex-wrap items-center gap-2" aria-label="Filter programs">
                {examOptions.length > 1 && (
                  <select name="exam" defaultValue={filters.exam} aria-label="Exam" className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold">
                    <option value="">All exams</option>{examOptions.map((e) => <option key={e.slug} value={e.slug}>{e.name}</option>)}
                  </select>
                )}
                {levels.length > 1 && (
                  <select name="level" defaultValue={filters.level} aria-label="Student level" className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold">
                    <option value="">All levels</option>{levels.map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                )}
                {formats.length > 1 && (
                  <select name="format" defaultValue={filters.format} aria-label="Format" className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold">
                    <option value="">Any format</option>{formats.map((f) => <option key={f} value={f}>{FORMAT[f]}</option>)}
                  </select>
                )}
                <button type="submit" className="h-10 rounded-xl bg-[#21164d] px-4 text-sm font-bold text-white hover:bg-[#302064]">Apply</button>
                {filtered && <Link href="/mentorship#programs" className="text-sm font-bold text-purple-800 hover:underline">Clear</Link>}
              </form>
            )}
          </div>
          {programs.length === 0 ? (
            <div className="mx-auto mt-8 max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-lg font-extrabold">No programs match these filters</p>
              <Link href="/mentorship#programs" className="mt-4 inline-block font-bold text-purple-800 hover:underline">Show all programs</Link>
            </div>
          ) : (
            <ul className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">{programs.map((p) => <li key={p.id}><ProgramCard p={p} exams={exams} /></li>)}</ul>
          )}
        </div>
      </section>

      {page.benefits.length > 0 && (
        <section className="py-14 sm:py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2 className="text-2xl font-black tracking-tight sm:text-3xl">Why mentorship helps</h2>
            <ul className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {page.benefits.map((b) => (
                <li key={b.id} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-purple-50 text-purple-800"><Target className="h-5 w-5" aria-hidden /></span>
                  <h3 className="mt-4 text-base font-extrabold">{b.title}</h3>
                  {b.text && <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-600">{b.text}</p>}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {mentors.length > 0 && (
        <section className="bg-[#f6f3ff] py-14 sm:py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2 className="text-2xl font-black tracking-tight sm:text-3xl">Meet the mentors</h2>
            <ul className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {mentors.map((m) => (
                <li key={m.name} className="flex gap-4 rounded-2xl bg-white p-5 shadow-sm">
                  {m.photo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img loading="lazy" decoding="async" src={m.photo} alt={m.name} className="h-16 w-16 shrink-0 rounded-full object-cover" />
                  ) : <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-[#21164d] text-xl font-black text-amber-400" aria-hidden>{m.name.slice(0, 1)}</span>}
                  <div>
                    <p className="font-extrabold">{m.name}</p>
                    {m.title && <p className="text-sm text-slate-600">{m.title}</p>}
                    {m.credentials && <p className="mt-1 whitespace-pre-line text-xs text-slate-500">{m.credentials}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {testimonials.length > 0 && <StudentVideoTestimonials items={testimonials} eyebrow="Mentorship" heading="Hear it from our students." sub="Experiences shared by students of 10Q Challenge." />}

      {page.faqs.length > 0 && (
        <section className="py-14 sm:py-20">
          <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8"><h2 className="mb-6 text-2xl font-black tracking-tight sm:text-3xl">Frequently asked questions</h2><Faqs items={page.faqs} /></div>
        </section>
      )}

      {(page.cta.headline || page.cta.label) && (
        <section className="bg-gradient-to-br from-[#2a1d63] to-[#150e30] py-14 text-white on-dark">
          <div className="mx-auto flex max-w-5xl flex-col items-start gap-6 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
            <div>{page.cta.headline && <h2 className="text-2xl font-black sm:text-3xl">{page.cta.headline}</h2>}{page.cta.text && <p className="mt-2 text-white/80">{page.cta.text}</p>}</div>
            {page.cta.label && page.cta.href && <Link href={page.cta.href} className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-amber-400 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-amber-300">{page.cta.label} <ArrowRight className="h-4 w-4" aria-hidden /></Link>}
          </div>
        </section>
      )}
    </main>
  );
}

export function ProgramDetail({ p, exams, testimonials }: { p: PublicProgram; exams: Map<string, string>; testimonials: PublicVideoTestimonial[] }) {
  const enrol = ENROL[p.enrollmentStatus] || ENROL.COMING_SOON;
  const examLabel = p.examSlugs.map((s) => exams.get(s) || s.toUpperCase()).join(', ');
  const facts = [
    p.duration && { icon: Clock, label: 'Duration', value: p.duration },
    p.sessionCount && { icon: Layers, label: 'Sessions', value: `${p.sessionCount}${p.sessionLengthMinutes ? ` × ${p.sessionLengthMinutes} min` : ''}` },
    p.sessionFrequency && { icon: CalendarDays, label: 'Frequency', value: p.sessionFrequency },
    { icon: MonitorSmartphone, label: 'Format', value: FORMAT[p.format] },
    p.studentLevel && { icon: GraduationCap, label: 'For', value: p.studentLevel },
    p.startDate && { icon: CalendarDays, label: 'Starts', value: new Date(p.startDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) },
    p.seatsLeft !== null && p.enrollmentStatus === 'OPEN' && { icon: Users, label: 'Seats', value: p.seatsLeft > 0 ? `${p.seatsLeft} left` : 'Full' },
  ].filter(Boolean) as Array<{ icon: any; label: string; value: string }>;
  return (
    <main className="min-h-screen bg-white pt-20 text-slate-900">
      <section className="relative overflow-hidden bg-gradient-to-br from-[#2a1d63] via-[#21164d] to-[#150e30] text-white on-dark">
        {p.banner && (
          // eslint-disable-next-line @next/next/no-img-element
          <img loading="lazy" decoding="async" src={p.banner} alt="" className="absolute inset-0 h-full w-full object-cover opacity-20" />
        )}
        <div className="relative mx-auto max-w-7xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
          <Breadcrumb items={[{ name: 'Home', href: '/' }, { name: 'Mentorship', href: '/mentorship' }, { name: p.name }]} />
          <div className="mt-6 flex flex-wrap gap-2">
            <span className={`rounded-md px-2.5 py-1 text-xs font-black uppercase tracking-wide ${enrol.cls}`}>{enrol.label}</span>
            {examLabel && <span className="rounded-md bg-white/10 px-2.5 py-1 text-xs font-bold">{examLabel}</span>}
          </div>
          <h1 className="mt-4 max-w-3xl text-3xl font-black leading-tight tracking-tight sm:text-5xl">{p.name}</h1>
          {p.shortDescription && <p className="mt-4 max-w-2xl text-base leading-relaxed text-white/80 sm:text-lg">{p.shortDescription}</p>}
        </div>
      </section>

      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:px-8">
        <div className="min-w-0 space-y-12">
          {facts.length > 0 && (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {facts.map(({ icon: Icon, label, value }) => (
                <li key={label} className="flex items-center gap-3 rounded-2xl border border-slate-200 p-4"><Icon className="h-5 w-5 shrink-0 text-purple-700" aria-hidden /><span><span className="block text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</span><span className="text-sm font-bold">{value}</span></span></li>
              ))}
            </ul>
          )}
          {p.descriptionHtml && <section><h2 className="mb-4 text-2xl font-black">Overview</h2><div className="rich-prose" dangerouslySetInnerHTML={{ __html: p.descriptionHtml }} /></section>}
          {p.whoShouldJoin.length > 0 && (
            <section><h2 className="mb-4 text-2xl font-black">Who should join</h2>
              <ul className="space-y-2">{p.whoShouldJoin.map((w) => <li key={w} className="flex gap-2 text-slate-700"><CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden />{w}</li>)}</ul>
            </section>
          )}
          {p.objectives.length > 0 && (
            <section><h2 className="mb-4 text-2xl font-black">What you will achieve</h2>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">{p.objectives.map((o) => <li key={o} className="flex gap-2 rounded-xl bg-slate-50 p-4 text-sm text-slate-700"><Target className="mt-0.5 h-4 w-4 shrink-0 text-purple-700" aria-hidden />{o}</li>)}</ul>
            </section>
          )}
          {(p.mentor.name || p.mentor.bioHtml) && (
            <section className="rounded-3xl bg-[#f6f3ff] p-6 sm:p-8"><h2 className="mb-5 text-2xl font-black">Your mentor</h2>
              <div className="flex flex-col gap-5 sm:flex-row">
                {p.mentor.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img loading="lazy" decoding="async" src={p.mentor.photo} alt={p.mentor.name} className="h-24 w-24 shrink-0 rounded-2xl object-cover" />
                ) : null}
                <div className="min-w-0">
                  {p.mentor.name && <p className="text-lg font-extrabold">{p.mentor.name}</p>}
                  {p.mentor.title && <p className="text-sm font-semibold text-purple-800">{p.mentor.title}</p>}
                  {p.mentor.credentials && <p className="mt-2 whitespace-pre-line text-sm text-slate-600">{p.mentor.credentials}</p>}
                  {p.mentor.bioHtml && <div className="rich-prose mt-3 text-sm" dangerouslySetInnerHTML={{ __html: p.mentor.bioHtml }} />}
                </div>
              </div>
            </section>
          )}
          {(p.structure.length > 0 || p.scheduleText) && (
            <section><h2 className="mb-4 text-2xl font-black">Program structure</h2>
              {p.scheduleText && <p className="mb-5 whitespace-pre-line rounded-xl border border-slate-200 p-4 text-sm text-slate-700"><strong>Schedule:</strong> {p.scheduleText}</p>}
              <ol className="space-y-3">
                {p.structure.map((s, i) => (
                  <li key={s.id} className="flex gap-4 rounded-2xl border border-slate-200 p-5"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#21164d] text-sm font-black text-amber-400">{i + 1}</span><div><p className="font-extrabold">{s.title}</p>{s.text && <p className="mt-1 whitespace-pre-line text-sm text-slate-600">{s.text}</p>}</div></li>
                ))}
              </ol>
            </section>
          )}
          {p.benefits.length > 0 && (
            <section><h2 className="mb-4 text-2xl font-black">Benefits</h2>
              <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">{p.benefits.map((b) => <li key={b.id} className="rounded-2xl border border-slate-200 p-5"><p className="font-extrabold">{b.title}</p>{b.text && <p className="mt-1 whitespace-pre-line text-sm text-slate-600">{b.text}</p>}</li>)}</ul>
            </section>
          )}
          {p.faqs.length > 0 && <section><h2 className="mb-4 text-2xl font-black">Frequently asked questions</h2><Faqs items={p.faqs} /></section>}
          {p.termsHtml && <section><h2 className="mb-4 text-xl font-black">Terms</h2><div className="rich-prose text-sm" dangerouslySetInnerHTML={{ __html: p.termsHtml }} /></section>}
        </div>

        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div id="enrol" className="space-y-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-lg">
            <Price p={p} large />
            {p.fee > 0 && <p className="text-xs text-slate-500">Inclusive of applicable taxes. Access is activated after the payment is confirmed.</p>}
            <EnrollButton programId={p.id} slug={p.slug} name={p.name} fee={p.fee} enrolable={p.enrolable} enrollmentStatus={p.enrollmentStatus} examLabel={examLabel} />
          </div>
        </aside>
      </div>

      {testimonials.length > 0 && <StudentVideoTestimonials items={testimonials} eyebrow={p.name} heading="Hear it from our students." sub="Experiences shared by students of 10Q Challenge." />}
    </main>
  );
}
