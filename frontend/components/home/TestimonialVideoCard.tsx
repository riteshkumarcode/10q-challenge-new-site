import React from 'react';
import { Play, BadgeCheck } from 'lucide-react';
import type { PublicVideoTestimonial } from '@/lib/site/homepage-content';

/**
 * One testimonial card. The card never embeds the video: it shows the thumbnail (lazy-loaded) and
 * opens the shared player modal, so at most one video can ever play.
 * `decorative` copies (used to make the carousel loop) are hidden from assistive technology and
 * removed from the tab order.
 */
export default function TestimonialVideoCard({
  item, onPlay, decorative = false,
}: { item: PublicVideoTestimonial; onPlay: (item: PublicVideoTestimonial, trigger: HTMLElement) => void; decorative?: boolean }) {
  return (
    <article className="tv-card" aria-hidden={decorative || undefined}>
      <button
        type="button"
        className="tv-thumb"
        onClick={(e) => onPlay(item, e.currentTarget)}
        tabIndex={decorative ? -1 : undefined}
        aria-label={`Play video: ${item.title} — ${item.studentName}`}
      >
        {item.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.thumbnailUrl} alt="" loading="lazy" decoding="async" width={640} height={360} className="tv-thumb-img" draggable={false} />
        ) : (
          <span className="tv-thumb-fallback" aria-hidden>
            <span className="tv-thumb-mark">10Q</span>
          </span>
        )}
        <span className="tv-thumb-shade" aria-hidden />
        <span className="tv-play" aria-hidden><Play className="h-5 w-5 translate-x-[1px] fill-current" /></span>
        <span className="tv-exam">{item.exam}</span>
      </button>
      <div className="tv-body">
        <h3 className="tv-title">{item.title}</h3>
        {item.description && <p className="tv-desc">{item.description}</p>}
        <div className="tv-meta">
          <span className="tv-avatar" aria-hidden>{item.studentName.trim().charAt(0).toUpperCase()}</span>
          <span className="min-w-0">
            <span className="tv-name">{item.studentName}</span>
            {item.verifiedStudent && (
              <span className="tv-verified"><BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified student</span>
            )}
          </span>
        </div>
      </div>
    </article>
  );
}
