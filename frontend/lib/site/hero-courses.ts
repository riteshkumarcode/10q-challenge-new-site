// 10Q CHALLENGE — courses shown in the homepage hero carousel.
//
// Source of truth is always the course backend (listPublicCourses: active courses visible to
// visitors, with server-authoritative prices). Homepage Content only decides WHICH courses and in
// what order, plus an optional headline / short-description override:
//   * featured (Homepage Content > Hero courses): active hero entries whose course is still public,
//     in the saved order;
//   * otherwise (nothing featured, or every featured entry inactive / no longer public): the same
//     courses the homepage "Featured Courses" section shows (Show on Home, else all public), first 6.
// A course that is unpublished, deactivated or archived disappears from the hero automatically.

import { readJsonArraySafe } from '@/lib/academic/json-store';
import { listPublicCourses, type PublicCourse, type PublicPrice } from '@/lib/site/public-data';
import { HOMEPAGE_STORE, type HomepageRecord, type HeroCourse } from '@/lib/site/homepage-content';

export const HERO_FALLBACK_LIMIT = 6;

export interface HeroCourseCard {
  /** Stable key (course id). */
  id: number;
  /** Headline shown on the card (admin override, else the course title). */
  heading: string;
  /** The course's own title (for accessible names when a headline override is used). */
  courseTitle: string;
  description: string | null;
  exam: string | null;
  image: string | null;
  imageAlt: string;
  href: string;
  price: PublicPrice | null;
  referencePriceVerified: boolean;
}

const plain = (s: string | null | undefined): string | null => {
  const t = String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return t || null;
};

function toCard(c: PublicCourse, override?: Pick<HeroCourse, 'headline' | 'description'>): HeroCourseCard {
  return {
    id: c.id,
    heading: override?.headline || c.title,
    courseTitle: c.title,
    description: override?.description || plain(c.shortDescription) || c.additionalDetails || null,
    exam: c.exam,
    // Card thumbnail first (designed for card proportions), then the promotional banner.
    image: c.image || c.bannerImage || null,
    imageAlt: c.imageAlt || c.title,
    href: c.path || `/courses/${c.slug || c.id}`,
    price: c.price,
    referencePriceVerified: c.referencePriceVerified,
  };
}

export function listHeroCourses(): HeroCourseCard[] {
  const all = listPublicCourses();
  const byId = new Map(all.map((c) => [c.id, c]));
  const featured = readJsonArraySafe<HomepageRecord>(HOMEPAGE_STORE)
    .filter((r): r is HeroCourse => r?.kind === 'heroCourse' && r.active === true)
    .sort((a, b) => a.order - b.order || a.id - b.id)
    .flatMap((h) => {
      const c = byId.get(h.courseId);
      return c ? [toCard(c, h)] : [];
    });
  if (featured.length) return featured;
  const home = listPublicCourses({ showInIndex: true });
  return (home.length ? home : all).slice(0, HERO_FALLBACK_LIMIT).map((c) => toCard(c));
}
