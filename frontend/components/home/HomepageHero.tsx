import React from 'react';
import Link from 'next/link';
import { ArrowRight, ClipboardList } from 'lucide-react';
import HeroCourseCarousel from './HeroCourseCarousel';
import type { HeroCourseCard } from '@/lib/site/hero-courses';

/**
 * Homepage hero: the original 10Q Challenge headline, description and buttons on the left; the
 * featured-course carousel (real course records) on the right. Stacks on small screens.
 */
export default function HomepageHero({ courses }: { courses: HeroCourseCard[] }) {
  return (
    <section className="hs-root" aria-labelledby="home-hero-heading">
      <div className="hs-backdrop" aria-hidden />
      <div className="hs-container hs-grid">
        <div className="hs-copy">
          <p className="hs-label">
            <span className="hs-label-bar" aria-hidden />
            BITSAT · JEE Main · COMEDK · MET · VITEEE
          </p>
          <h1 id="home-hero-heading" className="hs-headline">
            Prepare Smarter. <span className="hs-highlight">Practice Better.</span> Move Closer to Your Dream College.
          </h1>
          <p className="hs-text">
            Structured preparation and exam-focused learning resources for students targeting India&apos;s leading engineering entrance examinations.
          </p>
          <div className="hs-ctas">
            <Link href="/courses" className="hs-cta-primary" prefetch={false}>
              Explore Courses
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
            <Link href="/test-series" className="hs-cta-secondary" prefetch={false}>
              <ClipboardList className="h-4 w-4 text-[#FFC000]" aria-hidden />
              Explore Test Series
            </Link>
          </div>
        </div>
        <div className="hs-side">
          <HeroCourseCarousel courses={courses} />
        </div>
      </div>
    </section>
  );
}
