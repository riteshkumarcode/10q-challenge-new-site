'use client';
import React, { useState, useEffect } from 'react';
import { Link } from '@/src/compat/router';
import { Clock, Info, ArrowRight, ChevronLeft, ChevronRight, ClipboardList } from 'lucide-react';
import { CourseImage, courseHref, priceView } from './LegacyCourseCard';

/** @param {Record<string, any>} props */
export default function HeroSlider({ featuredCourse = null }) {
  const [currentBannerIndex, setCurrentBannerIndex] = useState(0);
  const price = priceView(featuredCourse);

  // Promotional banner artwork. The original three images are suppressed because each
  // contains a claim that cannot currently be supported:
  //   banner.png  — "Most Result Producing Course from Last 5 Years" and an alumni credential
  //   banner1.png — promotes a VITEEE 2026 crash course that is not published
  //   banner2.png — advertises coupons BITS26 / VIT26 that do not exist, and a VITEEE course
  // Add approved artwork here; the carousel renders only when this list is non-empty.
  const banners = [];

  // Auto slide bottom banners
  useEffect(() => {
    if (banners.length < 2) return undefined;
    const timer = setInterval(() => {
      setCurrentBannerIndex((prev) => (prev + 1) % banners.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [banners.length]);

  return (
    <section className="relative bg-[#2b1f63] text-white pt-24 pb-16 lg:pt-28 lg:pb-20 overflow-hidden">
      
      {/* Soft Purple Glow Aura matching reference image */}
      <div className="absolute right-0 top-1/4 w-[500px] h-[500px] bg-purple-600/25 rounded-full blur-[120px] pointer-events-none z-0" />
      <div className="absolute right-1/4 bottom-10 w-96 h-96 bg-pink-600/15 rounded-full blur-[100px] pointer-events-none z-0" />

      {/* Background Dot Matrix Texture */}
      <div 
        className="absolute inset-0 pointer-events-none opacity-30 z-0"
        style={{
          backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.15) 1px, transparent 1px)',
          backgroundSize: '24px 24px'
        }}
      />

      {/* Dashed Curved Arc Line */}
      <div className="absolute inset-0 pointer-events-none opacity-20 z-0">
        <svg className="w-full h-full" viewBox="0 0 1200 600" fill="none">
          <path d="M -100 200 Q 400 -60 1300 350" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="6 6" />
        </svg>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 space-y-12">
        
        {/* Main Hero Top Grid: Left Copy & Right Featured Card */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          
          {/* Left Headline & Text Block */}
          <div className="lg:col-span-7 space-y-6">
            
            {/* Top Pill Tag */}
            <div className="inline-flex items-center gap-2.5 px-4 py-1.5 rounded-full border border-amber-400/40 bg-amber-400/10 text-amber-300 text-xs sm:text-sm font-medium tracking-wide">
              <span className="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)] animate-pulse"></span>
              <span>BITSAT · JEE Main · COMEDK · MET · VITEEE</span>
            </div>

            {/* Main Headline */}
            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-black text-white leading-[1.15] tracking-tight">
              Prepare Smarter.{' '}
              <span className="text-amber-400 relative inline-block">
                Practice Better.
                {/* Yellow hand-drawn squiggly underline */}
                <svg
                  className="absolute -bottom-2 left-0 w-full h-3 text-amber-400 overflow-visible"
                  viewBox="0 0 200 12"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M 2 8 C 45 2.5 145 2 198 8"
                    stroke="currentColor"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                  />
                </svg>
              </span>{' '}
              Move Closer to Your Dream College.
            </h1>

            {/* Paragraph Description */}
            <p className="text-slate-300/90 text-sm sm:text-base leading-relaxed max-w-xl font-normal">
              Structured preparation and exam-focused learning resources for students targeting India&apos;s leading engineering entrance examinations.
            </p>

            {/* CTA Buttons Row */}
            <div className="flex flex-wrap items-center gap-4 pt-2">
              {/* Primary Yellow Button */}
              <Link
                to="/courses"
                className="inline-flex items-center justify-center gap-2 bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold px-7 py-3.5 rounded-xl shadow-lg shadow-amber-400/20 transition-all hover:scale-[1.02] active:scale-[0.98] text-sm sm:text-base cursor-pointer"
              >
                <span>Explore Courses</span>
                <ArrowRight className="w-4 h-4" />
              </Link>

              {/* Secondary Dark Button */}
              <Link
                to="/test-series"
                className="inline-flex items-center justify-center gap-2.5 border border-purple-800/80 hover:border-purple-600 bg-[#160d33]/80 hover:bg-[#20144c] text-white font-medium px-6 py-3.5 rounded-xl transition-all hover:scale-[1.02] active:scale-[0.98] text-sm sm:text-base cursor-pointer"
              >
                <ClipboardList className="w-5 h-5 text-emerald-400" />
                <span>Explore Test Series</span>
              </Link>
            </div>

          </div>

          {/* Right Column: Featured White Card inside Dark Frame */}
          <div className="lg:col-span-5 flex justify-center lg:justify-end">
            <div className="relative w-full max-w-md">
              {/* Outer Dark Indigo Frame Glow effect matching screenshot */}
              <div className="absolute -inset-2 bg-[#1b143c] rounded-[2.2rem] shadow-2xl border border-purple-900/50 transform rotate-1 scale-[1.01]"></div>

              {featuredCourse ? (
                /* Main White Featured Course Card */
                <div className="relative bg-white text-slate-900 rounded-[2rem] p-5 sm:p-6 shadow-2xl border border-slate-100 z-10">
                  <div className="inline-block bg-amber-100/90 text-amber-900 font-extrabold text-[11px] px-3.5 py-1 rounded-full uppercase tracking-wider mb-3 shadow-xs">
                    {featuredCourse.tag || 'FEATURED'}
                  </div>

                  <div className="relative h-48 sm:h-52 rounded-2xl overflow-hidden mb-4 bg-slate-900 shadow-inner group">
                    <CourseImage
                      course={featuredCourse}
                      className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                    />
                    {featuredCourse.exam && (
                      <span className="absolute top-3 left-3 bg-slate-950/90 backdrop-blur-xs text-amber-400 text-xs font-black px-3 py-1 rounded-lg tracking-wider uppercase shadow-md border border-amber-400/20">
                        {featuredCourse.exam}
                      </span>
                    )}
                  </div>

                  <h2 className="font-extrabold text-slate-900 text-base sm:text-lg mb-3 leading-snug">
                    {featuredCourse.title}
                  </h2>

                  {(featuredCourse.duration || featuredCourse.additionalDetails) && (
                    <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-500 mb-5 pb-4 border-b border-slate-100">
                      {featuredCourse.duration && (
                        <span className="flex items-center gap-1.5">
                          <Clock className="w-4 h-4 text-slate-400" />
                          {featuredCourse.duration}
                        </span>
                      )}
                      {featuredCourse.additionalDetails && (
                        <span className="flex items-center gap-1.5">
                          <Info className="w-4 h-4 text-slate-400" />
                          {featuredCourse.additionalDetails}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="flex items-end justify-between">
                    <div>
                      {price ? (
                        <>
                          <div className="flex items-baseline gap-2">
                            <span className="text-2xl font-black text-slate-900">{price.net}</span>
                            {price.original && (
                              <span className="text-xs text-slate-400 line-through font-medium">{price.original}</span>
                            )}
                          </div>
                          {price.discount && (
                            <span className="text-[11px] font-bold text-emerald-600 block mt-0.5">
                              {price.discount} applied
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-xs font-bold text-slate-500">Enrolment closed</span>
                      )}
                    </div>

                    <Link
                      to={courseHref(featuredCourse)}
                      className="bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold text-xs px-5 py-2.5 rounded-xl transition-all flex items-center gap-1.5 shadow-md hover:scale-105 active:scale-95 cursor-pointer"
                    >
                      <span>View Course</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="relative bg-white text-slate-900 rounded-[2rem] p-8 shadow-2xl border border-slate-100 z-10 text-center space-y-4">
                  <div className="inline-block bg-amber-100/90 text-amber-900 font-extrabold text-[11px] px-3.5 py-1 rounded-full uppercase tracking-wider shadow-xs">
                    10Q CHALLENGE LMS
                  </div>
                  <h2 className="font-extrabold text-slate-900 text-xl leading-snug">
                    No Courses Published Yet
                  </h2>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Our new batches, test series, and mentorship programs will appear here as soon as they are published.
                  </p>
                  <div className="pt-2">
                    <Link
                      to="/courses"
                      className="inline-flex items-center justify-center gap-1.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold text-xs px-6 py-3 rounded-xl transition-all shadow-md"
                    >
                      <span>Explore Catalog</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </div>

        </div>

        {/* Bottom Full-Width Banner Carousel (only approved artwork) */}
        {banners.length > 0 && (
        <div className="pt-4">
          <div className="relative max-w-6xl mx-auto rounded-3xl overflow-hidden shadow-2xl border border-white/10 bg-slate-900">
            
            {/* Banner Track */}
            <div
              className="flex transition-transform duration-700 ease-in-out"
              style={{ transform: `translateX(-${currentBannerIndex * 100}%)` }}
            >
              {banners.map((banner) => (
                <div key={banner.id} className="w-full flex-shrink-0">
                  <img
                    src={banner.image}
                    alt={banner.alt}
                    className="w-full h-auto max-h-[360px] object-cover"
                  />
                </div>
              ))}
            </div>

            {/* Banner Prev/Next Controls */}
            <button
              onClick={() => setCurrentBannerIndex((prev) => (prev - 1 + banners.length) % banners.length)}
              className="absolute left-3 top-1/2 -translate-y-1/2 p-2.5 bg-black/40 hover:bg-amber-400 hover:text-slate-950 text-white rounded-full transition-all border border-white/20 backdrop-blur-xs cursor-pointer z-10"
              aria-label="Previous Banner"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              onClick={() => setCurrentBannerIndex((prev) => (prev + 1) % banners.length)}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-2.5 bg-black/40 hover:bg-amber-400 hover:text-slate-950 text-white rounded-full transition-all border border-white/20 backdrop-blur-xs cursor-pointer z-10"
              aria-label="Next Banner"
            >
              <ChevronRight className="w-5 h-5" />
            </button>

            {/* Banner Dots Indicator */}
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center space-x-2 z-10">
              {banners.map((_, idx) => (
                <button
                  key={idx}
                  onClick={() => setCurrentBannerIndex(idx)}
                  className={`h-2.5 rounded-full transition-all duration-300 cursor-pointer ${
                    currentBannerIndex === idx ? 'bg-amber-400 w-8' : 'bg-white/50 w-2.5'
                  }`}
                  aria-label={`Go to slide ${idx + 1}`}
                />
              ))}
            </div>

          </div>
        </div>
        )}

      </div>
    </section>
  );
}

