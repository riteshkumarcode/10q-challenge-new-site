'use client';
import React from 'react';
import { Link } from '@/src/compat/router';
import { BookOpen, ArrowRight, Flame } from 'lucide-react';
import LegacyCourseCard from './LegacyCourseCard';

/** Original "Featured Entrance Batches" homepage section, rendered from server course data. */
/** @param {Record<string, any>} props */
export default function FeaturedCoursesSection({ courses = [], limit = 6 }) {
  const displayedCourses = courses.slice(0, limit);

  return (
    <section className="py-20 bg-slate-50 text-slate-900 relative border-b border-slate-200 selection:bg-amber-400 selection:text-slate-950">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Section Header */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-12 border-b border-slate-200 pb-6">
          <div className="space-y-1.5">
            <span className="text-amber-800 font-black text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full inline-flex items-center gap-1.5 border border-amber-200 shadow-xs">
              <Flame className="w-3.5 h-3.5 text-amber-600 fill-amber-500" />
              <span>Our Courses</span>
            </span>
            <h2 className="text-3xl sm:text-4xl font-black text-slate-900 tracking-tight">
              Find the Right Course for Your Exam Goal.
            </h2>
            <p className="text-slate-600 text-sm sm:text-base max-w-2xl leading-relaxed">
              Explore structured preparation programs for BITSAT, JEE Main, COMEDK, MET and VITEEE. Choose a course based on your target examination and preparation requirements.
            </p>
          </div>
          <Link
            to="/courses"
            className="mt-4 sm:mt-0 inline-flex items-center space-x-2 text-amber-700 hover:text-amber-800 font-bold text-sm bg-white hover:bg-slate-100 px-5 py-2.5 rounded-xl border border-slate-200 shadow-xs transition-all group"
          >
            <span>View All Courses</span>
            <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
          </Link>
        </div>

        {/* Course Cards Grid */}
        {displayedCourses.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-lg mx-auto shadow-xs space-y-3">
            <BookOpen className="w-10 h-10 text-amber-500 mx-auto" />
            <h3 className="text-lg font-extrabold text-slate-900">No Courses Available Yet</h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              New batches will appear here as soon as they are published.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
            {displayedCourses.map((course) => (
              <LegacyCourseCard key={course.id} course={course} />
            ))}
          </div>
        )}

      </div>
    </section>
  );
}
