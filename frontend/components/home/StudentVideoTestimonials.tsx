'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PublicVideoTestimonial } from '@/lib/site/homepage-content';
import TestimonialVideoCard from './TestimonialVideoCard';
import TestimonialVideoModal from './TestimonialVideoModal';
import { useInViewport, usePageVisible, useReducedMotion } from './motion-hooks';

const STEP_MS = 4500;
const SLIDE_MS = 650;
/** Copies of the list placed before and after the real cards (enough for 3 visible + 1 moving). */
const CLONES = 4;

/** Cards visible per breakpoint: must match the --tv-per values in globals.css. */
function perViewNow(): number {
  if (typeof window === 'undefined') return 3;
  if (window.matchMedia('(min-width: 1024px)').matches) return 3;
  if (window.matchMedia('(min-width: 640px)').matches) return 2;
  return 1;
}

/**
 * "Hear It From Our Students" — approved, active video testimonials only (the server filters them).
 * Renders nothing when there are none: no placeholder or invented testimonials are ever shown.
 *
 * Seamless infinite loop: CLONES decorative copies sit before and after the real cards. The track
 * always moves forward one card at a time with a CSS transition; when it lands on a copy it is
 * re-positioned onto the identical real card with the transition switched off, which is invisible,
 * so there is never a visible jump back to the first card.
 */
export default function StudentVideoTestimonials({
  items,
  eyebrow = 'Real students. Real experiences.',
  heading = 'Hear It From Our Students.',
  sub = 'Discover the experiences, preparation journeys and learning stories of students from 10Q Challenge.',
}: { items: PublicVideoTestimonial[]; eyebrow?: string; heading?: string; sub?: string }) {
  const n = items.length;
  const [perView, setPerView] = useState(3);
  const [pos, setPos] = useState(CLONES);
  const [animate, setAnimate] = useState(true);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [playing, setPlaying] = useState<PublicVideoTestimonial | null>(null);
  const [drag, setDrag] = useState(0);
  const moving = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const swipe = useRef<{ x: number; y: number; id: number; horizontal: boolean | null } | null>(null);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const inView = useInViewport(rootRef);

  useEffect(() => {
    const update = () => setPerView(perViewNow());
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const loops = n > perView;
  const running = loops && !reduced && !hovered && !focused && !playing && visible && inView && drag === 0;

  const step = useCallback((dir: 1 | -1) => {
    if (!loops || moving.current) return;
    moving.current = true;
    setAnimate(!reduced);
    setPos((p) => p + dir);
    if (reduced) moving.current = false;
  }, [loops, reduced]);

  // After a move lands on a copy, jump (without animation) to the identical real card.
  const posRef = useRef(pos);
  posRef.current = pos;
  const settle = useCallback(() => {
    moving.current = false;
    const p = posRef.current;
    if (p >= CLONES + n) { setAnimate(false); setPos(p - n); }
    else if (p < CLONES) { setAnimate(false); setPos(p + n); }
  }, [n]);

  useEffect(() => {
    if (reduced) settle();
  }, [pos, reduced, settle]);

  // Re-enable the transition on the frame after an instant re-position.
  useEffect(() => {
    if (animate) return;
    const r = requestAnimationFrame(() => requestAnimationFrame(() => setAnimate(true)));
    return () => cancelAnimationFrame(r);
  }, [animate]);

  // Safety net: if a transitionend is ever missed (tab switch mid-move), settle anyway.
  useEffect(() => {
    if (!moving.current) return;
    const t = setTimeout(settle, SLIDE_MS + 150);
    return () => clearTimeout(t);
  }, [pos, settle]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => step(1), STEP_MS);
    return () => clearInterval(t);
  }, [running, step]);

  const open = useCallback((item: PublicVideoTestimonial, el: HTMLElement) => { trigger.current = el; setPlaying(item); }, []);
  const close = useCallback(() => {
    setPlaying(null);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }, []);

  if (n === 0) return null;

  // Touch swipe (mouse users have the buttons; vertical page scrolling is left alone).
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || !loops) return;
    swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId, horizontal: null };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = swipe.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (s.horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) s.horizontal = Math.abs(dx) > Math.abs(dy);
    if (s.horizontal) setDrag(dx);
  };
  const endSwipe = (e: React.PointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.id !== e.pointerId) return;
    const dx = drag;
    setDrag(0);
    if (Math.abs(dx) > 45) step(dx < 0 ? 1 : -1);
  };

  const real = items.map((it) => ({ it, key: `v-${it.id}`, decorative: false }));
  const before = Array.from({ length: CLONES }, (_, k) => {
    const it = items[(((n - CLONES + k) % n) + n) % n];
    return { it, key: `pre-${k}-${it.id}`, decorative: true };
  });
  const after = Array.from({ length: CLONES }, (_, k) => {
    const it = items[k % n];
    return { it, key: `post-${k}-${it.id}`, decorative: true };
  });
  const track = loops ? [...before, ...real, ...after] : real;
  const offset = loops ? pos : 0;

  return (
    <section ref={rootRef} className="tv-section" aria-labelledby="tv-heading">
      <div className="tv-container">
        <div className="tv-header">
          <div className="max-w-2xl">
            <p className="tv-eyebrow">{eyebrow}</p>
            <h2 id="tv-heading" className="tv-heading">{heading}</h2>
            <p className="tv-sub">{sub}</p>
          </div>
          {loops && (
            <div className="tv-nav">
              <button type="button" className="tv-nav-btn" onClick={() => step(-1)} aria-label="Previous testimonials">
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </button>
              <button type="button" className="tv-nav-btn" onClick={() => step(1)} aria-label="Next testimonials">
                <ChevronRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}
        </div>

        <div
          className={`tv-viewport ${loops ? '' : 'is-static'}`}
          role="region"
          aria-roledescription="carousel"
          aria-label="Student video testimonials"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocused(false); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
            if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endSwipe}
          onPointerCancel={endSwipe}
        >
          <div
            className="tv-track"
            style={{
              ['--tv-i' as string]: offset,
              ['--tv-drag' as string]: `${drag}px`,
              transition: animate && drag === 0 && !reduced ? `transform ${SLIDE_MS}ms cubic-bezier(.22,.61,.36,1)` : 'none',
            }}
            onTransitionEnd={(e) => { if (e.target === e.currentTarget) settle(); }}
          >
            {track.map(({ it, key, decorative }) => (
              <div key={key} className="tv-slot">
                <TestimonialVideoCard item={it} onPlay={open} decorative={decorative} />
              </div>
            ))}
          </div>
        </div>
      </div>
      <TestimonialVideoModal item={playing} onClose={close} />
    </section>
  );
}
