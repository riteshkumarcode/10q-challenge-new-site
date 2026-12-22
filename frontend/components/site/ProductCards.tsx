// Shared public catalogue cards (exam pages, Test Series listing, dashboards). Plain props only:
// usable from Server Components and client components alike.
import Link from 'next/link';
import { ArrowRight, BookOpen, CalendarDays, ClipboardList, Clock, FileText, GraduationCap, Layers, Trophy } from 'lucide-react';
import { formatINR, formatDate } from '@/lib/site/format';
import type { PublicCourse, PublicTestSeries, PublicBlogSummary } from '@/lib/site/public-data';

function BrandPanel({ label, icon: Icon = GraduationCap }: { label: string; icon?: any }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#2a1d63] via-[#21164d] to-[#150e30] text-white">
      <Icon className="h-8 w-8 text-amber-400" aria-hidden />
      <span className="px-4 text-center text-sm font-extrabold tracking-tight">{label}</span>
    </div>
  );
}

/** Course card: thumbnail, exam, title, short description, duration, price, Explore Course. */
export function CourseCard({ course, headingLevel = 3 }: { course: PublicCourse; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const price = course.price;
  const showStrike = price && price.original > price.netPayable;
  return (
    <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg">
      <Link href={course.path} prefetch={false} tabIndex={-1} aria-hidden className="relative block aspect-[16/9] overflow-hidden bg-slate-100">
        {course.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={course.image} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]" />
        ) : (
          <BrandPanel label={course.exam || '10Q Challenge'} />
        )}
        {course.exam && <span className="absolute left-3 top-3 rounded-md bg-amber-400 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-slate-950">{course.exam}</span>}
      </Link>
      <div className="flex flex-1 flex-col gap-3 p-5">
        <H className="line-clamp-2 text-lg font-extrabold leading-snug text-slate-900">
          <Link href={course.path} prefetch={false} className="hover:text-purple-800">{course.title}</Link>
        </H>
        {course.shortDescription && <p className="line-clamp-2 text-sm leading-relaxed text-slate-600">{course.shortDescription}</p>}
        {course.duration && (
          <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500"><Clock className="h-3.5 w-3.5" aria-hidden />{course.duration}</p>
        )}
        <div className="mt-auto flex items-end justify-between gap-3 border-t border-slate-100 pt-4">
          <div>
            {price ? (
              <>
                <p className="text-xl font-black text-slate-900">{price.netPayable > 0 ? formatINR(price.netPayable) : 'Free'}</p>
                {showStrike && <p className="text-xs text-slate-400 line-through">{formatINR(price.original)}</p>}
              </>
            ) : <span className="text-xs font-semibold text-slate-500">See course details</span>}
          </div>
          <Link href={course.path} prefetch={false} aria-label={`Explore course: ${course.title}`} className="inline-flex items-center gap-1.5 rounded-xl bg-[#21164d] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#302064] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400">
            Explore Course <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>
      </div>
    </article>
  );
}

export function testSeriesHref(t: Pick<PublicTestSeries, 'slug'>): string {
  return `/test-series/${t.slug}`;
}

/** Access line shown on a Test Series card (catalogue view; owned state is added by dashboards). */
export function testSeriesAccess(t: PublicTestSeries): { label: string; tone: 'free' | 'course' | 'paid' | 'none' } {
  if (t.isFree) return { label: 'Free', tone: 'free' };
  if (t.includedInCourse) return { label: `Included with ${t.includedInCourse.title}`, tone: 'course' };
  if (t.purchasable && t.price != null) return { label: 'Buy separately', tone: 'paid' };
  return { label: 'Coming soon', tone: 'none' };
}

/**
 * Test Series card. `owned` (dashboards) switches the call to action to "Open"; otherwise the CTA is
 * "Purchase" for independently purchasable series and "Explore" for the rest.
 */
