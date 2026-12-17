'use client';
import React, { useState } from 'react';
import { Link } from '@/src/compat/router';
import {
  Star, Clock, BookOpen, ShieldCheck,
  ArrowRight, MessageCircle, Sparkles, Check, Share2, Flame, Layers, UserCheck, Newspaper,
} from 'lucide-react';
import LegacyCourseCard, { CourseImage, priceView, useEnrollCourse } from '../components/LegacyCourseCard';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const longDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
};

/** Shared typography for admin rich text (already sanitised on the server). */
const RICH_TEXT =
  'space-y-4 text-slate-600 leading-relaxed text-sm sm:text-base font-normal [&_a]:font-bold [&_a]:text-amber-700 [&_a]:underline [&_h1]:text-2xl [&_h1]:font-black [&_h1]:text-slate-900 [&_h2]:text-xl [&_h2]:font-black [&_h2]:text-slate-900 [&_h3]:text-lg [&_h3]:font-bold [&_h3]:text-slate-900 [&_h4]:font-bold [&_h4]:text-slate-900 [&_li]:mt-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:text-slate-800 [&_b]:text-slate-800 [&_ul]:list-disc [&_ul]:pl-5 [&_img]:max-w-full [&_img]:h-auto [&_table]:w-full [&_table]:text-sm [&_td]:border [&_td]:border-slate-200 [&_td]:p-2 [&_th]:border [&_th]:border-slate-200 [&_th]:p-2 break-words';

function SectionHeading({ id, eyebrow, title, tone = 'amber' }) {
  const eyebrowClass = tone === 'emerald'
    ? 'text-emerald-800 bg-emerald-100 border-emerald-200'
    : 'text-amber-800 bg-amber-100 border-amber-200';
  return (
    <div className="space-y-2">
      <span className={`font-black text-xs uppercase tracking-widest px-3.5 py-1 rounded-full border inline-block ${eyebrowClass}`}>
        {eyebrow}
      </span>
      <h2 id={id} className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">{title}</h2>
    </div>
  );
}

/**
 * Original 10Q Challenge course detail layout (hero, sticky enrolment card, section tabs),
 * rendered only from the real course record, its curriculum counts and PricingEngine.
 * Section order: About → Additional Batch Details → What's Included → Instructors & Mentors →
 * Related Courses → Related Blogs. Sections without real data are omitted, never filled with defaults.
 */
