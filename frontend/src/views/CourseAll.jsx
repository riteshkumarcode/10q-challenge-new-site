'use client';
import React, { useMemo, useState } from 'react';
import { Search, Sparkles, Filter } from 'lucide-react';
import LegacyCourseCard from '../components/LegacyCourseCard';

/** Original "Engineering Entrance Batches" catalogue with search and exam filters. */
/** @param {Record<string, any>} props */
export default function CourseAll({ courses = [], exams = [] }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedExam, setSelectedExam] = useState('All');
  const hasMentorship = courses.some((c) => c.showInMentorship);
  const filters = ['All', ...exams, ...(hasMentorship ? ['Mentorship'] : [])];

  const filteredCourses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return courses.filter((course) => {
      const haystack = [course.title, course.shortDescription, course.exam, course.mentor].filter(Boolean).join(' ').toLowerCase();
      const matchesSearch = !q || haystack.includes(q);
      const matchesExam =
        selectedExam === 'All' ||
        (selectedExam === 'Mentorship' ? course.showInMentorship : (course.exam || '').toLowerCase() === selectedExam.toLowerCase());
      return matchesSearch && matchesExam;
    });
  }, [courses, searchQuery, selectedExam]);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-24 pb-20 selection:bg-amber-400 selection:text-slate-950">

      {/* Header Banner */}
      <section className="py-14 bg-gradient-to-b from-[#21174d] via-[#1c1340] to-[#150e30] text-white border-b border-purple-900/50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="space-y-2">
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider bg-amber-400 text-slate-950 shadow-sm">
                <Sparkles className="w-3.5 h-3.5 fill-slate-950" />
                <span>Explore All Courses</span>
              </span>
              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-white tracking-tight">
                Engineering Entrance Batches
              </h1>
              <p className="text-purple-200 text-sm sm:text-base font-normal max-w-2xl leading-relaxed">
                Explore structured preparation programs for BITSAT, JEE Main, COMEDK, MET and VITEEE. Choose a course based on your target examination and preparation requirements. Prices shown are the final amount payable at checkout.
              </p>
            </div>

            {/* Search Input Box */}
            <div className="relative w-full md:w-80">
              <label htmlFor="course-search" className="sr-only">Search courses</label>
              <Search className="w-4 h-4 text-purple-300 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                id="course-search"
                type="search"
                placeholder="Search courses or exams..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-[#2c1f66] border border-purple-700/50 rounded-2xl pl-10 pr-4 py-3 text-sm text-white placeholder:text-purple-300/60 focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20 shadow-sm transition-all"
              />
            </div>
          </div>

          {/* Exam Filter Pills Bar */}
          {filters.length > 1 && (
            <div className="flex items-center space-x-2 overflow-x-auto pt-8 pb-1 scrollbar-none" role="group" aria-label="Filter courses by exam">
              <div className="flex items-center space-x-2">
                <Filter className="w-4 h-4 text-purple-300 shrink-0 mr-1" aria-hidden="true" />
                {filters.map((exam) => (
                  <button
                    key={exam}
                    type="button"
                    aria-pressed={selectedExam === exam}
                    onClick={() => setSelectedExam(exam)}
                    className={`px-4.5 py-2 rounded-xl text-xs font-extrabold whitespace-nowrap transition-all cursor-pointer ${
                      selectedExam === exam
                        ? 'bg-amber-400 text-slate-950 shadow-md border border-amber-400 scale-105'
                        : 'bg-[#2c1f66] hover:bg-[#382880] text-purple-200 border border-purple-700/50'
                    }`}
                  >
                    {exam}
                  </button>
                ))}
              </div>
            </div>
          )}

        </div>
      </section>

      {/* Course Cards Grid */}
      <section className="py-14" aria-live="polite">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {filteredCourses.length === 0 ? (
            <div className="text-center py-20 bg-white rounded-3xl border border-slate-200 max-w-md mx-auto p-8 space-y-3 shadow-sm">
              <div className="w-14 h-14 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center mx-auto">
                <Search className="w-6 h-6" />
              </div>
              <h2 className="text-xl font-extrabold text-slate-900">{courses.length ? 'No Batches Found' : 'No Courses Open Right Now'}</h2>
              <p className="text-slate-500 text-xs leading-relaxed font-normal">
                {courses.length
                  ? `We could not find any course matching "${searchQuery}". Try selecting another category or clear the search.`
                  : 'New batches are announced here first. Contact us to be notified when enrolment opens.'}
              </p>
              {courses.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedExam('All');
                  }}
                  className="mt-2 px-5 py-2.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer"
                >
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            <>
              <p className="sr-only">{filteredCourses.length} courses shown</p>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                {filteredCourses.map((course) => (
                  <LegacyCourseCard key={course.id} course={course} headingLevel="h2" />
                ))}
              </div>
            </>
          )}
        </div>
      </section>

    </main>
  );
}