export function TestSeriesCard({ series: t, owned = false, href, headingLevel = 3 }: { series: PublicTestSeries; owned?: boolean; href?: string; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const link = href || testSeriesHref(t);
  const access = testSeriesAccess(t);
  const facts: Array<{ icon: any; label: string }> = [];
  if (t.testCount) facts.push({ icon: Layers, label: `${t.testCount} ${t.testCount === 1 ? 'test' : 'tests'}` });
  if (t.durationMinutes) facts.push({ icon: Clock, label: `${t.durationMinutes} min` });
  if (t.totalMarks) facts.push({ icon: Trophy, label: `${t.totalMarks} marks` });
  if (t.totalQuestions && !t.testCount) facts.push({ icon: FileText, label: `${t.totalQuestions} questions` });
  const cta = owned ? 'Open' : t.purchasable && !t.isFree && !t.includedInCourse ? 'Purchase' : 'Explore';
  return (
    <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg">
      <Link href={link} prefetch={false} tabIndex={-1} aria-hidden className="relative block aspect-[16/8] overflow-hidden bg-slate-100">
        {t.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={t.thumbnailUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]" />
        ) : (
          <BrandPanel label={t.examTag ? `${t.examTag} Test Series` : 'Test Series'} icon={ClipboardList} />
        )}
        {t.examTag && <span className="absolute left-3 top-3 rounded-md bg-amber-400 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-slate-950">{t.examTag}</span>}
        {owned && <span className="absolute right-3 top-3 rounded-md bg-emerald-500 px-2 py-0.5 text-[11px] font-black uppercase tracking-wide text-white">You have access</span>}
      </Link>
      <div className="flex flex-1 flex-col gap-3 p-5">
        <H className="line-clamp-2 min-h-[2.75rem] text-base font-extrabold leading-snug text-slate-900">
          <Link href={link} prefetch={false} className="hover:text-purple-800">{t.title}</Link>
        </H>
        <p className="line-clamp-2 min-h-[2.5rem] text-sm leading-relaxed text-slate-600">{t.description || '\u00a0'}</p>
        {facts.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Series details">
            {facts.map(({ icon: Icon, label }) => (
              <li key={label} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600"><Icon className="h-3.5 w-3.5 text-purple-700" aria-hidden />{label}</li>
            ))}
          </ul>
        )}
        <div className="mt-auto flex items-end justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="min-w-0">
            {!owned && t.price != null && !t.isFree && !t.includedInCourse && <p className="text-xl font-black text-slate-900">{formatINR(t.price)}</p>}
            <p className={`truncate text-xs font-bold ${access.tone === 'free' ? 'text-emerald-700' : access.tone === 'course' ? 'text-purple-700' : 'text-slate-500'}`} title={access.label}>
              {owned ? 'Available in your account' : access.label}
            </p>
          </div>
          <Link href={link} prefetch={false} aria-label={`${cta}: ${t.title}`} className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-bold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${cta === 'Purchase' ? 'bg-amber-400 text-slate-950 hover:bg-amber-300' : 'bg-[#21164d] text-white hover:bg-[#302064]'}`}>
            {cta} <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>
      </div>
    </article>
  );
}

/** Blog card: featured image, title, excerpt, date, reading time, Read Article. */
export function BlogCard({ blog }: { blog: PublicBlogSummary }) {
  const href = `/blog-detail/${blog.slug}`;
  return (
    <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg">
      <Link href={href} prefetch={false} tabIndex={-1} aria-hidden className="relative block aspect-[16/9] overflow-hidden bg-slate-100">
        {blog.coverImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={blog.coverImage} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]" />
        ) : (
          <BrandPanel label={blog.category || 'Preparation guide'} icon={BookOpen} />
        )}
      </Link>
      <div className="flex flex-1 flex-col gap-3 p-5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-slate-500">
          {blog.publishedAt && <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" aria-hidden /><time dateTime={blog.publishedAt}>{formatDate(blog.publishedAt)}</time></span>}
          {blog.readingMinutes > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" aria-hidden />{blog.readingMinutes} min read</span>}
        </p>
        <h3 className="line-clamp-2 text-base font-extrabold leading-snug text-slate-900"><Link href={href} prefetch={false} className="hover:text-purple-800">{blog.title}</Link></h3>
        {blog.excerpt && <p className="line-clamp-3 text-sm leading-relaxed text-slate-600">{blog.excerpt}</p>}
        <Link href={href} prefetch={false} aria-label={`Read article: ${blog.title}`} className="mt-auto inline-flex items-center gap-1.5 pt-2 text-sm font-bold text-purple-800 hover:text-purple-950">
          Read Article <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>
    </article>
  );
}
