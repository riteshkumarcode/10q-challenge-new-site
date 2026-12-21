'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { formatINR } from '@/lib/site/format';
import type { HeroCourseCard as CardData } from '@/lib/site/hero-courses';

/**
 * One course in the hero carousel. Every value comes from the course backend (title, short
 * description, exam, image, PricingEngine price); the price block appears only when the course
 * has a price, and the strike-through reference price only when it is verified.
 * Title and description are clamped to fixed line counts so every card has the same height.
 */
export default function HeroCourseCard({ course, eager }: { course: CardData; eager: boolean }) {
  // A missing or broken image falls back to the branded panel (never a broken-image icon).
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  // An error that happened before hydration never reaches onError: check once after mounting.
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth === 0) setFailed(true);
  }, []);
  const p = course.price;
  const showOriginal = !!p && course.referencePriceVerified && p.original > p.netPayable;
  const pct = showOriginal ? Math.round(((p!.original - p!.netPayable) / p!.original) * 100) : 0;
  return (
    <article className="hc-card">
      <Link href={course.href} className="hc-media" tabIndex={-1} aria-hidden prefetch={false}>
        {course.image && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imgRef}
            src={course.image}
            alt=""
            className="hc-img"
            width={640}
            height={400}
            loading={eager ? 'eager' : 'lazy'}
            fetchPriority={eager ? 'high' : 'auto'}
            decoding="async"
            draggable={false}
            onError={() => setFailed(true)}
          />
        ) : (
          <span className="hc-fallback">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/site/assets/logo_yellow.png" alt="" className="hc-fallback-logo" width={120} height={60} />
          </span>
        )}
        {course.exam && <span className="hc-badge">{course.exam}</span>}
      </Link>
      <div className="hc-body">
        <h2 className="hc-title">{course.heading}</h2>
        <p className="hc-desc">{course.description || '\u00a0'}</p>
        <div className="hc-foot">
          {p ? (
            <div className="hc-price">
              <span className="hc-price-net">{formatINR(p.netPayable)}</span>
              {showOriginal && <span className="hc-price-was">{formatINR(p.original)}</span>}
              {pct > 0 && <span className="hc-price-off">{pct}% OFF</span>}
            </div>
          ) : (
            <span />
          )}
          <Link href={course.href} className="hc-cta" prefetch={false} aria-label={`Explore course: ${course.courseTitle}`}>
            Explore Course
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>
      </div>
    </article>
  );
}
