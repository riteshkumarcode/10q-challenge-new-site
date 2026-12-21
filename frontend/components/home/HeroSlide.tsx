import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowRight } from 'lucide-react';
import HeroVisual from './HeroVisual';
import type { HeroSlideData } from './hero-slides';

/**
 * One hero slide. All slides are rendered on the server and stacked in the same grid cell, so the
 * hero always has the height of its tallest slide: switching slides never reflows the page.
 * Only the first slide's headline is the page <h1>.
 */
export default function HeroSlide({ slide, index, total, active }: { slide: HeroSlideData; index: number; total: number; active: boolean }) {
  const Heading = index === 0 ? 'h1' : 'h2';
  return (
    <div
      className={`hs-slide ${active ? 'is-active' : ''}`}
      role="group"
      aria-roledescription="slide"
      aria-label={`${index + 1} of ${total}: ${slide.short}`}
      aria-hidden={!active || undefined}
      inert={!active || undefined}
    >
      <div className="hs-copy">
        <p className="hs-anim hs-label" style={{ ['--d' as string]: '0ms' }}>
          <span className="hs-label-bar" aria-hidden />
          {slide.label}
        </p>
        <Heading className="hs-anim hs-headline" style={{ ['--d' as string]: '70ms' }}>
          {slide.headline.before}
          <span className="hs-highlight">{slide.headline.highlight}</span>
          {slide.headline.after}
        </Heading>
        <p className="hs-anim hs-text" style={{ ['--d' as string]: '140ms' }}>{slide.text}</p>
        <div className="hs-anim hs-ctas" style={{ ['--d' as string]: '210ms' }}>
          <Link href={slide.primary.href} className="hs-cta-primary" prefetch={false}>
            {slide.primary.label}
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
          <Link href={slide.secondary.href} className="hs-cta-secondary" prefetch={false}>
            {slide.secondary.label}
          </Link>
        </div>
      </div>
      <div className="hs-visual">
        {slide.image ? (
          <div className="hv-wrap">
            <Image
              src={slide.image.src}
              alt={slide.image.alt}
              width={slide.image.width}
              height={slide.image.height}
              priority={index === 0}
              loading={index === 0 ? undefined : 'lazy'}
              sizes="(min-width: 1024px) 520px, 90vw"
              className="hv-image"
            />
          </div>
        ) : (
          <HeroVisual kind={slide.visual} floating={slide.floating} />
        )}
      </div>
    </div>
  );
}
