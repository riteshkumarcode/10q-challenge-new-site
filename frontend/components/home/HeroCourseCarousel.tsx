'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import HeroCourseCard from './HeroCourseCard';
import type { HeroCourseCard as CardData } from '@/lib/site/hero-courses';
import { usePageVisible, useReducedMotion } from './motion-hooks';

const INTERVAL_MS = 5500;

/**
 * One prominent course card at a time.
 *   * all cards are rendered and stacked in one grid cell: the carousel always has the height of
 *     its tallest card, so changing course never changes the layout;
 *   * the active dot's progress bar is the timer (its animation end advances the carousel), so every
 *     pause — hover, keyboard focus, hidden tab, pause button — stops both together;
 *   * prefers-reduced-motion: no automatic rotation and no transition;
 *   * previous / next, dots, Left / Right arrow keys, touch swipe.
 */
export default function HeroCourseCarousel({ courses }: { courses: CardData[] }) {
  const n = courses.length;
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [cycle, setCycle] = useState(0);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);

  const multi = n > 1;
  const autoplay = multi && !reduced && !userPaused;
  const running = autoplay && !hovered && !focused && visible;

  const next = useCallback(() => setIndex((i) => (i + 1) % n), [n]);
  const prev = useCallback(() => setIndex((i) => (i - 1 + n) % n), [n]);
  useEffect(() => { if (visible) setCycle((c) => c + 1); }, [visible]);

  if (n === 0) {
    return (
      <div className="hc-wrap">
        <div className="hc-card hc-empty">
          <p className="hc-empty-eyebrow">10Q Challenge</p>
          <h2 className="hc-title">New batches are on their way</h2>
          <p className="hc-desc">Published courses will appear here.</p>
          <Link href="/courses" className="hc-cta" prefetch={false}>Explore Courses <ArrowRight className="h-4 w-4" aria-hidden /></Link>
        </div>
      </div>
    );
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || !multi) return;
    swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) (dx < 0 ? next : prev)();
  };

  return (
    <section
      className={`hc-wrap ${reduced ? 'is-reduced' : ''}`}
      aria-roledescription="carousel"
      aria-label="Featured courses"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocused(false); }}
      onKeyDown={(e) => {
        if (!multi) return;
        if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
      }}
    >
      <div
        className="hc-stage"
        aria-live={running ? 'off' : 'polite'}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { swipe.current = null; }}
      >
        {courses.map((c, i) => (
          <div
            key={c.id}
            className={`hc-slide ${i === index ? 'is-active' : ''}`}
            role="group"
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${n}: ${c.courseTitle}`}
            aria-hidden={i !== index || undefined}
            inert={i !== index || undefined}
          >
            <HeroCourseCard course={c} eager={i === 0} />
          </div>
        ))}
      </div>

      {multi && (
        <div className="hc-controls">
          <button type="button" className="hc-arrow" onClick={prev} aria-label="Previous course">
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
          <div className="hc-dots" role="group" aria-label="Choose a course">
            {courses.map((c, i) => (
              <button
                key={c.id}
                type="button"
                className={`hc-dot ${i === index ? 'is-active' : ''}`}
                onClick={() => setIndex(i)}
                aria-label={`Show course ${i + 1}: ${c.courseTitle}`}
                aria-current={i === index ? 'true' : undefined}
              >
                {i === index && autoplay ? (
                  <span
                    key={`${index}-${cycle}`}
                    className="hc-dot-fill is-timing"
                    style={{ animationDuration: `${INTERVAL_MS}ms`, animationPlayState: running ? 'running' : 'paused' }}
                    onAnimationEnd={next}
                  />
                ) : (
                  <span className={`hc-dot-fill ${i === index ? 'is-full' : ''}`} />
                )}
              </button>
            ))}
          </div>
          <button type="button" className="hc-arrow" onClick={next} aria-label="Next course">
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
          {!reduced && (
            <button
              type="button"
              className="hc-arrow hc-pause"
              onClick={() => setUserPaused((p) => !p)}
              aria-pressed={userPaused}
              aria-label={userPaused ? 'Resume automatic course rotation' : 'Pause automatic course rotation'}
            >
              {userPaused ? <Play className="h-3.5 w-3.5" aria-hidden /> : <Pause className="h-3.5 w-3.5" aria-hidden />}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
