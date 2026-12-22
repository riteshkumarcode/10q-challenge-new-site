import type { MetadataRoute } from 'next';
import {
  listPublicCourses, listPublicExams, listPublicTestSeries, listPublishedBlogs, listBlogCategories, listBlogAuthors, absoluteUrl,
} from '@/lib/site/public-data';
import { listLegacyInfoPages } from '@/lib/site/legacy-pages';
import { listPublishedPrograms } from '@/lib/mentorship/programs';

export const dynamic = 'force-dynamic';

// Built from REAL published records only. Never includes admin, student, API,
// checkout/cart/payment, preview or unpublished pages.
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const staticPages: Array<{ path: string; priority: number; freq: MetadataRoute.Sitemap[number]['changeFrequency'] }> = [
    { path: '/', priority: 1.0, freq: 'daily' },
    { path: '/courses', priority: 0.9, freq: 'daily' },
    { path: '/exams', priority: 0.8, freq: 'weekly' },
    { path: '/test-series', priority: 0.8, freq: 'weekly' },
    { path: '/pricing', priority: 0.8, freq: 'weekly' },
    { path: '/mentorship', priority: 0.6, freq: 'monthly' },
    { path: '/blog', priority: 0.7, freq: 'daily' },
    { path: '/about', priority: 0.5, freq: 'monthly' },
    { path: '/contact', priority: 0.5, freq: 'monthly' },
    { path: '/privacy', priority: 0.2, freq: 'yearly' },
    { path: '/terms', priority: 0.2, freq: 'yearly' },
    { path: '/refund-policy', priority: 0.2, freq: 'yearly' },
    { path: '/disclaimer', priority: 0.2, freq: 'yearly' },
  ];

  const toDate = (v?: string | null) => {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d : now;
  };

  const exams = listPublicExams();
  return [
    ...staticPages.map((p) => ({ url: absoluteUrl(p.path), lastModified: now, changeFrequency: p.freq, priority: p.priority })),
    ...listPublicCourses().map((c) => ({ url: absoluteUrl(c.path), lastModified: now, changeFrequency: 'weekly' as const, priority: 0.9 })),
    ...exams.map((e) => ({ url: absoluteUrl(`/exam/${e.slug}`), lastModified: now, changeFrequency: 'weekly' as const, priority: 0.8 })),
    ...exams.map((e) => ({ url: absoluteUrl(`/mentorship/${e.slug}`), lastModified: now, changeFrequency: 'monthly' as const, priority: 0.5 })),
    // Published mentorship programs (Draft / Hidden never listed).
    ...listPublishedPrograms().map((p) => ({ url: absoluteUrl(`/mentorship/${p.slug}`), lastModified: toDate(p.updatedAt), changeFrequency: 'weekly' as const, priority: 0.7 })),
    ...exams.map((e) => ({ url: absoluteUrl(`/testseries/${e.slug}`), lastModified: now, changeFrequency: 'weekly' as const, priority: 0.6 })),
    // Preserved legacy course pages (information pages; mapped ones are listed above via course.path).
    ...listLegacyInfoPages().map((p) => ({ url: absoluteUrl(`/course-detail/${p.slug}`), lastModified: now, changeFrequency: 'monthly' as const, priority: p.closed ? 0.3 : 0.7 })),
    ...listPublicTestSeries().map((t) => ({ url: absoluteUrl(`/test-series/${t.slug}`), lastModified: now, changeFrequency: 'weekly' as const, priority: 0.6 })),
    ...listPublishedBlogs().map((b) => ({ url: absoluteUrl(`/blog-detail/${b.slug}`), lastModified: toDate(b.updatedAt || b.publishedAt), changeFrequency: 'monthly' as const, priority: 0.7 })),
    ...listBlogCategories().map((c) => ({ url: absoluteUrl(`/blog/category/${c.slug}`), lastModified: now, changeFrequency: 'weekly' as const, priority: 0.4 })),
    ...listBlogAuthors().map((a) => ({ url: absoluteUrl(`/blog/author/${a.slug}`), lastModified: now, changeFrequency: 'monthly' as const, priority: 0.3 })),
  ];
}
