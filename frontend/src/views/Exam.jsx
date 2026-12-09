'use client';
import React from 'react';
import { Link } from '@/src/compat/router';
import { BookOpen, ArrowRight, ExternalLink, CalendarDays } from 'lucide-react';
import { examsData } from '../data/exams';
import LegacyCourseCard from '../components/LegacyCourseCard';
import LegacyTestSeriesCard from '../components/LegacyTestSeriesCard';

// Exam Master slug -> original static exam guide key.
const STATIC_KEY = { bitsat: 'BITSAT', comedk: 'Comedk', jee: 'JEE', 'manipal-met': 'MET', viteee: 'VITEEE' };

/** @param {Record<string, any>} props */
function TextCard({ id, title, text }) {
  if (!text) return null;
  return (
    <article aria-labelledby={id} className="bg-slate-50 p-6 rounded-3xl border border-slate-200 shadow-xs">
      <h3 id={id} className="text-lg font-extrabold text-slate-900 mb-2">{title}</h3>
      <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">{text}</p>
    </article>
  );
}

/** Original exam guide page, combining Exam Master data with the original exam pattern guide. */
/** @param {Record<string, any>} props */
export default function Exam({ exam, courses = [], testSeries = [], official = null, mentorshipHref }) {
  const guide = examsData[STATIC_KEY[exam.slug]] || null;
  // Curated factual description first (Exam Master descriptions are short placeholders such as
  // "BITSAT Prep"); exams without a curated guide fall back to the Exam Master text.
  const description = guide?.description || exam.description || null;
  const hasDetails = Boolean(exam.overview || exam.eligibility || exam.pattern || exam.syllabus || exam.strategy || exam.importantDates.length);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-24 pb-16 selection:bg-amber-400 selection:text-slate-950">

      {/* Exam Hero */}
      <section className="py-20 bg-gradient-to-b from-[#21174d] via-[#1c1340] to-[#150e30] text-white border-b border-purple-900/50 relative overflow-hidden">
        <div className="absolute top-0 right-10 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-x-2 text-xs text-purple-200/80 mb-6">
            <Link to="/" className="hover:text-amber-400 transition-colors font-medium">Home</Link>
            <span aria-hidden="true">/</span>
            <Link to="/exams" className="hover:text-amber-400 transition-colors font-medium">Exams</Link>
            <span aria-hidden="true">/</span>
            <span className="text-amber-400 font-bold" aria-current="page">{exam.name}</span>
          </nav>
          <div className="max-w-3xl space-y-4">
            <span className="text-slate-950 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-400 rounded-full inline-block shadow-sm">
              Exam Guide &amp; Prep
            </span>
            <h1 className="text-3xl sm:text-5xl font-black text-white tracking-tight">
              {guide?.heroTitle || `${exam.name} Preparation`}
            </h1>
            {description && (
              <p className="text-purple-200 text-base sm:text-lg leading-relaxed font-normal">{description}</p>
            )}

            <div className="pt-4 flex flex-wrap gap-4">
              <a
                href="#exam-courses"
                className="px-7 py-3.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-sm rounded-2xl shadow-md flex items-center space-x-2 transition-all hover:scale-105 active:scale-95 cursor-pointer"
              >
                <span>Explore {exam.name} Batches</span>
                <ArrowRight className="w-4 h-4" />
              </a>
              <Link
                to={mentorshipHref}
                className="px-7 py-3.5 bg-[#36277b]/80 hover:bg-[#433198] text-white font-bold text-sm rounded-2xl border border-purple-700/60 shadow-xs transition-all cursor-pointer"
              >
                <span>Mentorship Programs</span>
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Pattern & Breakdown */}
      <section className="py-16 border-b border-slate-200 bg-white" aria-labelledby="pattern-title">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 id="pattern-title" className="text-2xl sm:text-3xl font-black text-slate-900 mb-8">
            {exam.name} Exam Pattern &amp; Highlights
          </h2>

          {guide && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-12">
                <div className="bg-slate-50 p-6 rounded-3xl border border-slate-200 shadow-xs">
                  <div className="text-xs text-slate-500 uppercase font-bold tracking-wider mb-1">Total Questions</div>
                  <div className="text-3xl font-black text-amber-600">{guide.totalQuestions} Questions</div>
                </div>
                <div className="bg-slate-50 p-6 rounded-3xl border border-slate-200 shadow-xs">
                  <div className="text-xs text-slate-500 uppercase font-bold tracking-wider mb-1">Exam Duration</div>
                  <div className="text-3xl font-black text-purple-700">{guide.duration}</div>
                </div>
                <div className="bg-slate-50 p-6 rounded-3xl border border-slate-200 shadow-xs">
                  <div className="text-xs text-slate-500 uppercase font-bold tracking-wider mb-1">Marking Scheme</div>
                  <div className="text-lg font-black text-emerald-700 mt-2">{guide.markingScheme}</div>
                </div>
              </div>

              <div className="bg-slate-50 p-8 rounded-3xl border border-slate-200 shadow-xs mb-12">
                <h3 className="text-lg font-extrabold text-slate-900 mb-6">Subject Breakdown:</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                  {guide.sections.map((sec, idx) => (
                    <div key={idx} className="bg-white p-5 rounded-2xl border border-slate-200 text-center shadow-xs">
                      <div className="text-amber-600 font-black text-2xl">{sec.questions}</div>
                      <div className="text-xs text-slate-700 font-bold mt-1">{sec.name}</div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {hasDetails && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <TextCard id="overview" title="Overview" text={exam.overview} />
              <TextCard id="eligibility" title="Eligibility" text={exam.eligibility} />
              <TextCard id="pattern" title="Exam Pattern" text={exam.pattern} />
              <TextCard id="exam-syllabus" title="Syllabus" text={exam.syllabus} />
              <TextCard id="strategy" title="Preparation Strategy" text={exam.strategy} />
              {exam.importantDates.length > 0 && (
                <article aria-labelledby="dates" className="bg-slate-50 p-6 rounded-3xl border border-slate-200 shadow-xs">
                  <h3 id="dates" className="text-lg font-extrabold text-slate-900 mb-3 flex items-center gap-2">
                    <CalendarDays className="w-5 h-5 text-amber-600" /> Important Dates
                  </h3>
                  <dl className="divide-y divide-slate-200 text-sm">
                    {exam.importantDates.map((d) => (
                      <div key={d.label} className="flex justify-between gap-4 py-2">
                        <dt className="text-slate-500">{d.label}</dt>
                        <dd className="font-bold text-slate-900">{d.date}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              )}
            </div>
          )}

          {official && (
            <p className="mt-8 text-xs sm:text-sm text-slate-500">
              Always confirm dates, eligibility and the latest exam pattern on the official website:{' '}
              <a href={official.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-bold text-amber-700 hover:text-amber-800 underline">
                {official.label} <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </p>
          )}
        </div>
      </section>

      {/* Recommended Batches */}
      <section id="exam-courses" className="py-16 bg-slate-50 text-slate-900 scroll-mt-24" aria-labelledby="exam-courses-title">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-8">
            <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full inline-block mb-2 border border-amber-200">
              Exam Target Batches
            </span>
            <h2 id="exam-courses-title" className="text-2xl sm:text-3xl font-black text-slate-900">
              Recommended Courses for {exam.name}
            </h2>
          </div>

          {courses.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto shadow-xs space-y-3">
              <BookOpen className="w-10 h-10 text-amber-500 mx-auto" />
              <h3 className="text-lg font-extrabold text-slate-900">No {exam.name} Batches Published Yet</h3>
              <p className="text-xs text-slate-500 leading-relaxed">New courses for {exam.name} will appear here once published.</p>
              <Link to="/courses" className="inline-flex items-center gap-2 px-5 py-2.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold text-xs rounded-xl shadow-xs">
                <span>See All Courses</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {courses.map((course) => (
                <LegacyCourseCard key={course.id} course={course} />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Test Series for this exam */}
      {testSeries.length > 0 && (
        <section className="py-16 bg-white border-t border-slate-200" aria-labelledby="exam-tests-title">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="mb-8">
              <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full inline-block mb-2 border border-amber-200">
                Mock Tests
              </span>
              <h2 id="exam-tests-title" className="text-2xl sm:text-3xl font-black text-slate-900">{exam.name} Test Series</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {testSeries.map((t) => <LegacyTestSeriesCard key={t.id} series={t} />)}
            </div>
          </div>
        </section>
      )}

      {/* FAQs */}
      {exam.faqs.length > 0 && (
        <section className="py-16 bg-slate-50 border-t border-slate-200" aria-labelledby="exam-faqs-title">
          <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-4">
            <h2 id="exam-faqs-title" className="text-2xl sm:text-3xl font-black text-slate-900">{exam.name} FAQs</h2>
            {exam.faqs.map((f) => (
              <details key={f.question} className="group bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
                <summary className="cursor-pointer list-none font-bold text-slate-900 flex justify-between gap-4 [&::-webkit-details-marker]:hidden">
                  <span>{f.question}</span>
                  <span aria-hidden="true" className="text-amber-600 transition-transform group-open:rotate-45">+</span>
                </summary>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">{f.answer}</p>
              </details>
            ))}
          </div>
        </section>
      )}

    </main>
  );
}