/** @param {Record<string, any>} props */
export default function CourseDetail({ course, curriculum = null, related = [], relatedBlogs = [], examHref = null, askHref }) {
  const [activeTab, setActiveTab] = useState('overview');
  const [isCopied, setIsCopied] = useState(false);
  const { enroll, busyId } = useEnrollCourse();

  const price = priceView(course);
  const enrolUntil = course.expiryDate ? longDate(course.expiryDate) : null;
  const askIsExternal = /^https?:/.test(askHref || '');

  const handleShare = () => {
    if (typeof window !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href).then(() => {
        setIsCopied(true);
        setTimeout(() => setIsCopied(false), 2500);
      }).catch(() => {});
    }
  };

  const metrics = [
    course.duration && { icon: Clock, label: 'Duration', value: course.duration },
    curriculum && { icon: BookOpen, label: 'Syllabus', value: `${plural(curriculum.subjectsCount, 'subject')} · ${plural(curriculum.chaptersCount, 'chapter')}` },
    curriculum && curriculum.topicsCount > 0 && { icon: Layers, label: 'Topics', value: plural(curriculum.topicsCount, 'topic') },
  ].filter(Boolean);

  const inclusions = Array.isArray(course.batchInclusions) ? course.batchInclusions : [];

  const tabs = [
    course.descriptionHtml && { id: 'overview', label: 'About' },
    course.additionalDetailsHtml && { id: 'batch-details', label: 'Batch Details' },
    inclusions.length > 0 && { id: 'included', label: "What's Included" },
    course.mentor && { id: 'mentor', label: 'Instructors & Mentors' },
    related.length > 0 && { id: 'related', label: 'Related Courses' },
    relatedBlogs.length > 0 && { id: 'related-blogs', label: 'Related Blogs' },
  ].filter(Boolean);

  return (
    <article className="min-h-screen bg-slate-50 text-slate-900 pt-20 pb-20 selection:bg-amber-400 selection:text-slate-950">

      {/* 1. Course Header / Hero Section */}
      <header className="relative bg-gradient-to-b from-[#2b1f63] via-[#241952] to-[#1c1340] text-white pt-10 pb-20 border-b border-purple-900/40 overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-10 left-10 w-96 h-96 bg-purple-500/15 rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">

          {/* Breadcrumbs Navigation */}
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-purple-200/80 mb-6">
            <Link to="/" className="hover:text-amber-400 transition-colors font-medium">Home</Link>
            <span aria-hidden="true">/</span>
            <Link to="/courses" className="hover:text-amber-400 transition-colors font-medium">Courses</Link>
            {course.exam && examHref && (
              <>
                <span aria-hidden="true">/</span>
                <Link to={examHref} className="hover:text-amber-400 transition-colors font-medium">{course.exam}</Link>
              </>
            )}
            <span aria-hidden="true">/</span>
            <span className="text-amber-400 font-bold truncate max-w-xs" aria-current="page">{course.title}</span>
          </nav>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">

            {/* Left Hero Content */}
            <div className="lg:col-span-7 space-y-6">

              {/* Badges Bar */}
              <div className="flex flex-wrap items-center gap-2.5">
                {course.tag && (
                  <span className="bg-amber-400 text-slate-950 font-black text-xs px-3.5 py-1 rounded-full uppercase tracking-wider shadow-sm flex items-center gap-1.5">
                    <Flame className="w-3.5 h-3.5 fill-slate-950" />
                    <span>{course.tag}</span>
                  </span>
                )}
                {course.exam && (
                  <span className="bg-purple-900/70 border border-purple-400/30 text-purple-200 text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 backdrop-blur-sm">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>Target {course.exam}</span>
                  </span>
                )}
                {enrolUntil && (
                  <span className="bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" />
                    <span>Enrolment open until {enrolUntil}</span>
                  </span>
                )}
              </div>

              {/* Course Main Heading */}
              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-white leading-tight tracking-tight">
                {course.title}
              </h1>

              {course.shortDescription && (
                <p className="text-slate-200 text-base sm:text-lg leading-relaxed font-normal">
                  {course.shortDescription}
                </p>
              )}

              {/* Stats Row (admin-entered values only) */}
              {(course.rating || course.mentor || course.enrolledCount) && (
                <div className="flex flex-wrap items-center gap-5 sm:gap-7 text-xs sm:text-sm text-purple-200/90 pt-4 pb-4 border-y border-purple-800/40">
                  {course.rating && (
                    <div className="flex items-center space-x-1.5">
                      <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
                      <span className="font-black text-white text-base">{course.rating}</span>
                      {course.reviewsCount && <span className="text-purple-300 text-xs">({course.reviewsCount.toLocaleString('en-IN')} ratings)</span>}
                    </div>
                  )}
                  {course.enrolledCount && (
                    <div className="flex items-center space-x-1.5">
                      <UserCheck className="w-4 h-4 text-emerald-400" />
                      <span className="font-semibold text-white">{course.enrolledCount.toLocaleString('en-IN')}+ Enrolled</span>
                    </div>
                  )}
                  {course.mentor && (
                    <div className="flex items-center space-x-1.5">
                      <ShieldCheck className="w-4 h-4 text-amber-400" />
                      <span className="font-bold text-amber-300">{course.mentor}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Key Feature Metric Cards */}
              {metrics.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 pt-2">
                  {metrics.map((m, i) => (
                    <div key={m.label} className={`bg-[#36277b]/60 border border-purple-700/40 rounded-2xl p-3.5 backdrop-blur-sm ${i === 2 ? 'col-span-2 sm:col-span-1' : ''}`}>
                      <div className="flex items-center space-x-2 text-amber-400 mb-1">
                        <m.icon className="w-4 h-4" />
                        <span className="text-[11px] font-bold uppercase tracking-wider text-purple-200">{m.label}</span>
                      </div>
                      <div className="text-sm font-black text-white">{m.value}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* Share Actions */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs text-purple-300">
                <button type="button" onClick={handleShare} className="inline-flex items-center space-x-1.5 hover:text-white transition-colors cursor-pointer">
                  <Share2 className="w-4 h-4" />
                  <span>{isCopied ? 'Link Copied to Clipboard!' : 'Share Course'}</span>
                </button>
                <span aria-hidden="true">•</span>
                <span className="flex items-center space-x-1.5 text-emerald-400">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Secure PayU Checkout</span>
                </span>
              </div>

            </div>

            {/* Right Sticky Enrollment Card */}
            <div className="lg:col-span-5 lg:sticky lg:top-24 z-20">
              <aside aria-label="Enrolment" className="bg-white rounded-3xl p-6 sm:p-7 border border-slate-200/90 shadow-2xl space-y-6 text-slate-900">

                {/* Media Box */}
                <div className="relative h-52 sm:h-56 rounded-2xl overflow-hidden bg-slate-950 shadow-md">
                  <CourseImage course={course} className="w-full h-full object-cover" />
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/60 via-transparent to-transparent" />
                  {course.exam && (
                    <span className="absolute top-3 right-3 bg-amber-400 text-slate-950 font-black text-[10px] px-2.5 py-0.5 rounded-md uppercase shadow">
                      {course.exam}
                    </span>
                  )}
                </div>

                {/* Price Section */}
                <div className="space-y-1.5 border-b border-slate-100 pb-4">
                  {price ? (
                    <>
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <span className="text-3xl sm:text-4xl font-black text-slate-900">{price.net}</span>
                        {price.original && <span className="text-base sm:text-lg text-slate-400 line-through">{price.original}</span>}
                        {price.discount && (
                          <span className="bg-emerald-100 text-emerald-800 font-black text-xs px-3 py-1 rounded-full border border-emerald-200">
                            {price.discount}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-xs font-bold text-amber-700 bg-amber-50 px-3 py-1.5 rounded-xl border border-amber-200/80">
                        <Flame className="w-4 h-4 text-amber-600 fill-amber-500 shrink-0" />
                        <span>Final amount payable at checkout. Coupons, if any, are applied at checkout.</span>
                      </div>
                    </>
                  ) : (
                    <div className="text-sm font-bold text-slate-600">Enrolment for this course is currently closed.</div>
                  )}
                </div>

                {/* Primary CTA Buttons */}
                <div className="space-y-3">
                  {price && (
                    <button
                      type="button"
                      onClick={() => enroll(course)}
                      disabled={busyId === course.id}
                      className="w-full py-4 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-base rounded-2xl shadow-lg transition-all hover:scale-[1.02] active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
                    >
                      <span>{busyId === course.id ? 'Opening checkout…' : 'Enroll Now & Start Learning'}</span>
                      <ArrowRight className="w-5 h-5" />
                    </button>
                  )}

                  <a
                    href={askHref}
                    {...(askIsExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                    className="w-full py-3.5 border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-950 font-bold text-xs sm:text-sm rounded-2xl transition-all flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    <MessageCircle className="w-4 h-4 text-emerald-600 fill-emerald-600" />
                    <span>{askIsExternal ? 'Talk to a Mentor on WhatsApp' : 'Ask a Question About This Course'}</span>
                  </a>
                </div>

                {/* Trust Badges */}
                <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="flex items-center gap-1">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <span>Secure Checkout</span>
                  </span>
                  <span aria-hidden="true">•</span>
                  <span>Invoice in Dashboard</span>
                  <span aria-hidden="true">•</span>
                  <span>Mobile &amp; Web</span>
                </div>

              </aside>
            </div>

          </div>
        </div>
      </header>

      {/* 2. Interactive Navigation Sticky Tabs (only sections that exist) */}
      {tabs.length > 0 && (
      <nav aria-label="Course Sections" className="bg-white border-b border-slate-200 sticky top-16 z-30 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center space-x-6 sm:space-x-8 overflow-x-auto py-3.5 scrollbar-none">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  const el = document.getElementById(tab.id);
                  if (el) {
                    const y = el.getBoundingClientRect().top + window.pageYOffset - 120;
                    window.scrollTo({ top: y, behavior: 'smooth' });
                  }
                }}
                className={`text-xs sm:text-sm font-extrabold whitespace-nowrap transition-all border-b-2 py-1 cursor-pointer ${
                  activeTab === tab.id
                    ? 'border-amber-500 text-amber-600 font-black'
                    : 'border-transparent text-slate-600 hover:text-slate-950 hover:border-slate-300'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </nav>
      )}

      {/* 3. Main Content Container */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 space-y-16">

        {/* SECTION 1: ABOUT COURSE (long description) */}
        {course.descriptionHtml && (
          <section id="overview" aria-labelledby="overview-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-8">
            <SectionHeading id="overview-title" eyebrow="Course Overview" title={`About ${course.title}`} />
            <div className={RICH_TEXT} dangerouslySetInnerHTML={{ __html: course.descriptionHtml }} />
          </section>
        )}

        {/* SECTION 2: ADDITIONAL BATCH DETAILS (admin rich text) */}
        {course.additionalDetailsHtml && (
          <section id="batch-details" aria-labelledby="batch-details-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-8">
            <SectionHeading id="batch-details-title" eyebrow="Batch Information" title="Additional Batch Details" />
            <div className={RICH_TEXT} dangerouslySetInnerHTML={{ __html: course.additionalDetailsHtml }} />
          </section>
        )}

        {/* SECTION 3: WHAT'S INCLUDED IN THIS BATCH (admin-managed list) */}
        {inclusions.length > 0 && (
          <section id="included" aria-labelledby="included-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <SectionHeading id="included-title" eyebrow="Batch Inclusions" title="What's Included in this Batch" tone="emerald" />
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              {inclusions.map((item, idx) => (
                <li key={idx} className="flex items-start gap-3 p-4 bg-slate-50 rounded-2xl border border-slate-200/80 shadow-xs">
                  <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                    <Check className="w-3.5 h-3.5" />
                  </span>
                  <span className="text-sm font-semibold text-slate-800 leading-relaxed break-words min-w-0">{item}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* SECTION 4: INSTRUCTORS & MENTORS */}
        {course.mentor && (
          <section id="mentor" aria-labelledby="mentor-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <SectionHeading id="mentor-title" eyebrow="Course Mentor" title="Instructors & Mentors" />
            <div className="bg-gradient-to-r from-slate-50 to-amber-50/40 p-6 sm:p-8 rounded-3xl border border-slate-200/90 flex flex-col md:flex-row items-center gap-6 shadow-xs">
              <div className="relative shrink-0">
                <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl border-4 border-white shadow-md bg-gradient-to-tr from-amber-400 to-amber-200 text-slate-950 flex items-center justify-center font-black text-3xl" aria-hidden="true">
                  {course.mentor.trim().charAt(0).toUpperCase()}
                </div>
                <span className="absolute -bottom-2 -right-2 bg-emerald-500 text-white p-1.5 rounded-full shadow">
                  <ShieldCheck className="w-4 h-4" />
                </span>
              </div>
              <div className="space-y-2 text-center md:text-left flex-1">
                <h3 className="text-xl font-black text-slate-900">{course.mentor}</h3>
                <p className="text-xs sm:text-sm font-bold text-amber-700">Mentor for {course.title}</p>
              </div>
            </div>
          </section>
        )}

        {/* SECTION 5: RELATED COURSES */}
        {related.length > 0 && (
          <section id="related" aria-labelledby="related-title" className="space-y-6 pt-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <SectionHeading id="related-title" eyebrow="Recommended For You" title="Related Prep Batches" />
              <Link to="/courses" className="inline-flex items-center space-x-2 text-xs font-bold text-amber-700 hover:text-amber-800 self-start sm:self-auto">
                <span>Explore All Batches</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {related.map((rel) => (
                <LegacyCourseCard key={rel.id} course={rel} />
              ))}
            </div>
          </section>
        )}

        {/* SECTION 6: RELATED BLOGS (admin-selected, Published only) */}
        {relatedBlogs.length > 0 && (
          <section id="related-blogs" aria-labelledby="related-blogs-title" className="space-y-6 pt-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <SectionHeading id="related-blogs-title" eyebrow="From the Blog" title="Related Blogs" />
              <Link to="/blog" className="inline-flex items-center space-x-2 text-xs font-bold text-amber-700 hover:text-amber-800 self-start sm:self-auto">
                <span>All Articles</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
            <ul className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {relatedBlogs.map((b) => {
                const date = b.publishedAt ? longDate(b.publishedAt) : null;
                return (
                  <li key={b.id}>
                    <article className="h-full flex flex-col bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden hover:shadow-md transition-shadow">
                      <Link to={`/blog-detail/${b.slug}`} className="block aspect-[16/9] bg-gradient-to-br from-[#2b1f63] to-[#1c1340] overflow-hidden" tabIndex={-1} aria-hidden="true">
                        {b.coverImage ? (
                          // Plain <img> like the rest of the public site: cover images may be external URLs
                          // (no next/image remote config). Fixed 16:9 box + width/height prevent layout shift.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={b.coverImage} alt="" width={640} height={360} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                        ) : (
                          <span className="w-full h-full flex items-center justify-center">
                            <Newspaper className="w-10 h-10 text-amber-400/80" />
                          </span>
                        )}
                      </Link>
                      <div className="flex-1 flex flex-col p-6 gap-3">
                        {date && <time dateTime={b.publishedAt} className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{date}</time>}
                        <h3 className="text-lg font-black text-slate-900 leading-snug">
                          <Link to={`/blog-detail/${b.slug}`} className="hover:text-amber-700 transition-colors">{b.title}</Link>
                        </h3>
                        {b.excerpt && <p className="text-sm text-slate-600 leading-relaxed line-clamp-3">{b.excerpt}</p>}
                        <Link to={`/blog-detail/${b.slug}`} className="mt-auto inline-flex items-center gap-1.5 text-xs font-bold text-amber-700 hover:text-amber-800" aria-label={`Read more: ${b.title}`}>
                          <span>Read More</span>
                          <ArrowRight className="w-4 h-4" />
                        </Link>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

      </div>
    </article>
  );
}
