'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Sparkles, BookOpen, Timer, LineChart, GraduationCap, Megaphone, Pause, Play } from 'lucide-react';
import type { PublicAnnouncement } from '@/lib/site/homepage-content';

const ICONS: Record<string, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  sparkles: Sparkles, book: BookOpen, timer: Timer, chart: LineChart, graduation: GraduationCap, megaphone: Megaphone,
};

/** Approximate rendered width of one item (px), used to fill wide screens deterministically (no hydration mismatch). */
const approxWidth = (a: PublicAnnouncement) => a.text.length * 7.2 + (a.icon !== 'none' ? 22 : 0) + 56;

/**
 * Slim announcement bar shown directly below the fixed navigation.
 *   * seamless loop: the item list is rendered twice and the track moves by exactly one copy (-50%);
 *   * constant speed whatever the content length (duration derived from the copy width);
 *   * pauses on hover / keyboard focus, and with the pause button (WCAG 2.2.2);
 *   * prefers-reduced-motion: no movement, the items become a horizontally scrollable row;
 *   * fixed height, so it never shifts the layout.
 */
export default function AnnouncementTicker({ items }: { items: PublicAnnouncement[] }) {
  const [paused, setPaused] = useState(false);
  if (!items.length) return null;

  // Repeat the list inside each copy until one copy is wider than a large desktop screen.
  const oneSet = items.reduce((w, a) => w + approxWidth(a), 0);
  const reps = Math.max(1, Math.ceil(1920 / Math.max(oneSet, 1)));
  const copy = Array.from({ length: reps }, (_, r) => items.map((a) => ({ ...a, k: `${a.key}-${r}` }))).flat();
  const copyWidth = oneSet * reps;
  const duration = Math.max(20, Math.round(copyWidth / 42)); // ≈ 42 px per second

  const renderCopy = (hidden: boolean) => (
    <ul className="tq-ticker-copy" aria-hidden={hidden || undefined} role={hidden ? undefined : 'list'}>
      {copy.map((a, i) => {
        const Icon = a.icon !== 'none' ? ICONS[a.icon] : null;
        const label = (
          <>
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0 text-[#FFC000]" aria-hidden />}
            <span>{a.text}</span>
          </>
        );
        // The second copy and the in-copy repetitions are decorative: not focusable, not announced.
        const decorative = hidden || i >= items.length;
        return (
          <li key={`${hidden ? 'b' : 'a'}-${a.k}`} className="tq-ticker-item" aria-hidden={decorative && !hidden ? true : undefined}>
            {a.href ? (
              <Link href={a.href} className="tq-ticker-link" tabIndex={decorative ? -1 : undefined} prefetch={false}>
                {label}
              </Link>
            ) : (
              <span className="tq-ticker-link">{label}</span>
            )}
            <span className="tq-ticker-sep" aria-hidden />
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="tq-ticker" data-paused={paused ? 'true' : undefined}>
      <span className="tq-ticker-badge">
        <span className="tq-ticker-dot" aria-hidden />
        Updates
      </span>
      <section className="tq-ticker-viewport" aria-label="Announcements">
        <div className="tq-ticker-track" style={{ ['--tq-ticker-duration' as string]: `${duration}s` }}>
          {renderCopy(false)}
          {renderCopy(true)}
        </div>
      </section>
      <button
        type="button"
        className="tq-ticker-toggle"
        onClick={() => setPaused((p) => !p)}
        aria-pressed={paused}
        aria-label={paused ? 'Resume announcements' : 'Pause announcements'}
      >
        {paused ? <Play className="h-3 w-3" aria-hidden /> : <Pause className="h-3 w-3" aria-hidden />}
      </button>
    </div>
  );
}
