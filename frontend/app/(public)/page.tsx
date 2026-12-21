import type { Metadata } from 'next';
import Home from '@/src/views/Home';
import {
  listPublicCourses, listNavigationExams, listPublishedBlogs, blogSummary, absoluteUrl, SITE_NAME, SOCIAL_LINKS,
} from '@/lib/site/public-data';
import { JsonLd } from '@/components/site/JsonLd';
import { listPublicAnnouncements, listPublicVideoTestimonials } from '@/lib/site/homepage-content';
import { listHeroCourses } from '@/lib/site/hero-courses';
import '@/app/home.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { absolute: '10Q Challenge | BITSAT, JEE Main, COMEDK, MET & VITEEE Preparation' },
  description:
    'Structured online courses, computer-based mock tests and doubt support for BITSAT, JEE Main, COMEDK, MET and VITEEE aspirants.',
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    url: absoluteUrl('/'),
    siteName: SITE_NAME,
    title: '10Q Challenge | Engineering Entrance Preparation',
    description: 'Online courses, CBT mock tests and doubt support for BITSAT, JEE Main, COMEDK, MET and VITEEE.',
    images: [{ url: '/site/assets/logo.png' }],
  },
  twitter: { card: 'summary_large_image' },
};

export default function HomePage() {
  const home = listPublicCourses({ showInIndex: true });
  const courses = home.length ? home : listPublicCourses();
  // Exam lists shown to visitors follow Exam Master's "Display in Website Exam Dropdown" setting.
  const exams = listNavigationExams().map((e) => ({ slug: e.slug, name: e.name }));
  const blogs = listPublishedBlogs().slice(0, 3).map(blogSummary);
  // Admin-managed homepage content (ticker items; approved + active video testimonials only).
  const announcements = listPublicAnnouncements();
  const videoTestimonials = listPublicVideoTestimonials();
  // Hero carousel: featured courses from Homepage Content, else the homepage course list.
  const heroCourses = listHeroCourses();

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@graph': [
            { '@type': 'Organization', '@id': absoluteUrl('/#organization'), name: SITE_NAME, url: absoluteUrl('/'), logo: absoluteUrl('/site/assets/logo.png'), sameAs: SOCIAL_LINKS.map((s) => s.href) },
            { '@type': 'WebSite', '@id': absoluteUrl('/#website'), name: SITE_NAME, url: absoluteUrl('/'), publisher: { '@id': absoluteUrl('/#organization') } },
          ],
        }}
      />
      <Home courses={courses} exams={exams} blogs={blogs} announcements={announcements} videoTestimonials={videoTestimonials} heroCourses={heroCourses} />
    </>
  );
}
