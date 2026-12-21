'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import HeroSlide from './HeroSlide';
import { HERO_SLIDES } from './hero-slides';
import { usePageVisible, useReducedMotion } from './motion-hooks';

const INTERVAL_MS = 6000;

/**
 * Homepage hero slider.
 *   * the active indicator's progress bar IS the timer: when its CSS animation ends the slider
 *     advances, so pausing (hover, keyboard focus, hidden tab, pause button) pauses both at once;
 *   * prefers-reduced-motion: no automatic rotation and no transitions;
 *   * previous / next buttons, indicators, Left / Right arrow keys, and touch swipe.
 */
export default function HomepageHeroSlider() {
  const slides = HERO_SLIDES;
  const [index, setIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);

  const autoplay = !reduced && !userPaused;
  const running = autoplay && !hovered && !focused && visible;

  const go = useCallback((i: number) => setIndex((i + slides.length) % slides.length), [slides.length]);
  const next = useCallback(() => setIndex((i) => (i + 1) % slides.length), [slides.length]);
  const prev = useCallback(() => setIndex((i) => (i - 1 + slides.length) % slides.length), [slides.length]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) (dx < 0 ? next : prev)();
  };

  // Keep the timer honest if the tab was hidden mid-way: restart the current slide's progress.
  const [cycle, setCycle] = useState(0);
  useEffect(() => { if (visible) setCycle((c) => c + 1); }, [visible]);

  return (
    <section
      className={`hs-root ${reduced ? 'is-reduced' : ''}`}
      aria-roledescription="carousel"
      aria-label="10Q Challenge highlights"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocused(false); }}
      onKeyDown={onKeyDown}
    >
      <div className="hs-backdrop" aria-hidden />
      <div className="hs-container">
        <div
          className="hs-stage"
          aria-live={running ? 'off' : 'polite'}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={() => { swipe.current = null; }}
        >
          {slides.map((s, i) => (
            <HeroSlide key={s.key} slide={s} index={i} total={slides.length} active={i === index} />
          ))}
        </div>

        <div className="hs-controls">
          <div className="hs-arrows">
            <button type="button" className="hs-arrow" onClick={prev} aria-label="Previous slide">
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" className="hs-arrow" onClick={next} aria-label="Next slide">
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <div className="hs-dots" role="group" aria-label="Choose a slide">
            {slides.map((s, i) => (
              <button
                key={s.key}
                type="button"
                className={`hs-dot ${i === index ? 'is-active' : ''}`}
                onClick={() => go(i)}
                aria-label={`Show slide ${i + 1}: ${s.short}`}
                aria-current={i === index ? 'true' : undefined}
              >
                <span className="hs-dot-label">{s.short}</span>
                <span className="hs-dot-track">
                  {i === index && autoplay ? (
                    <span
                      key={`${index}-${cycle}`}
                      className="hs-dot-fill is-timing"
                      style={{ animationDuration: `${INTERVAL_MS}ms`, animationPlayState: running ? 'running' : 'paused' }}
                      onAnimationEnd={next}
                    />
                  ) : (
                    <span className={`hs-dot-fill ${i === index ? 'is-full' : ''}`} />
                  )}
                </span>
              </button>
            ))}
          </div>
          {!reduced && (
            <button
              type="button"
              className="hs-arrow hs-pause"
              onClick={() => setUserPaused((p) => !p)}
              aria-pressed={userPaused}
              aria-label={userPaused ? 'Resume automatic slides' : 'Pause automatic slides'}
            >
              {userPaused ? <Play className="h-3.5 w-3.5" aria-hidden /> : <Pause className="h-3.5 w-3.5" aria-hidden />}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
