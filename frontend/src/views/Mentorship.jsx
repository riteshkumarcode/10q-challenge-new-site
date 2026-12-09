'use client';
import React from 'react';
import { Link } from '@/src/compat/router';
import { Sparkles, MessageCircle } from 'lucide-react';
import LegacyCourseCard from '../components/LegacyCourseCard';

/** Original mentorship programmes page, listing courses that include mentorship. */
/** @param {Record<string, any>} props */
export default function Mentorship({ courses = [], exams = [], selectedExam = null, consultHref }) {
  const consultIsExternal = /^https?:/.test(consultHref || '');

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-24 pb-20 selection:bg-amber-400 selection:text-slate-950">

      {/* Hero Header */}
      <section className="py-16 bg-gradient-to-b from-[#21174d] via-[#1c1340] to-[#150e30] text-white border-b border-purple-900/50 relative overflow-hidden">
        <div className="absolute top-0 right-10 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-4 relative z-10">
          <span className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-black uppercase tracking-wider bg-amber-400 text-slate-950 shadow-sm">
            <Sparkles className="w-3.5 h-3.5 fill-slate-950" />
            <span>Mentorship</span>
          </span>
          <h1 className="text-3xl sm:text-5xl font-black text-white tracking-tight">
            {selectedExam ? selectedExam.name : 'Engineering Entrance'} Mentorship Programs
          </h1>
          <p className="text-purple-200 text-sm sm:text-base font-normal leading-relaxed">
            Mentorship programmes for engineering entrance aspirants are listed here as they open. Register your interest and our team will get in touch.
          </p>

          {/* Exam Filter Bar */}
          {exams.length > 0 && (
            <nav aria-label="Mentorship by exam" className="flex items-center justify-center pt-4 flex-wrap gap-2">
              {[{ slug: null, name: 'All' }, ...exams].map((exam) => {
                const active = (selectedExam?.slug || null) === exam.slug;
                return (
                  <Link
                    key={exam.slug || 'all'}
                    to={exam.slug ? `/mentorship/${exam.slug}` : '/mentorship'}
                    aria-current={active ? 'page' : undefined}
                    className={`px-4.5 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                      active
                        ? 'bg-amber-400 text-slate-950 shadow-md border border-amber-400 scale-105'
                        : 'bg-[#36277b]/60 text-purple-200 border border-purple-700/40 hover:bg-[#36277b] hover:text-white'
                    }`}
                  >
                    {exam.slug ? `${exam.name} Mentorship` : 'All Mentorships'}
                  </Link>
                );
              })}
            </nav>
          )}
        </div>
      </section>

      {/* Mentorship Plans Grid */}
      <section className="py-16" aria-labelledby="mentorship-plans">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 id="mentorship-plans" className="sr-only">Courses with mentorship</h2>
          {courses.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto shadow-xs space-y-3">
              <Sparkles className="w-10 h-10 text-amber-500 mx-auto" />
              <h3 className="text-xl font-extrabold text-slate-900">No Mentorship Programs Yet</h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                Mentorship programs{selectedExam ? ` for ${selectedExam.name}` : ''} will appear here once published. Register your interest below and we will contact you.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {courses.map((course) => (
                <LegacyCourseCard key={course.id} course={course} />
              ))}
            </div>
          )}

          {/* Counselling Callout Card */}
          <div className="mt-14 p-8 sm:p-10 rounded-3xl bg-gradient-to-r from-slate-900 via-[#1e1448] to-slate-900 text-white border border-purple-900/50 flex flex-col md:flex-row items-center justify-between gap-6 shadow-xl">
            <div className="space-y-1.5 text-center md:text-left">
              <span className="text-amber-400 font-black text-xs uppercase tracking-widest px-3 py-1 bg-amber-400/20 rounded-full border border-amber-400/30 inline-block mb-1">
                Questions About Mentorship?
              </span>
              <h3 className="text-xl sm:text-2xl font-black text-white">Need help picking the right mentorship program?</h3>
              <p className="text-purple-200 text-xs sm:text-sm font-normal max-w-xl">
                Tell us about your target exam and current preparation, and our team will get back to you about suitable options.
              </p>
            </div>
            <a
              href={consultHref}
              {...(consultIsExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              className="px-7 py-4 bg-emerald-500 hover:bg-emerald-600 text-white font-extrabold text-sm rounded-2xl flex items-center space-x-2 transition-all shadow-lg hover:scale-105 active:scale-95 shrink-0 cursor-pointer"
            >
              <MessageCircle className="w-5 h-5 fill-white" />
              <span>{consultIsExternal ? 'Chat With Us on WhatsApp' : 'Talk to Our Team'}</span>
            </a>
          </div>

        </div>
      </section>

    </main>
  );
}
