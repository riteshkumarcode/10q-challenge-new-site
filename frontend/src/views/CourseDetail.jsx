'use client';
import React, { useState } from 'react';
import { Link } from '@/src/compat/router';
import {
  Star, Clock, BookOpen, ShieldCheck, CheckCircle2,
  ChevronDown, ChevronUp, ArrowRight, MessageCircle,
  Sparkles, FileText, HelpCircle, Check, Share2, Flame, Layers, UserCheck,
} from 'lucide-react';
import LegacyCourseCard, { CourseImage, priceView, useEnrollCourse } from '../components/LegacyCourseCard';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const longDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
};

/**
 * Original 10Q Challenge course detail layout (hero, sticky enrolment card, section tabs,
 * accordion syllabus), rendered only from the real course record, its curriculum and
 * PricingEngine. Sections without real data are omitted rather than filled with defaults.
 */
/** @param {Record<string, any>} props */
export default function CourseDetail({ course, curriculum = null, related = [], examHref = null, askHref }) {
  const [activeTab, setActiveTab] = useState('overview');
  const [openAccordion, setOpenAccordion] = useState(0);
  const [openFaq, setOpenFaq] = useState(0);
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
    !curriculum && course.additionalDetails && { icon: FileText, label: 'Includes', value: course.additionalDetails },
  ].filter(Boolean);

  const included = [
    curriculum && `${plural(curriculum.subjectsCount, 'subject')}, ${plural(curriculum.chaptersCount, 'chapter')}${curriculum.topicsCount ? ` and ${plural(curriculum.topicsCount, 'topic')}` : ''}`,
    course.additionalDetails,
    course.mentor && `Mentor: ${course.mentor}`,
    course.duration && `Duration: ${course.duration}`,
    'Secure PayU checkout',
    'Downloadable invoice in your student dashboard',
  ].filter(Boolean);

  const tabs = [
    course.descriptionHtml && { id: 'overview', label: 'Overview' },
    { id: 'curriculum', label: 'Syllabus & Modules' },
    course.learningOutcomes.length > 0 && { id: 'learn', label: "What You'll Learn" },
    course.mentor && { id: 'mentor', label: 'Instructor & Mentors' },
    course.faqs.length > 0 && { id: 'faqs', label: 'FAQs' },
    related.length > 0 && { id: 'related', label: 'Related Courses' },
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

                {/* Feature Checklist */}
                <div className="pt-2 space-y-3 text-xs text-slate-700">
                  <div className="font-extrabold text-slate-900 text-sm">What&apos;s Included in this Batch:</div>
                  {included.map((item, idx) => (
                    <div key={idx} className="flex items-start space-x-2.5 leading-snug">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <span className="font-medium text-slate-700">{item}</span>
                    </div>
                  ))}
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

      {/* 2. Interactive Navigation Sticky Tabs */}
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

      {/* 3. Main Content Container */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 space-y-16">

        {/* SECTION 1: OVERVIEW */}
        {course.descriptionHtml && (
          <section id="overview" aria-labelledby="overview-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-8">
            <div className="space-y-3">
              <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full border border-amber-200 inline-block">
                Course Overview
              </span>
              <h2 id="overview-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                About {course.title}
              </h2>
            </div>
            <div
              className="space-y-4 text-slate-600 leading-relaxed text-sm sm:text-base font-normal [&_a]:font-bold [&_a]:text-amber-700 [&_a]:underline [&_h2]:text-xl [&_h2]:font-black [&_h2]:text-slate-900 [&_h3]:text-lg [&_h3]:font-bold [&_h3]:text-slate-900 [&_li]:mt-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:text-slate-800 [&_ul]:list-disc [&_ul]:pl-5"
              dangerouslySetInnerHTML={{ __html: course.descriptionHtml }}
            />
          </section>
        )}

        {/* SECTION 2: CURRICULUM & SYLLABUS */}
        <section id="curriculum" aria-labelledby="curriculum-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-2">
              <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full border border-amber-200 inline-block">
                Structured Syllabus
              </span>
              <h2 id="curriculum-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                Curriculum Breakdown &amp; Chapter Modules
              </h2>
            </div>
            {curriculum && (
              <div className="text-xs text-slate-500 font-bold bg-slate-100 px-4 py-2 rounded-xl border border-slate-200 self-start sm:self-auto">
                {plural(curriculum.subjectsCount, 'Module')} • {plural(curriculum.chaptersCount, 'Chapter')}
              </div>
            )}
          </div>

          {curriculum ? (
            <div className="space-y-3.5 pt-2">
              {curriculum.subjects.map((subject, idx) => (
                <div key={subject.id} className="border border-slate-200 rounded-2xl overflow-hidden transition-all shadow-xs">
                  <button
                    type="button"
                    aria-expanded={openAccordion === idx}
                    onClick={() => setOpenAccordion(openAccordion === idx ? null : idx)}
                    className="w-full p-5 text-left flex items-center justify-between font-bold text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center space-x-3.5">
                      <span className="w-8 h-8 rounded-xl bg-amber-100 text-amber-900 flex items-center justify-center font-black text-xs shrink-0">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <div>
                        <h3 className="text-sm sm:text-base font-extrabold text-slate-900">{subject.subjectName}</h3>
                        <div className="text-[11px] text-slate-500 font-semibold flex items-center gap-2 mt-0.5">
                          <span>{plural(subject.chaptersCount, 'Chapter')}</span>
                          {subject.topicsCount > 0 && (
                            <>
                              <span aria-hidden="true">•</span>
                              <span>{plural(subject.topicsCount, 'Topic')}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    {openAccordion === idx ? (
                      <ChevronUp className="w-5 h-5 text-amber-600 shrink-0" />
                    ) : (
                      <ChevronDown className="w-5 h-5 text-slate-400 shrink-0" />
                    )}
                  </button>

                  {openAccordion === idx && (
                    <div className="p-5 pt-3 border-t border-slate-100 bg-slate-50/80 space-y-3">
                      {subject.chapters.length > 0 ? (
                        <ol className="space-y-3">
                          {subject.chapters.map((ch) => (
                            <li key={ch.id} className="space-y-1.5">
                              <div className="flex items-center space-x-3 text-xs sm:text-sm text-slate-800 py-0.5">
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                                <span className="font-bold">{ch.chapterName}</span>
                              </div>
                              {ch.topics.length > 0 && (
                                <ul className="flex flex-wrap gap-1.5 pl-7">
                                  {ch.topics.map((t) => (
                                    <li key={t.id} className="inline-flex items-center px-2.5 py-0.5 rounded-lg bg-purple-100 text-purple-800 font-bold text-[11px]">
                                      {t.topicName}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="text-xs text-slate-500">Chapters for this subject are being added.</p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-600">
              The detailed syllabus for this course is being published.{' '}
              <Link to={`/contact?topic=${encodeURIComponent(course.title)}`} className="font-bold text-amber-700 hover:text-amber-800 underline">Contact us</Link>{' '}
              if you need it before enrolling.
            </p>
          )}
        </section>

        {/* SECTION 3: WHAT YOU WILL LEARN */}
        {course.learningOutcomes.length > 0 && (
          <section id="learn" aria-labelledby="learn-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <div className="space-y-2">
              <span className="text-emerald-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-emerald-100 rounded-full border border-emerald-200 inline-block">
                Key Learning Outcomes
              </span>
              <h2 id="learn-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                What You Will Master in This Course
              </h2>
            </div>
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              {course.learningOutcomes.map((outcome, idx) => (
                <li key={idx} className="flex items-start space-x-3 p-4 bg-slate-50 rounded-2xl border border-slate-200/80 shadow-xs">
                  <div className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="w-3.5 h-3.5" />
                  </div>
                  <span className="text-xs sm:text-sm font-semibold text-slate-800 leading-relaxed">{outcome}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* SECTION 4: INSTRUCTOR & MENTORS */}
        {course.mentor && (
          <section id="mentor" aria-labelledby="mentor-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <div className="space-y-2">
              <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full border border-amber-200 inline-block">
                Course Mentor
              </span>
              <h2 id="mentor-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                Instructors &amp; Mentor Panel
              </h2>
            </div>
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

        {/* SECTION 5: FREQUENTLY ASKED QUESTIONS */}
        {course.faqs.length > 0 && (
          <section id="faqs" aria-labelledby="faqs-title" className="bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-6">
            <div className="space-y-2">
              <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full border border-amber-200 inline-block">
                Got Questions?
              </span>
              <h2 id="faqs-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                Frequently Asked Questions
              </h2>
            </div>
            <div className="space-y-3 pt-2">
              {course.faqs.map((faq, idx) => (
                <div key={idx} className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                  <button
                    type="button"
                    aria-expanded={openFaq === idx}
                    onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                    className="w-full p-5 text-left flex items-center justify-between font-bold text-slate-900 text-sm sm:text-base hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <HelpCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>{faq.question}</span>
                    </span>
                    {openFaq === idx ? <ChevronUp className="w-5 h-5 text-amber-600 shrink-0" /> : <ChevronDown className="w-5 h-5 text-slate-400 shrink-0" />}
                  </button>
                  {openFaq === idx && (
                    <div className="p-5 pt-0 text-xs sm:text-sm text-slate-600 leading-relaxed bg-slate-50/70 border-t border-slate-100 font-normal">
                      <p className="pt-4">{faq.answer}</p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* SECTION 6: RELATED COURSES */}
        {related.length > 0 && (
          <section id="related" aria-labelledby="related-title" className="space-y-6 pt-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1.5">
                <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full border border-amber-200 inline-block">
                  Recommended For You
                </span>
                <h2 id="related-title" className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                  Related Prep Batches
                </h2>
              </div>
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

      </div>
    </article>
  );
}
