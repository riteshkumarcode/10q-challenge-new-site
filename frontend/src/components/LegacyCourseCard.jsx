'use client';
// Original 10Q Challenge course card (markup and styling preserved from the legacy
// CourseAll / FeaturedCourses views), bound to real course data. Every value shown
// comes from the course record or PricingEngine; nothing is defaulted or invented.
import React, { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Link } from '@/src/compat/router';
import { Star, Clock, ArrowRight, ShieldCheck, Flame, Info } from 'lucide-react';
import { useCart } from '@/contexts/CartContext';
import { formatINR } from '@/lib/site/format';

export function courseHref(course) {
  // Canonical public path (a preserved legacy /course-detail/<slug> URL when mapped).
  return course.path || `/courses/${course.slug || course.id}`;
}

/**
 * Price facts from PricingEngine (`course.price`), formatted for the original price block.
 * The payable amount is always shown; the strike-through reference price and "% OFF" badge
 * only when the course marks its reference price as verified (see public-data.ts).
 */
export function priceView(course) {
  const p = course?.price;
  if (!p) return null;
  const hasDiscount = course.referencePriceVerified === true && p.original > p.netPayable;
  const pct = hasDiscount ? Math.round(((p.original - p.netPayable) / p.original) * 100) : 0;
  return {
    net: formatINR(p.netPayable),
    original: hasDiscount ? formatINR(p.original) : null,
    discount: pct > 0 ? `${pct}% OFF` : null,
  };
}

/**
 * Same hand-off as checkout expects: exactly one course in the cart, then /checkout.
 * Uses the cart's atomic `enrollInCourse` action (one functional state update), so the
 * result never depends on what the cart held before. `inFlight` ignores extra clicks
 * fired before React re-renders the button as disabled.
 */
export function useEnrollCourse() {
  const router = useRouter();
  const cart = useCart();
  const [busyId, setBusyId] = useState(null);
  const inFlight = useRef(false);
  const enroll = (course) => {
    if (!course?.price || inFlight.current) return;
    inFlight.current = true;
    setBusyId(course.id);
    const item = {
      courseId: course.id,
      courseTitle: course.title,
      courseSlug: course.slug,
      thumbnailUrl: course.image || undefined,
      price: course.price.netPayable,
      originalPrice: course.price.original,
      examTag: course.exam || '',
    };
    cart.enrollInCourse(item);
    router.push('/checkout');
  };
  return { enroll, busyId };
}

/** Course image, or an on-brand placeholder when no servable image exists. */
/** @param {Record<string, any>} props */
export function CourseImage({ course, className = '' }) {
  if (course.image) {
    return <img src={course.image} alt={course.imageAlt || course.title} className={className} loading="lazy" />;
  }
  return (
    <div className={`${className} flex items-center justify-center bg-gradient-to-br from-[#2b1f63] via-[#241952] to-[#1c1340]`} role="img" aria-label={course.imageAlt || course.title}>
      <img loading="lazy" decoding="async" src="/site/assets/logo_yellow.png" alt="" className="h-14 w-auto opacity-90" />
    </div>
  );
}

/** @param {Record<string, any>} props */
export default function LegacyCourseCard({ course, headingLevel = 'h3' }) {
  const { enroll, busyId } = useEnrollCourse();
  const price = priceView(course);
  const href = courseHref(course);
  const Heading = headingLevel;

  return (
    <div className="bg-white rounded-3xl overflow-hidden border border-slate-200/90 hover:border-amber-400 shadow-md hover:shadow-2xl transition-all duration-300 transform hover:-translate-y-1 flex flex-col justify-between group h-full">
      <div>
        {/* Clickable Course Thumbnail Box with Zoom */}
        <Link to={href} className="block relative h-52 overflow-hidden bg-slate-100 cursor-pointer" aria-label={`View ${course.title}`}>
          <CourseImage course={course} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-transparent to-transparent" />

          {course.tag && (
            <span className="absolute top-3.5 left-3.5 bg-amber-400 text-slate-950 font-black text-[11px] uppercase tracking-wider px-3 py-1 rounded-full shadow-md flex items-center gap-1">
              <Flame className="w-3 h-3 fill-slate-950" />
              <span>{course.tag}</span>
            </span>
          )}

          {course.exam && (
            <span className="absolute top-3.5 right-3.5 bg-slate-950/80 backdrop-blur-xs text-white text-[11px] font-bold px-2.5 py-1 rounded-lg border border-white/20">
              {course.exam}
            </span>
          )}

          {course.rating && (
            <span className="absolute bottom-3 right-3.5 bg-white/95 text-slate-900 font-bold text-xs px-2.5 py-1 rounded-lg border border-slate-200 shadow flex items-center space-x-1">
              <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
              <span>{course.rating}</span>
              {course.reviewsCount && <span className="text-slate-500 text-[10px]">({course.reviewsCount})</span>}
            </span>
          )}
        </Link>

        {/* Course Info */}
        <div className="p-6 space-y-4">
          {course.mentor && (
            <div className="flex items-center space-x-2 text-xs font-semibold text-slate-600">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="truncate">{course.mentor}</span>
            </div>
          )}

          <Link to={href}>
            <Heading className="text-lg font-black text-slate-900 group-hover:text-amber-600 transition-colors line-clamp-2 leading-snug cursor-pointer">
              {course.title}
            </Heading>
          </Link>

          {course.shortDescription && (
            <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed font-normal">{course.shortDescription}</p>
          )}

          {(course.duration || course.additionalDetails) && (
            <div className="pt-2 flex items-center justify-between gap-3 text-xs text-slate-600 border-t border-slate-100">
              {course.duration && (
                <div className="flex items-center space-x-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>{course.duration}</span>
                </div>
              )}
              {course.additionalDetails && (
                <div className="flex items-center space-x-1.5 min-w-0">
                  <Info className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span className="truncate">{course.additionalDetails}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pricing & CTA Buttons */}
      <div className="p-6 pt-0 border-t border-slate-100 mt-2 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div>
          {price ? (
            <>
              <div className="flex items-baseline space-x-2">
                <span className="text-2xl font-black text-slate-900">{price.net}</span>
                {price.original && <span className="text-xs text-slate-400 line-through">{price.original}</span>}
              </div>
              {price.discount && <span className="text-[10px] text-emerald-600 font-bold block mt-0.5">{price.discount}</span>}
            </>
          ) : (
            <span className="text-xs font-bold text-slate-500">Enrolment closed</span>
          )}
        </div>

        <div className="flex items-center space-x-2">
          <Link
            to={href}
            className="px-3.5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-900 font-bold text-xs rounded-xl border border-slate-200 transition-colors cursor-pointer text-center flex-1 sm:flex-none"
          >
            View Details
          </Link>
          {price && (
            <button
              type="button"
              onClick={() => enroll(course)}
              disabled={busyId === course.id}
              className="px-4.5 py-2.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all hover:scale-105 active:scale-95 cursor-pointer text-center flex items-center justify-center gap-1 flex-1 sm:flex-none disabled:opacity-70"
            >
              <span>{busyId === course.id ? 'Opening…' : 'Enroll'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Original empty state used on course grids. */
/** @param {Record<string, any>} props */
export function LegacyEmptyState({ icon: Icon, title, children, action }) {
  return (
    <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto shadow-xs space-y-3">
      {Icon && <Icon className="w-10 h-10 text-amber-500 mx-auto" />}
      <h3 className="text-lg font-extrabold text-slate-900">{title}</h3>
      {children && <p className="text-xs text-slate-500 leading-relaxed">{children}</p>}
      {action}
    </div>
  );
}
